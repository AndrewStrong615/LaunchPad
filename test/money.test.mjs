// Payments that aren't subscriptions, and what happens when a payment's
// follow-up goes wrong: reading the payment webhook's code (lib/money.mjs),
// one-time orders in the Stripe checks, and the events Stripe couldn't
// deliver (pay-delivery). No network: fetch is faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-money-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';
for (const k of ['STRIPE_SECRET_KEY', 'STRIPE_LIVE_SECRET_KEY']) delete process.env[k];

const { readMoney, checksFrom } = await import('../lib/money.mjs');
const { applyScan, storeScan, walk } = await import('../lib/scan.mjs');
const { applyVerify, canProve, runVerify } = await import('../lib/verify.mjs');
const { checklistFor } = await import('../lib/catalog.mjs');
const state = await import('../lib/state.mjs');

let n = 0;
function makeApp(files) {
  const dir = path.join(tmp, `app${n++}`);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return dir;
}
const scan = (dir) => Object.fromEntries(checksFrom(readMoney(dir, walk(dir))).map((f) => [f.id, f]));

// Routes match on "METHOD url-prefix"; the longest prefix wins.
function fakeFetch(routes, calls = []) {
  return async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    calls.push({ method, url: String(url) });
    const key = Object.keys(routes).filter((k) => {
      const [m, prefix] = k.split(' ');
      return m === method && String(url).startsWith(prefix);
    }).sort((a, b) => b.length - a.length)[0];
    if (!key) return new Response('not found', { status: 404 });
    const r = routes[key];
    const v = typeof r === 'function' ? r(url, opts) : r;
    if (v instanceof Response) return v.clone();
    return new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

const NEXT = { next: '15', react: '19', stripe: '17' };

// A bakery's order flow, the way it often comes out: one-time Checkout with
// prices from the menu, and a webhook that logs failures and answers OK.
const BAKERY = {
  'package.json': { name: 'bakery', dependencies: { ...NEXT, '@supabase/supabase-js': '2' } },
  'app/page.tsx': 'export default function Menu() { return <h1>Fresh bread</h1> }',
  'app/api/checkout/route.ts': `import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
export async function POST(req: Request) {
  const { items } = await req.json();
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: items.map((i: any) => ({ quantity: i.qty, price_data: { currency: 'usd', unit_amount: i.cents, product_data: { name: i.name } } })),
    success_url: 'https://bakery.example/thanks',
  });
  return Response.json({ url: session.url });
}`,
  'app/api/stripe/webhook/route.ts': `import Stripe from 'stripe';
import { saveOrder } from '@/lib/orders';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
export async function POST(req: Request) {
  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, req.headers.get('stripe-signature')!, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch (err) {
    return new Response('bad signature', { status: 400 });
  }
  if (event.type === 'checkout.session.completed') {
    try {
      await saveOrder(event.data.object);
    } catch (e) {
      console.error('order failed', e);
    }
  }
  return Response.json({ received: true });
}`,
  'lib/orders.ts': `import { createClient } from '@supabase/supabase-js';
const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_KEY!);
export async function saveOrder(session: any) {
  await supabase.from('orders').insert({ id: session.id, total: session.amount_total });
  // send it to the kitchen
  await fetch(\`\${process.env.POS_URL}/v2/orders\`, { method: 'POST', body: JSON.stringify({ ref: session.id }) });
}`,
};

test('the bakery webhook: logs a failed order, tells Stripe OK, and waits on the POS forever', () => {
  const dir = makeApp(BAKERY);
  const m = readMoney(dir, walk(dir));
  assert.equal(m.subscriptions, false, 'mode: payment is a one-time order');
  assert.equal(m.priceData, true);
  assert.deepEqual(m.paths.sort(), ['app/api/stripe/webhook/route.ts', 'lib/orders.ts'], 'the webhook and what it imports through @/');

  const by = scan(dir);
  assert.equal(by['pay-hook-found'].ok, true);
  assert.equal(by['pay-hook-retry'].ok, false);
  assert.match(by['pay-hook-retry'].detail, /route\.ts:15 catches the error and carries on/);
  assert.match(by['pay-hook-retry'].detail, /lib\/orders\.ts:4 saves to "orders" without checking the answer/);
  assert.match(by['pay-hook-retry'].detail, /Stripe hears OK and won't try again/);
  assert.equal(by['pay-hook-alert'].ok, false);
  assert.match(by['pay-hook-alert'].detail, /route\.ts:15 only writes the failure to the log, so nobody is told/);
  assert.equal(by['pay-hook-calls'].ok, false);
  assert.match(by['pay-hook-calls'].detail, /lib\/orders\.ts:6 calls the service at POS_URL with no time limit/);
  assert.match(by['pay-hook-calls'].detail, /doesn't check the answer from the service at POS_URL/);
});

test('a best-effort analytics call that reports to Sentry doesn’t fail the retry check', () => {
  const hook = (tried) => makeApp({
    'package.json': { name: 'habits', dependencies: { ...NEXT, '@sentry/nextjs': '9', 'posthog-node': '5' } },
    'app/api/stripe/webhook/route.js': `import * as Sentry from '@sentry/nextjs';
import { trackServer } from '@/lib/analytics-server';
export async function POST(req) {
  const event = stripe.webhooks.constructEvent(await req.text(), req.headers.get('stripe-signature'), process.env.STRIPE_WEBHOOK_SECRET);
  try {
    const { error } = await admin.from('subscriptions').upsert({ id: 1 });
    if (error) throw error;
  } catch (e) {
    Sentry.captureException(e);
    return Response.json({ error: 'failed' }, { status: 500 });
  }
  try {
    ${tried}
  } catch (e) {
    Sentry.captureException(e);
  }
  return Response.json({ received: true });
}`,
  });
  let by = scan(hook("await trackServer(userId, 'upgraded_to_pro', { plan: 'pro' }, sub.id);"));
  assert.equal(by['pay-hook-retry'].ok, true, by['pay-hook-retry'].detail);
  // The same catch around real work still carries on.
  by = scan(hook("await admin.from('profiles').update({ pro: true }); await trackServer(userId, 'upgraded_to_pro');"));
  assert.equal(by['pay-hook-retry'].ok, false);
  assert.match(by['pay-hook-retry'].detail, /route\.js:14 catches the error and carries on/);
});

test('a webhook that fails loudly, reports to Sentry and gives the POS 5 seconds passes', () => {
  const dir = makeApp({
    'package.json': { name: 'good', dependencies: { ...NEXT, '@sentry/nextjs': '9' } },
    'src/app/api/webhooks/stripe/route.ts': `import Stripe from 'stripe';
import * as Sentry from '@sentry/nextjs';
import { sendToKitchen } from '../../../../lib/kitchen';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
export async function POST(req: Request) {
  const sig = req.headers.get('stripe-signature');
  let event;
  try {
    event = await stripe.webhooks.constructEventAsync(await req.text(), sig!, process.env.WHSEC!);
  } catch {
    return new Response('bad signature', { status: 400 });
  }
  try {
    if (event.type === 'checkout.session.completed') await sendToKitchen(event.data.object.id);
  } catch (e) {
    Sentry.captureException(e);
    return new Response('try again', { status: 500 });
  }
  return Response.json({ received: true });
}`,
    'src/lib/kitchen.ts': `export async function sendToKitchen(id: string) {
  const res = await fetch('https://connect.squareup.com/v2/orders', { method: 'POST', body: id, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(\`Square answered \${res.status}\`);
}`,
  });
  const by = scan(dir);
  for (const id of ['pay-hook-found', 'pay-hook-retry', 'pay-hook-alert', 'pay-hook-calls']) assert.equal(by[id].ok, true, `${id}: ${by[id].detail}`);
  assert.match(by['pay-hook-alert'].detail, /failures are reported \(src\/app\/api\/webhooks\/stripe\/route\.ts:16\)/);
  assert.match(by['pay-hook-calls'].detail, /connect\.squareup\.com have a time limit and check the answer/);
});

test('errors that reach the framework count as a retry, and an installed tracker as the alert', () => {
  const dir = makeApp({
    'package.json': { name: 'plain', dependencies: { express: '5', stripe: '17', '@sentry/node': '9' } },
    'server/webhook.js': `const express = require('express');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
module.exports = express.Router().post('/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.WHSEC);
  } catch (err) {
    return res.status(400).send(\`Webhook Error: \${err.message}\`);
  }
  await markPaid(event.data.object);
  res.json({ received: true });
});`,
  });
  const by = scan(dir);
  assert.equal(by['pay-hook-retry'].ok, true, by['pay-hook-retry'].detail);
  assert.equal(by['pay-hook-alert'].ok, true);
  assert.match(by['pay-hook-alert'].detail, /Sentry is installed/);
  assert.equal(by['pay-hook-calls'].detail, 'the webhook calls no other services');

  // Without the tracker, Stripe still retries, but nobody hears about it.
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'plain', dependencies: { express: '5', stripe: '17' } }));
  const bare = scan(dir);
  assert.equal(bare['pay-hook-alert'].ok, false);
  assert.match(bare['pay-hook-alert'].detail, /nothing in the webhook reports a failure: Stripe tries again, but nobody is told/);
});

