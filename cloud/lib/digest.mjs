// The weekly digest (roadmap Phase 2). Once a week each person gets one
// message in their Slack or Discord channel, with every watched app's week:
// uptime and outages, what broke and what was fixed, the pull requests
// Liftoff checked, and the numbers Pulse reads (revenue, sign-ups,
// crash-free sessions). An app with something still broken gets a "Fix it"
// link. It opens the app on the Flight Board, where the Watching card's
// Fix it button starts a run for the assistant to find the cause, fix it on a
// branch and prove it with verify (see fixList and lib/runs.mjs).
//
// It's sent from the watcher's tick on the configured day and hour (UTC), at
// most once a week per person. The clock starts when a person first has a
// channel and a watched app, and the first digest waits for a slot at least
// three days after that, so nobody gets a "weekly" digest of a few hours. Account
// settings can turn it off, or send one now.
//
// Each person's record is digest.json beside their user record.
import path from 'node:path';
import { HttpError } from './http.mjs';
import { badgeNow } from './report.mjs';
import { checklistFor } from '../../lib/catalog.mjs';
import { featuresOf } from '../../lib/profile.mjs';
import { withProof } from './tools.mjs';
import { readJson, writeJson } from './store.mjs';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const LIMIT = 1900; // Discord takes 2000 characters, Slack more
const PULSE_FRESH = 8 * DAY; // older Pulse numbers aren't this week's
const FIRST_AFTER = 3 * DAY; // a first digest needs a few days to say anything

