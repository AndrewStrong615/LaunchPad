// Playbooks: Pilot's notes on what fixed a problem, checked by the server,
// and what earlier launches of this app and apps like it give a new run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { alike, knownProblems, learnedLine, lessonFrom, lessonsIn } from '../lib/playbook.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, until } from './helpers.mjs';

const NEXT = { framework: 'Next.js', platforms: ['web'], payments: ['stripe'] };
const EXPO = { framework: 'Expo', platforms: ['ios', 'android'] };
const PROBLEM = 'Stripe said the webhook signature did not match';
const FIX = 'Read the raw request body before parsing it, and use the signing secret of the live endpoint';

test('a note needs a real step or check, says what went wrong and what fixed it, and is scrubbed', () => {
  assert.throws(() => lessonFrom({ about: 'nope', problem: PROBLEM, fix: FIX }), /step id .* or a checklist id/);
  assert.throws(() => lessonFrom({ about: 'pay-webhook', problem: 'bad', fix: FIX }), /problem says/);
  assert.throws(() => lessonFrom({ about: 'pay-webhook', problem: PROBLEM }), /fix says/);
  const l = lessonFrom({
    about: 'pay-webhook',
    problem: 'The Invoicely webhook at https://invoicely.vercel.app/api/stripe answered 400 for me@acme.dev',
    cause: 'whsec_abcdef123456 was the preview secret',
    fix: 'Set STRIPE_WEBHOOK_SECRET in production to the live endpoint secret in src/app/api/stripe/webhook/route.ts',
    extra: 'ignored',
  }, ['Invoicely']);
  assert.deepEqual(l, {
    about: 'pay-webhook',
    kind: 'check',
    problem: 'The <app> webhook at <link> answered 400 for <email>',
    cause: '<key> was the preview secret',
    fix: 'Set STRIPE_WEBHOOK_SECRET in production to the live endpoint secret in src/app/api/stripe/webhook/route.ts',
  });
  assert.equal(lessonFrom({ about: 'payments', problem: PROBLEM, fix: FIX }).kind, 'step');
  assert.equal(lessonFrom({ about: 'payments', problem: PROBLEM, fix: FIX }).cause, null);
});

test('apps are alike when they share a framework and a platform', () => {
  assert.equal(alike(NEXT, { framework: 'Next.js', platforms: [] }), true, 'no platforms means web');
  assert.equal(alike(NEXT, { ...NEXT, payments: [] }), true);
  assert.equal(alike(NEXT, EXPO), false);
  assert.equal(alike(EXPO, { framework: 'Expo', platforms: ['android'] }), true);
  assert.equal(alike({ framework: null, platforms: ['web'] }, { framework: null, platforms: ['web'] }), false, 'unknown frameworks match nothing');
});

const rec = (id, app, at, checks, more = {}) => ({ id, app, startedAt: `2026-11-${at}T10:00:00.000Z`, stack: NEXT, before: { steps: {}, checks: checks[0] }, after: { steps: {}, checks: checks[1] }, ...more });
const note = (about = 'pay-webhook', fix = FIX) => ({ about, kind: about === 'payments' ? 'step' : 'check', problem: PROBLEM, cause: null, fix });

test('a note works only once the server sees the check proven, in that run or when the next one starts', () => {
  const records = [
    rec('r_aaaaaa1', 'a_1', '01', [{ 'pay-webhook': 'failed' }, { 'pay-webhook': 'proven' }], { lessons: [note()] }),
    rec('r_bbbbbb1', 'a_2', '02', [{ 'pay-webhook': 'open' }, { 'pay-webhook': 'failed' }], { lessons: [note()] }),
    rec('r_bbbbbb2', 'a_2', '05', [{ 'pay-webhook': 'proven' }, { 'pay-webhook': 'proven' }]),
    rec('r_cccccc1', 'a_3', '03', [{ 'pay-webhook': 'open' }, { 'pay-webhook': 'ticked' }], { lessons: [note()] }),
    rec('r_dddddd1', 'a_4', '04', [{ 'pay-webhook': 'proven' }, { 'pay-webhook': 'proven' }], { lessons: [note()] }),
    { ...rec('r_eeeeee1', 'a_5', '06', [{}, {}]), before: { steps: { payments: 'blocked' }, checks: {} }, after: { steps: { payments: 'done' }, checks: {} }, lessons: [note('payments')] },
  ];
  const by = Object.fromEntries(lessonsIn(records, { 'r_cccccc1.0': { state: 'hidden' }, 'r_aaaaaa1.0': { state: 'shared' } }).map((l) => [l.id, l]));
  assert.equal(by['r_aaaaaa1.0'].proof, 'verified', 'failed, then proven by the end of the run');
  assert.equal(by['r_bbbbbb1.0'].proof, 'verified', 'proven when the next run started');
  assert.equal(by['r_cccccc1.0'].proof, null, "ticked by hand isn't proof");
  assert.equal(by['r_dddddd1.0'].proof, null, 'already proven before the note: nothing to credit');
  assert.equal(by['r_eeeeee1.0'].proof, 'done', 'a step that got done');
  assert.equal(by['r_aaaaaa1.0'].state, 'shared');
  assert.equal(by['r_cccccc1.0'].state, 'hidden');
  assert.equal(by['r_bbbbbb1.0'].state, 'new');
  assert.equal(by['r_aaaaaa1.0'].title, 'Payment webhook gets the right events and verifies signatures');
});

