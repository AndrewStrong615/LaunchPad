// The AI guard (lib/guard.mjs): Liftoff's own AI bill has a ceiling. A daily
// limit for the server, free runs per person, runs only for admins and free
// logins until payments are live, a pause switch, a switch per person,
// stopping every run, new accounts per network, and Pilot staying on the job.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { loadConfig } from '../lib/config.mjs';
import { Guard, guardConfig, networkOf } from '../lib/guard.mjs';
import { systemPrompt, PROMPT_VERSION } from '../lib/agent.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, tmpDir, until } from './helpers.mjs';

// A session that keeps working until it's stopped, like a long run.
const busy = async (session, tools) => {
  await tools.waitFor((e) => e.type === 'user.interrupt', 20000).catch(() => {});
};

async function setup(env = {}, scenario = busy) {
  const client = fakeAnthropic(scenario);
  // Help answers too (lib/help.mjs).
  client.messages = { create: async () => ({ content: [{ type: 'text', text: 'Hello' }], usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: 'end_turn' }) };
  const sent = [];
  const safeFetch = async (url, opts = {}) => {
    sent.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null });
    return new Response('ok', { status: 200 });
  };
  const t = await startTest({ anthropic: client, env, safeFetch });
  const me = await signIn(t.base);
  const uid = fs.readdirSync(path.join(t.dataDir, 'users'))[0];
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  const apps = [];
  for (const name of ['alpha', 'bravo', 'charlie']) {
    const r = await me.call('POST', `/api/import/zip?name=${name}.zip`, zip, { 'content-type': 'application/zip' });
    assert.equal(r.status, 200, r.text);
    apps.push(r.body.slug);
  }
  const created = () => client.calls.filter((c) => c[0] === 'sessions.create').map((c) => c[1]);
  const updates = () => client.calls.filter((c) => c[0] === 'sessions.update').map((c) => c[2].budget);
  const run = (slug, id) => me.get(`/api/apps/${slug}/runs/${id}`).then((r) => r.body);
  return { t, me, uid, apps, client, created, updates, run, sent };
}

// A second person, signed in with GitHub (made straight in the store).
function stranger(t, login = 'mallory') {
  const user = t.ctx.store.createUser({ login, name: login, avatar: null, githubId: 9000 + login.length });
  const sid = t.ctx.store.createSession(user.id);
  const cookie = `lc_sid=${sid}`;
  const call = async (method, p, body) => {
    const r = await fetch(`${t.base}${p}`, { method, headers: { cookie, origin: t.base, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: r.status, body: json, text };
  };
  return { user, uid: user.id, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}) };
}

const cents = (budget) => budget?.max_list_cost?.amount;

test('the guard settings come from the environment', () => {
  const beta = { openUntil: null, openDailyUsd: 10, openPersonUsd: 2 };
  assert.deepEqual(guardConfig({}), { off: false, dailyUsd: 100, personUsd: 30, openRuns: false, ...beta, signupsPerNetwork: 10 });
  assert.deepEqual(guardConfig({ LIFTOFF_AI: '0', LIFTOFF_AI_DAILY_USD: '250', LIFTOFF_AI_PERSON_DAILY_USD: '12.5', LIFTOFF_OPEN_RUNS: '1', LIFTOFF_SIGNUPS_PER_NETWORK: '0' }), { off: true, dailyUsd: 250, personUsd: 12.5, openRuns: true, ...beta, signupsPerNetwork: 0 });
  // Nonsense keeps the defaults; nothing can switch the limit off.
  assert.deepEqual(guardConfig({ LIFTOFF_AI_DAILY_USD: '0', LIFTOFF_AI_PERSON_DAILY_USD: 'lots', LIFTOFF_SIGNUPS_PER_NETWORK: '-3' }), { off: false, dailyUsd: 100, personUsd: 30, openRuns: false, ...beta, signupsPerNetwork: 10 });
  assert.equal(loadConfig({ LIFTOFF_DATA_DIR: tmpDir() }).guard.dailyUsd, 100);
});

