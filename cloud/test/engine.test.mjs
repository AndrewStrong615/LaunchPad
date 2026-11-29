// What does a run's work (lib/engine.mjs): Cruise hands light work to Lite
// when LIFTOFF_LITE is on, Boost stays on its model, admins can pick an engine
// to compare them, and the run records show what each run and step cost.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { loadConfig } from '../lib/config.mjs';
import { LIGHT_STEPS, liteSteps, meterStep, meterWait, pickEngine, usageOf } from '../lib/engine.mjs';
import { costSummary } from '../lib/records.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, tmpDir, until } from './helpers.mjs';

const LITE = { on: true, steps: LIGHT_STEPS };

test('Cruise hands only light, short work to Lite, and what Lite missed goes back to Cruise', () => {
  const pick = (run, opts = {}) => pickEngine({ tier: 'cruise', steps: [], ...run }, { lite: LITE, ...opts }).engine;
  // Off unless the server turns it on.
  assert.deepEqual(pickEngine({ tier: 'cruise', steps: ['analytics'] }, { lite: { on: false } }), { engine: 'cruise', why: 'cruise' });
  // Boost is Boost.
  assert.equal(pick({ tier: 'boost', steps: ['analytics'] }), 'boost');
  // Light steps only.
  assert.deepEqual(pickEngine({ tier: 'cruise', steps: ['analytics', 'landing'] }, { lite: LITE }), { engine: 'lite', why: 'light-steps' });
  assert.equal(pick({ steps: ['analytics', 'payments'] }), 'cruise', 'one heavy step keeps the run in Cruise');
  assert.equal(pick({ steps: [] }), 'cruise', 'every step left is a whole launch');
  assert.equal(pick({ steps: ['analytics'], done: true }), 'cruise', 'Done for you carries a guarantee');
  assert.equal(pick({ fix: [{ id: 'x' }] }), 'cruise', 'Fix it');
  // Check-ups: quiet ones are light, broken ones aren't.
  assert.equal(pick({ checkup: { changed: true } }), 'lite');
  assert.equal(pick({ checkup: { changed: true }, fix: [{ id: 'land-legal' }] }), 'cruise');
  // Escalation.
  const earlier = [{ engine: 'lite', steps: ['analytics'], status: 'finished' }];
  assert.deepEqual(pickEngine({ tier: 'cruise', steps: ['analytics'] }, { lite: LITE, earlier, stepStatus: { analytics: 'running' } }), { engine: 'cruise', why: 'retry' });
  assert.equal(pick({ steps: ['analytics'] }, { earlier, stepStatus: { analytics: 'done' } }), 'lite', 'a step Lite got done is no reason to leave Lite');
  assert.equal(pick({ steps: ['landing'] }, { earlier, stepStatus: { analytics: 'running' } }), 'lite', 'only the step Lite missed moves up');
  assert.equal(pick({ checkup: { changed: true } }, { earlier: [{ engine: 'lite', checkup: true, status: 'failed' }] }), 'cruise');
  assert.equal(pick({ checkup: { changed: true } }, { earlier: [{ engine: 'lite', checkup: true, status: 'failed' }, { engine: 'cruise', checkup: true, status: 'finished' }] }), 'lite');
  // The step list comes from the environment.
  assert.deepEqual(liteSteps('analytics, landing,nope'), ['analytics', 'landing']);
  assert.deepEqual(liteSteps(''), LIGHT_STEPS);
});

test('the engine settings come from the environment', () => {
  const dir = tmpDir();
  let c = loadConfig({ LIFTOFF_DATA_DIR: dir });
  assert.deepEqual(c.engines, { lite: { on: false, effort: 'high', steps: LIGHT_STEPS }, cruise: { effort: 'high' }, boost: { effort: 'high' } });
  c = loadConfig({ LIFTOFF_DATA_DIR: dir, LIFTOFF_LITE: '1', LIFTOFF_LITE_EFFORT: 'medium', LIFTOFF_LITE_STEPS: 'growth', LIFTOFF_CRUISE_EFFORT: 'XHIGH', LIFTOFF_BOOST_EFFORT: 'loud' });
  assert.deepEqual(c.engines, { lite: { on: true, effort: 'medium', steps: ['growth'] }, cruise: { effort: 'xhigh' }, boost: { effort: 'high' } });
});

