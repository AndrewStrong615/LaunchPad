// Launch outcomes and the published success rates per stack: an app's first
// run, when Liftoff first certified it, and the numbers /results shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { duration, median, rates } from '../lib/outcomes.mjs';
import { requiredChecks } from '../lib/report.mjs';
import { verifyApp } from '../lib/tools.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, until } from './helpers.mjs';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-31T12:00:00Z');
const NEXT = { framework: 'Next.js', platforms: ['web'] };
const ago = (days) => new Date(NOW - days * DAY).toISOString();
const app = (n, firstDaysAgo, more = {}) => ({ v: 1, app: `a_${String(n).padStart(16, '0')}`, stack: NEXT, firstRunAt: ago(firstDaysAgo), runs: 1, certifiedAt: null, runsBefore: null, ...more });

test('median and durations read the way people say them', () => {
  assert.equal(median([]), null);
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(duration(null), '–');
  assert.equal(duration(0.4), 'under an hour');
  assert.equal(duration(1), '1 hour');
  assert.equal(duration(30), '30 hours');
  assert.equal(duration(60), '2.5 days');
});

test('rates count decided launches only, per web stack, without staff or apps certified before Liftoff', () => {
  const outcomes = [
    app(1, 40, { certifiedAt: ago(39), runsBefore: 1 }), // a day after its first run, one run
    app(2, 40, { certifiedAt: ago(36), runsBefore: 2, runs: 2 }), // four days, two runs
    app(3, 50, { certifiedAt: ago(5), runsBefore: 3, runs: 3 }), // certified, but after 45 days
    app(4, 35), // had its 30 days, never certified
    app(5, 3), // still in its 30 days: waits
    app(6, 2, { certifiedAt: ago(1), runsBefore: 1 }), // certified quickly: decided already
    app(7, 40, { certifiedAt: ago(39), runsBefore: 1, staff: true }),
    app(8, 40, { before: true }),
    app(9, 40, { stack: { framework: 'Expo', platforms: ['ios'] }, certifiedAt: ago(39), runsBefore: 1 }),
    app(10, 40, { stack: { framework: 'Astro', platforms: ['web'] } }),
  ];
  const r = rates(outcomes, { now: NOW, min: 5 });
  assert.equal(r.windowDays, 30);
  assert.deepEqual(r.stacks.map((s) => s.label), ['Next.js · web', 'Astro · web'], 'no mobile stacks: Liftoff certifies web apps');
  const next = r.stacks[0];
  assert.deepEqual(
    { launches: next.launches, waiting: next.waiting, certified: next.certified, afterOneRun: next.afterOneRun, certifiedRate: next.certifiedRate, firstRunRate: next.firstRunRate, medianHours: next.medianHours, published: next.published },
    { launches: 5, waiting: 1, certified: 3, afterOneRun: 2, certifiedRate: 60, firstRunRate: 40, medianHours: 24, published: true },
  );
  assert.equal(r.stacks[1].published, false, 'one launch is not enough');
  assert.equal(r.all.launches, 6);
  assert.equal(rates(outcomes, { now: NOW, min: 5, staff: true }).stacks[0].launches, 6, 'staff count only when asked');
});

// ---------- end to end ----------

async function setup(env = {}) {
  const client = fakeAnthropic(async (s, tools) => tools.end('100'));
  const t = await startTest({ anthropic: client, env: { LIFTOFF_RESULTS_MIN_APPS: '1', ...env } });
  const me = await signIn(t.base);
  const r = await me.call('POST', '/api/import/zip?name=invoicely.zip', zipDirectory(path.join(FIXTURES, 'next-saas')), { 'content-type': 'application/zip' });
  assert.equal(r.status, 200, r.text);
  const slug = r.body.slug;
  const uid = fs.readdirSync(path.join(t.dataDir, 'users'))[0];
  const outcome = () => {
    const dir = path.join(t.dataDir, 'records', 'apps');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    return files.length ? JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8')) : null;
  };
  const run = async () => {
    const res = await me.post(`/api/apps/${slug}/runs`, { steps: ['hosting'] });
    assert.equal(res.status, 200, res.text);
    await until(async () => (await me.get(`/api/apps/${slug}/runs/${res.body.id}`)).body.status === 'finished');
  };
  // Every required check proven, as verify would have left them.
  const prove = () => t.ctx.store.updateApp(uid, slug, (s) => {
    for (const id of requiredChecks(s)) s.checklist[id] = { done: true, by: 'verified', at: new Date().toISOString(), verify: { ok: true, detail: 'Verified' } };
  });
  const anon = async (p) => {
    const res = await fetch(`${t.base}${p}`);
    return { status: res.status, text: await res.text(), headers: res.headers };
  };
  return { t, me, slug, uid, outcome, run, prove, anon };
}

