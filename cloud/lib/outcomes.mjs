// Launch outcomes and the published success rates per stack (roadmap Phase 3,
// "Learn"): for each app that had a cloud run, when its first run started, how
// many runs it had, and when Liftoff first certified it. From these, per stack:
// the share of launches certified within 30 days, the share certified after one
// run, and the median time from the first run to certified. Real runs only.
//
//   records/apps/<app key>.json   one per app, without the person in it
//
// Like run records (lib/records.mjs), these hold no names: the app is the same
// keyed hash, the stack is what the scan detected, and they stay when the app
// or the account is deleted. Runs by admins and free logins (Liftoff's own
// tests) are marked staff and left out of the published numbers. An app that
// was already certified when its first run started isn't a launch result.
//
// Certified means what the launch report says (lib/report.mjs assess): every
// required check proven by verify on Liftoff's server. Every proof goes
// through verifyApp (lib/tools.mjs), which tells this module, so an app
// certified after its pull request is merged and Verify runs counts too.
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './store.mjs';
import { assess } from './report.mjs';
import { stripeConnected, usesFor } from './accounts.mjs';
import { stackLabel, stackOf } from './records.mjs';
import { legalLinks } from './legal.mjs';

const DAY = 86_400_000;
export const WINDOW_DAYS = 30; // an app has this long after its first run to count as certified
const APP = /^a_[0-9a-f]{16}$/;
const pct = (n, of) => (of ? Math.round((100 * n) / of) : null);

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// "under an hour", "5 hours", "2.5 days".
export function duration(hours) {
  if (hours === null || hours === undefined) return '–';
  if (hours < 1) return 'under an hour';
  if (hours < 48) return `${Math.round(hours)} ${Math.round(hours) === 1 ? 'hour' : 'hours'}`;
  const d = Math.round((hours / 24) * 10) / 10;
  return `${d} days`;
}

const webStack = (s) => !(s?.platforms?.length) || s.platforms.includes('web');

// The numbers per stack, from the outcome records. `min`: apps a stack needs
// before its numbers are published. Staff apps are left out unless `staff`.
export function rates(outcomes, { now = Date.now(), min = 10, staff = false } = {}) {
  const counted = outcomes.filter((o) => (staff || !o.staff) && !o.before && o.firstRunAt && webStack(o.stack));
  const groups = new Map();
  for (const o of counted) {
    const k = stackLabel(o.stack);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(o);
  }
  const tally = (label, list) => {
    // Decided: certified, or had its 30 days. Apps still inside them wait.
    const decided = list.filter((o) => o.certifiedAt || now - Date.parse(o.firstRunAt) >= WINDOW_DAYS * DAY);
    const certified = decided.filter((o) => o.certifiedAt && Date.parse(o.certifiedAt) - Date.parse(o.firstRunAt) <= WINDOW_DAYS * DAY);
    const afterOneRun = certified.filter((o) => o.runsBefore === 1);
    const hours = certified.map((o) => Math.max(0, (Date.parse(o.certifiedAt) - Date.parse(o.firstRunAt)) / 3_600_000));
    return {
      label,
      launches: decided.length,
      waiting: list.length - decided.length,
      certified: certified.length,
      afterOneRun: afterOneRun.length,
      certifiedRate: pct(certified.length, decided.length),
      firstRunRate: pct(afterOneRun.length, decided.length),
      medianHours: median(hours),
      published: decided.length >= min,
    };
  };
  const stacks = [...groups].map(([label, list]) => tally(label, list)).sort((a, b) => b.launches - a.launches || a.label.localeCompare(b.label));
  return { stacks, all: tally('Every stack', counted), min, windowDays: WINDOW_DAYS, at: new Date(now).toISOString() };
}

export class Outcomes {
  constructor(ctx) {
    this.ctx = ctx;
    this.dir = path.join(ctx.config.dataDir, 'records', 'apps');
    this.cached = null;
  }

  get min() {
    return this.ctx.config.resultsMinApps ?? 10;
  }

  file(app) {
    if (!APP.test(String(app))) throw new Error('Bad app key');
    return path.join(this.dir, `${app}.json`);
  }

  save(o) {
    this.cached = null;
    writeJson(this.file(o.app), o);
  }

  // Liftoff's own people: admins and free logins.
  staff(uid) {
    const login = String(this.ctx.store.getUser(uid)?.login || '').toLowerCase();
    const { adminLogins = [], billing = {} } = this.ctx.config;
    return !!login && (adminLogins.includes(login) || (billing.freeLogins || []).includes(login));
  }

  certifiedNow(uid, state) {
    try {
      return assess(state, { stripeConnected: stripeConnected(this.ctx.store, uid), uses: usesFor(this.ctx.store, uid, state) }).certified;
    } catch {
      return false;
    }
  }

  // A cloud run started on this app.
  started(run, state) {
    try {
      const app = this.ctx.records.appKey(run.uid, run.slug);
      const o = readJson(this.file(app)) || {
        v: 1,
        app,
        firstRunAt: run.createdAt,
        runs: 0,
        certifiedAt: null,
        runsBefore: null,
        // Already certified before Liftoff ran anything: not a launch result.
        ...(this.certifiedNow(run.uid, state) ? { before: true } : {}),
      };
      o.runs += 1;
      o.stack = stackOf(state);
      if (this.staff(run.uid)) o.staff = true;
      o.updatedAt = new Date().toISOString();
      this.save(o);
    } catch (e) {
      console.error(`[liftoff-cloud] launch outcome for run ${run.id}:`, e?.message || e);
    }
  }

