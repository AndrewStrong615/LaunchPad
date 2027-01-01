// The AI guard: a ceiling on what Liftoff's own AI may cost, so a stranger
// (or a bug) can't run up the bill on the server's Anthropic key.
//
// Every run (launch, Fix it, check-up, Done for you) asks here first, and
// gets its budget trimmed to what today has left. What a run may still
// spend counts the moment it starts, so the day's total never goes past the
// limit: a run that's working holds its whole budget until it stops or waits
// on its person. Help in
// the corner keeps its own caps (lib/help.mjs) and its few cents count too.
//
// What it keeps an eye on:
// - A daily limit for the whole server (LIFTOFF_AI_DAILY_USD, $100 unless
//   set; an admin can change it on Run records without a redeploy).
// - Free runs, the ones nobody paid for (payments off or not live yet,
//   LIFTOFF_FREE_LOGINS): a daily limit per person (LIFTOFF_AI_PERSON_DAILY_USD, $30).
// - In production, until payments are live, runs are only for admins and
//   LIFTOFF_FREE_LOGINS: a test card buys nothing real (LIFTOFF_OPEN_RUNS=1 lifts this).
// - The free beta (LIFTOFF_OPEN_RUNS=1): runs open to everyone until
//   LIFTOFF_OPEN_RUNS_UNTIL, then lock again by themselves. Beta runs have
//   tighter caps of their own: all of them together a day
//   (LIFTOFF_OPEN_RUNS_DAILY_USD, $10) and one person in total (LIFTOFF_OPEN_RUNS_PERSON_USD, $2).
// - A pause switch for admins, a switch per person, and LIFTOFF_AI=0 to turn it all off.
// - New accounts per network per day (LIFTOFF_SIGNUPS_PER_NETWORK, 10).
// Admins hear about it in their Slack or Discord channel at 80% and 100% of the day.
//
//   guard/settings.json      what admins switched: paused, the limits, people paused
//   guard/<YYYY-MM-DD>.json  the day's ledger: each run that held or spent money that day (UTC)
//   guard/beta.json          every free beta run, for each person's share in total
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './http.mjs';
import { readJson, writeJson } from './store.mjs';
import { toTokens, tokenWord } from './brand.mjs';

// A run's session is going, waiting on its person, or paused at its budget.
const OPEN = new Set(['starting', 'running', 'needs-you', 'budget']);
// What holds money against the day: a session that's working, or paused at
// its budget. One waiting on its person spends nothing until they answer, so
// it holds nothing: answering asks the day again (reopen), the way a message does.
const HOLDS = new Set(['starting', 'running', 'budget']);
const DAY = 86_400_000;
const KEEP_DAYS = 30;
const NEAR = 0.8;
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;
const positive = (v, fallback) => (Number(v) > 0 ? Number(v) : fallback);
const whole = (v, fallback) => (v !== undefined && v !== '' && Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : fallback);
const yes = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').toLowerCase());
const usd = (n) => `$${Number(n).toFixed(Number(n) % 1 ? 2 : 0)}`;

export const LIMITS = { dailyUsd: [1, 10000], personUsd: [1, 1000] };

// When the free beta ends (LIFTOFF_OPEN_RUNS_UNTIL), as a time in ms. A date
// alone is the beta's last day: it ends at the midnight UTC after it. A time
// needs its zone (2026-12-15T17:00:00-08:00). Not set: null, no end. Anything
// else: NaN, which counts as already over, so a typo closes the beta rather
// than leaving it open.
export function openUntil(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (date) {
    const t = Date.UTC(+date[1], +date[2] - 1, +date[3]);
    return new Date(t).toISOString().slice(0, 10) === s ? t + DAY : NaN;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i.test(s)) return NaN;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
}

// A beta cap below $1 would turn every run away (none starts with less).
const dollars = (v, fallback, max) => Math.min(Number(v) >= 1 ? Number(v) : fallback, max);