test('an app counts from its first run and is certified the first time verify proves every required check', async (t) => {
  const s = await setup();
  t.after(() => s.t.stop());
  assert.equal(s.outcome(), null, 'nothing before a run');
  let page = await s.anon('/results');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.text, /Not enough launches yet/);
  assert.doesNotMatch(page.text, /<script/);

  await s.run();
  let o = s.outcome();
  assert.match(o.app, /^a_[0-9a-f]{16}$/);
  assert.deepEqual([o.runs, o.certifiedAt, o.runsBefore, o.stack.framework, o.staff, o.before], [1, null, null, 'Next.js', undefined, undefined]);
  const first = o.firstRunAt;
  assert.ok(!JSON.stringify(o).includes(s.slug) && !JSON.stringify(o).includes(s.uid), 'no app or person in it');

  // Verify runs, but not every required check is proven: not yet.
  await verifyApp(s.t.ctx, s.uid, s.slug, ['host-previews']);
  assert.equal(s.outcome().certifiedAt, null);
  assert.match((await s.anon('/results')).text, /Not enough launches yet/, 'still inside its 30 days');

  // After the owner merges and deploys, verify proves them: certified after one run.
  s.prove();
  await verifyApp(s.t.ctx, s.uid, s.slug, ['host-previews']);
  o = s.outcome();
  assert.ok(o.certifiedAt);
  assert.equal(o.runsBefore, 1);
  assert.equal(o.firstRunAt, first);

  // A later run doesn't move it.
  await s.run();
  o = s.outcome();
  assert.equal(o.runs, 2);
  assert.equal(o.runsBefore, 1);

  page = await s.anon('/results');
  assert.match(page.text, /<th scope="row">Next\.js · web<\/th><td>1<\/td><td><b>100%<\/b> <span>1 of 1<\/span><\/td><td><b>100%<\/b> <span>1 of 1<\/span><\/td><td>under an hour<\/td>/);
  assert.match(page.headers.get('cache-control'), /public/);

  // The app page shows how apps like it did, now the stack is published.
  const view = (await s.me.get(`/api/apps/${s.slug}`)).body;
  assert.deepEqual(view.cloud.results, { label: 'Next.js · web', launches: 1, certified: 1, afterOneRun: 1, certifiedRate: 100, firstRunRate: 100, median: 'under an hour' });
});

test("admins' own runs and apps certified before their first run stay out of the published numbers", async (t) => {
  const s = await setup({ LIFTOFF_ADMIN_LOGINS: 'you' });
  t.after(() => s.t.stop());
  await s.run();
  assert.equal(s.outcome().staff, true);
  s.prove();
  await verifyApp(s.t.ctx, s.uid, s.slug, ['host-previews']);
  assert.ok(s.outcome().certifiedAt);
  assert.match((await s.anon('/results')).text, /Not enough launches yet/);
  assert.equal((await s.me.get(`/api/apps/${s.slug}`)).body.cloud.results, null);

  // The admin page has every stack, with the staff count.
  const r = (await s.me.get('/api/records')).body.results;
  assert.equal(r.staffApps, 1);
  assert.deepEqual(r.stacks, []);
  assert.equal(r.min, 1);

  // A second app, already certified when its first run starts.
  const imp = await s.me.call('POST', '/api/import/zip?name=billbird.zip', zipDirectory(path.join(FIXTURES, 'next-saas')), { 'content-type': 'application/zip' });
  const b = imp.body.slug;
  s.t.ctx.store.updateApp(s.uid, b, (st) => {
    for (const id of requiredChecks(st)) st.checklist[id] = { done: true, by: 'verified', at: new Date().toISOString(), verify: { ok: true, detail: 'Verified' } };
  });
  const res = await s.me.post(`/api/apps/${b}/runs`, { steps: ['hosting'] });
  await until(async () => (await s.me.get(`/api/apps/${b}/runs/${res.body.id}`)).body.status === 'finished');
  assert.equal((await s.me.get('/api/records')).body.results.before, 1);
});