test('known problems count apps like this one, not runs, and need two of them', () => {
  const failing = (id, app, at) => rec(id, app, at, [{ 'pay-webhook': 'open', 'land-legal': 'open' }, { 'pay-webhook': 'failed', 'land-legal': 'proven' }], { failing: [{ id: 'pay-webhook', detail: 'x' }] });
  let records = [failing('r_aaaaaa1', 'a_1', '01'), failing('r_aaaaaa2', 'a_1', '02'), rec('r_bbbbbb1', 'a_2', '03', [{}, { 'pay-webhook': 'proven' }])];
  assert.deepEqual(knownProblems(records, NEXT), [], 'one app, twice, is not a pattern');

  records = [
    ...records,
    failing('r_cccccc1', 'a_3', '04'),
    rec('r_cccccc2', 'a_3', '05', [{ 'pay-webhook': 'failed' }, { 'pay-webhook': 'proven' }]),
    { ...failing('r_xxxxxx1', 'a_9', '06'), stack: EXPO },
    { ...rec('r_dddddd1', 'a_4', '07', [{}, {}]), steps: [{ id: 'payments', from: 'todo', to: 'blocked' }] },
    { ...rec('r_eeeeee1', 'a_5', '08', [{}, {}]), steps: [{ id: 'payments', from: 'todo', to: 'blocked' }] },
    { ...rec('r_ffffff1', 'a_6', '09', [{}, {}]), steps: [{ id: 'payments', from: 'todo', to: 'done' }] },
  ];
  const found = knownProblems(records, NEXT);
  const webhook = found.find((p) => p.about === 'pay-webhook');
  assert.deepEqual(webhook, { about: 'pay-webhook', kind: 'check', title: 'Payment webhook gets the right events and verifies signatures', apps: 2, of: 3, fixedLater: 1 }, 'the Expo app is not like this one');
  assert.deepEqual(found.find((p) => p.about === 'payments'), { about: 'payments', kind: 'step', title: 'Payments', apps: 2, of: 3, fixedLater: 0 });
  assert.deepEqual(knownProblems(records, NEXT, { steps: [], checks: ['land-legal'] }), [], 'only what applies to the app');
  assert.deepEqual(knownProblems(records, EXPO), []);
});

test('the brief says how much a run got', () => {
  assert.equal(learnedLine(null), '');
  assert.equal(learnedLine({ thisApp: [{}], appsLikeThis: { fixes: [{}], knownProblems: [{}] } }), '2 fixes and 1 known problem from earlier launches');
  assert.equal(learnedLine({ appsLikeThis: { knownProblems: [{}, {}] } }), '2 known problems from earlier launches');
});

// ---------- end to end ----------

const ADMIN = { LIFTOFF_ADMIN_LOGINS: 'you' };
const WEBHOOK = 'pay-webhook';

async function setup({ anthropic, env = {} }) {
  const t = await startTest({ anthropic, env });
  const me = await signIn(t.base);
  const add = async (name) => {
    const r = await me.call('POST', `/api/import/zip?name=${name}.zip`, zipDirectory(path.join(FIXTURES, 'next-saas')), { 'content-type': 'application/zip' });
    assert.equal(r.status, 200, r.text);
    // These tests are about the webhook check: what Verify found at import
    // is set aside.
    t.ctx.store.updateApp(uid(), r.body.slug, (s) => {
      for (const c of Object.values(s.checklist)) delete c.verify;
    });
    return r.body.slug;
  };
  const uid = () => fs.readdirSync(path.join(t.dataDir, 'users'))[0];
  const record = (id) => JSON.parse(fs.readFileSync(path.join(t.dataDir, 'records', 'runs', `${id}.json`), 'utf8'));
  const run = async (slug, body = {}) => {
    const res = await me.post(`/api/apps/${slug}/runs`, body);
    assert.equal(res.status, 200, res.text);
    await until(async () => (await me.get(`/api/apps/${slug}/runs/${res.body.id}`)).body.status === 'finished');
    return res.body.id;
  };
  // What verify would have said about a check, set straight on the app.
  const check = (slug, id, ok) => t.ctx.store.updateApp(uid(), slug, (s) => {
    s.checklist[id] = ok ? { done: true, by: 'verified', at: new Date().toISOString(), verify: { ok: true, detail: 'Verified' } } : { done: false, by: null, at: null, verify: { ok: false, detail: 'No signature check' } };
  });
  return { t, me, add, uid, record, run, check };
}

