// Payment events Stripe couldn't deliver to an app's webhook (pay-delivery):
// asked every hour for watched apps that sell through Stripe, an incident and
// a Slack alert the first time it's seen, closed once Stripe delivers again,
// and "Alerts for failed webhooks and failed payments" proven by Liftoff
// itself while it watches with somewhere to send alerts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { alertText } from '../lib/alerts.mjs';
import { FIXTURES, signIn, startTest } from './helpers.mjs';

const MIN = 60_000;
const LIVE = 'https://invoicely.app';
const SLACK = 'https://hooks.slack.com/services/T000AAAA/B000BBBB/abcdefghijklmnopqrstuvwx';

// The live site, Slack, and the user's Stripe test account.
function fakeWorld(clock) {
  const world = { hooks: [], failed: [], eventsStatus: 200, eventCalls: 0 };
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  world.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host === 'hooks.slack.com') {
      world.hooks.push(JSON.parse(opts.body).text);
      return new Response('ok');
    }
    if (u.host === 'api.stripe.com') {
      if (u.pathname === '/v1/balance') return json({ object: 'balance' });
      if (u.pathname === '/v1/webhook_endpoints') return json({ data: [{ id: 'we_1', status: 'enabled', url: `${LIVE}/api/stripe/webhook`, enabled_events: ['*'] }] });
      if (u.pathname === '/v1/events') {
        world.eventCalls++;
        if (world.eventsStatus !== 200) return json({ error: {} }, world.eventsStatus);
        // Which events are old enough is lib/verify.mjs's business (test/money.test.mjs).
        assert.equal(u.searchParams.get('delivery_success'), 'false');
        return json({ data: world.failed, has_more: false });
      }
      return json({ data: [] });
    }
    if (u.host !== 'invoicely.app' && u.host !== 'www.invoicely.app') return new Response('nope', { status: 404 });
    if (u.protocol === 'http:') return new Response(null, { status: 301, headers: { location: `https://invoicely.app${u.pathname}` } });
    if (u.pathname === '/api/stripe/webhook') return new Response('bad signature', { status: 400 });
    return new Response('<title>Invoicely</title><h1>Invoices</h1>');
  };
  world.fail = (type, minutesAgo) => world.failed.push({ id: `evt_${world.failed.length}`, type, created: Math.floor((clock.t - minutesAgo * MIN) / 1000) });
  return world;
}

async function setup() {
  const clock = { t: Date.parse('2026-11-29T12:00:00Z') };
  const world = fakeWorld(clock);
  const probes = {
    cert: async () => ({ validTo: new Date(clock.t + 90 * 86_400_000).toISOString(), issuer: 'R3', trusted: true, problem: null }),
    domain: async () => new Date(clock.t + 300 * 86_400_000).toISOString(),
  };
  const t = await startTest({ safeFetch: world.fetch, watch: { now: () => clock.t, probes } });
  const me = await signIn(t.base);
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'), { prefix: 'next-saas/' });
  const slug = (await me.call('POST', '/api/import/zip?name=next-saas.zip', zip, { 'content-type': 'application/zip' })).body.slug;
  const later = (ms) => { clock.t += ms; };
  const app = async () => (await me.get(`/api/apps/${slug}`)).body;
  const item = async (id) => (await app()).checklist.find((c) => c.id === id);
  return { t, me, world, clock, slug, later, app, item, w: t.ctx.watch };
}