test('new accounts count by network: an IPv4 address, or an IPv6 /64', () => {
  assert.equal(networkOf('203.0.113.9'), '203.0.113.9');
  assert.equal(networkOf('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(networkOf('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(networkOf('2001:db8:1:2:bbbb:cccc:dddd:eeee'), '2001:db8:1:2::/64');
  assert.equal(networkOf('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(networkOf(''), 'unknown');
});

test('the ledger: an open run holds its budget, a settled one counts what it spent, and a run going at midnight carries on from its cost', () => {
  const dir = tmpDir();
  let now = Date.parse('2026-11-30T23:00:00Z');
  const ctx = {
    config: { dataDir: dir, assistant: 'Pilot', tokensPerUsd: 100, runBudgetUsd: 15, guard: guardConfig({ LIFTOFF_AI_DAILY_USD: '40' }), billing: {} },
    store: { getUser: () => null, listUsers: () => [], allRuns: () => [] },
    billing: { enabled: false, free: () => false },
  };
  const g = new Guard(ctx, { now: () => now });
  const run = { id: 'r_aaaaaaaa', uid: 'u_aaaaaaaa', status: 'running', createdAt: new Date(now).toISOString(), budgetUsd: 15, cost: 2, free: true };
  g.track(run);
  assert.deepEqual(g.totals(), { spent: 2, held: 13, help: 0, used: 15 });
  assert.equal(g.left(), 25);
  assert.equal(g.personUsed('u_aaaaaaaa'), 15);
  run.cost = 6;
  g.track(run);
  assert.equal(g.totals().used, 15, 'spending what it held changes nothing');
  // Midnight: the run is still going, so today counts what it spends from here.
  now = Date.parse('2026-12-01T00:30:00Z');
  assert.deepEqual(g.totals(), { spent: 0, held: 9, help: 0, used: 9 });
  run.cost = 8;
  run.status = 'finished';
  g.track(run);
  assert.deepEqual(g.totals(), { spent: 2, held: 0, help: 0, used: 2 });
  // A run from an earlier day that isn't going spends nothing today.
  g.track({ id: 'r_bbbbbbbb', uid: 'u_aaaaaaaa', status: 'finished', createdAt: '2026-11-29T10:00:00Z', budgetUsd: 15, cost: 3 });
  assert.equal(g.totals().used, 2);
  // The day before kept its numbers, for the admin's list.
  const r = g.review();
  assert.equal(r.today.day, '2026-12-01');
  assert.deepEqual(r.history.map((x) => [x.day, x.usd]), [['2026-11-30', 6]]);
  // Old ledgers go after 30 days.
  now = Date.parse('2027-01-15T12:00:00Z');
  g.today();
  assert.ok(!fs.existsSync(path.join(dir, 'guard', '2026-11-30.json')));
});

test('the daily limit: a run counts its whole budget, the next one gets what is left, and then none start until midnight', async (t) => {
  const s = await setup({ LIFTOFF_AI_DAILY_USD: '20', LIFTOFF_ADMIN_LOGINS: 'you' });
  t.after(() => s.t.stop());
  const [a, b, c] = s.apps;
  // An admin's alert channel, for the 80% and 100% messages.
  s.t.ctx.alerts.save(s.uid, () => ({ hook: s.t.ctx.store.encrypt('https://hooks.slack.com/services/T000/B000/XXXX'), kind: 'slack', hint: 'XXXX', addedAt: new Date().toISOString() }));

  let r = await s.me.post(`/api/apps/${a}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.budgetTokens, 1500);
  r = await s.me.post(`/api/apps/${b}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.budgetTokens, 500, 'trimmed to what today has left');
  await until(() => s.created().length === 2);
  assert.deepEqual(s.created().map((x) => cents(x.budget)), ['1500', '500']);
  const second = r.body.id;

  r = await s.me.post(`/api/apps/${c}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /reached today's limit/);
  const me = (await s.me.get('/api/me')).body;
  assert.equal(me.ai.ok, false);
  assert.match(me.ai.why, /midnight UTC/);

  // Admins heard at 80% and at the limit.
  await until(() => s.sent.filter((x) => x.url.includes('hooks.slack.com')).length >= 2);
  const said = s.sent.filter((x) => x.url.includes('hooks.slack.com')).map((x) => x.body.text);
  assert.match(said[0], /has used \$20 of today's \$20 AI limit/);
  assert.match(said[1], /hit today's \$20 AI limit/);

  // The admin card has it all.
  const g = (await s.me.get('/api/records')).body.guard;
  assert.equal(g.dailyUsd, 20);
  assert.equal(g.today.used, 20);
  assert.equal(g.today.held, 20);
  assert.equal(g.today.going, 2);
  assert.equal(g.today.refused, 1);
  assert.equal(g.people[0].login, 'you');
  assert.equal(g.people[0].runs, 2);

  // A stopped run frees what it held.
  r = await s.me.post(`/api/apps/${b}/runs/${second}/stop`);
  assert.equal(r.status, 200);
  await until(async () => (await s.run(b, second)).status === 'stopped' || (await s.run(b, second)).status === 'finished');
  r = await s.me.post(`/api/apps/${c}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.budgetTokens, 500);

  // An admin raises the limit without a redeploy.
  r = await s.me.post('/api/records/guard', { dailyUsd: 5000.5 });
  assert.equal(r.body.guard.dailyUsd, 5000.5);
  r = await s.me.post('/api/records/guard', { dailyUsd: 0 });
  assert.equal(r.status, 400);
  r = await s.me.post('/api/records/guard', { dailyUsd: null, personUsd: 12 });
  assert.equal(r.body.guard.dailyUsd, 20, 'null goes back to the server setting');
  assert.equal(r.body.guard.personUsd, 12);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.t.dataDir, 'guard', 'settings.json'), 'utf8')).personUsd, 12);
});