test('an `if (error)` that only logs, and a promise .catch, carry on as if nothing happened', () => {
  const dir = makeApp({
    'package.json': { name: 'sb', dependencies: { ...NEXT } },
    'pages/api/webhook.ts': `import Stripe from 'stripe';
import { buffer } from 'micro';
export default async function handler(req, res) {
  const event = new Stripe(process.env.SK).webhooks.constructEvent(await buffer(req), req.headers['stripe-signature'], process.env.WH);
  const { error } = await db.from('orders').upsert({ id: event.id });
  if (error) console.log('could not save', error);
  notifyKitchen(event).catch(() => {});
  return res.status(200).json({ received: true });
}`,
  });
  const by = scan(dir);
  assert.equal(by['pay-hook-retry'].ok, false);
  assert.match(by['pay-hook-retry'].detail, /webhook\.ts:6 sees the error and carries on; pages\/api\/webhook\.ts:7 drops a failed promise/);
  assert.equal(by['pay-hook-alert'].ok, false);
  assert.match(by['pay-hook-alert'].detail, /only writes the failure to the log, and pages\/api\/webhook\.ts:7 drops it without a word/);
});

test('a checkout with no webhook loses the order when the buyer closes the tab', () => {
  const dir = makeApp({
    'package.json': { name: 'nohook', dependencies: { ...NEXT } },
    'app/api/buy/route.ts': `import Stripe from 'stripe';
export async function POST() {
  const s = await new Stripe(process.env.SK!).checkout.sessions.create({ mode: 'subscription', line_items: [{ price: 'price_1', quantity: 1 }], success_url: 'https://x.app/ok' });
  return Response.json({ url: s.url });
}`,
  });
  const f = checksFrom(readMoney(dir, walk(dir)));
  assert.deepEqual(f.map((x) => x.id), ['pay-hook-found'], 'the other checks need a webhook to read');
  assert.equal(f[0].ok, false);
  assert.match(f[0].detail, /opens a checkout \(app\/api\/buy\/route\.ts:3\) but nothing handles Stripe's webhook/);
  assert.equal(readMoney(dir, walk(dir)).subscriptions, true);

  // No payment code at all: nothing to say, so the items stay open.
  const none = makeApp({ 'package.json': { name: 'none', dependencies: { next: '15' } }, 'app/page.tsx': 'export default () => null' });
  assert.deepEqual(checksFrom(readMoney(none, walk(none))), []);
});

test('the store scan carries the webhook findings, and an older app gets the new items', () => {
  const dir = makeApp(BAKERY);
  const s = state.initProject(dir);
  // As if the app was read before these checks existed.
  for (const id of ['pay-delivery', 'pay-hook-found', 'pay-hook-retry', 'pay-hook-alert', 'pay-hook-calls']) delete s.checklist[id];
  const findings = storeScan(dir, s);
  assert.ok(findings.some((f) => f.id === 'pay-hook-retry' && f.ok === false));
  applyScan(s, findings);
  assert.equal(s.checklist['pay-hook-found'].done, true);
  assert.equal(s.checklist['pay-hook-found'].by, 'verified');
  assert.equal(s.checklist['pay-hook-retry'].done, false);
  assert.match(s.checklist['pay-hook-retry'].verify.detail, /won't try again/);
  // The new checks are for web apps that take payments.
  const ids = (platforms, features) => checklistFor(platforms, features).map((c) => c.id);
  assert.ok(ids(['web']).includes('pay-hook-alert'));
  assert.ok(!ids(['ios']).includes('pay-hook-alert'));
  assert.ok(!ids(['web'], { payments: false }).includes('pay-delivery'));
});

// ---------- one-time orders in the Stripe checks ----------

const WEBHOOK = (events, url = 'https://bakery.example/api/stripe/webhook') => ({ data: [{ id: 'we_1', status: 'enabled', url, enabled_events: events }] });

test('a shop selling one-time orders passes the price and webhook checks without subscriptions', async () => {
  const dir = makeApp(BAKERY);
  const s = state.initProject(dir);
  s.liveUrl = 'https://bakery.example';
  const routes = {
    'GET https://api.stripe.com/v1/prices': { data: [] },
    'GET https://api.stripe.com/v1/webhook_endpoints': WEBHOOK(['checkout.session.completed']),
    'POST https://bakery.example/api/stripe/webhook': new Response('bad signature', { status: 400 }),
  };
  const run = (r = routes) => runVerify(s, { env: { STRIPE_SECRET_KEY: 'sk_test_x' }, files: walk(dir), only: ['pay-products', 'pay-webhook'], fetch: fakeFetch(r) }).then((x) => Object.fromEntries(x.map((y) => [y.id, y])));
  let by = await run();
  assert.equal(by['pay-products'].ok, true, by['pay-products'].detail);
  assert.match(by['pay-products'].detail, /sets its prices at checkout \(price_data\)/);
  assert.equal(by['pay-webhook'].ok, true, by['pay-webhook'].detail);

  // Menu items as one-time prices in Stripe count too.
  by = await run({ ...routes, 'GET https://api.stripe.com/v1/prices': { data: [{ id: 'price_loaf', type: 'one_time' }, { id: 'price_box', type: 'one_time' }] } });
  assert.equal(by['pay-products'].detail, '2 active prices');
});

test('an app whose code says nothing keeps the subscription rules, unless Stripe only sells one-time prices', async () => {
  const dir = makeApp({ 'package.json': { name: 'quiet', dependencies: { ...NEXT } }, 'app/pricing/page.tsx': 'export default () => null' });
  const s = state.initProject(dir);
  s.liveUrl = 'https://quiet.example';
  const run = (prices, events) => runVerify(s, {
    env: { STRIPE_SECRET_KEY: 'sk_test_x' },
    files: walk(dir),
    only: ['pay-products', 'pay-webhook'],
    fetch: fakeFetch({
      'GET https://api.stripe.com/v1/prices': { data: prices },
      'GET https://api.stripe.com/v1/webhook_endpoints': WEBHOOK(events, 'https://quiet.example/api/stripe/webhook'),
      'POST https://quiet.example/api/stripe/webhook': new Response('no', { status: 400 }),
    }),
  }).then((x) => Object.fromEntries(x.map((y) => [y.id, y])));

  let by = await run([], ['checkout.session.completed']);
  assert.equal(by['pay-products'].ok, false);
  assert.equal(by['pay-products'].detail, 'no active recurring prices in Stripe');
  assert.match(by['pay-webhook'].detail, /missing customer\.subscription\.updated, customer\.subscription\.deleted/);

  by = await run([{ id: 'price_m', type: 'recurring', recurring: { interval: 'month' } }, { id: 'price_once', type: 'one_time' }], ['*']);
  assert.equal(by['pay-products'].detail, '1 active recurring price, 1 one-time');
  assert.equal(by['pay-webhook'].ok, true);

  by = await run([{ id: 'price_once', type: 'one_time' }], ['checkout.session.completed']);
  assert.equal(by['pay-products'].ok, true);
  assert.equal(by['pay-webhook'].ok, true, 'one-time prices only: a shop');
});

test('code that sells subscriptions without recurring prices in Stripe fails, and PaymentIntents need payment_intent.succeeded', async () => {
  const dir = makeApp({
    'package.json': { name: 'subs', dependencies: { ...NEXT } },
    'app/api/checkout/route.ts': "export const x = (s) => s.checkout.sessions.create({ mode: 'subscription' });",
  });
  const s = state.initProject(dir);
  let [r] = await runVerify(s, { env: { STRIPE_SECRET_KEY: 'sk_test_x' }, files: walk(dir), only: ['pay-products'], fetch: fakeFetch({ 'GET https://api.stripe.com/v1/prices': { data: [{ id: 'p', type: 'one_time' }] } }) });
  assert.equal(r.ok, false);
  assert.match(r.detail, /only 1 one-time price, and the app sells subscriptions/);

  const pi = makeApp({
    'package.json': { name: 'pi', dependencies: { ...NEXT } },
    'app/api/pay/route.ts': "export const x = (s) => s.paymentIntents.create({ amount: 500, currency: 'usd' });",
  });
  const s2 = state.initProject(pi);
  s2.liveUrl = 'https://bakery.example';
  [r] = await runVerify(s2, { env: { STRIPE_SECRET_KEY: 'sk_test_x' }, files: walk(pi), only: ['pay-webhook'], fetch: fakeFetch({ 'GET https://api.stripe.com/v1/webhook_endpoints': WEBHOOK(['checkout.session.completed']) }) });
  assert.equal(r.detail, 'webhook is missing payment_intent.succeeded');
});

// ---------- events Stripe couldn't deliver ----------

test('pay-delivery: Stripe events the webhook never took, counted by type, after a quarter of an hour', async () => {
  const dir = makeApp(BAKERY);
  const s = state.initProject(dir);
  s.liveUrl = 'https://bakery.example';
  const now = Date.parse('2026-11-29T12:00:00Z');
  const ev = (type, hoursAgo) => ({ id: `evt_${type}_${hoursAgo}`, type, created: Math.floor((now - hoursAgo * 3_600_000) / 1000) });
  const calls = [];
  const routes = (failed, endpoints) => fakeFetch({
    'GET https://api.stripe.com/v1/webhook_endpoints': endpoints || WEBHOOK(['checkout.session.completed', 'charge.refunded']),
    'GET https://api.stripe.com/v1/events': { data: failed, has_more: false },
  }, calls);
  const check = async (failed, { key = 'sk_test_x', endpoints } = {}) => (await runVerify(s, { env: { STRIPE_SECRET_KEY: key }, only: ['pay-delivery'], fetch: routes(failed, endpoints), now }))[0];

  let r = await check([]);
  assert.equal(r.ok, true);
  assert.equal(r.detail, 'Stripe delivered every event to your webhook in the last 7 days (test mode)');
  const q = new URL(calls.find((c) => c.url.includes('/v1/events')).url);
  assert.equal(q.searchParams.get('delivery_success'), 'false');
  assert.equal(Number(q.searchParams.get('created[lte]')), Math.floor((now - 15 * 60_000) / 1000), 'events younger than 15 minutes may still be on their way');
  assert.equal(Number(q.searchParams.get('created[gte]')), Math.floor(now / 1000) - 7 * 86_400);

  r = await check([ev('checkout.session.completed', 30), ev('checkout.session.completed', 2), ev('charge.refunded', 5), ev('invoice.paid', 1)]);
  assert.equal(r.ok, false);
  assert.equal(r.detail, "Stripe couldn't deliver 3 events to your webhook since 2026-11-28 (test mode): checkout.session.completed ×2, charge.refunded. In test mode Stripe retries only a few times.");

  // Live key: real orders, and Stripe's three days of retries.
  r = await check([ev('checkout.session.completed', 1)], { key: 'rk_live_x' });
  assert.match(r.detail, /^Stripe couldn't deliver 1 event to your webhook since 2026-11-29: checkout\.session\.completed\. Stripe retries for up to 3 days, then stops\.$/);

  // Another app's webhook on the same account listens for the same events: Stripe doesn't say which failed.
  r = await check([ev('checkout.session.completed', 1)], { endpoints: { data: [...WEBHOOK(['checkout.session.completed']).data, { id: 'we_2', status: 'enabled', url: 'https://other.example/hook', enabled_events: ['*'] }] } });
  assert.match(r.detail, /Another webhook on this Stripe account listens for these too/);

  // No webhook for this app yet: pay-webhook says so, this one just can't tell.
  r = await check([ev('checkout.session.completed', 1)], { endpoints: { data: [] } });
  assert.equal(r.ok, null);
  assert.match(r.detail, /no enabled Stripe webhook points at bakery\.example/);

  // A restricted key without Events.
  r = (await runVerify(s, { env: { STRIPE_SECRET_KEY: 'rk_test_x' }, only: ['pay-delivery'], now, fetch: fakeFetch({ 'GET https://api.stripe.com/v1/webhook_endpoints': WEBHOOK(['*']), 'GET https://api.stripe.com/v1/events': new Response('{}', { status: 403 }) }) }))[0];
  assert.equal(r.ok, null);
  assert.match(r.detail, /can't read events: give it Read on Events/);

  // Proven from Stripe's, Paddle's or Polar's records; Lemon Squeezy's are the owner's to tick.
  assert.equal(canProve(s, 'pay-delivery', { uses: { payments: 'stripe' } }), true);
  assert.equal(canProve(s, 'pay-delivery', { uses: { payments: 'paddle' } }), true);
  assert.equal(canProve(s, 'pay-delivery', { uses: { payments: 'lemonsqueezy' } }), false);
  // The bakery's Stripe webhook is still in the code: Stripe is asked too, and isn't connected.
  r = (await runVerify(s, { env: {}, only: ['pay-delivery'], uses: { payments: 'lemonsqueezy' }, fetch: fakeFetch({}) }))[0];
  assert.equal(r.ok, null);
  assert.equal(r.detail, 'Stripe not connected');

  // A new check runs, and lands, on an app read before it existed.
  delete s.checklist['pay-delivery'];
  const results = await runVerify(s, { env: { STRIPE_SECRET_KEY: 'sk_test_x' }, only: ['pay-delivery'], fetch: routes([]), now });
  applyVerify(s, results);
  assert.equal(s.checklist['pay-delivery'].by, 'verified');
});