export function guardConfig(env = {}) {
  return {
    off: env.LIFTOFF_AI === '0',
    dailyUsd: Math.min(positive(env.LIFTOFF_AI_DAILY_USD, 100), LIMITS.dailyUsd[1]),
    personUsd: Math.min(positive(env.LIFTOFF_AI_PERSON_DAILY_USD, 30), LIMITS.personUsd[1]),
    openRuns: yes(env.LIFTOFF_OPEN_RUNS),
    // The free beta: when it ends, and its own caps in dollars.
    openUntil: openUntil(env.LIFTOFF_OPEN_RUNS_UNTIL),
    openDailyUsd: dollars(env.LIFTOFF_OPEN_RUNS_DAILY_USD, 10, LIMITS.dailyUsd[1]),
    openPersonUsd: dollars(env.LIFTOFF_OPEN_RUNS_PERSON_USD, 2, LIMITS.personUsd[1]),
    // 0: no limit on new accounts.
    signupsPerNetwork: whole(env.LIFTOFF_SIGNUPS_PER_NETWORK, 10),
  };
}

// What kind of work a run is, for the admin's list.
const kindOf = (run) => (run.checkup ? 'checkup' : run.done ? 'done' : run.fix ? 'fix' : 'launch');

// What a ledger entry costs today: what it spent since the day began, and
// while it's open, what it may still spend.
const spentOf = (e) => Math.max(0, (e.cost || 0) - (e.from || 0));
const heldOf = (e) => (e.open ? Math.max(0, (e.budget || 0) - (e.cost || 0)) : 0);
const shareOf = (e) => spentOf(e) + heldOf(e);

