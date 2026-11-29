// Checks Liftoff proves itself can't be ticked by hand: only Verify (or the
// code scan) ticks them. Old ticks by hand are taken back, on Verify and once
// when the server starts. The checks Liftoff can't prove stay the owner's to tick.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { sweepHandTicks } from '../lib/tools.mjs';
import { dropHandTicks } from '../../lib/verify.mjs';
import { FIXTURES, signIn, startTest, tmpDir } from './helpers.mjs';

const item = (app, id) => app.checklist.find((c) => c.id === id);

async function withApp(t, dir = path.join(FIXTURES, 'next-saas')) {
  const srv = await startTest({ safeFetch: async () => new Response('', { status: 404 }) });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  const zip = zipDirectory(dir);
  const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
  const uid = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'dev-user.json'), 'utf8')).uid;
  return { srv, me, slug, uid };
}

test('dropHandTicks takes back ticks by hand and by Claude, and keeps proof and code findings', () => {
  const state = {
    checklist: {
      'host-deploy': { done: true, by: 'you', at: '2026-11-28T00:00:00Z' },
      'pay-e2e': { done: true, by: 'claude', at: '2026-11-28T00:00:00Z' },
      'sec-keys': { done: true, by: 'verified', at: '2026-11-28T00:00:00Z' },
      'land-legal': { done: true, by: 'auto', at: '2026-11-28T00:00:00Z' },
      'sec-confirm': { done: true, by: 'you', at: '2026-11-28T00:00:00Z' },
      'land-page': { done: false, by: null, at: null },
    },
  };
  const provable = (id) => id !== 'sec-confirm';
  assert.deepEqual(dropHandTicks(state, provable), ['host-deploy', 'pay-e2e']);
  assert.deepEqual(state.checklist['host-deploy'], { done: false, by: null, at: null });
  assert.equal(state.checklist['sec-keys'].by, 'verified');
  assert.equal(state.checklist['land-legal'].by, 'auto');
  assert.equal(state.checklist['sec-confirm'].by, 'you', 'a check Liftoff can’t prove stays ticked');
  assert.deepEqual(dropHandTicks(state, provable), [], 'nothing twice');
});