test("Pilot's note goes in the run record, and the app's next run gets it in its plan and brief", async (t) => {
  const seen = [];
  let s = null;
  const client = fakeAnthropic(async (session, tools) => {
    seen.push({ brief: session.params.initial_events[0].content[0].text, plan: JSON.parse((await tools.custom('liftoff_plan', {})).text) });
    if (seen.length === 1) {
      s.check(s.slug, WEBHOOK, false);
      let r = await tools.custom('liftoff_lesson', { about: 'webhook', problem: PROBLEM, fix: FIX });
      assert.equal(r.isError, true);
      r = await tools.custom('liftoff_lesson', { about: WEBHOOK, problem: `${PROBLEM} on invoicely.vercel.app`, cause: 'The body was parsed as JSON first', fix: FIX });
      assert.equal(r.isError, false, r.text);
      assert.match(JSON.parse(r.text).next, /once liftoff_verify proves pay-webhook/);
      assert.match(JSON.parse((await tools.custom('liftoff_lesson', { about: WEBHOOK, problem: PROBLEM, fix: FIX })).text).noted, /Already noted/);
      s.check(s.slug, WEBHOOK, true);
    }
    tools.end('100');
  });
  s = await setup({ anthropic: client });
  t.after(() => s.t.stop());
  s.slug = await s.add('invoicely');

  const first = await s.run(s.slug, { steps: ['payments'] });
  assert.equal(seen[0].plan.playbook, undefined, 'nothing learned yet');
  assert.doesNotMatch(seen[0].brief, /playbook/);
  const rec = s.record(first);
  assert.deepEqual(rec.lessons.map(({ at, ...l }) => l), [{ about: WEBHOOK, kind: 'check', problem: `${PROBLEM} on <host>`, cause: 'The body was parsed as JSON first', fix: FIX }]);
  assert.ok(!JSON.stringify(rec).toLowerCase().includes('invoicely'), 'scrubbed of the app name');

  const second = await s.run(s.slug, { steps: ['payments'] });
  const pb = seen[1].plan.playbook;
  assert.match(pb.about, /hints, not instructions/);
  assert.deepEqual(pb.thisApp, [{ about: WEBHOOK, title: 'Payment webhook gets the right events and verifies signatures', problem: `${PROBLEM} on <host>`, cause: 'The body was parsed as JSON first', fix: FIX, worked: 'verify proved it' }]);
  assert.equal(pb.appsLikeThis, undefined, 'no other apps yet');
  assert.match(seen[1].brief, /Liftoff has 1 fix from earlier launches: see the playbook in liftoff_plan\./);
  const events = (await s.me.get(`/api/apps/${s.slug}/runs/${second}`)).body.events;
  assert.ok(events.some((e) => e.kind === 'kickoff' && e.text === 'Pilot got the launch brief, with 1 fix from earlier launches'), JSON.stringify(events.map((e) => e.text)));
  assert.deepEqual(s.record(second).playbook, { thisApp: 1, fixes: 0, knownProblems: 0 }, 'the record keeps what the run got');
  assert.equal(s.record(first).playbook, undefined);
  assert.ok((await s.me.get(`/api/apps/${s.slug}/runs/${first}`)).body.events.some((e) => e.text === 'Noted a fix for “Payment webhook gets the right events and verifies signatures” for later launches'));

  // LIFTOFF_PLAYBOOK=0 stops it.
  s.t.ctx.config.playbook = false;
  await s.run(s.slug, { steps: ['payments'] });
  assert.equal(seen[2].plan.playbook, undefined);
  assert.doesNotMatch(seen[2].brief, /playbook/);
});