// One network for counting new accounts: an IPv4 address, or an IPv6 /64
// (one machine can hold a whole /64).
export function networkOf(ip) {
  const s = String(ip || '').trim().toLowerCase();
  const v4 = /(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) return v4[1];
  if (!s.includes(':')) return s || 'unknown';
  const [head, tail = ''] = s.split('::');
  const a = head ? head.split(':') : [];
  const b = s.includes('::') && tail ? tail.split(':') : [];
  const groups = s.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

export class Guard {
  constructor(ctx, { now = () => Date.now() } = {}) {
    this.ctx = ctx;
    this.now = now;
    this.dir = path.join(ctx.config.dataDir, 'guard');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.settings = this.loadSettings();
    this.day = null;
    this.betaBook = null;
    this.signups = { day: null, by: new Map(), refused: 0 };
  }

  get cfg() {
    return this.ctx.config.guard || guardConfig();
  }

  get name() {
    return this.ctx.config.assistant;
  }

  // ---------- what admins switched ----------

  loadSettings() {
    const s = readJson(path.join(this.dir, 'settings.json'), {}) || {};
    const within = (v, [lo, hi]) => (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : null);
    return {
      paused: s.paused?.at ? { at: s.paused.at, by: s.paused.by || null } : null,
      dailyUsd: within(s.dailyUsd, LIMITS.dailyUsd),
      personUsd: within(s.personUsd, LIMITS.personUsd),
      blocked: s.blocked && typeof s.blocked === 'object' ? s.blocked : {},
    };
  }

  saveSettings() {
    writeJson(path.join(this.dir, 'settings.json'), this.settings);
  }

  // The limits in force: an admin's, else the server's settings.
  get dailyUsd() {
    return this.settings.dailyUsd ?? this.cfg.dailyUsd;
  }

  get personUsd() {
    return this.settings.personUsd ?? this.cfg.personUsd;
  }

  // ---------- the day's ledger ----------

  dayOf(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }

  file(day) {
    return path.join(this.dir, `${day}.json`);
  }

  today() {
    const day = this.dayOf(this.now());
    if (this.day?.day === day) return this.day;
    const saved = readJson(this.file(day), null);
    if (saved?.day === day) {
      this.day = { runs: {}, alerted: {}, refused: 0, ...saved };
      return this.day;
    }
    // A new day: runs still going carry on into it, counted from what they had spent.
    const before = this.day || readJson(this.file(this.dayOf(this.now() - DAY)), null);
    const runs = {};
    for (const [id, e] of Object.entries(before?.runs || {})) if (e.open) runs[id] = { ...e, from: e.cost || 0 };
    this.day = { day, runs, alerted: {}, refused: 0 };
    this.write();
    this.prune();
    return this.day;
  }

  write() {
    try {
      writeJson(this.file(this.day.day), this.day);
    } catch (e) {
      console.error('[liftoff-cloud] AI guard:', e.message);
    }
  }

  prune() {
    const oldest = this.dayOf(this.now() - KEEP_DAYS * DAY);
    try {
      for (const f of fs.readdirSync(this.dir)) if (/^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f.slice(0, 10) < oldest) fs.rmSync(path.join(this.dir, f), { force: true });
    } catch {}
  }

  helpUsd() {
    try {
      return Number(this.ctx.help?.today?.().usd) || 0;
    } catch {
      return 0;
    }
  }

  // Today in dollars: what runs spent, what open runs may still spend, help.
  totals(d = this.today()) {
    let spent = 0;
    let held = 0;
    for (const e of Object.values(d.runs)) {
      spent += spentOf(e);
      held += heldOf(e);
    }
    const help = this.helpUsd();
    return { spent: money(spent), held: money(held), help: Math.round(help * 10000) / 10000, used: spent + held + help };
  }

  left() {
    return Math.max(0, this.dailyUsd - this.totals().used);
  }

  // What this person's free runs took today.
  personUsed(uid, d = this.today()) {
    return Object.values(d.runs).reduce((n, e) => n + (e.uid === uid && e.free ? shareOf(e) : 0), 0);
  }

  // lib/runs.mjs calls this each time a run is saved.
  track(run) {
    if (!run?.id || !run.uid) return;
    if (run.beta) this.trackBeta(run);
    const d = this.today();
    const open = HOLDS.has(run.status);
    let e = d.runs[run.id];
    if (!e) {
      const startedToday = this.dayOf(Date.parse(run.createdAt) || this.now()) === d.day;
      // A run from an earlier day that isn't going spends nothing today.
      if (!open && !startedToday) return;
      e = d.runs[run.id] = { uid: run.uid, kind: kindOf(run), free: !!run.free, ...(run.beta ? { beta: true } : {}), from: startedToday ? 0 : money(run.cost) };
    }
    const next = { budget: money(run.budgetUsd), cost: money(run.cost), open };
    if (e.budget === next.budget && e.cost === next.cost && e.open === next.open) return;
    Object.assign(e, next);
    this.write();
    this.watchLevel(d);
  }

  // ---------- the free beta's own ledger ----------

  // Every beta run, whatever day it was: what it spent, and while it's
  // working, what it may still spend. Kept for good, so a person's share in
  // total holds across days and restarts.
  betaLedger() {
    if (!this.betaBook) {
      const saved = readJson(path.join(this.dir, 'beta.json'), null);
      this.betaBook = { runs: saved?.runs && typeof saved.runs === 'object' ? saved.runs : {} };
    }
    return this.betaBook;
  }

  trackBeta(run) {
    const b = this.betaLedger();
    const next = { uid: run.uid, budget: money(run.budgetUsd), cost: money(run.cost), open: HOLDS.has(run.status) };
    const e = b.runs[run.id];
    if (e && e.uid === next.uid && e.budget === next.budget && e.cost === next.cost && e.open === next.open) return;
    b.runs[run.id] = next;
    try {
      writeJson(path.join(this.dir, 'beta.json'), b);
    } catch (err) {
      console.error('[liftoff-cloud] AI guard:', err.message);
    }
  }

  // What this person's beta runs took in total.
  betaUsed(uid) {
    return Object.values(this.betaLedger().runs).reduce((n, e) => n + (e.uid === uid ? (e.cost || 0) + heldOf(e) : 0), 0);
  }

  // What all beta runs took today.
  betaToday(d = this.today()) {
    return Object.values(d.runs).reduce((n, e) => n + (e.beta ? shareOf(e) : 0), 0);
  }

  // After a restart: runs that were going hold their budgets at once.
  seed() {
    const { store, runs } = this.ctx;
    let n = 0;
    for (const r of store.allRuns((x) => OPEN.has(x.status))) {
      this.track(runs?.live?.get(r.id) || r);
      n++;
    }
    return n;
  }

  // ---------- who may use it ----------

  isAdmin(uid) {
    const user = uid ? this.ctx.store.getUser(uid) : null;
    return !!user && !!this.ctx.records?.isAdmin(user);
  }

  // Payments that are real money. In production, only a live Stripe key is:
  // anyone can pay with a test card. Off production, test mode stands in for
  // paying, so the paid path can be tried.
  get liveMoney() {
    if (!this.ctx.billing?.enabled) return false;
    return !this.ctx.config.production || /^(sk|rk)_live_/.test(this.ctx.config.billing?.secretKey || '');
  }

  // The free beta's end has come (LIFTOFF_OPEN_RUNS_UNTIL), or it isn't a date.
  get betaOver() {
    const end = this.cfg.openUntil;
    return end !== null && end !== undefined && !(this.now() < end);
  }

  // The free beta is on: in production before payments are live,
  // LIFTOFF_OPEN_RUNS opens runs to everyone until its end.
  get betaOn() {
    return !!this.ctx.config.production && !this.liveMoney && !!this.cfg.openRuns && !this.betaOver;
  }

  // In production, until payments are live, runs are for admins and free
  // logins, unless the free beta is on.
  get lockOn() {
    return !!this.ctx.config.production && !this.liveMoney && !this.betaOn;
  }

  locked(uid, admin = this.isAdmin(uid)) {
    return this.lockOn && !admin && !this.ctx.billing?.free(uid);
  }

  // Who can start a run today, for what the pages say: 'paid' (real payments
  // are on), 'beta', 'closed' (only admins and free logins) or 'open'.
  get pilot() {
    return this.liveMoney ? 'paid' : this.betaOn ? 'beta' : this.lockOn ? 'closed' : 'open';
  }

  // The same for one person: admins and free logins aren't held to the lock or the beta.
  pilotFor(uid) {
    const all = this.pilot;
    return (all === 'closed' && !this.locked(uid)) || (all === 'beta' && !this.onBeta(uid)) ? 'open' : all;
  }

  // A run on the free beta: someone who's only let in because the beta is on.
  onBeta(uid, admin = this.isAdmin(uid)) {
    return this.betaOn && !admin && !this.ctx.billing?.free(uid);
  }

  // A run nobody paid for: payments are off or not live, or a free login.
  free(uid) {
    return !this.liveMoney || !!this.ctx.billing?.free(uid);
  }

  // Why this person can't use the AI at all right now, or null.
  // what: who's turned away, as the person reads it (the assistant, or Help).
  stopped(uid, what = this.name) {
    if (this.cfg.off) return { status: 503, why: `${what} is turned off on this server for now.` };
    if (this.settings.paused) return { status: 503, why: `${what} is paused for a little while. Try again later.` };
    if (uid && this.settings.blocked[uid]) {
      const email = this.ctx.config.legal?.email;
      return { status: 403, why: `${what} is off for this account.${email ? ` Write to ${email} if that's a mistake.` : ''}` };
    }
    return null;
  }

  lockedWhy() {
    if (this.cfg.openRuns && this.betaOver) {
      const end = this.cfg.openUntil;
      const day = Number.isFinite(end) ? ` on ${new Date(end - 1).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}` : '';
      return `The free ${this.name} beta ended${day}. The free scan and checks still work.`;
    }
    return `Runs with ${this.name} open once payments are live. The free scan and checks work now.`;
  }

  betaPersonWhy() {
    return `You've used your free beta share of ${this.name} (${tokenWord(toTokens(this.cfg.openPersonUsd, this.ctx.config.tokensPerUsd))}). The free scan and checks still work.`;
  }

  betaFullWhy() {
    return `Today's free ${this.name} beta runs are used up. More at midnight UTC.`;
  }

  fullWhy() {
    return `${this.name} has reached today's limit on this server. It's back at midnight UTC.`;
  }

  personWhy() {
    return `That's today's ${tokenWord(toTokens(this.personUsd, this.ctx.config.tokensPerUsd))} of free runs. More at midnight UTC.`;
  }

  refuse(d, status, why) {
    d.refused = (d.refused || 0) + 1;
    this.write();
    return new HttpError(status, why);
  }

  // How much of `want` dollars may be spent now: trimmed to what today has
  // left, and for a free run, to what's left of the person's day. Throws when
  // less than a dollar is left.
  // A beta run is held to the beta's caps too: the person's share in
  // total, then what beta runs have left today.
  fit(uid, want, { free, admin, beta }) {
    const d = this.today();
    const left = this.dailyUsd - this.totals(d).used;
    if (left < 1) {
      this.full(d);
      throw this.refuse(d, 429, this.fullWhy());
    }
    let budget = Math.min(want, left);
    if (free && !admin) {
      const mine = this.personUsd - this.personUsed(uid, d);
      if (mine < 1) throw this.refuse(d, 429, this.personWhy());
      budget = Math.min(budget, mine);
    }
    if (beta && !admin) {
      const share = this.cfg.openPersonUsd - this.betaUsed(uid);
      if (share < 1) throw this.refuse(d, 429, this.betaPersonWhy());
      const pool = this.cfg.openDailyUsd - this.betaToday(d);
      if (pool < 1) throw this.refuse(d, 429, this.betaFullWhy());
      budget = Math.min(budget, share, pool);
    }
    return money(budget);
  }

  // A run is about to start: its budget, trimmed, and whether it's free.
  // Throws (with what to tell the person) when it can't start.
  admit(uid, { budgetUsd } = {}) {
    const no = this.stopped(uid);
    if (no) throw new HttpError(no.status, no.why);
    const admin = this.isAdmin(uid);
    if (this.locked(uid, admin)) throw new HttpError(402, this.lockedWhy());
    const free = this.free(uid);
    const beta = this.onBeta(uid, admin);
    return { budgetUsd: this.fit(uid, money(budgetUsd ?? this.ctx.config.runBudgetUsd), { free, admin, beta }), free, ...(beta ? { beta: true } : {}) };
  }

  // A run paused at its budget gets `add` more dollars: how much of it may go.
  more(run, add) {
    const no = this.stopped(run.uid);
    if (no) throw new HttpError(no.status, no.why);
    const admin = this.isAdmin(run.uid);
    if (this.locked(run.uid, admin)) throw new HttpError(402, this.lockedWhy());
    return this.fit(run.uid, add, { free: !!run.free, admin, beta: !!run.beta });
  }

  // A message to a run that had stopped working starts its session again,
  // which may spend the rest of its budget. Returns a lower budget to set when
  // today has less left than that, or null.
  reopen(run) {
    const no = this.stopped(run.uid);
    if (no) throw new HttpError(no.status, no.why);
    const admin = this.isAdmin(run.uid);
    // A beta run doesn't start working again once the beta is over.
    if (run.beta && this.locked(run.uid, admin)) throw new HttpError(402, this.lockedWhy());
    if (this.today().runs[run.id]?.open) return null;
    const rest = Math.max(0, (run.budgetUsd || 0) - (run.cost || 0));
    if (rest <= 0) return null;
    // Its share in total already counts what this run spent, but not the rest of its budget.
    const allowed = this.fit(run.uid, rest, { free: !!run.free, admin, beta: !!run.beta });
    return allowed < rest ? money((run.cost || 0) + allowed) : null;
  }

  // The helper: only the switches (its own caps keep it cheap).
  helpStopped(uid) {
    return this.stopped(uid, 'The helper');
  }

  // What /api/me says about runs for this person.
  // beta: on the free beta, when it ends and the person's share, in tokens.
  readyFor(uid, ready) {
    if (!ready?.ok) return ready;
    const no = this.stopped(uid);
    if (no) return { ok: false, why: no.why };
    const admin = this.isAdmin(uid);
    if (this.locked(uid, admin)) return { ok: false, why: this.lockedWhy() };
    if (this.left() < 1) return { ok: false, why: this.fullWhy() };
    if (this.free(uid) && !admin && this.personUsd - this.personUsed(uid) < 1) return { ok: false, why: this.personWhy() };
    if (!this.onBeta(uid, admin)) return ready;
    const rate = this.ctx.config.tokensPerUsd;
    const share = this.cfg.openPersonUsd - this.betaUsed(uid);
    if (share < 1) return { ok: false, why: this.betaPersonWhy() };
    if (this.cfg.openDailyUsd - this.betaToday() < 1) return { ok: false, why: this.betaFullWhy() };
    const end = this.cfg.openUntil;
    return { ...ready, beta: { until: Number.isFinite(end) ? new Date(end).toISOString() : null, tokens: toTokens(this.cfg.openPersonUsd, rate), left: toTokens(Math.floor(share * 100) / 100, rate) } };
  }

  // ---------- telling admins ----------

  watchLevel(d) {
    if (d.alerted.near || this.totals(d).used < this.dailyUsd * NEAR) return;
    d.alerted.near = new Date(this.now()).toISOString();
    this.write();
    this.tellAdmins(`Liftoff: ${this.name} has used ${usd(Math.round(this.totals(d).used))} of today's ${usd(this.dailyUsd)} AI limit.`);
  }

  full(d) {
    if (d.alerted.full) return;
    d.alerted.full = new Date(this.now()).toISOString();
    this.write();
    this.tellAdmins(`Liftoff: ${this.name} hit today's ${usd(this.dailyUsd)} AI limit, so new runs wait until midnight UTC. Raise it on Run records if that's wrong.`);
  }

  tellAdmins(text) {
    console.warn(`[liftoff-cloud] ${text}`);
    this.alertAdmins(`${text}\n${this.ctx.config.publicUrl}/#!records`);
  }

  // To each admin's own Slack or Discord channel, if they set one.
  alertAdmins(text) {
    const { store, alerts } = this.ctx;
    if (!alerts) return;
    for (const uid of store.listUsers()) {
      if (this.isAdmin(uid)) alerts.send(uid, text).catch(() => {});
    }
  }

  // ---------- new accounts ----------

  // A new account from this address: false once its network made today's worth.
  signup(ip) {
    const max = this.cfg.signupsPerNetwork;
    if (!max) return true;
    const day = this.dayOf(this.now());
    if (this.signups.day !== day) this.signups = { day, by: new Map(), refused: 0 };
    const key = networkOf(ip);
    const n = this.signups.by.get(key) || 0;
    if (n >= max) {
      this.signups.refused++;
      return false;
    }
    this.signups.by.set(key, n + 1);
    return true;
  }

  // Whether a new account from this address would still be let in, without
  // counting one (email sign-in asks before it sends a code).
  signupOpen(ip) {
    const max = this.cfg.signupsPerNetwork;
    if (!max) return true;
    if (this.signups.day !== this.dayOf(this.now())) return true;
    return (this.signups.by.get(networkOf(ip)) || 0) < max;
  }

  // ---------- what admins do ----------

  setPaused(on, by) {
    this.settings.paused = on ? { at: new Date(this.now()).toISOString(), by: by || null } : null;
    this.saveSettings();
  }

  // dailyUsd / personUsd: dollars, or null for the server's own setting.
  setLimits({ dailyUsd, personUsd } = {}) {
    const pick = (v, key) => {
      if (v === undefined) return this.settings[key];
      if (v === null || v === '') return null;
      const n = Number(v);
      const [lo, hi] = LIMITS[key];
      if (!Number.isFinite(n) || n < lo || n > hi) throw new HttpError(400, `Pick between ${usd(lo)} and ${usd(hi)}.`);
      return Math.round(n * 100) / 100;
    };
    const next = { dailyUsd: pick(dailyUsd, 'dailyUsd'), personUsd: pick(personUsd, 'personUsd') };
    Object.assign(this.settings, next);
    this.saveSettings();
    // A higher limit can be crossed again today.
    const d = this.today();
    if (d.alerted.near && this.totals(d).used < this.dailyUsd * NEAR) delete d.alerted.near;
    if (d.alerted.full && this.left() >= 1) delete d.alerted.full;
    this.write();
  }

  setBlocked(uid, on, by) {
    const user = this.ctx.store.getUser(uid);
    if (!user) throw new HttpError(404, 'No such person');
    if (on && this.isAdmin(uid)) throw new HttpError(400, "Admins can't be paused.");
    if (on) this.settings.blocked[uid] = { login: user.login, at: new Date(this.now()).toISOString(), by: by || null };
    else delete this.settings.blocked[uid];
    this.saveSettings();
  }

  // Stop every run that's going, on every account.
  async stopAll() {
    const { store, runs } = this.ctx;
    let n = 0;
    for (const r of store.allRuns((x) => OPEN.has((runs.live.get(x.id) || x).status))) {
      try {
        await runs.stop(r.uid, r.slug, r.id);
        n++;
      } catch (e) {
        console.error(`[liftoff-cloud] stopping ${r.id}:`, e?.message || e);
      }
    }
    return n;
  }

  // ---------- the admin's card on Run records ----------

  review(days = 7) {
    const d = this.today();
    const t = this.totals(d);
    const people = new Map();
    for (const e of Object.values(d.runs)) {
      const p = people.get(e.uid) || { usd: 0, runs: 0, going: 0, free: false };
      p.usd += shareOf(e);
      p.runs++;
      if (e.open) p.going++;
      if (e.free) p.free = true;
      people.set(e.uid, p);
    }
    const loginOf = (uid) => this.ctx.store.getUser(uid)?.login || 'deleted account';
    const top = [...people.entries()].sort(([, a], [, b]) => b.usd - a.usd).slice(0, 8)
      .map(([uid, p]) => ({ uid, login: loginOf(uid), usd: money(p.usd), runs: p.runs, going: p.going, free: p.free, admin: this.isAdmin(uid), blocked: !!this.settings.blocked[uid] }));
    const history = [];
    for (let i = 1; i < days; i++) {
      const day = this.dayOf(this.now() - i * DAY);
      const old = readJson(this.file(day), null);
      if (!old?.runs) continue;
      const entries = Object.values(old.runs);
      history.push({ day, usd: money(entries.reduce((n, e) => n + spentOf(e), 0)), runs: entries.length, refused: old.refused || 0 });
    }
    return {
      off: this.cfg.off,
      paused: this.settings.paused,
      dailyUsd: this.dailyUsd,
      personUsd: this.personUsd,
      defaults: { dailyUsd: this.cfg.dailyUsd, personUsd: this.cfg.personUsd },
      // Runs only for admins and free logins until payments are live (production only).
      locked: this.lockOn,
      liveMoney: this.liveMoney,
      beta: this.betaReview(d),
      today: {
        day: d.day,
        used: money(t.used),
        spent: t.spent,
        held: t.held,
        help: t.help,
        left: money(Math.max(0, this.dailyUsd - t.used)),
        runs: Object.keys(d.runs).length,
        going: Object.values(d.runs).filter((e) => e.open).length,
        people: people.size,
        refused: d.refused || 0,
        signupsRefused: this.signups.day === d.day ? this.signups.refused : 0,
        near: d.alerted.near || null,
        full: d.alerted.full || null,
      },
      people: top,
      blocked: Object.entries(this.settings.blocked).map(([uid, b]) => ({ uid, login: b.login, at: b.at })),
      history,
    };
  }

  // The free beta, for the admin's card: null unless LIFTOFF_OPEN_RUNS is set
  // on a production server whose payments aren't live.
  betaReview(d = this.today()) {
    if (!this.cfg.openRuns || !this.ctx.config.production || this.liveMoney) return null;
    const end = this.cfg.openUntil;
    const all = Object.values(this.betaLedger().runs);
    return {
      on: this.betaOn,
      until: Number.isFinite(end) ? new Date(end).toISOString() : null,
      // LIFTOFF_OPEN_RUNS_UNTIL is set but isn't a date: the beta stays closed.
      badDate: Number.isNaN(end),
      dailyUsd: this.cfg.openDailyUsd,
      personUsd: this.cfg.openPersonUsd,
      today: money(this.betaToday(d)),
      total: money(all.reduce((n, e) => n + (e.cost || 0) + heldOf(e), 0)),
      people: new Set(all.map((e) => e.uid)).size,
      runs: all.length,
    };
  }
}
