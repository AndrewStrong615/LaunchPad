// The free beta (lib/guard.mjs): LIFTOFF_OPEN_RUNS opens Pilot to everyone
// before payments are live, until LIFTOFF_OPEN_RUNS_UNTIL, with tight caps of
// its own: each person's share in total, and all beta runs together a day.
// After its last day, runs lock again by themselves with a short message.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { Guard, guardConfig, openUntil } from '../lib/guard.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, until } from './helpers.mjs';

const busy = async (session, tools) => {
  await tools.waitFor((e) => e.type === 'user.interrupt', 20000).catch(() => {});
};

// The signed-in person ("you") is not an admin here: they're on the beta.
// "boss" is the admin, "tess" a free login. Each app can have its own session.
async function setup(env = {}, scenarios = {}) {
  const apps = [];
  const client = fakeAnthropic(async (session, tools) => {
    const i = apps.indexOf(session.params.metadata.liftoff_app);
    return (scenarios[i] || busy)(session, tools);
  });
  client.messages = { create: async () => ({ content: [{ type: 'text', text: 'Hello' }], usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: 'end_turn' }) };
  const t = await startTest({ anthropic: client, env: { LIFTOFF_ADMIN_LOGINS: 'boss', LIFTOFF_FREE_LOGINS: 'tess', ...env } });
  const me = await signIn(t.base);
  const uid = fs.readdirSync(path.join(t.dataDir, 'users'))[0];
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  for (const name of ['alpha', 'bravo', 'charlie']) {
    const r = await me.call('POST', `/api/import/zip?name=${name}.zip`, zip, { 'content-type': 'application/zip' });
    assert.equal(r.status, 200, r.text);
    apps.push(r.body.slug);
  }
  // Production, payments off (no Stripe key): only the beta lets people in.
  t.ctx.config.production = true;
  const run = (slug, id) => me.get(`/api/apps/${slug}/runs/${id}`).then((r) => r.body);
  return { t, me, uid, apps, run, ctx: t.ctx, at: (iso) => { t.ctx.guard.now = () => Date.parse(iso); } };
}

function person(t, login) {
  const user = t.ctx.store.createUser({ login, name: login, avatar: null, githubId: 7000 + login.length });
  const sid = t.ctx.store.createSession(user.id);
  const get = async (p) => {
    const r = await fetch(`${t.base}${p}`, { headers: { cookie: `lc_sid=${sid}`, origin: t.base } });
    return { status: r.status, body: await r.json() };
  };
  return { uid: user.id, get };
}

test('the beta end date: a day is its last day (UTC), a time needs its zone, and anything else closes it', () => {
  assert.equal(openUntil(''), null);
  assert.equal(openUntil(undefined), null);
  assert.equal(new Date(openUntil('2026-12-15')).toISOString(), '2026-12-16T00:00:00.000Z');
  assert.equal(new Date(openUntil(' 2026-12-15 ')).toISOString(), '2026-12-16T00:00:00.000Z');
  assert.equal(new Date(openUntil('2026-12-15T17:00:00-08:00')).toISOString(), '2026-12-16T01:00:00.000Z');
  assert.equal(new Date(openUntil('2026-12-15T09:30Z')).toISOString(), '2026-12-15T09:30:00.000Z');
  for (const bad of ['Dec 15', '2026-02-30', '2026-13-01', '2026-12-15T17:00', '15/12/2026', 'soon']) assert.ok(Number.isNaN(openUntil(bad)), bad);

  const cfg = guardConfig({});
  assert.equal(cfg.openUntil, null);
  assert.equal(cfg.openDailyUsd, 10);
  assert.equal(cfg.openPersonUsd, 2);
  const set = guardConfig({ LIFTOFF_OPEN_RUNS: '1', LIFTOFF_OPEN_RUNS_UNTIL: '2026-12-15', LIFTOFF_OPEN_RUNS_DAILY_USD: '25', LIFTOFF_OPEN_RUNS_PERSON_USD: '1.5' });
  assert.deepEqual([set.openRuns, set.openUntil, set.openDailyUsd, set.openPersonUsd], [true, Date.parse('2026-12-16T00:00:00Z'), 25, 1.5]);
  // Below $1 every run would be turned away, so nonsense keeps the defaults.
  const odd = guardConfig({ LIFTOFF_OPEN_RUNS_DAILY_USD: '0.5', LIFTOFF_OPEN_RUNS_PERSON_USD: 'lots' });
  assert.deepEqual([odd.openDailyUsd, odd.openPersonUsd], [10, 2]);
});