const clip = (s, n) => String(s ?? '').slice(0, n);
const said = (s) => String(s || '').trim().replace(/[.\s]+$/, '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dayMonth = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

function minutes(ms) {
  const m = Math.max(1, Math.round(ms / MIN));
  return m < 120 ? plural(m, 'minute') : m < 2880 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`;
}

function money(n, currency = 'usd') {
  try {
    const whole = Math.abs(n) >= 100 || Number.isInteger(n);
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase(), minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(n);
  } catch {
    return `${n} ${currency.toUpperCase()}`;
  }
}

// The start of the digest slot at or before t: the configured weekday and
// hour, in UTC.
export function slotAt(t, day, hour) {
  const d = new Date(t);
  const today = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour);
  let s = today - ((d.getUTCDay() - day + 7) % 7) * DAY;
  if (s > t) s -= WEEK;
  return s;
}

// What's broken now that the assistant could look into: the site being down,
// a check that stopped passing, the HTTPS certificate. Renewing a domain is
// for a person, so it isn't on the list.
export function fixList(w) {
  return (w?.incidents || [])
    .filter((i) => !i.closedAt && i.kind !== 'domain')
    .map((i) => ({ id: String(i.key), title: clip(i.title, 160), detail: clip(i.detail, 300), since: i.openedAt }));
}

// The checks as the app's Checks tab counts them now (the ones Liftoff
// proves, done of all), with the ones the latest Verify says fail: a Verify
// pressed after the daily run counts too.
export function checkCounts(ctx, uid, state) {
  const checklist = checklistFor(state.platforms || [], featuresOf(state)).map((c) => ({ ...c, ...(state.checklist?.[c.id] || { done: false }) }));
  if (!checklist.some((c) => c.verify)) return null;
  const s = withProof(ctx, uid, state, { checklist });
  return { done: s.checksDone, total: s.checksTotal, failed: s.checklist.filter((c) => c.proves && !c.done && c.verify?.ok === false).length };
}

// One app's week, from its watching record, its pull request checks and Pulse.
export function appWeek(ctx, uid, state, t) {
  const from = t - WEEK;
  const w = ctx.watch.load(uid, state.slug);
  const days = Object.entries(w.days).filter(([d]) => Date.parse(d) > from - DAY && Date.parse(d) <= t);
  const up = days.reduce((n, [, v]) => n + v[0], 0);
  const total = days.reduce((n, [, v]) => n + v[1], 0);
  const inWeek = (i) => Date.parse(i.closedAt || new Date(t).toISOString()) > from;
  const outages = w.incidents.filter((i) => i.key === 'down' && inWeek(i));
  const downMs = outages.reduce((n, i) => n + Math.max(0, Math.min(t, Date.parse(i.closedAt || new Date(t).toISOString())) - Math.max(from, Date.parse(i.openedAt))), 0);
  const prs = ctx.prs?.load(uid, state.slug);
  const checked = prs?.on ? prs.history.filter((h) => Date.parse(h.at) > from) : null;
  const p = state.pulse?.latest && t - Date.parse(state.pulse.latest.at) < PULSE_FRESH ? state.pulse.latest : null;
  const mrr = p ? (p.revenuecat?.mrr ?? p.stripe?.mrr ?? null) : null;
  return {
    slug: state.slug,
    name: state.name,
    host: hostOf(state.liveUrl),
    uptime: total ? Math.floor((1000 * up) / total) / 10 : null,
    // Watching began this week: the uptime covers only the days since.
    watchedFrom: w.first && Date.parse(w.first) > from ? w.first : null,
    outages: outages.length,
    downMs,
    downNow: outages.some((i) => !i.closedAt),
    broken: w.incidents.filter((i) => !i.closedAt && i.key !== 'down').map((i) => ({ title: i.title, since: i.openedAt })),
    fixed: w.incidents.filter((i) => i.closedAt && i.key !== 'down' && Date.parse(i.closedAt) > from).map((i) => ({ title: i.title })),
    checks: checkCounts(ctx, uid, state),
    prs: checked ? { checked: checked.length, problems: checked.filter((h) => h.result === 'problems').length } : null,
    pulse: p ? {
      mrr,
      currency: p.revenuecat?.currency || p.stripe?.currency || 'usd',
      mrrChange: mrr !== null ? p.change?.mrr ?? null : null,
      signups: p.posthog?.signups7d ?? null,
      crashFree: p.sentry?.crashFreeSessions ?? null,
    } : null,
    badge: state.report?.history?.length ? badgeNow(ctx, uid, state, t) : null,
    fixable: fixList(w).length > 0,
  };
}

// The words for one app's week.
export function appLines(a, publicUrl) {
  const lines = [`${a.name}${a.host ? ` · ${a.host}` : ''}`];
  if (a.downNow) lines.push(`• Down right now. ${plural(a.outages, 'outage')} this week, ${minutes(a.downMs)} in all`);
  else if (a.uptime !== null) lines.push(`• Up ${a.uptime}% ${a.watchedFrom ? `since ${dayMonth(a.watchedFrom)}` : 'of the week'}${a.outages ? `, ${plural(a.outages, 'outage')} (${minutes(a.downMs)} in all)` : ', no outages'}`);
  if (a.broken.length) lines.push(`• Still broken: ${a.broken.map((b) => `${said(b.title).replace(/: stopped passing$/, '')} (since ${dayMonth(b.since)})`).join('; ')}`);
  if (a.fixed.length) lines.push(`• Fixed this week: ${a.fixed.map((f) => said(f.title).replace(/: stopped passing$/, '')).join('; ')}`);
  if (a.checks) lines.push(`• Checks: ${a.checks.done} of ${a.checks.total} done${a.checks.failed ? `, ${a.checks.failed} failing` : ''}`);
  if (a.badge) lines.push(`• Badge: ${a.badge.certified ? `launch certified${a.badge.live ? ', watched' : ''}` : 'not certified right now'}`);
  if (a.prs) lines.push(`• Pull requests: ${a.prs.checked ? `${a.prs.checked} checked, ${a.prs.problems ? `${a.prs.problems} with problems` : 'nothing broken'}` : 'none checked this week'}`);
  if (a.pulse) {
    const bits = [];
    if (a.pulse.mrr !== null) bits.push(`MRR ${money(a.pulse.mrr, a.pulse.currency)}${a.pulse.mrrChange ? ` (${a.pulse.mrrChange > 0 ? '+' : '−'}${money(Math.abs(a.pulse.mrrChange), a.pulse.currency)})` : ''}`);
    if (a.pulse.signups !== null) bits.push(plural(a.pulse.signups, 'sign-up'));
    if (a.pulse.crashFree !== null) bits.push(`${Math.round(a.pulse.crashFree * 1000) / 10}% crash-free`);
    if (bits.length) lines.push(`• ${bits.join(', ')}`);
  }
  const link = `${publicUrl}/${a.fixable ? '?fix=1' : ''}#${encodeURIComponent(a.slug)}`;
  lines.push(a.fixable ? `• Fix it: ${link}` : `• ${link}`);
  return lines;
}

// The whole message: a heading, then each app, broken ones first. Apps that
// don't fit are named at the end.
export function digestText(weeks, { publicUrl, t }) {
  const head = `Liftoff weekly digest, ${dayMonth(t - WEEK)} to ${dayMonth(t)}`;
  const order = [...weeks].sort((a, b) => Number(b.fixable || b.downNow) - Number(a.fixable || a.downNow) || a.name.localeCompare(b.name));
  let text = head;
  const left = [];
  for (const a of order) {
    const block = `\n\n${appLines(a, publicUrl).join('\n')}`;
    if (!left.length && text.length + block.length <= LIMIT - 120) text += block;
    else left.push(a.name);
  }
  if (left.length) text += `\n\nAnd ${plural(left.length, 'more app')}: ${clip(left.join(', '), 200)}. See them at ${publicUrl}/`;
  return text;
}

export class Digests {
  constructor(ctx, { now = () => Date.now() } = {}) {
    this.ctx = ctx;
    this.now = now;
    this.sending = null;
  }

  get slotDay() {
    return this.ctx.config.watch?.digestDay ?? 1;
  }

  get slotHour() {
    return this.ctx.config.watch?.digestHour ?? 15;
  }

  file(uid) {
    return path.join(this.ctx.store.userDir(uid), 'digest.json');
  }

  load(uid) {
    const r = readJson(this.file(uid), {}) || {};
    return { off: !!r.off, startedAt: r.startedAt || null, lastAt: r.lastAt || null, lastSentAt: r.lastSentAt || null, lastOk: r.lastOk ?? null };
  }

  save(uid, fn) {
    if (!this.ctx.store.getUser(uid)) return null;
    const r = this.load(uid);
    fn(r);
    writeJson(this.file(uid), r);
    return r;
  }

  // The person's apps that Liftoff watches now.
  watched(uid) {
    const { store, watch } = this.ctx;
    return store.listApps(uid).map((slug) => store.loadApp(uid, slug)).filter((s) => s && watch.status(uid, s).watching);
  }

  // People whose digest is due: on, with a channel and a watched app, and
  // not sent since this week's slot.
  due() {
    const t = this.now();
    const slot = slotAt(t, this.slotDay, this.slotHour);
    return this.ctx.store.listUsers().filter((uid) => {
      const r = this.load(uid);
      if (r.off || (r.lastAt && Date.parse(r.lastAt) >= slot)) return false;
      if (r.startedAt && slot - Date.parse(r.startedAt) < FIRST_AFTER) return false;
      return !!this.ctx.alerts.record(uid)?.hook && this.watched(uid).length > 0;
    });
  }

  // The watcher's tick calls this. One pass at a time.
  runDue() {
    if (this.sending) return this.sending;
    this.sending = (async () => {
      for (const uid of this.due()) {
        try {
          const r = this.load(uid);
          // The first time only starts the clock.
          if (!r.startedAt) this.save(uid, (x) => { x.startedAt = new Date(this.now()).toISOString(); x.lastAt = x.startedAt; });
          else await this.send(uid);
        } catch (e) {
          console.error(`[liftoff-cloud] digest for ${uid}:`, e?.stack || e);
        }
      }
    })().finally(() => {
      this.sending = null;
    });
    return this.sending;
  }

  // What the digest says now, for every watched app.
  build(uid) {
    const t = this.now();
    const weeks = this.watched(uid).map((s) => appWeek(this.ctx, uid, s, t));
    return { weeks, text: weeks.length ? digestText(weeks, { publicUrl: this.ctx.config.publicUrl, t }) : null };
  }

  // Send it. On the schedule it counts as this week's; "Send one now" doesn't
  // move the schedule.
  async send(uid, { now = false } = {}) {
    const { text } = this.build(uid);
    if (!text) {
      if (now) throw new HttpError(400, 'Liftoff isn’t watching any of your apps right now, so there’s nothing for a digest yet.');
      return false;
    }
    const ok = await this.ctx.alerts.send(uid, text, { force: now });
    this.save(uid, (r) => {
      if (!now) r.lastAt = new Date(this.now()).toISOString();
      r.lastSentAt = new Date(this.now()).toISOString();
      r.lastOk = !!ok;
    });
    return ok;
  }

  setOn(uid, on) {
    this.save(uid, (r) => {
      r.off = !on;
    });
    return this.view(uid);
  }

  // What Account settings shows.
  view(uid) {
    const r = this.load(uid);
    const t = this.now();
    const slot = slotAt(t, this.slotDay, this.slotHour);
    const started = r.startedAt ? Date.parse(r.startedAt) : t;
    const dueNow = r.startedAt && (!r.lastAt || Date.parse(r.lastAt) < slot) && slot - started >= FIRST_AFTER;
    const next = dueNow ? t : slot + WEEK - started >= FIRST_AFTER ? slot + WEEK : slot + 2 * WEEK;
    return { on: !r.off, next: r.off ? null : new Date(next).toISOString(), lastSentAt: r.lastSentAt, lastOk: r.lastOk };
  }
}
