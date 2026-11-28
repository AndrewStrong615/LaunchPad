// Which engine does a run's work (ENGINES in lib/agent.mjs). People pick a
// mode: Boost always runs on Boost's model. Cruise runs on Cruise's model,
// unless LIFTOFF_LITE is on and the run is light work, which goes to Lite.
//
// Lite's model is cheap only in short sessions: past 100,000 tokens of
// prompt, every token of a request costs five times as much. So it gets runs
// that stay small, never a whole launch:
// - a weekly check-up that found nothing broken (it reads what changed and
//   runs the checks), and
// - a run of light steps only (LIGHT_STEPS, or LIFTOFF_LITE_STEPS).
// Everything else stays in Cruise: Done for you (it carries a guarantee),
// Fix it, a run of every step that is left, and heavy steps like payments,
// sign-in or hosting.
//
// What Lite didn't finish goes to Cruise next time: a step an earlier Lite
// run worked on that still isn't done, or a check-up after one that failed
// on Lite. Re-running only what the cheap engine missed, on a stronger one,
// costs less than running everything on the stronger one.
import { STEPS } from '../../lib/catalog.mjs';

// Steps that are mostly following the skill's recipe: add a snippet, a
// scaffolded check, a page.
export const LIGHT_STEPS = ['analytics', 'crashes', 'monitoring', 'landing', 'growth'];

const FINISHED = new Set(['done', 'skipped']);
const BAD_END = new Set(['failed', 'budget']);

// The steps a LIFTOFF_LITE_STEPS value names, or the default.
export function liteSteps(value) {
  if (value == null || String(value).trim() === '') return [...LIGHT_STEPS];
  const ids = String(value).split(',').map((s) => s.trim()).filter(Boolean);
  return ids.filter((id) => STEPS.some((s) => s.id === id));
}

// run: what the run is for ({ tier, steps, fix, checkup, done }).
// lite: config.engines.lite ({ on, steps }).
// stepStatus: each step's status now. earlier: this app's earlier runs,
// oldest first, as { engine, steps, status, checkup }.
// Returns { engine, why }: why is a word for the run records.
export function pickEngine(run, { lite = {}, stepStatus = {}, earlier = [] } = {}) {
  if (run.tier === 'boost') return { engine: 'boost', why: 'boost' };
  if (!lite.on) return { engine: 'cruise', why: 'cruise' };
  if (run.done) return { engine: 'cruise', why: 'done-for-you' };
  if (run.checkup) {
    if (run.fix?.length) return { engine: 'cruise', why: 'checkup-broken' };
    const last = earlier.filter((r) => r.checkup).at(-1);
    if (last?.engine === 'lite' && BAD_END.has(last.status)) return { engine: 'cruise', why: 'retry' };
    return { engine: 'lite', why: 'checkup' };
  }
  if (run.fix?.length) return { engine: 'cruise', why: 'fix' };
  const steps = run.steps || [];
  if (!steps.length) return { engine: 'cruise', why: 'every-step' };
  const light = new Set(lite.steps || LIGHT_STEPS);
  if (steps.some((id) => !light.has(id))) return { engine: 'cruise', why: 'heavy-steps' };
  const missed = steps.filter((id) => !FINISHED.has(stepStatus[id]) && earlier.some((r) => r.engine === 'lite' && (r.steps || []).includes(id)));
  if (missed.length) return { engine: 'cruise', why: 'retry' };
  return { engine: 'lite', why: 'light-steps' };
}

// ---------- the meter ----------

// Prompt cache entries last 5 minutes on Managed Agents: an answer that
// comes later makes the next turn write the whole conversation to the cache
// again, at 1.25x the input price instead of a cache read.
export const CACHE_TTL_MS = 5 * 60_000;

// A session's cumulative usage (session.usage, or the session's usage field)
// in the run's own words. Null when there's nothing to read.
export function usageOf(u) {
  if (!u || typeof u !== 'object') return null;
  const n = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
  const has = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation', 'cache_creation_input_tokens'].some((k) => u[k] != null);
  if (!has) return null;
  const write = u.cache_creation && typeof u.cache_creation === 'object'
    ? n(u.cache_creation.ephemeral_5m_input_tokens) + n(u.cache_creation.ephemeral_1h_input_tokens)
    : n(u.cache_creation_input_tokens);
  return {
    input: n(u.input_tokens),
    cacheRead: n(u.cache_read_input_tokens),
    cacheWrite: write,
    output: n(u.output_tokens),
    activeSeconds: u.active_seconds == null ? null : n(u.active_seconds),
  };
}

const money = (n) => Math.round(n * 100) / 100;

// What one step cost: the run's cost from when Pilot marks it running to when
// it marks it done, skipped or blocked. A step marked finished without being
// marked running first gets the cost since the last step change.
export function meterStep(run, step, status, cost) {
  if (!step || cost == null || !Number.isFinite(cost)) return;
  const m = (run.meter ||= { at: 0, steps: {} });
  m.steps ||= {};
  if (status === 'running') {
    (m.steps[step] ||= { usd: 0 }).from = cost;
  } else if (['done', 'skipped', 'blocked'].includes(status)) {
    const s = (m.steps[step] ||= { usd: 0 });
    const from = s.from ?? m.at ?? 0;
    s.usd = money(s.usd + Math.max(0, cost - from));
    s.to = status;
    delete s.from;
  }
  m.at = cost;
}

// An answer from the user, or a message after the run rested: how long the
// session sat idle, and whether that outlasted the cache.
export function meterWait(run, since, now = Date.now()) {
  const ms = now - Date.parse(since || '');
  if (!Number.isFinite(ms) || ms < 0) return;
  const w = (run.waits ||= { n: 0, long: 0 });
  w.n++;
  if (ms > CACHE_TTL_MS) w.long++;
}
