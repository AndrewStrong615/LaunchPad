// Event copies for Lemon Squeezy and PayPal (lib/copies.mjs): Liftoff adds
// its own webhook next to the app's, with the same events, gets a signed
// copy of each one, and the app's webhook checks in for each it handled.
// An event with a copy and no check-in didn't reach the app: the delivery
// check fails and the hourly watch alerts, as for Stripe. Off removes
// Liftoff's webhook. No network: the services are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { eventKey } from '../lib/copies.mjs';
import { signIn, startTest } from './helpers.mjs';

const MIN = 60_000;
const SLACK = 'https://hooks.slack.com/services/T000AAAA/B000BBBB/abcdefghijklmnopqrstuvwx';
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const CHECKIN = "await fetch(process.env.LIFTOFF_CHECKIN_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event), signal: AbortSignal.timeout(3000) }).catch(() => {});";

function appZip(name, deps, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, dependencies: { next: '15.2.4', react: '19.0.0', ...deps } }));
  for (const [rel, body] of Object.entries({ 'app/page.tsx': `export default function Home() { return <h1>${name}</h1> }`, ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return zipDirectory(dir, { prefix: `${name}/` });
}

async function setup(world, zip, name) {
  // Copies arrive on Liftoff's clock, an hour behind verify's: old enough to count.
  const clock = { t: Date.now() - 60 * MIN };
  const probes = { cert: async () => ({ validTo: new Date(Date.now() + 90 * 86_400_000).toISOString(), issuer: 'R3', trusted: true, problem: null }), domain: async () => new Date(Date.now() + 300 * 86_400_000).toISOString() };
  const t = await startTest({ safeFetch: world.fetch, watch: { now: () => clock.t, probes } });
  const me = await signIn(t.base);
  const slug = (await me.call('POST', `/api/import/zip?name=${name}.zip`, zip, { 'content-type': 'application/zip' })).body.slug;
  const app = async () => (await me.get(`/api/apps/${slug}`)).body;
  const item = async (id) => (await app()).checklist.find((c) => c.id === id);
  // Posts from Lemon Squeezy's or PayPal's servers and the app's: no cookie, no origin.
  const hook = (p, body, headers = {}) => fetch(`${t.base}${p}`, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });
  return { t, me, slug, app, item, hook, clock };
}

test('Lemon Squeezy: Liftoff adds its own webhook, takes signed copies and check-ins, and catches an event that never reached the app', async () => {
  const world = { calls: [], made: null, deleted: [], hooks: [] };
  world.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const M = (opts.method || 'GET').toUpperCase();
    if (u.host === 'hooks.slack.com') {
      world.hooks.push(JSON.parse(opts.body).text);
      return new Response('ok');
    }
    if (u.host === 'api.lemonsqueezy.com') {
      world.calls.push(`${M} ${u.pathname}`);
      if (u.pathname === '/v1/webhooks' && M === 'GET') return json({ data: [{ type: 'webhooks', id: '3', attributes: { store_id: 77, url: 'https://inkwell.app/api/lemon/webhook', events: ['order_created', 'subscription_updated'], test_mode: true } }] });
      if (u.pathname === '/v1/webhooks' && M === 'POST') {
        world.made = JSON.parse(opts.body);
        return json({ data: { type: 'webhooks', id: '9', attributes: world.made.data.attributes } }, 201);
      }
      if (u.pathname === '/v1/webhooks/9' && M === 'DELETE') {
        world.deleted.push('9');
        return new Response(null, { status: 204 });
      }
      return json({ data: [] });
    }
    if (u.host === 'inkwell.app') {
      if (u.protocol === 'http:') return new Response(null, { status: 301, headers: { location: `https://inkwell.app${u.pathname}` } });
      return new Response('<title>Inkwell</title><h1>Inkwell</h1>');
    }
    return new Response('nope', { status: 404 });
  };
  const zip = appZip('inkwell', { '@lemonsqueezy/lemonsqueezy.js': '4.0.0' }, {
    'app/api/lemon/webhook/route.ts': `import crypto from 'node:crypto';
export async function POST(req: Request) {
  const raw = await req.text();
  const digest = crypto.createHmac('sha256', process.env.LEMONSQUEEZY_WEBHOOK_SECRET!).update(raw).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(req.headers.get('x-signature') || ''))) return new Response('bad', { status: 401 });
  const event = JSON.parse(raw);
  if (event.meta.event_name === 'order_created') await grant(event.data.attributes.user_email);
  ${CHECKIN}
  return new Response('ok');
}`,
  });
  const { t, me, slug, app, item, hook, clock } = await setup(world, zip, 'inkwell');
  try {
    // Not connected, then no live address: it says what's missing first.
    let v = (await app()).cloud.copies;
    assert.equal(v.provider, 'lemonsqueezy');
    assert.equal(v.on, false);
    assert.equal(v.connected, false);
    assert.equal((await item('pay-delivery')).proves, false, 'the owner ticks it while copies are off');
    let r = await me.post(`/api/apps/${slug}/watch/copies`, { on: true });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Connect Lemon Squeezy/);
    await me.post('/api/accounts/lemonsqueezy', { values: { LEMONSQUEEZY_API_KEY: 'eyJ0eXAiOiJKV1QifQ.eyJraXQiOiJmYWtlIn0.ZmFrZWZha2VmYWtl' } });
    r = await me.post(`/api/apps/${slug}/watch/copies`, { on: true });
    assert.match(r.body.error, /live address first/);
    await me.post(`/api/apps/${slug}/live`, { url: 'https://inkwell.app' });

    // On: a webhook of Liftoff's own, same store, events and mode as the app's.
    r = await me.post(`/api/apps/${slug}/watch/copies`, { on: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const attrs = world.made.data.attributes;
    const id = attrs.url.match(/\/hooks\/copy\/(dw_[\w-]{20})$/)?.[1];
    assert.ok(id, attrs.url);
    assert.ok(attrs.url.startsWith(t.base));
    assert.deepEqual(attrs.events, ['order_created', 'subscription_updated']);
    assert.equal(attrs.test_mode, true);
    assert.equal(world.made.data.relationships.store.data.id, '77');
    v = r.body.cloud.copies;
    assert.equal(v.on, true);
    assert.equal(v.checkinUrl, `${t.base}/hooks/handled/${id}`);
    const delivery = r.body.checklist.find((c) => c.id === 'pay-delivery');
    assert.equal(delivery.proves, true);
    assert.equal(delivery.verify.ok, true, delivery.verify.detail);
    assert.match(delivery.verify.detail, /^no payment events from Lemon Squeezy since/);

    // Copies must carry Liftoff's signature.
    const event = (n) => ({ meta: { event_name: 'order_created', test_mode: true }, data: { type: 'orders', id: String(n), attributes: { user_email: `buyer${n}@example.com`, updated_at: '2026-11-30T10:00:00Z' } } });
    const sign = (raw) => crypto.createHmac('sha256', attrs.secret).update(raw).digest('hex');
    const send = (ev, sig) => {
      const raw = JSON.stringify(ev);
      return hook(`/hooks/copy/${id}`, raw, { 'x-signature': sig ?? sign(raw) });
    };
    assert.equal((await send(event(1), 'ab'.repeat(32))).status, 401);
    assert.equal((await send(event(1))).status, 200);
    assert.equal((await send(event(1))).status, 200, 'a retry is the same copy');
    assert.equal((await send(event(2))).status, 200);
    // The app checks in for the first only.
    assert.equal((await hook(`/hooks/handled/${id}`, JSON.stringify(event(1)))).status, 200);
    assert.equal((await hook(`/hooks/handled/${id}`, '{"hello":1}')).status, 400);
    assert.equal((await hook('/hooks/handled/dw_aaaaaaaaaaaaaaaaaaaa', JSON.stringify(event(1)))).status, 404);
    // Only keys are kept, not what the event said.
    const kept = fs.readFileSync(path.join(t.ctx.store.appDir(t.ctx.store.listUsers()[0], slug), 'copies.json'), 'utf8');
    assert.doesNotMatch(kept, /buyer1@example\.com/);
    assert.equal(eventKey('lemonsqueezy', event(1)), 'order_created:orders:1:2026-11-30T10:00:00Z');

    // A quarter of an hour on, the one never checked in for counts as missed.
    v = (await app()).cloud.copies;
    assert.deepEqual([v.copies, v.checkedIn, v.missed], [2, 1, 0]);
    clock.t += 20 * MIN;
    v = (await app()).cloud.copies;
    assert.deepEqual([v.copies, v.checkedIn, v.missed], [2, 1, 1]);
    r = await me.post(`/api/apps/${slug}/verify`, {});
    const d = r.body.checklist.find((c) => c.id === 'pay-delivery');
    assert.equal(d.verify.ok, false);
    assert.match(d.verify.detail, /^1 payment event Lemon Squeezy sent since \d{4}-\d\d-\d\d didn't reach the app: order_created\. Resend it from the webhook page in Lemon Squeezy/);

    // The hourly watch alerts about it, naming Lemon Squeezy.
    await me.post('/api/me/alerts', { url: SLACK });
    await t.ctx.watch.runDue();
    await new Promise((res) => setTimeout(res, 20));
    const w = (await app()).cloud.watch;
    assert.equal(w.delivery?.from, 'Lemon Squeezy', JSON.stringify(w.delivery));
    assert.equal(w.delivery.ok, false);
    assert.ok(world.hooks.some((x) => /^Liftoff alert: Inkwell: 1 payment event Lemon Squeezy sent/.test(x)), world.hooks.join('\n'));

    // Off: Liftoff's webhook is removed, the address stops answering, and the proof goes back.
    r = await me.post(`/api/apps/${slug}/watch/copies`, { on: false });
    assert.deepEqual(world.deleted, ['9']);
    assert.equal(r.body.cloud.copies.on, false);
    assert.equal((await send(event(3))).status, 404);
    const after = r.body.checklist.find((c) => c.id === 'pay-delivery');
    assert.equal(after.proves, false);
    assert.equal(after.done, false);
  } finally {
    await t.stop();
  }
});

test('PayPal: copies are checked by PayPal itself, and the sandbox keys make test purchases count', async () => {
  const world = { made: null, verified: [] };
  world.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const M = (opts.method || 'GET').toUpperCase();
    if (u.host === 'api-m.paypal.com' && u.pathname === '/v1/oauth2/token') return json({ error: 'invalid_client' }, 401);
    if (u.host === 'api-m.sandbox.paypal.com') {
      if (u.pathname === '/v1/oauth2/token') return json({ access_token: 'A21', expires_in: 32400 });
      if (u.pathname === '/v1/notifications/webhooks' && M === 'GET') return json({ webhooks: [{ id: 'WH-APP', url: 'https://tipjar.app/api/paypal/webhook', event_types: [{ name: 'PAYMENT.CAPTURE.COMPLETED' }] }] });
      if (u.pathname === '/v1/notifications/webhooks' && M === 'POST') {
        world.made = JSON.parse(opts.body);
        return json({ id: 'WH-LIFTOFF', ...world.made }, 201);
      }
      if (u.pathname === '/v1/notifications/verify-webhook-signature') {
        const b = JSON.parse(opts.body);
        world.verified.push(b.webhook_id);
        return json({ verification_status: b.transmission_sig === 'good' ? 'SUCCESS' : 'FAILURE' });
      }
    }
    if (u.host === 'tipjar.app') return new Response('<title>Tip Jar</title>');
    return new Response('nope', { status: 404 });
  };
  const zip = appZip('tipjar', { '@paypal/react-paypal-js': '8.8.0' }, {
    'app/api/paypal/order/route.ts': "export async function POST() { return fetch(`${process.env.PAYPAL_API}/v2/checkout/orders`, { method: 'POST', body: JSON.stringify({ intent: 'CAPTURE', purchase_units: [] }) }) }",
    'app/api/paypal/webhook/route.ts': `export async function POST(req: Request) {
  const event = await req.json();
  const check = await fetch(\`\${process.env.PAYPAL_API}/v1/notifications/verify-webhook-signature\`, { method: 'POST', body: JSON.stringify({ webhook_id: process.env.PAYPAL_WEBHOOK_ID, webhook_event: event }) }).then((r) => r.json());
  if (check.verification_status !== 'SUCCESS') return new Response('bad', { status: 400 });
  if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') await thank(event.resource);
  ${CHECKIN}
  return new Response('ok');
}`,
  });
  const { t, me, slug, app, item, hook } = await setup(world, zip, 'tipjar');
  try {
    await me.post('/api/accounts/paypal', { values: { PAYPAL_CLIENT_ID: 'AYkitFakeClientId0001', PAYPAL_CLIENT_SECRET: 'EKkitFakeSecret0001' } });
    await me.post(`/api/apps/${slug}/live`, { url: 'https://tipjar.app' });
    let r = await me.post(`/api/apps/${slug}/watch/copies`, { on: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(world.made.event_types, [{ name: 'PAYMENT.CAPTURE.COMPLETED' }]);
    const id = world.made.url.match(/(dw_[\w-]{20})$/)[1];
    assert.equal(r.body.cloud.copies.mode, 'sandbox');

    const ev = { id: 'WH-8XJ', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'CAP-1' } };
    const headers = (sig) => ({ 'paypal-transmission-id': 't1', 'paypal-transmission-sig': sig, 'paypal-transmission-time': '2026-11-30T10:00:00Z', 'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api.sandbox.paypal.com/cert' });
    assert.equal((await hook(`/hooks/copy/${id}`, JSON.stringify(ev), headers('forged'))).status, 401);
    assert.equal((await hook(`/hooks/copy/${id}`, JSON.stringify(ev), headers('good'))).status, 200);
    assert.deepEqual(world.verified, ['WH-LIFTOFF', 'WH-LIFTOFF'], 'checked against Liftoff’s own webhook');
    assert.equal((await hook(`/hooks/handled/${id}`, JSON.stringify(ev))).status, 200);

    r = await me.post(`/api/apps/${slug}/verify`, {});
    const pick = (x) => r.body.checklist.find((c) => c.id === x);
    assert.equal(pick('pay-delivery').verify.ok, true, pick('pay-delivery').verify.detail);
    assert.match(pick('pay-delivery').verify.detail, /^every payment event PayPal sent since .* reached the app \(1 event\)/);
    assert.equal(pick('pay-e2e').proves, true);
    assert.equal(pick('pay-e2e').verify.ok, true, pick('pay-e2e').verify.detail);
    assert.match(pick('pay-e2e').verify.detail, /reached the app \(PAYMENT\.CAPTURE\.COMPLETED\)$/);
    assert.equal((await item('pay-e2e')).by, 'verified');
    assert.equal((await app()).cloud.copies.checkedIn, 1);
  } finally {
    await t.stop();
  }
});