test('the meter reads tokens, splits cost by step and counts answers that outlived the cache', () => {
  assert.equal(usageOf(null), null);
  assert.equal(usageOf({ list_cost: { amount: '5', currency: 'USD' } }), null, 'no tokens, nothing to read');
  assert.deepEqual(usageOf({ input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 90, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 2 }, active_seconds: 30 }), { input: 5, cacheRead: 90, cacheWrite: 12, output: 7, activeSeconds: 30 });
  assert.deepEqual(usageOf({ input_tokens: 1, cache_creation_input_tokens: 4 }), { input: 1, cacheRead: 0, cacheWrite: 4, output: 0, activeSeconds: null });

  const run = {};
  meterStep(run, 'hosting', 'running', 0.5);
  meterStep(run, 'hosting', 'done', 2.25);
  meterStep(run, 'landing', 'done', 3); // never marked running: the cost since the last change
  meterStep(run, 'analytics', 'running', 3.1);
  meterStep(run, 'analytics', 'blocked', 3.3);
  assert.deepEqual(run.meter.steps, { hosting: { usd: 1.75, to: 'done' }, landing: { usd: 0.75, to: 'done' }, analytics: { usd: 0.2, to: 'blocked' } });

  const now = Date.parse('2026-11-28T12:00:00Z');
  meterWait(run, '2026-11-28T11:59:00Z', now);
  meterWait(run, '2026-11-28T11:20:00Z', now);
  meterWait(run, 'not a date', now);
  assert.deepEqual(run.waits, { n: 2, long: 1 });
});

async function setup(scenario, env = {}) {
  const client = fakeAnthropic(scenario);
  const t = await startTest({ anthropic: client, env });
  const me = await signIn(t.base);
  const r = await me.call('POST', '/api/import/zip?name=invoicely.zip', zipDirectory(path.join(FIXTURES, 'next-saas')), { 'content-type': 'application/zip' });
  assert.equal(r.status, 200, r.text);
  const slug = r.body.slug;
  const uid = fs.readdirSync(path.join(t.dataDir, 'users'))[0];
  const created = () => client.calls.filter((c) => c[0] === 'sessions.create').map((c) => c[1]);
  const finish = async (id) => until(async () => { const x = (await me.get(`/api/apps/${slug}/runs/${id}`)).body; return ['finished', 'failed'].includes(x.status) && x; });
  return { t, me, slug, uid, client, created, finish };
}