test('free runs per person: trimmed, then refused, and admins have no per-person limit', async (t) => {
  const s = await setup({ LIFTOFF_AI_PERSON_DAILY_USD: '20' });
  t.after(() => s.t.stop());
  const [a, b, c] = s.apps;
  let r = await s.me.post(`/api/apps/${a}/runs`, { steps: ['hosting'] });
  assert.equal(r.body.budgetTokens, 1500);
  r = await s.me.post(`/api/apps/${b}/runs`, { steps: ['hosting'] });
  assert.equal(r.body.budgetTokens, 500);
  r = await s.me.post(`/api/apps/${c}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /today's 2,000 tokens of free runs/);
  assert.equal(s.t.ctx.store.loadRun(s.uid, a, s.t.ctx.store.listRuns(s.uid, a)[0].id).free, true);

  // The same person as an admin.
  s.t.ctx.config.adminLogins = ['you'];
  r = await s.me.post(`/api/apps/${c}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.budgetTokens, 1500);
});

test('a paused run gets only what today has left, and a message to a run that stopped is held to it too', async (t) => {
  let hold = null;
  const which = {};
  const s = await setup({ LIFTOFF_AI_DAILY_USD: '20', LIFTOFF_ADMIN_LOGINS: 'you' }, async (session, tools) => {
    if (session.params.metadata.liftoff_app === which.a) {
      await tools.budget('1500');
      await tools.budget('2000');
      return tools.end('2000');
    }
    if (session.params.metadata.liftoff_app === which.b) return tools.end('100');
    hold = session;
    await busy(session, tools);
  });
  [which.a, which.b] = s.apps;
  t.after(() => s.t.stop());
  const [a, b, c] = s.apps;
  let r = await s.me.post(`/api/apps/${a}/runs`, { steps: ['hosting'] });
  const first = r.body.id;
  await until(async () => (await s.run(a, first)).status === 'budget');
  // $15 spent, $5 left today: adding 1,000 tokens adds 500.
  r = await s.me.post(`/api/apps/${a}/runs/${first}/budget`, { addTokens: 1000 });
  assert.equal(r.status, 200, r.text);
  assert.equal(cents(s.updates().at(-1)), '2000');
  await until(async () => (await s.run(a, first)).status === 'budget');
  r = await s.me.post(`/api/apps/${a}/runs/${first}/budget`, { addTokens: 1000 });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /reached today's limit/);
  await s.me.post(`/api/apps/${a}/runs/${first}/stop`);
  await until(async () => (await s.run(a, first)).status === 'stopped');

  // A bigger day: a run that finished early, then another that holds most of what's left.
  await s.me.post('/api/records/guard', { dailyUsd: 40 });
  r = await s.me.post(`/api/apps/${b}/runs`, { steps: ['hosting'] });
  const early = r.body.id;
  await until(async () => (await s.run(b, early)).status === 'finished');
  r = await s.me.post(`/api/apps/${c}/runs`, { steps: ['hosting'] });
  assert.equal(r.body.budgetTokens, 1500);
  await until(() => hold);
  // $20 + $1 + $15 held: $4 left, and the finished run had $14 to go. Its budget comes down to $5.
  const before = s.updates().length;
  r = await s.me.post(`/api/apps/${b}/runs/${early}/message`, { text: 'One more thing' });
  assert.equal(r.status, 200, r.text);
  assert.equal(s.updates().length, before + 1);
  assert.equal(cents(s.updates().at(-1)), '500');
  assert.equal(r.body.budgetTokens, 500);
  assert.equal((await s.me.get('/api/records')).body.guard.today.left, 0);
});