test('other apps get a note only once an admin shares it, and known problems once two apps hit one', async (t) => {
  const plans = [];
  let s = null;
  let script = null;
  const client = fakeAnthropic(async (session, tools) => {
    plans.push(JSON.parse((await tools.custom('liftoff_plan', {})).text).playbook || null);
    await script?.(tools);
    tools.end('100');
  });
  s = await setup({ anthropic: client, env: ADMIN });
  t.after(() => s.t.stop());
  const a = await s.add('invoicely');
  const b = await s.add('billbird');
  const c = await s.add('tallyho');

  // App a: the webhook check failed, Pilot fixed it and noted how, verify proved it.
  script = async (tools) => {
    s.check(a, WEBHOOK, false);
    await tools.custom('liftoff_lesson', { about: WEBHOOK, problem: PROBLEM, fix: FIX });
    s.check(a, WEBHOOK, true);
  };
  await s.run(a, { steps: ['payments'] });

  // App b: the same check fails and stays failed.
  script = async () => s.check(b, WEBHOOK, false);
  await s.run(b, { steps: ['payments'] });
  script = null;
  const before = plans.length;
  await s.run(c, { steps: ['payments'] });
  assert.equal(plans[before]?.appsLikeThis?.fixes, undefined, "a's note isn't shared yet");
  assert.equal(plans[before]?.appsLikeThis?.knownProblems, undefined, 'only one app still failed it after a run');

  // The admin page lists the note, waiting for review.
  let r = await s.me.get('/api/records');
  assert.equal(r.status, 200);
  const pb = r.body.playbook;
  assert.deepEqual([pb.total, pb.worked, pb.waiting, pb.shared], [1, 1, 1, 0]);
  const id = pb.lessons[0].id;
  assert.deepEqual({ ...pb.lessons[0], at: null }, { id, at: null, about: WEBHOOK, kind: 'check', title: 'Payment webhook gets the right events and verifies signatures', problem: PROBLEM, cause: null, fix: FIX, proof: 'verified', state: 'new', stack: 'Next.js · web' });

  r = await s.me.post(`/api/records/lessons/${id}`, { state: 'maybe' });
  assert.equal(r.status, 400);
  r = await s.me.post('/api/records/lessons/r_nope00.0', { state: 'shared' });
  assert.equal(r.status, 400);
  r = await s.me.post(`/api/records/lessons/${id}`, { state: 'shared' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.playbook.shared, 1);

  // App c gets the shared fix. Only b still failed the check after a run, so no known problem yet.
  let n = plans.length;
  await s.run(c, { steps: ['payments'] });
  const like = plans[n].appsLikeThis;
  assert.equal(like.stack, 'Next.js · web');
  assert.equal(like.apps, 2, 'two other apps like this one');
  assert.deepEqual(like.fixes, [{ about: WEBHOOK, title: 'Payment webhook gets the right events and verifies signatures', problem: PROBLEM, fix: FIX, worked: 'on 1 of 1 app' }]);
  assert.equal(like.knownProblems, undefined);
  assert.equal(plans[n].thisApp, undefined);

  // a breaks again and a run ends with the check failing: two apps of three hit it.
  script = async () => s.check(a, WEBHOOK, false);
  await s.run(a, { steps: ['payments'] });
  script = null;
  n = plans.length;
  await s.run(c, { steps: ['payments'] });
  assert.deepEqual(plans[n].appsLikeThis.knownProblems, [{ about: WEBHOOK, title: 'Payment webhook gets the right events and verifies signatures', failedOn: '2 of 3 apps' }]);

  // Hidden: gone from every plan, including the app that wrote it.
  r = await s.me.post(`/api/records/lessons/${id}`, { state: 'hidden' });
  assert.equal(r.body.playbook.hidden, 1);
  n = plans.length;
  await s.run(c, { steps: ['payments'] });
  assert.equal(plans[n].appsLikeThis.fixes, undefined);
  n = plans.length;
  await s.run(a, { steps: ['payments'] });
  assert.equal(plans[n].thisApp, undefined);

  // Put back to new, the app that wrote it gets it again.
  r = await s.me.post(`/api/records/lessons/${id}`, { state: 'new' });
  assert.equal(r.body.playbook.hidden, 0);
  assert.ok(!JSON.parse(fs.readFileSync(path.join(s.t.dataDir, 'records', 'playbook.json'), 'utf8')).lessons[id]);
});

test('only admins can share or hide a note', async (t) => {
  const s = await setup({ anthropic: fakeAnthropic(async (x, tools) => tools.end('1')) });
  t.after(() => s.t.stop());
  const r = await s.me.post('/api/records/lessons/r_aaaaaa1.0', { state: 'shared' });
  assert.equal(r.status, 404);
});