  // Verify ran (lib/tools.mjs verifyApp): the first time an app that had a run
  // is certified, note when, and after how many runs.
  checked(uid, slug, state) {
    try {
      const app = this.ctx.records.appKey(uid, slug);
      const o = readJson(this.file(app));
      if (!o || o.certifiedAt || o.before || !this.certifiedNow(uid, state)) return;
      o.certifiedAt = new Date().toISOString();
      o.runsBefore = o.runs;
      o.stack = stackOf(state);
      o.updatedAt = o.certifiedAt;
      this.save(o);
    } catch (e) {
      console.error(`[liftoff-cloud] launch outcome for ${slug}:`, e?.message || e);
    }
  }

  all() {
    if (this.cached) return this.cached;
    let files = [];
    try {
      files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json') && APP.test(f.slice(0, -5)));
    } catch {
      return [];
    }
    this.cached = files.map((f) => readJson(path.join(this.dir, f))).filter((o) => o?.v);
    return this.cached;
  }

  // What the public page shows: only stacks with enough launches.
  published(now = Date.now()) {
    const r = rates(this.all(), { now, min: this.min });
    return { ...r, stacks: r.stacks.filter((s) => s.published), all: r.all.launches >= this.min ? r.all : null };
  }

  // What the run records page shows admins: every stack, and how many apps are staff.
  review(now = Date.now()) {
    const all = this.all();
    return { ...rates(all, { now, min: this.min }), staffApps: all.filter((o) => o.staff).length, before: all.filter((o) => o.before).length };
  }

  // This app's stack, when it's published: for the Launch Pass card.
  forApp(state, now = Date.now()) {
    if (!state || !webStack(stackOf(state))) return null;
    const label = stackLabel(stackOf(state));
    const s = this.published(now).stacks.find((x) => x.label === label);
    return s ? { label: s.label, launches: s.launches, certified: s.certified, afterOneRun: s.afterOneRun, certifiedRate: s.certifiedRate, firstRunRate: s.firstRunRate, median: duration(s.medianHours) } : null;
  }
}

// ---------- the public page ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const longDate = (iso) => new Date(iso).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// /results: the success rates per stack, public, no scripts.
export function renderResults(r, { home = '/' } = {}) {
  const row = (s) => `<tr><th scope="row">${esc(s.label)}</th><td>${esc(s.launches)}</td><td><b>${esc(s.certifiedRate)}%</b> <span>${esc(s.certified)} of ${esc(s.launches)}</span></td><td><b>${esc(s.firstRunRate)}%</b> <span>${esc(s.afterOneRun)} of ${esc(s.launches)}</span></td><td>${esc(duration(s.medianHours))}</td></tr>`;
  const table = r.stacks.length
    ? `<div class="results-scroll" role="region" aria-label="Results by stack" tabindex="0"><table class="results"><thead><tr><th scope="col">Stack</th><th scope="col">Launches</th><th scope="col">Certified within ${esc(r.windowDays)} days</th><th scope="col">After one run</th><th scope="col">Median time to certified</th></tr></thead><tbody>${r.stacks.map(row).join('')}${r.all && (r.stacks.length > 1 || r.all.launches > r.stacks[0].launches) ? row({ ...r.all, label: 'All web apps' }).replace('<tr>', '<tr class="total">') : ''}</tbody></table></div>`
    : `<p class="results-empty">Not enough launches yet. A stack’s numbers appear here once at least ${esc(r.min)} apps built with it have launched with Liftoff and had ${esc(r.windowDays)} days to get certified.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Launch results · Liftoff Cloud</title><meta name="description" content="How many apps Liftoff certified, per stack, from real launches."><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/report.css"></head><body><main class="legal">
<header class="top"><a class="brand" href="${esc(home)}">Liftoff</a><span>Launch results</span></header>
<h1>Launch results</h1><p class="meta">From real launches on Liftoff Cloud, updated ${esc(longDate(r.at))}.</p>
<p>How often apps launched with Liftoff end up <b>Launch certified</b>: every required check (the live site on HTTPS, its legal pages, no secret keys in the code, and the webhook and a full test purchase when it sells) proven by Liftoff’s own server, not ticked by hand.</p>
${table}
<h2>How we count</h2>
<ul>
<li><b>A launch</b> is an app’s first cloud run with Liftoff. It counts once the app is certified or has had ${esc(r.windowDays)} days to get there, so apps that just started don’t pull the numbers down or up.</li>
<li><b>Certified within ${esc(r.windowDays)} days</b>: certified no more than ${esc(r.windowDays)} days after its first run, including after the owner merged Liftoff’s pull request and deployed.</li>
<li><b>After one run</b>: certified before a second run was needed.</li>
<li><b>Median time to certified</b>: from the start of the first run to the moment Liftoff first certified it, for the apps certified within ${esc(r.windowDays)} days.</li>
<li>Liftoff’s own test runs, and apps that were already certified before their first run, are left out. A stack appears once ${esc(r.min)} launches count; <b>All web apps</b> also counts stacks too small to list yet. Liftoff certifies web apps for now.</li>
</ul>
<footer>${legalLinks()}</footer>
</main></body></html>`;
}