test('pause: no new runs, check-ups or help; stop every run; only admins hold the switches', async (t) => {
  const s = await setup({ LIFTOFF_ADMIN_LOGINS: 'you' });
  t.after(() => s.t.stop());
  const [a, b] = s.apps;
  const other = stranger(s.t);
  assert.equal((await other.post('/api/records/guard', { paused: true })).status, 404, 'not for people who are not admins');

  let r = await s.me.post(`/api/apps/${a}/runs`, { steps: ['hosting'] });
  const going = r.body.id;
  r = await s.me.post('/api/records/guard', { paused: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.guard.paused.by, 'you');

  r = await s.me.post(`/api/apps/${b}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /Pilot is paused/);
  await assert.rejects(s.t.ctx.runs.start(s.uid, b, { steps: [], fix: [], tier: 'cruise', budgetUsd: 3, checkup: { from: 'a', to: 'b', changed: true } }), /paused/);
  const me = (await s.me.get('/api/me')).body;
  assert.equal(me.ai.ok, false);
  assert.equal(me.help.on, false);
  r = await s.me.post('/api/help', { messages: [{ role: 'user', text: 'Hi' }] });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /The helper is paused/);

  // Runs already going keep going until an admin stops them.
  assert.equal((await s.run(a, going)).status, 'running');
  r = await s.me.post('/api/records/guard/stop');
  assert.equal(r.body.stopped, 1);
  await until(async () => ['stopped', 'finished'].includes((await s.run(a, going)).status));

  // Back on.
  r = await s.me.post('/api/records/guard', { paused: false });
  assert.equal(r.body.guard.paused, null);
  r = await s.me.post(`/api/apps/${b}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 200, r.text);
  assert.equal((await s.me.post('/api/records/guard', { paused: 'yes' })).status, 400);
});

test('an admin can pause the AI for one person, but not for an admin', async (t) => {
  const s = await setup({ LIFTOFF_ADMIN_LOGINS: 'you', LIFTOFF_LEGAL_EMAIL: 'help@liftoff.test' });
  t.after(() => s.t.stop());
  const other = stranger(s.t);
  let r = await s.me.post(`/api/records/guard/people/${other.uid}`, { paused: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.guard.blocked.map((x) => x.login), ['mallory']);
  r = await other.get('/api/me');
  assert.equal(r.body.ai.ok, false);
  assert.match(r.body.ai.why, /Pilot is off for this account\. Write to help@liftoff\.test/);
  assert.equal(r.body.help.on, false);
  r = await other.post('/api/help', { messages: [{ role: 'user', text: 'Hi' }] });
  assert.equal(r.status, 403);
  assert.throws(() => s.t.ctx.guard.admit(other.uid, {}), /off for this account/);
  // The admin's own runs are fine, and admins can't be paused.
  assert.equal(s.t.ctx.guard.admit(s.uid, {}).budgetUsd, 15);
  r = await s.me.post(`/api/records/guard/people/${s.uid}`, { paused: true });
  assert.equal(r.status, 400);
  r = await s.me.post(`/api/records/guard/people/${other.uid}`, { paused: false });
  assert.deepEqual(r.body.guard.blocked, []);
  assert.equal((await other.get('/api/me')).body.ai.ok, true);
});

test('in production, runs and check-ups wait for live payments, except for admins and free logins', async (t) => {
  const s = await setup({ LIFTOFF_ADMIN_LOGINS: 'you', LIFTOFF_FREE_LOGINS: 'tess' });
  t.after(() => s.t.stop());
  const { ctx } = s.t;
  ctx.config.production = true;
  const other = stranger(s.t);
  const tester = stranger(s.t, 'tess');

  // Payments off: everything would be free, so only the team runs.
  assert.throws(() => ctx.guard.admit(other.uid, {}), (e) => e.status === 402 && /open once payments are live/.test(e.message));
  assert.match((await other.get('/api/me')).body.ai.why, /open once payments are live/);
  // What the Plan tab, the tour and the Helper say about runs follows the same lock.
  const says = async (who) => (await who.get('/api/me')).body.pilot;
  assert.deepEqual(await says(other), { you: 'closed', all: 'closed' });
  assert.deepEqual(await says(s.me), { you: 'open', all: 'closed' });
  assert.deepEqual(await says(tester), { you: 'open', all: 'closed' });
  assert.equal(ctx.guard.admit(s.uid, {}).free, true, 'an admin can run');
  assert.equal(ctx.guard.admit(tester.uid, {}).free, true, 'a free login can run, with the per-person limit');
  // A check-up on a stranger's app is a run too.
  await assert.rejects(ctx.runs.start(other.uid, 'nope', { checkup: { changed: true } }), /No such app|payments are live/);

  // A Stripe test key: anyone can pay with a test card, so it's still locked.
  ctx.config.billing.secretKey = 'sk_test_123';
  assert.equal(ctx.billing.enabled, true);
  assert.throws(() => ctx.guard.admit(other.uid, {}), /payments are live/);
  assert.equal((await s.me.get('/api/records')).body.guard.locked, true);
  assert.equal((await says(other)).you, 'closed');
  // Live: open to people who pay, and those runs aren't free.
  ctx.config.billing.secretKey = 'sk_live_123';
  assert.deepEqual(ctx.guard.admit(other.uid, {}), { budgetUsd: 15, free: false });
  assert.equal(ctx.guard.admit(tester.uid, {}).free, true);
  assert.equal((await s.me.get('/api/records')).body.guard.locked, false);
  assert.deepEqual(await says(other), { you: 'paid', all: 'paid' });

  // LIFTOFF_OPEN_RUNS opens them before payments are live.
  ctx.config.billing.secretKey = null;
  ctx.config.guard.openRuns = true;
  assert.equal(ctx.guard.admit(other.uid, {}).free, true);
  assert.deepEqual(await says(other), { you: 'beta', all: 'beta' });
  assert.equal((await says(s.me)).you, 'open');
  // Off production (local, tests), nothing is locked.
  ctx.config.guard.openRuns = false;
  ctx.config.production = false;
  assert.equal(ctx.guard.admit(other.uid, {}).free, true);
  assert.equal((await says(other)).you, 'open');
});

test('LIFTOFF_AI=0 turns runs and help off', async (t) => {
  const s = await setup({ LIFTOFF_AI: '0', LIFTOFF_ADMIN_LOGINS: 'you' });
  t.after(() => s.t.stop());
  const r = await s.me.post(`/api/apps/${s.apps[0]}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /turned off on this server/);
  const me = (await s.me.get('/api/me')).body;
  assert.equal(me.ai.ok, false);
  assert.equal(me.help.on, false);
  assert.equal((await s.me.get('/api/records')).body.guard.off, true);
});

test('new accounts from one network are capped each day; signing in again never is, and sign-in limits count each caller', async (t) => {
  let next = 100;
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const ghFetch = async (url) => {
    const u = new URL(String(url));
    if (u.host === 'github.com' && u.pathname === '/login/oauth/access_token') return json(200, { access_token: `gho_${next}`, scope: 'repo,read:user' });
    if (u.pathname === '/user') return json(200, { id: next, login: `user${next}`, name: null, avatar_url: null });
    return json(404, {});
  };
  const srv = await startTest({ fetch: ghFetch, env: { GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'cs', LIFTOFF_SIGNUPS_PER_NETWORK: '2' } });
  t.after(() => srv.stop());
  const signInFrom = async (ip, id) => {
    next = id;
    const headers = { 'x-forwarded-for': `10.0.0.1, ${ip}` };
    let r = await fetch(`${srv.base}/auth/github`, { redirect: 'manual', headers });
    const state = new URL(r.headers.get('location')).searchParams.get('state');
    const cookie = r.headers.getSetCookie()[0].split(';')[0];
    r = await fetch(`${srv.base}/auth/github/callback?code=c&state=${state}`, { redirect: 'manual', headers: { ...headers, cookie } });
    return r.headers.get('location');
  };
  assert.equal(await signInFrom('198.51.100.7', 1), '/');
  assert.equal(await signInFrom('198.51.100.7', 2), '/');
  assert.equal(await signInFrom('198.51.100.7', 3), '/login?error=signups');
  assert.equal(srv.ctx.store.findUserByGithubId(3), null, 'no account was made');
  assert.equal(await signInFrom('198.51.100.7', 1), '/', 'an existing account signs in again');
  assert.equal(await signInFrom('203.0.113.5', 3), '/', 'another network');
  assert.equal(srv.ctx.guard.review().today.signupsRefused, 1);
  // The page explains it.
  assert.match(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'public', 'login.js'), 'utf8'), /signups: 'Too many new accounts from this network today/);

  // Sign-in's own limit counts each caller, not the proxy everyone comes through.
  const hits = async (ip, n) => {
    let last = 0;
    for (let i = 0; i < n; i++) last = (await fetch(`${srv.base}/auth/github`, { redirect: 'manual', headers: { 'x-forwarded-for': ip } })).status;
    return last;
  };
  assert.equal(await hits('192.0.2.1', 31), 429);
  assert.equal(await hits('192.0.2.2', 1), 302, 'someone else can still sign in');

  // In production (Render, behind Cloudflare), Cloudflare's header names the
  // caller, whatever X-Forwarded-For says.
  srv.ctx.config.production = true;
  const viaCloudflare = async (cf, id) => {
    next = id;
    const headers = { 'x-forwarded-for': '1.1.1.1, 10.0.0.9', ...(cf ? { 'cf-connecting-ip': cf } : {}) };
    let r = await fetch(`${srv.base}/auth/github`, { redirect: 'manual', headers });
    const state = new URL(r.headers.get('location')).searchParams.get('state');
    const cookie = r.headers.getSetCookie()[0].split(';')[0];
    r = await fetch(`${srv.base}/auth/github/callback?code=c&state=${state}`, { redirect: 'manual', headers: { ...headers, cookie } });
    return r.headers.get('location');
  };
  assert.equal(await viaCloudflare('2001:db8:5:6::1', 10), '/');
  assert.equal(await viaCloudflare('2001:db8:5:6::2', 11), '/');
  assert.equal(await viaCloudflare('2001:db8:5:6::3', 12), '/login?error=signups', 'the same /64');
  assert.equal(await viaCloudflare('2001:db8:7:8::1', 12), '/');
  // No Cloudflare header: callers can't be told apart, so nobody is turned away.
  for (const id of [20, 21, 22]) assert.equal(await viaCloudflare(null, id), '/');
});

test('Pilot stays on the launch: its instructions say so, and the agent is updated', () => {
  const p = systemPrompt('Pilot');
  assert.match(p, /## Stay on this launch/);
  assert.match(p, /say in one line that you can only help launch this app/);
  assert.match(p, /No mining/);
  assert.equal(PROMPT_VERSION, '12');
});
