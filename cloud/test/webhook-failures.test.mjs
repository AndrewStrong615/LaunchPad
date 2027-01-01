// When Liftoff's own Stripe webhook can't finish a payment event: it says so,
// so Stripe sends the event again, and the admins hear about it. Liftoff's
// Stripe account is a fake here: nothing real is charged.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { HttpError } from '../lib/http.mjs';
import { userEnv } from '../lib/accounts.mjs';
import { signIn, startTest } from './helpers.mjs';

const WHSEC = 'whsec_test_liftoff_webhook_secret';
const ENV = { LIFTOFF_STRIPE_SECRET_KEY: 'sk_test_liftoff_own_account', LIFTOFF_STRIPE_WEBHOOK_SECRET: WHSEC };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const SLUG = 'my-app';

async function setup(stripe) {
  const t = await startTest({ env: ENV, fetch: async (url, opts) => stripe(new URL(url), opts) });
  await signIn(t.base);
  const [uid] = t.ctx.store.listUsers();
  const told = [];
  t.ctx.guard.alertAdmins = (text) => told.push(text);
  const hook = async (type, object, sig = null) => {
    const raw = JSON.stringify({ id: 'evt_1', type, data: { object } });
    const at = Math.floor(Date.now() / 1000);
    const signature = sig || `t=${at},v1=${crypto.createHmac('sha256', WHSEC).update(`${at}.${raw}`).digest('hex')}`;
    return (await fetch(`${t.base}/billing/stripe-webhook`, { method: 'POST', body: raw, headers: { 'stripe-signature': signature } })).status;
  };
  return { t, uid, billing: t.ctx.billing, told, hook };
}
const paid = (uid) => ({ id: 'cs_test_abc123abc123', status: 'complete', payment_status: 'paid', payment_intent: 'pi_test_abc123abc123', amount_total: 9900, currency: 'usd', metadata: { kind: 'launch_pass', uid, slug: SLUG } });

test('a pass’s credit that Stripe couldn’t add is tried again when the event comes back, once', async () => {
  let status = 500;
  let added = 0;
  const s = await setup((u) => {
    if (!u.pathname.endsWith('/balance_transactions')) return json({}, 404);
    if (status !== 200) return json({ error: { message: 'busy' } }, status);
    added++;
    return json({ id: 'cbtxn_1' });
  });
  try {
    const session = paid(s.uid);
    s.billing.save(s.uid, {
      passes: {}, sessions: [], customer: 'cus_test_1',
      pro: { [SLUG]: { sub: 'sub_test_1', status: 'active', plan: 'watch', usd: 9, periodEnd: new Date(Date.now() + 10 * 86_400_000).toISOString() } },
    });
    assert.equal(await s.hook('checkout.session.completed', session), 502, 'Stripe hears it failed');
    assert.ok(s.billing.pass(s.uid, SLUG), 'the pass stands all the same');
    assert.equal(s.told.length, 1);
    assert.match(s.told[0], /A payment event from Stripe wasn’t handled \(checkout\.session\.completed, evt_1\)/);
    // Stripe tries again and it still fails: no second message within the hour.
    assert.equal(await s.hook('checkout.session.completed', session), 502);
    assert.equal(s.told.length, 1);
    status = 200;
    assert.equal(await s.hook('checkout.session.completed', session), 200);
    assert.equal(await s.hook('checkout.session.completed', session), 200);
    assert.equal(added, 1);
    assert.equal(s.billing.load(s.uid).passes[SLUG].paid.length, 1);
    assert.equal(s.billing.load(s.uid).passes[SLUG].paid[0].credit.usd, 9);
  } finally {
    await s.t.stop();
  }
});

test('a credit Stripe refuses for good doesn’t come back for three days, and the admins are told', async () => {
  const s = await setup(() => json({ error: { message: 'No such customer' } }, 404));
  try {
    const session = paid(s.uid);
    s.billing.save(s.uid, {
      passes: {}, sessions: [], customer: 'cus_test_1',
      pro: { [SLUG]: { sub: 'sub_test_1', status: 'active', plan: 'watch', usd: 9, periodEnd: new Date(Date.now() + 10 * 86_400_000).toISOString() } },
    });
    assert.equal(await s.hook('checkout.session.completed', session), 200);
    assert.equal(s.told.length, 1);
    assert.match(s.told[0], /The credit for a Launch Pass bought on Watch didn’t go through/);
  } finally {
    await s.t.stop();
  }
});

test('a refund isn’t passed over when Stripe can’t say which invoice it was', async () => {
  let status = 503;
  const s = await setup((u) => {
    if (u.pathname.startsWith('/v1/charges/')) return json({ id: 'ch_test_abc123abc123', refunded: true, payment_intent: 'pi_test_abc123abc123' });
    if (u.pathname === '/v1/invoice_payments') return json({ error: { message: 'x' } }, status);
    return json({ data: [] });
  });
  try {
    assert.equal(await s.hook('charge.refunded', { id: 'ch_test_abc123abc123', object: 'charge' }), 502);
    status = 404; // an older API version, which doesn't know the address
    assert.equal(await s.hook('charge.refunded', { id: 'ch_test_abc123abc123', object: 'charge' }), 200);
  } finally {
    await s.t.stop();
  }
});

test('a run that won’t stop after a refund fails the event, after the rest is done', async () => {
  const s = await setup(() => json({}, 404));
  try {
    const stopped = [];
    s.t.ctx.runs.list = () => [{ id: 'r1', status: 'running' }, { id: 'r2', status: 'running' }];
    s.t.ctx.runs.stop = async (uid, slug, id) => {
      if (id === 'r1') throw new HttpError(502, 'no answer');
      stopped.push(id);
    };
    await assert.rejects(s.billing.passGone(s.uid, SLUG, 'webhook'), /no answer/);
    assert.deepEqual(stopped, ['r2']);
  } finally {
    await s.t.stop();
  }
});

test('a wrong signature is refused quietly, and a failed alert doesn’t change the answer', async () => {
  const s = await setup(() => json({}, 500));
  try {
    assert.equal(await s.hook('charge.refunded', { id: 'ch_test_abc123abc123', object: 'charge' }, 't=1,v1=00'), 400);
    assert.equal(s.told.length, 0, 'anyone can send one of those');
    s.t.ctx.guard.alertAdmins = () => { throw new Error('disk full'); };
    assert.equal(await s.hook('charge.refunded', { id: 'ch_test_abc123abc123', object: 'charge' }), 502);
  } finally {
    await s.t.stop();
  }
});

test('a saved key that can’t be read is left out, or thrown where work needs it', async () => {
  const store = { getSecrets: () => ({ accounts: { paypal: { values: { PAYPAL_CLIENT_ID: 'broken' } }, stripe: { values: { STRIPE_SECRET_KEY: 'fine' } } } }), decrypt: (b) => { if (b === 'broken') throw new Error('bad box'); return b; } };
  assert.deepEqual(userEnv(store, 'u'), { STRIPE_SECRET_KEY: 'fine' });
  assert.throws(() => userEnv(store, 'u', ['paypal'], { strict: true }), /bad box/);
  assert.deepEqual(userEnv(store, 'u', ['stripe'], { strict: true }), { STRIPE_SECRET_KEY: 'fine' });
});
