// Weekly check-ups, part of Pro (roadmap Phase 3, "nightly fixture
// launches", turned into something each Pro customer gets): once a week,
// when an app's code changed or a check broke, Pilot looks it over, fixes
// what broke, proves the fix with verify, and opens a draft pull request.
// When nothing changed and nothing broke, the week is skipped and costs
// nothing.
//
// Liftoff pays for these out of Pro, not the Launch Pass's tokens, so each
// one is capped (LIFTOFF_CHECKUP_USD, the session budget: Anthropic stops
// the session there) and stopped after LIFTOFF_CHECKUP_MINUTES. Nobody is
// watching a check-up, so questions get "pick the safe choice" and anything
// that needs approval is declined: Pilot adds a task for the owner instead.
//
// Who gets them: apps on Pro (on unless the owner turns them off) and the
// apps of LIFTOFF_FREE_LOGINS (off unless they turn them on, since Liftoff
// pays), from GitHub, while Liftoff watches them. The owner hears about a
// pull request in Slack or Discord, and sees the last check-up on the app page.
//
//   <app>/checkups.json   the owner's choice, when the next one is due, the
//                         commit it starts from, the one going, the last few
import crypto from 'node:crypto';
import path from 'node:path';
import { readJson, writeJson } from './store.mjs';
import { githubToken } from './importer.mjs';
import { fixList } from './digest.mjs';
import { HttpError } from './http.mjs';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const KEEP = 10;
const ENDED = new Set(['finished', 'stopped', 'failed']);
const OPEN = new Set(['starting', 'running', 'needs-you', 'budget']);

const ANSWER = 'Nobody is watching this weekly check-up. Pick the safest choice, say which one you picked, and keep going. Leave anything that needs the owner as a task.';
const DECLINE = 'Nobody is watching this weekly check-up, so nothing can be approved. Skip this, add a task for the owner, and carry on.';

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// Spread first check-ups over the week, the same spot for the same app.
function offset(uid, slug) {
  return crypto.createHash('sha256').update(`${uid}/${slug}`).digest().readUInt32BE(0) % WEEK;
}

export class Checkups {
  constructor(ctx, { now = () => Date.now() } = {}) {
    this.ctx = ctx;
    this.now = now;
    this.timer = null;
    this.ticking = null;
  }

  get cfg() {
    return this.ctx.config.checkups || {};
  }

  file(uid, slug) {
    return path.join(this.ctx.store.appDir(uid, slug), 'checkups.json');
  }

  load(uid, slug) {
    const r = readJson(this.file(uid, slug)) || {};
    return { on: typeof r.on === 'boolean' ? r.on : null, nextAt: r.nextAt || null, commit: r.commit || null, current: r.current || null, history: Array.isArray(r.history) ? r.history : [] };
  }

  save(uid, slug, r) {
    writeJson(this.file(uid, slug), r);
  }

  // Whether this app can have check-ups, and whether they're on.
  //   offer: 'pro' (on unless turned off), 'free' (off unless turned on), or null
  //   why: what's missing when there's no offer
  status(uid, state, r = this.load(uid, state.slug)) {
    const w = this.ctx.watch.status(uid, state);
    // The Watch plan is watching without the check-up: 'watch-plan' says so.
    let offer = w.pro.via === 'pro' && w.pro.level !== 'watch' ? 'pro' : w.pro.via === 'free' ? 'free' : null;
    let why = null;
    if (!this.cfg.on) why = 'off';
    else if (!offer) why = w.pro.via === 'pro' ? 'watch-plan' : 'not-pro';
    else if (state.source?.type !== 'github') why = 'not-github';
    else if (!githubToken(this.ctx.store, uid)) why = 'no-token';
    else if (!w.watching) why = 'not-watched';
    if (why) offer = null;
    const on = !!offer && (r.on ?? offer === 'pro');
    return { offer, on, why };
  }

  setOn(uid, slug, on) {
    const state = this.ctx.store.loadApp(uid, slug);
    if (!state) throw new HttpError(404, 'No such app');
    const r = this.load(uid, slug);
    const s = this.status(uid, state, r);
    if (!s.offer) throw new HttpError(409, s.why === 'not-github' ? 'Weekly check-ups need an app from GitHub, for the pull request.' : s.why === 'not-watched' ? 'Weekly check-ups start once Liftoff watches this app.' : 'Weekly check-ups come with Pro.');
    r.on = !!on;
    if (!r.on) r.nextAt = null;
    this.save(uid, slug, r);
    return this.view(uid, state);
  }