test('the free beta: everyone can run, each person gets $2 in total across days, and Start a run says what is left', async (t) => {
  // alpha spends $0.60 and finishes; bravo and charlie keep working.
  const s = await setup({ LIFTOFF_OPEN_RUNS: '1', LIFTOFF_OPEN_RUNS_UNTIL: '2026-12-15' }, { 0: async (session, tools) => tools.end('60') });
  t.after(() => s.t.stop());
  const [a, b, c] = s.apps;
  s.at('2026-12-10T12:00:00Z');

  let me = (await s.me.get('/api/me')).body;
  assert.equal(me.ai.ok, true);
  assert.deepEqual(me.ai.beta, { until: '2026-12-16T00:00:00.000Z', tokens: 200, left: 200 });

  let r = await s.me.post(`/api/apps/${a}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.budgetTokens, 200, 'trimmed to the beta share');
  const first = r.body.id;
  await until(async () => (await s.run(a, first)).status === 'finished');
  const saved = s.ctx.store.loadRun(s.uid, a, first);
  assert.equal(saved.beta, true);
  assert.equal(saved.free, true);
  assert.equal((await s.me.get('/api/me')).body.ai.beta.left, 140);

  r = await s.me.post(`/api/apps/${b}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.budgetTokens, 140, 'what is left of the share');

  r = await s.me.post(`/api/apps/${c}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 429);
  assert.equal(r.body.error, "You've used your free beta share of Pilot (200 tokens). The free scan and checks still work.");
  me = (await s.me.get('/api/me')).body;
  assert.equal(me.ai.ok, false);
  assert.match(me.ai.why, /free beta share/);

  // A new day doesn't bring a new share, and neither does a restart.
  s.at('2026-12-11T12:00:00Z');
  assert.throws(() => s.ctx.guard.admit(s.uid, {}), /free beta share/);
  assert.equal(Math.round(new Guard(s.ctx).betaUsed(s.uid) * 100), 200);

  // Admins and free logins aren't on the beta: their own limits only.
  const boss = person(s.t, 'boss');
  const tess = person(s.t, 'tess');
  assert.deepEqual(s.ctx.guard.admit(boss.uid, {}), { budgetUsd: 15, free: true });
  assert.deepEqual(s.ctx.guard.admit(tess.uid, {}), { budgetUsd: 15, free: true });
  assert.equal((await tess.get('/api/me')).body.ai.beta, undefined);

  // The admin's card shows the beta.
  const g = (await boss.get('/api/records')).body.guard;
  assert.equal(g.locked, false);
  assert.deepEqual(g.beta, { on: true, until: '2026-12-16T00:00:00.000Z', badDate: false, dailyUsd: 10, personUsd: 2, today: 1.4, total: 2, people: 1, runs: 2 });
});

test("the free beta's daily cap: all beta runs together, then none until midnight UTC", async (t) => {
  const s = await setup({ LIFTOFF_OPEN_RUNS: '1', LIFTOFF_OPEN_RUNS_DAILY_USD: '3' });
  t.after(() => s.t.stop());
  s.at('2026-12-10T12:00:00Z');
  const [one, two, three] = ['ann', 'bob', 'cy'].map((l) => person(s.t, l));
  const go = (p, n) => {
    const admitted = s.ctx.guard.admit(p.uid, {});
    s.ctx.guard.track({ id: `r_beta000${n}`, uid: p.uid, status: 'running', createdAt: new Date(s.ctx.guard.now()).toISOString(), budgetUsd: admitted.budgetUsd, cost: 0, ...admitted });
    return admitted;
  };
  assert.deepEqual(go(one, 1), { budgetUsd: 2, free: true, beta: true });
  assert.equal(go(two, 2).budgetUsd, 1, 'what the beta has left today');
  assert.throws(() => s.ctx.guard.admit(three.uid, {}), (e) => e.status === 429 && e.message === "Today's free Pilot beta runs are used up. More at midnight UTC.");
  assert.match((await three.get('/api/me')).body.ai.why, /beta runs are used up/);
  // The admin's own runs don't come out of the beta's day.
  assert.equal(s.ctx.guard.admit(person(s.t, 'boss').uid, {}).budgetUsd, 15);

  // The runs finish; the next day has room again.
  for (const [n, p] of [[1, one], [2, two]]) s.ctx.guard.track({ id: `r_beta000${n}`, uid: p.uid, status: 'finished', createdAt: '2026-12-10T12:00:00Z', budgetUsd: n === 1 ? 2 : 1, cost: 0.5, free: true, beta: true });
  s.at('2026-12-11T00:00:01Z');
  assert.equal(s.ctx.guard.admit(three.uid, {}).budgetUsd, 2);
});

test('the free beta ends by itself: runs lock again with a short message, and beta runs stop there', async (t) => {
  // alpha pauses at its budget, bravo finishes.
  const s = await setup({ LIFTOFF_OPEN_RUNS: '1', LIFTOFF_OPEN_RUNS_UNTIL: '2026-12-15', LIFTOFF_OPEN_RUNS_PERSON_USD: '10' }, {
    0: async (session, tools) => {
      await tools.budget('300');
      return tools.end('300');
    },
    1: async (session, tools) => tools.end('50'),
  });
  t.after(() => s.t.stop());
  const [a, b, c] = s.apps;
  s.at('2026-12-15T23:00:00Z');
  let r = await s.me.post(`/api/apps/${b}/runs`, { steps: ['hosting'] });
  const done = r.body.id;
  await until(async () => (await s.run(b, done)).status === 'finished');
  r = await s.me.post(`/api/apps/${a}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 200, r.text);
  const paused = r.body.id;
  await until(async () => (await s.run(a, paused)).status === 'budget');

  // Midnight UTC after the last day.
  s.at('2026-12-16T00:00:01Z');
  const ended = 'The free Pilot beta ended on Dec 15. The free scan and checks still work.';
  const me = (await s.me.get('/api/me')).body;
  assert.deepEqual(me.ai, { ok: false, why: ended });
  r = await s.me.post(`/api/apps/${c}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 402);
  assert.equal(r.body.error, ended);
  r = await s.me.post(`/api/apps/${a}/runs/${paused}/budget`, { addTokens: 100 });
  assert.equal(r.status, 402);
  assert.equal(r.body.error, ended);
  r = await s.me.post(`/api/apps/${b}/runs/${done}/message`, { text: 'One more thing' });
  assert.equal(r.status, 402);
  assert.equal(r.body.error, ended);

  // Admins still run, and their card says it ended.
  const boss = person(s.t, 'boss');
  assert.equal(s.ctx.guard.admit(boss.uid, {}).budgetUsd, 15);
  let g = (await boss.get('/api/records')).body.guard;
  assert.equal(g.locked, true);
  assert.equal(g.beta.on, false);
  assert.equal(g.beta.until, '2026-12-16T00:00:00.000Z');

  // A typo in the date closes the beta rather than leaving it open.
  s.ctx.config.guard.openUntil = openUntil('Dec 15');
  assert.equal((await s.me.get('/api/me')).body.ai.why, 'The free Pilot beta ended. The free scan and checks still work.');
  g = (await boss.get('/api/records')).body.guard;
  assert.equal(g.beta.badDate, true);
  // No end date: open, and the card says so. (Someone new: "you" used their share.)
  s.ctx.config.guard.openUntil = null;
  assert.match((await s.me.get('/api/me')).body.ai.why, /free beta share/);
  assert.equal((await person(s.t, 'dee').get('/api/me')).body.ai.beta.until, null);
  assert.equal((await boss.get('/api/records')).body.guard.beta.until, null);
  // Without LIFTOFF_OPEN_RUNS it's the old lock, with no beta on the card.
  s.ctx.config.guard.openRuns = false;
  assert.match((await s.me.get('/api/me')).body.ai.why, /open once payments are live/);
  assert.equal((await boss.get('/api/records')).body.guard.beta, null);
});