test('every hour Liftoff asks Stripe what it couldn’t deliver, and an undelivered order is news right away', async () => {
  const { t, me, world, slug, later, app, item, w } = await setup();
  try {
    await me.post('/api/accounts/stripe', { values: { STRIPE_SECRET_KEY: 'sk_test_watch' } });
    await me.post('/api/me/alerts', { url: SLACK });
    await me.post(`/api/apps/${slug}/live`, { url: LIVE });

    // The first pass is the daily check, which asks about deliveries too.
    await w.runDue();
    let v = (await app()).cloud.watch;
    assert.equal(v.delivery.ok, true, JSON.stringify(v.delivery));
    assert.equal(v.delivery.everyMinutes, 60);
    assert.equal((await item('pay-delivery')).done, true);
    assert.equal((await item('pay-delivery')).by, 'verified');
    // Watching deliveries with a Slack channel to tell: the alerts item is proven.
    let alerts = await item('pay-alerts');
    assert.equal(alerts.by, 'verified');
    assert.match(alerts.verify.detail, /every hour about payment events the webhook didn't take, and alerts you in Slack/);
    const calls = world.eventCalls;

    // Not due again for an hour.
    later(30 * MIN);
    await w.runDue();
    assert.equal(world.eventCalls, calls);

    // An order's checkout.session.completed fails, 20 minutes before the next hourly check.
    later(10 * MIN);
    world.fail('checkout.session.completed', 0);
    later(20 * MIN);
    const sent = world.hooks.length;
    await w.runDue();
    assert.equal(world.eventCalls, calls + 1, 'only the delivery check ran, not every check');
    v = (await app()).cloud.watch;
    assert.equal(v.delivery.ok, false);
    const open = v.incidents.open.find((i) => i.key === 'delivery');
    assert.ok(open, JSON.stringify(v.incidents));
    assert.equal(open.title, 'Payment events aren’t reaching the webhook');
    assert.match(open.detail, /couldn't deliver 1 event to your webhook since 2026-11-29 \(test mode\): checkout\.session\.completed/);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(world.hooks.length, sent + 1);
    assert.match(world.hooks.at(-1), /^Liftoff alert: Invoicely: Stripe couldn't deliver 1 event to your webhook/);
    assert.equal((await item('pay-delivery')).done, false);
    assert.ok((await app()).log.some((l) => /Payment events aren’t reaching the webhook/.test(l.msg)));

    // Still failing an hour later: the same incident, no second alert.
    later(60 * MIN);
    await w.runDue();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(world.hooks.length, sent + 1);

    // Stripe delivers it at last.
    world.failed = [];
    later(60 * MIN);
    await w.runDue();
    await new Promise((r) => setTimeout(r, 20));
    v = (await app()).cloud.watch;
    assert.ok(!v.incidents.open.some((i) => i.key === 'delivery'));
    assert.match(world.hooks.at(-1), /^Liftoff: Invoicely: Stripe is delivering payment events to the webhook again\./);

    // Without a channel to tell, Liftoff no longer vouches for the alerts.
    await me.del('/api/me/alerts');
    await me.post(`/api/apps/${slug}/verify`);
    alerts = await item('pay-alerts');
    assert.equal(alerts.done, false);
    assert.match(alerts.verify.detail, /turn on watching with a Slack or Discord channel/);
  } finally {
    await t.stop();
  }
});

test('a key that can’t read events, and an app that doesn’t sell through Stripe, aren’t asked every hour', async () => {
  const { t, me, world, slug, later, app, w } = await setup();
  try {
    await me.post(`/api/apps/${slug}/live`, { url: LIVE });
    await w.runDue();
    // No Stripe at all: nothing to ask, and nothing on the card.
    assert.equal((await app()).cloud.watch.delivery, null);
    assert.equal(world.eventCalls, 0);

    await me.post('/api/accounts/stripe', { values: { STRIPE_SECRET_KEY: 'rk_test_limited' } });
    world.eventsStatus = 403;
    later(61 * MIN);
    await w.runDue();
    const v = (await app()).cloud.watch;
    assert.equal(v.delivery.ok, null);
    assert.match(v.delivery.detail, /can't read events: give it Read on Events/);
    assert.ok(!v.incidents.open.some((i) => i.key === 'delivery'), "a check that can't run isn't an incident");
  } finally {
    await t.stop();
  }
});

test('the alert words for a delivery incident', () => {
  const app = { name: 'Bakery' };
  const incident = { kind: 'delivery', key: 'delivery', title: 'Payment events aren’t reaching the webhook', detail: "Stripe couldn't deliver 2 events to your webhook since 2026-11-28: checkout.session.completed ×2. Stripe retries for up to 3 days, then stops.", openedAt: '2026-11-29T10:00:00Z', closedAt: '2026-11-29T12:00:00Z' };
  assert.equal(alertText(app, { type: 'opened', incident }, 'https://x/#bakery'), "Liftoff alert: Bakery: Stripe couldn't deliver 2 events to your webhook since 2026-11-28: checkout.session.completed ×2. Stripe retries for up to 3 days, then stops.\nhttps://x/#bakery");
  assert.equal(alertText(app, { type: 'closed', incident }, 'https://x/#bakery'), 'Liftoff: Bakery: Stripe is delivering payment events to the webhook again.\nhttps://x/#bakery');
});

// An app that sells through Paddle: Liftoff asks Paddle instead, every hour,
// about notifications its destination for the app hasn't taken.
test('Paddle apps are watched the same way: Paddle’s notifications that need a retry are news, and say Paddle', async () => {
  const clock = { t: Date.parse('2026-11-29T12:00:00Z') };
  const world = { hooks: [], failed: [], notificationCalls: 0 };
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  const fetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host === 'hooks.slack.com') {
      world.hooks.push(JSON.parse(opts.body).text);
      return new Response('ok');
    }
    if (u.host === 'sandbox-api.paddle.com') {
      if (u.pathname === '/notification-settings') return json({ data: [{ id: 'ntfset_1', type: 'url', active: true, destination: `${LIVE}/api/paddle/webhook`, subscribed_events: [{ name: 'transaction.completed' }] }] });
      if (u.pathname === '/notifications' && u.searchParams.get('status') === 'needs_retry,failed') {
        world.notificationCalls++;
        assert.equal(u.searchParams.get('notification_setting_id'), 'ntfset_1');
        return json({ data: world.failed, meta: { pagination: { has_more: false } } });
      }
      return json({ data: [] });
    }
    if (u.host !== 'invoicely.app' && u.host !== 'www.invoicely.app') return new Response('nope', { status: 404 });
    if (u.protocol === 'http:') return new Response(null, { status: 301, headers: { location: `https://invoicely.app${u.pathname}` } });
    if (u.pathname === '/api/paddle/webhook') return new Response('bad signature', { status: 401 });
    return new Response('<title>Invoicely</title><h1>Invoices</h1>');
  };
  const probes = {
    cert: async () => ({ validTo: new Date(clock.t + 90 * 86_400_000).toISOString(), issuer: 'R3', trusted: true, problem: null }),
    domain: async () => new Date(clock.t + 300 * 86_400_000).toISOString(),
  };
  const t = await startTest({ safeFetch: fetch, watch: { now: () => clock.t, probes } });
  try {
    const me = await signIn(t.base);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paddle-app-'));
    fs.mkdirSync(path.join(dir, 'app/pricing'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'invoicely', dependencies: { next: '15.1.0', react: '19.0.0', '@paddle/paddle-node-sdk': '1.0.0' } }));
    fs.writeFileSync(path.join(dir, 'app/page.tsx'), 'export default function Home() { return <h1>Invoices</h1> }');
    fs.writeFileSync(path.join(dir, 'app/pricing/page.tsx'), 'export default function Pricing() { return <h1>Pro: $12 a month</h1> }');
    const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zipDirectory(dir, { prefix: 'invoicely/' }), { 'content-type': 'application/zip' })).body.slug;
    await me.post(`/api/apps/${slug}/profile`, { feature: 'payments', on: true });
    const app = async () => (await me.get(`/api/apps/${slug}`)).body;
    // Paddle not connected yet: nothing to ask.
    await me.post(`/api/apps/${slug}/live`, { url: LIVE });
    assert.equal((await app()).cloud.watch.delivery, null);

    await me.post('/api/accounts/paddle', { values: { PADDLE_API_KEY: 'pdl_sdbx_apikey_01watch' } });
    await me.post('/api/me/alerts', { url: SLACK });
    await t.ctx.watch.runDue();
    let v = (await app()).cloud.watch;
    assert.equal(v.delivery?.from, 'Paddle', JSON.stringify(v.delivery));
    assert.equal(v.delivery.ok, true, JSON.stringify(v.delivery));
    const item = async (id) => (await app()).checklist.find((c) => c.id === id);
    assert.equal((await item('pay-delivery')).by, 'verified');
    assert.match((await item('pay-alerts')).verify.detail, /^Liftoff asks Paddle every hour/);

    // A transaction.completed Paddle couldn't deliver: an incident and an alert, in Paddle's words.
    world.failed = [{ id: 'ntf_1', type: 'transaction.completed', status: 'needs_retry', occurred_at: new Date(clock.t - 30 * MIN).toISOString() }];
    clock.t += 61 * MIN;
    await t.ctx.watch.runDue();
    await new Promise((r) => setTimeout(r, 20));
    v = (await app()).cloud.watch;
    assert.equal(v.delivery.ok, false);
    assert.match(world.hooks.at(-1), /^Liftoff alert: Invoicely: Paddle couldn't deliver 1 event to your webhook since 2026-11-29 \(sandbox\): transaction\.completed\. Paddle is still retrying\./);

    // Delivered at last.
    world.failed = [];
    clock.t += 61 * MIN;
    await t.ctx.watch.runDue();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(world.hooks.at(-1), /^Liftoff: Invoicely: Paddle is delivering payment events to the webhook again\./);
    assert.ok(world.notificationCalls >= 3);
  } finally {
    await t.stop();
  }
});