test('with Lite on, a run of light steps runs on Lite and people still see Cruise', async (t) => {
  const s = await setup(async (session, tools) => tools.end('12'), { LIFTOFF_LITE: '1', LIFTOFF_LITE_EFFORT: 'medium' });
  t.after(() => s.t.stop());

  let r = await s.me.post(`/api/apps/${s.slug}/runs`, { steps: ['analytics'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.tier, 'cruise');
  for (const k of ['engine', 'model', 'effort', 'engineWhy']) assert.equal(r.body[k], undefined, `${k} stays on the server`);
  await s.finish(r.body.id);
  assert.deepEqual(s.created()[0].agent.model, { id: 'claude-haiku-5-5', effort: 'medium' });

  // A heavy step keeps the run on Cruise's model; Boost on Boost's.
  r = await s.me.post(`/api/apps/${s.slug}/runs`, { steps: ['hosting'] });
  await s.finish(r.body.id);
  assert.deepEqual(s.created()[1].agent.model, { id: 'claude-sonnet-5-5', effort: 'high' });
  r = await s.me.post(`/api/apps/${s.slug}/runs`, { steps: ['analytics'], tier: 'boost' });
  assert.equal(r.body.tier, 'boost');
  await s.finish(r.body.id);
  assert.equal(s.created()[2].agent.model.id, 'claude-opus-5-5');

  // Analytics never got done on Lite, so it goes to Cruise next time.
  r = await s.me.post(`/api/apps/${s.slug}/runs`, { steps: ['analytics'] });
  await s.finish(r.body.id);
  assert.equal(s.created()[3].agent.model.id, 'claude-sonnet-5-5');

  // A quiet weekly check-up is light work too.
  const run = await s.t.ctx.runs.start(s.uid, s.slug, { steps: [], tier: 'cruise', budgetUsd: 3, fix: [], checkup: { from: 'a', to: 'b', changed: true } });
  await s.finish(run.id);
  assert.equal(s.created()[4].agent.model.id, 'claude-haiku-5-5');
  assert.equal(s.t.ctx.store.loadRun(s.uid, s.slug, run.id).engineWhy, 'checkup');
});

test('with Lite off, nothing changes: Cruise runs on its own model', async (t) => {
  const s = await setup(async (session, tools) => tools.end('12'));
  t.after(() => s.t.stop());
  const r = await s.me.post(`/api/apps/${s.slug}/runs`, { steps: ['analytics'] });
  await s.finish(r.body.id);
  assert.deepEqual(s.created()[0].agent.model, { id: 'claude-sonnet-5-5', effort: 'high' });
  assert.equal((await s.me.get('/api/me')).body.engines, null, 'only admins see the engines');
  // And only admins can pick one.
  const no = await s.me.post(`/api/apps/${s.slug}/runs`, { steps: ['analytics'], engine: 'lite' });
  assert.equal(no.status, 403);
});

test('an admin can start a run on a chosen engine, and the run records show what each engine and step cost', async (t) => {
  const s = await setup(async (session, tools) => {
    tools.spend('40');
    session.steps = [await tools.custom('liftoff_step', { step: 'crashes', status: 'running' })];
    tools.spend('190');
    session.steps.push(await tools.custom('liftoff_step', { step: 'crashes', status: 'done', provider: 'sentry' }));
    tools.end('210', { input_tokens: 1200, output_tokens: 3400, cache_read_input_tokens: 81000, cache_creation: { ephemeral_5m_input_tokens: 9000, ephemeral_1h_input_tokens: 0 }, active_seconds: 300 });
  }, { LIFTOFF_ADMIN_LOGINS: 'you' });
  t.after(() => s.t.stop());

  const me = (await s.me.get('/api/me')).body;
  assert.equal(me.engines.lite, false);
  assert.deepEqual(me.engines.choices.map((e) => `${e.id}:${e.label}:${e.effort}`), ['lite:Lite:high', 'cruise:Cruise:high', 'boost:Boost:high']);
  assert.doesNotMatch(JSON.stringify(me), /claude|anthropic|haiku|sonnet|opus/i, 'even admins see engines, not models');
  assert.equal((await s.me.post(`/api/apps/${s.slug}/runs`, { steps: ['analytics'], engine: 'turbo' })).status, 400);

  const r = await s.me.post(`/api/apps/${s.slug}/runs`, { steps: ['crashes'], engine: 'lite' });
  assert.equal(r.status, 200, r.text);
  const run = await s.finish(r.body.id);
  for (const x of s.client.sessions.values().next().value.steps) assert.equal(x.isError, false, x.text);
  assert.equal(run.tokens, 210);
  assert.equal(s.created()[0].agent.model.id, 'claude-haiku-5-5', 'the admin pick wins, though Lite is off');

  const rec = JSON.parse(fs.readFileSync(path.join(s.t.dataDir, 'records', 'runs', `${r.body.id}.json`), 'utf8'));
  assert.equal(rec.engine, 'lite');
  assert.equal(rec.tier, 'cruise');
  assert.equal(rec.why, 'admin');
  assert.deepEqual(rec.usage, { input: 1200, cacheRead: 81000, cacheWrite: 9000, output: 3400, activeSeconds: 300 });
  assert.deepEqual(rec.stepCost, [{ id: 'crashes', usd: 1.5, to: 'done' }]);

  const sum = (await s.me.get('/api/records')).body;
  assert.equal(sum.costs.kinds[0].id, 'launch');
  assert.equal(sum.costs.kinds[0].avgCost, 2.1);
  const e = sum.costs.engines[0];
  assert.equal(e.label, 'Cruise · Lite');
  assert.equal(e.cacheShare, 89, '81,000 of 91,200 input tokens came from the cache');
  assert.equal(e.outputPerRun, 3400);
  assert.deepEqual(sum.costs.steps, [{ id: 'crashes', label: 'Crash tracking', cells: { lite: { n: 1, median: 1.5 } } }]);
  assert.equal(sum.byModel[0].label, 'Cruise · Lite');
  assert.doesNotMatch(JSON.stringify({ byModel: sum.byModel, costs: sum.costs, recent: sum.recent }), /claude|anthropic|haiku|sonnet|opus/i);
});

test('answers that come after the cache ran out are counted', async (t) => {
  const s = await setup(async (session, tools) => {
    await tools.custom('ask_user', { question: 'Which host?', options: ['Vercel', 'Netlify'] });
    tools.end('20');
  }, { LIFTOFF_ADMIN_LOGINS: 'you' });
  t.after(() => s.t.stop());
  const r = await s.me.post(`/api/apps/${s.slug}/runs`, { steps: ['hosting'] });
  const url = `/api/apps/${s.slug}/runs/${r.body.id}`;
  const q = await until(async () => (await s.me.get(url)).body.pending?.[0]);
  // The question waited ten minutes.
  const live = s.t.ctx.runs.live.get(r.body.id);
  live.pending[0].at = new Date(Date.now() - 10 * 60_000).toISOString();
  assert.equal((await s.me.post(`${url}/answer`, { eventId: q.id, text: 'Vercel' })).status, 200);
  await s.finish(r.body.id);
  const rec = JSON.parse(fs.readFileSync(path.join(s.t.dataDir, 'records', 'runs', `${r.body.id}.json`), 'utf8'));
  assert.deepEqual(rec.waits, { n: 1, long: 1 });
  assert.equal(costSummary([rec]).engines[0].longWaits, 1);
});