test('a check Liftoff proves has no tick by hand; the others do', async (t) => {
  const { me, slug } = await withApp(t);
  let r = await me.get(`/api/apps/${slug}`);
  assert.equal(item(r.body, 'host-deploy').proves, true);
  assert.equal(item(r.body, 'sec-keys').proves, true);
  assert.equal(item(r.body, 'sec-confirm').proves, false);

  r = await me.post(`/api/apps/${slug}/checklist/host-deploy`, { done: true });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /^Liftoff checks this itself\. Press Verify\.$/);
  r = await me.get(`/api/apps/${slug}`);
  assert.equal(item(r.body, 'host-deploy').done, false);

  // Unticking stays allowed: it never claims more than is true.
  r = await me.post(`/api/apps/${slug}/checklist/host-deploy`, { done: false });
  assert.equal(r.status, 200);

  r = await me.post(`/api/apps/${slug}/checklist/sec-confirm`, { done: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(item(r.body, 'sec-confirm').by, 'you');
});

test('the purchase flow test of an app that sells through Stripe is proven, even before Stripe is connected', async (t) => {
  // The same app, with Stripe in its code.
  const dir = tmpDir();
  fs.cpSync(path.join(FIXTURES, 'next-saas'), dir, { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  pkg.dependencies.stripe = '17.0.0';
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  const { me, slug } = await withApp(t, dir);
  let r = await me.get(`/api/apps/${slug}`);
  assert.equal(item(r.body, 'pay-e2e').proves, true);
  r = await me.post(`/api/apps/${slug}/checklist/pay-e2e`, { done: true });
  assert.equal(r.status, 400);
  r = await me.post(`/api/apps/${slug}/verify`);
  assert.equal(item(r.body, 'pay-e2e').verify.ok, null);
  assert.equal(item(r.body, 'pay-e2e').verify.detail, 'Stripe not connected', 'says what it waits on');
});

test('Verify takes back old ticks by hand on checks it proves, and says so', async (t) => {
  const { srv, me, slug, uid } = await withApp(t);
  srv.ctx.store.updateApp(uid, slug, (s) => {
    s.checklist['host-deploy'] = { done: true, by: 'you', at: new Date().toISOString() };
    s.checklist['sec-confirm'] = { done: true, by: 'you', at: new Date().toISOString() };
  });
  const r = await me.post(`/api/apps/${slug}/verify`);
  assert.equal(r.status, 200, r.text);
  assert.equal(item(r.body, 'host-deploy').done, false, 'no live address, so nothing proved it');
  assert.equal(item(r.body, 'host-deploy').verify.detail, 'no live URL recorded yet');
  assert.equal(item(r.body, 'sec-confirm').by, 'you');
  assert.ok(r.body.log.some((l) => /1 hand tick removed: Liftoff proves that check/.test(l.msg)));
});

test('ticks by hand from before are taken back once when the server starts', async (t) => {
  const { srv, slug, uid } = await withApp(t);
  srv.ctx.store.updateApp(uid, slug, (s) => {
    s.checklist['host-deploy'] = { done: true, by: 'you', at: new Date().toISOString() };
    s.checklist['land-page'] = { done: true, by: 'you', at: new Date().toISOString() };
    s.checklist['sec-confirm'] = { done: true, by: 'you', at: new Date().toISOString() };
  });
  assert.equal(sweepHandTicks(srv.ctx), 2);
  const s = srv.ctx.store.loadApp(uid, slug);
  assert.equal(s.checklist['host-deploy'].done, false);
  assert.equal(s.checklist['land-page'].done, false);
  assert.equal(s.checklist['sec-confirm'].done, true);
  assert.match(s.log.at(-1).msg, /2 hand ticks removed: Liftoff proves those/);
  assert.equal(sweepHandTicks(srv.ctx), 0, 'nothing left the second time');
});

test('readiness counts only what Liftoff proved; ticks on your own checklist are counted apart, and Verify leaves them', async (t) => {
  const { me, slug } = await withApp(t);
  let r = await me.get(`/api/apps/${slug}`);
  const before = r.body;
  const proven = before.checklist.filter((c) => c.proves);
  const own = before.checklist.filter((c) => !c.proves);
  assert.ok(own.length > 0 && proven.length > 0);
  assert.equal(before.checksTotal, proven.length, 'readiness is out of the checks Liftoff proves');
  assert.equal(before.ownTotal, own.length);

  r = await me.post(`/api/apps/${slug}/checklist/sec-confirm`, { done: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.checksDone, before.checksDone, 'a tick by hand doesn’t move readiness');
  assert.equal(r.body.checksTotal, before.checksTotal);
  assert.equal(r.body.ownDone, before.ownDone + 1, 'it shows on your own checklist');

  r = await me.post(`/api/apps/${slug}/verify`);
  assert.equal(r.status, 200, r.text);
  assert.equal(item(r.body, 'sec-confirm').done, true, 'Verify leaves your own ticks as you set them');
  assert.equal(item(r.body, 'sec-confirm').verify, undefined, 'and doesn’t check them');
  assert.equal(r.body.checksDone, r.body.checklist.filter((c) => c.proves && c.done && (c.by === 'verified' || c.by === 'auto')).length);
});

test('a check the code scan reads is proven too: no tick by hand, and the refusal says to rescan', async (t) => {
  // The same app, selling through Stripe, with a webhook that says OK when saving the order fails.
  const dir = tmpDir();
  fs.cpSync(path.join(FIXTURES, 'next-saas'), dir, { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  pkg.dependencies.stripe = '17.0.0';
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  fs.mkdirSync(path.join(dir, 'app/api/stripe/webhook'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app/api/stripe/webhook/route.ts'), `import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
export async function POST(req: Request) {
  const event = stripe.webhooks.constructEvent(await req.text(), req.headers.get('stripe-signature')!, process.env.WHSEC!);
  if (event.type === 'checkout.session.completed') {
    try {
      await saveOrder(event.data.object);
    } catch (e) {
      console.error('order failed', e);
    }
  }
  return Response.json({ received: true });
}
async function saveOrder(o: any) {}
`);
  const { me, slug } = await withApp(t, dir);
  let r = await me.get(`/api/apps/${slug}`);
  const retry = item(r.body, 'pay-hook-retry');
  assert.ok(retry, 'the webhook checks apply');
  assert.equal(retry.verify?.ok, false, retry.verify?.detail);
  assert.equal(retry.proves, true, 'the scan read it, so Liftoff proves it');
  r = await me.post(`/api/apps/${slug}/checklist/pay-hook-retry`, { done: true });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /^Liftoff checks this in your code\. Fix it, then Rescan\.$/);
});

test('the checks Liftoff now reads on the site, in the code and in services are proven too; a code check says to rescan', async (t) => {
  const { me, slug } = await withApp(t);
  let r = await me.get(`/api/apps/${slug}`);
  for (const id of ['land-support', 'land-cta', 'grow-kit', 'auth-delete']) {
    assert.equal(item(r.body, id)?.proves, true, `${id} is proven`);
  }
  assert.equal(item(r.body, 'sec-spend').proves, false, 'a spend cap stays your own');

  r = await me.post(`/api/apps/${slug}/checklist/land-support`, { done: true });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /^Liftoff checks this itself\. Press Verify\.$/);
  r = await me.post(`/api/apps/${slug}/checklist/grow-kit`, { done: true });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /^Liftoff checks this in your code\. Fix it, then Rescan\.$/);
  r = await me.post(`/api/apps/${slug}/checklist/sec-spend`, { done: true });
  assert.equal(r.status, 200, r.text);

  r = await me.post(`/api/apps/${slug}/verify`);
  assert.equal(item(r.body, 'land-support').verify.detail, 'no live URL recorded yet', 'it waits on the live address');
  assert.equal(item(r.body, 'grow-kit').verify.ok, false, item(r.body, 'grow-kit').verify.detail);
});