  // ---------- the schedule ----------

  start() {
    if (this.timer || !this.cfg.on) return;
    const tick = () => this.tick().catch((e) => console.error('[liftoff-cloud] check-ups:', e?.stack || e));
    this.timer = setInterval(tick, 2 * MIN);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = null;
    await Promise.allSettled([this.ticking]);
  }

  tick() {
    this.ticking ||= this.pass().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  async pass() {
    const { store } = this.ctx;
    for (const uid of store.listUsers()) {
      for (const slug of store.listApps(uid)) {
        try {
          const state = store.loadApp(uid, slug);
          if (state) await this.visit(uid, state);
        } catch (e) {
          console.error(`[liftoff-cloud] check-up for ${slug}:`, e?.message || e);
        }
      }
    }
  }

  async visit(uid, state) {
    const slug = state.slug;
    const r = this.load(uid, slug);
    // One that's going is followed to its end, even if Pro ended meanwhile.
    if (r.current) return this.follow(uid, slug, r);
    if (!this.status(uid, state, r).on) return null;
    const now = this.now();
    if (!r.nextAt) {
      r.nextAt = new Date(now + offset(uid, slug)).toISOString();
      r.commit ||= state.source?.commit || null;
      this.save(uid, slug, r);
      return null;
    }
    if (now < Date.parse(r.nextAt)) return null;
    return this.due(uid, state, r, now);
  }

  // It's time: skip the week when nothing changed or broke, else start Pilot.
  async due(uid, state, r, now = this.now()) {
    const { runs } = this.ctx;
    const slug = state.slug;
    if (runs.list(uid, slug).some((x) => OPEN.has(x.status))) {
      // A run is going on the app: look again in an hour.
      r.nextAt = new Date(now + HOUR).toISOString();
      this.save(uid, slug, r);
      return null;
    }
    const broke = fixList(this.ctx.watch.load(uid, slug));
    const to = state.source?.commit || null;
    const changed = !!(to && r.commit && to !== r.commit);
    const at = new Date(now).toISOString();
    if (!broke.length && !changed) {
      this.remember(r, { at, skipped: true, note: 'Nothing changed and nothing broke' });
      r.nextAt = new Date(now + WEEK).toISOString();
      this.save(uid, slug, r);
      return null;
    }
    try {
      const run = await runs.start(uid, slug, { steps: [], fix: broke, tier: 'cruise', budgetUsd: this.cfg.capUsd, checkup: { from: r.commit, to, changed } });
      r.current = { runId: run.id, startedAt: run.createdAt, from: r.commit, to, changed, broke: broke.length };
      r.commit = to;
      r.nextAt = new Date(now + WEEK).toISOString();
    } catch (e) {
      // Couldn't start (the server isn't set up for runs, too many going): try tomorrow.
      this.remember(r, { at, skipped: true, note: `Couldn’t start: ${clip(e?.message || e, 200)}` });
      r.nextAt = new Date(now + DAY).toISOString();
    }
    this.save(uid, slug, r);
    return r.current;
  }

  // While it runs: answer for nobody, stop it at the cap or when it takes too long.
  async follow(uid, slug, r) {
    const { runs } = this.ctx;
    const cur = r.current;
    const run = runs.get(uid, slug, cur.runId);
    if (!run) return this.finish(uid, slug, r, null);
    if (ENDED.has(run.status)) return this.finish(uid, slug, r, run);
    if (run.status === 'needs-you') {
      for (const p of [...run.pending]) {
        try {
          if (p.kind === 'question') await runs.answer(uid, slug, run.id, { eventId: p.id, text: ANSWER });
          else await runs.approve(uid, slug, run.id, { eventId: p.id, allow: false, reason: DECLINE });
        } catch (e) {
          console.error('[liftoff-cloud] check-up answer:', e?.message || e);
        }
      }
      return null;
    }
    const tooLong = this.now() - Date.parse(cur.startedAt) > this.cfg.maxMinutes * MIN;
    if (run.status === 'budget' || (tooLong && OPEN.has(run.status) && !run.stopRequested)) {
      if (run.status === 'budget') cur.capped = true;
      else cur.timedOut = true;
      this.save(uid, slug, r);
      await runs.stop(uid, slug, run.id).catch((e) => console.error('[liftoff-cloud] check-up stop:', e?.message || e));
    }
    return null;
  }

  remember(r, entry) {
    r.history.unshift(entry);
    r.history = r.history.slice(0, KEEP);
  }

  async finish(uid, slug, r, run) {
    const cur = r.current;
    const state = this.ctx.store.loadApp(uid, slug);
    const rec = run ? this.ctx.records?.load(run.id) : null;
    // In the owner's words: what the check-up did.
    let note;
    if (!run) note = 'The run is gone';
    else if (run.pr) note = 'Opened a pull request with fixes';
    else if (cur.capped) note = 'Stopped at its limit before it finished';
    else if (cur.timedOut) note = 'Took too long, so Liftoff stopped it';
    else if (run.status === 'failed') note = 'Didn’t finish';
    else if (run.status === 'stopped') note = 'Stopped';
    else note = 'Looked it over: nothing needed fixing';
    this.remember(r, {
      at: cur.startedAt,
      endedAt: run?.endedAt || new Date(this.now()).toISOString(),
      runId: cur.runId,
      status: run?.status || 'missing',
      changed: cur.changed,
      broke: cur.broke,
      note,
      pr: run?.pr ? { number: run.pr.number, url: run.pr.url } : null,
      tasks: rec?.counts?.declined || 0,
      // What it cost Liftoff, for the Run records page; people don't see dollars.
      cost: run?.cost ?? null,
      ...(cur.capped ? { capped: true } : {}),
      ...(cur.timedOut ? { timedOut: true } : {}),
    });
    r.current = null;
    this.save(uid, slug, r);
    if (run?.pr && state) {
      const text = `Liftoff: ${this.ctx.config.assistant || 'Pilot'}’s weekly check-up of ${state.name} found something to fix. Review the pull request: ${run.pr.url}`;
      await this.ctx.alerts?.send(uid, text).catch((e) => console.error('[liftoff-cloud] check-up alert:', e?.message || e));
    }
    return r.history[0];
  }

  // ---------- what the app page shows ----------

  view(uid, state) {
    const r = this.load(uid, state.slug);
    const s = this.status(uid, state, r);
    const live = r.current ? this.ctx.runs.get(uid, state.slug, r.current.runId) : null;
    const pub = (h) => ({ at: h.at, note: h.note, skipped: !!h.skipped, pr: h.pr || null, runId: h.runId || null, changed: !!h.changed, broke: h.broke || 0 });
    return {
      offer: s.offer,
      on: s.on,
      why: s.why,
      nextAt: s.on ? r.nextAt : null,
      current: r.current ? { runId: r.current.runId, startedAt: r.current.startedAt, status: live?.status || 'missing' } : null,
      history: r.history.slice(0, 5).map(pub),
    };
  }

  // ---------- what the Run records page shows admins ----------

  // Every app's check-ups in the last 30 days: how many ran, were skipped,
  // opened a pull request, and what they cost, per app on them.
  review() {
    const { store } = this.ctx;
    const now = this.now();
    const out = { apps: 0, ran: 0, skipped: 0, prs: 0, capped: 0, cost: 0, perApp: null, capUsd: this.cfg.capUsd, on: !!this.cfg.on };
    for (const uid of store.listUsers()) {
      for (const slug of store.listApps(uid)) {
        const state = store.loadApp(uid, slug);
        if (!state) continue;
        const r = this.load(uid, slug);
        if (this.status(uid, state, r).on) out.apps += 1;
        for (const h of r.history) {
          if (now - Date.parse(h.at) > 30 * DAY) continue;
          if (h.skipped) out.skipped += 1;
          else {
            out.ran += 1;
            out.cost += h.cost || 0;
            if (h.pr) out.prs += 1;
            if (h.capped) out.capped += 1;
          }
        }
      }
    }
    out.cost = Math.round(out.cost * 100) / 100;
    out.perApp = out.apps ? Math.round((out.cost / out.apps) * 100) / 100 : null;
    return out;
  }
}
