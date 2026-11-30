// The deep payment checks for the services beyond Stripe: Paddle, Polar,
// Lemon Squeezy and PayPal. Reading each one's webhook code for its
// signature check, test or sandbox keys left in the live app, and the events
// a service couldn't deliver (where its API shows them). Where an API can't
// show something, the check says so and never passes on a guess. No
// network: fetch is faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-payproviders-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';
for (const k of ['STRIPE_SECRET_KEY', 'STRIPE_LIVE_SECRET_KEY', 'PADDLE_API_KEY', 'POLAR_ACCESS_TOKEN', 'LEMONSQUEEZY_API_KEY', 'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET']) delete process.env[k];

const { readMoney, checksFrom } = await import('../lib/money.mjs');
const { walk } = await import('../lib/scan.mjs');
const { canProve, deliverySeller, runVerify } = await import('../lib/verify.mjs');
const { usesOf } = await import('../lib/catalog.mjs');
const { detectProject } = await import('../lib/detect.mjs');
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
const scan = (files) => {
  const dir = makeApp(files);
  return Object.fromEntries(checksFrom(readMoney(dir, walk(dir))).map((f) => [f.id, f]));
};

// Routes match on "METHOD url-prefix"; the longest prefix wins.
function fakeFetch(routes, calls = []) {
  return async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    calls.push({ method, url: String(url), headers: opts.headers || {}, body: opts.body });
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

const NOW = Date.parse('2026-11-30T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60_000).toISOString();

// A web app that takes payments, with its code and a live address.
function webApp(name, files, extra = {}) {
  const s = state.initProject(makeApp({ 'app/page.tsx': 'export default function Home() { return <h1>Hi</h1> }', ...files }));
  s.liveUrl = `https://${name}.app`;
  s.profile = { set: { payments: true } };
  return Object.assign(s, extra);
}
const by = async (s, only, opts) => Object.fromEntries((await runVerify(s, { only, now: NOW, files: walk(s.root), ...opts })).map((r) => [r.id, r]));

// ---------- detection ----------

test('PayPal is detected from its packages, and picked when it is the only payment service', () => {
  const d = detectProject(makeApp({ 'package.json': { name: 'pp', dependencies: { next: '15', '@paypal/react-paypal-js': '8' } } }));
  assert.equal(d.integrations.paypal, true);
  assert.deepEqual(d.payments, ['paypal']);
  assert.equal(usesOf({ integrations: d.integrations }).payments, 'paypal');
  assert.equal(usesOf({ integrations: { stripe: true, paypal: true } }).payments, 'stripe', 'Stripe stays first when both are in the code');
  const py = detectProject(makeApp({ 'requirements.txt': 'flask\npaypal-server-sdk==1.0\n', 'app.py': 'import flask' }));
  assert.equal(py.integrations.paypal, true);
});

// ---------- signature checks in the webhook's code ----------

const LEMON_GOOD = `import crypto from 'node:crypto';
export async function POST(req: Request) {
  const raw = await req.text();
  const hmac = crypto.createHmac('sha256', process.env.LEMONSQUEEZY_WEBHOOK_SECRET!);
  const digest = Buffer.from(hmac.update(raw).digest('hex'), 'utf8');
  const signature = Buffer.from(req.headers.get('x-signature') || '', 'utf8');
  if (!crypto.timingSafeEqual(digest, signature)) return new Response('bad', { status: 401 });
  const event = JSON.parse(raw);
  if (event.meta.event_name === 'order_created') await save(event);
  return Response.json({ ok: true });
}`;

test('Lemon Squeezy: an HMAC of the raw body compared with X-Signature passes; a parsed body, no comparison or no check fail', () => {
  let f = scan({ 'package.json': { name: 'l', dependencies: { '@lemonsqueezy/lemonsqueezy.js': '4' } }, 'app/api/lemon/route.ts': LEMON_GOOD });
  assert.equal(f['pay-hook-found'].detail, "app/api/lemon/route.ts handles Lemon Squeezy's events");
  assert.equal(f['pay-hook-signed'].ok, true, f['pay-hook-signed'].detail);
  assert.equal(f['pay-hook-signed'].detail, "app/api/lemon/route.ts:4 checks Lemon Squeezy's signature and refuses events that fail it");

  f = scan({ 'app/api/lemon/route.ts': LEMON_GOOD.replace('const raw = await req.text();', 'const body = await req.json(); const raw = JSON.stringify(body);').replace('hmac.update(raw)', 'hmac.update(JSON.stringify(body))') });
  assert.equal(f['pay-hook-signed'].ok, false);
  assert.match(f['pay-hook-signed'].detail, /:4 checks the signature on the parsed body, so every real Lemon Squeezy event fails: pass the raw body/);

  f = scan({ 'app/api/lemon/route.ts': LEMON_GOOD.replace("if (!crypto.timingSafeEqual(digest, signature)) return new Response('bad', { status: 401 });", 'console.log(digest.length + signature.length);') });
  assert.equal(f['pay-hook-signed'].ok, false);
  assert.match(f['pay-hook-signed'].detail, /works out Lemon Squeezy's signature but never compares it with X-Signature/);

  f = scan({ 'app/api/lemon/route.ts': LEMON_GOOD.replace("process.env.LEMONSQUEEZY_WEBHOOK_SECRET!", "'my-signing-secret-42'") });
  assert.match(f['pay-hook-signed'].detail, /signing secret is written in app\/api\/lemon\/route\.ts/);

  f = scan({ 'app/api/webhooks/lemon/route.ts': "export async function POST(req: Request) {\n  const event = await req.json();\n  if (event.meta.event_name === 'order_created') await grant(event);\n  return Response.json({ ok: true });\n}" });
  assert.equal(f['pay-hook-signed'].ok, false);
  assert.equal(f['pay-hook-signed'].detail, "app/api/webhooks/lemon/route.ts:3 handles order_created but never checks Lemon Squeezy's signature, so anyone could send a fake payment");
});

const PAYPAL_GOOD = `const BASE = process.env.PAYPAL_API_URL;
export async function POST(req: Request) {
  const event = await req.json();
  const h = req.headers;
  const res = await fetch(\`\${BASE}/v1/notifications/verify-webhook-signature\`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ auth_algo: h.get('paypal-auth-algo'), cert_url: h.get('paypal-cert-url'), transmission_id: h.get('paypal-transmission-id'), transmission_sig: h.get('paypal-transmission-sig'), transmission_time: h.get('paypal-transmission-time'), webhook_id: process.env.PAYPAL_WEBHOOK_ID, webhook_event: event }) });
  const { verification_status } = await res.json();
  if (verification_status !== 'SUCCESS') return new Response('bad', { status: 400 });
  if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') await save(event);
  return Response.json({ ok: true });
}`;

test('PayPal: asking PayPal to verify and reading SUCCESS passes; not reading the answer, or never asking, fails', () => {
  let f = scan({ 'app/api/paypal/webhook/route.ts': PAYPAL_GOOD });
  assert.equal(f['pay-hook-signed'].ok, true, f['pay-hook-signed'].detail);
  assert.equal(f['pay-hook-signed'].detail, "app/api/paypal/webhook/route.ts:5 checks PayPal's signature and refuses events that fail it");
  // The call back to PayPal itself isn't "another service" the order waits on.
  assert.equal(f['pay-hook-calls'].detail, 'the webhook calls no other services');

  f = scan({ 'app/api/paypal/webhook/route.ts': PAYPAL_GOOD.replace("  const { verification_status } = await res.json();\n  if (verification_status !== 'SUCCESS') return new Response('bad', { status: 400 });\n", '') });
  assert.equal(f['pay-hook-signed'].ok, false);
  assert.match(f['pay-hook-signed'].detail, /:5 asks PayPal to check the signature but never reads its answer/);

  f = scan({ 'pages/api/paypal-webhook.ts': "export default async function handler(req, res) {\n  const event = req.body;\n  if (event.event_type === 'CHECKOUT.ORDER.APPROVED') await save(event);\n  res.status(200).json({ ok: true });\n}" });
  assert.equal(f['pay-hook-signed'].ok, false);
  assert.match(f['pay-hook-signed'].detail, /handles CHECKOUT\.ORDER\.APPROVED but never checks PayPal's signature/);
});

test('Polar and Paddle: framework adapters, helpers the webhook imports, and a parsed body', () => {
  let f = scan({ 'package.json': { name: 'p', dependencies: { '@polar-sh/nextjs': '0.4' } }, 'app/api/webhook/polar/route.ts': "import { Webhooks } from '@polar-sh/nextjs';\nexport const POST = Webhooks({ webhookSecret: process.env.POLAR_WEBHOOK_SECRET!, onOrderPaid: async (p) => { await save(p) } });" });
  assert.equal(f['pay-hook-signed'].ok, true, f['pay-hook-signed'].detail);
  assert.match(f['pay-hook-signed'].detail, /checks Polar's signature/);

  f = scan({ 'app/api/polar/route.ts': "import { validateEvent } from '@polar-sh/sdk/webhooks';\nexport async function POST(req: Request) {\n  const body = await req.json();\n  const event = validateEvent(JSON.stringify(body), Object.fromEntries(req.headers), process.env.POLAR_WEBHOOK_SECRET ?? '');\n  if (event.type === 'order.paid') await save(event);\n  return new Response('', { status: 202 });\n}" });
  assert.equal(f['pay-hook-signed'].ok, false);
  assert.match(f['pay-hook-signed'].detail, /:4 checks the signature on the parsed body, so every real Polar event fails/);

  // The check lives in lib/paddle.ts, which the route imports: its line is the proof.
  f = scan({
    'lib/paddle.ts': "import { Paddle } from '@paddle/paddle-node-sdk';\nconst paddle = new Paddle(process.env.PADDLE_API_KEY!);\nexport function readEvent(raw: string, sig: string) { return paddle.webhooks.unmarshal(raw, process.env.PADDLE_WEBHOOK_SECRET!, sig); }",
    'app/api/paddle/route.ts': "import { readEvent } from '@/lib/paddle';\nexport async function POST(req: Request) {\n  const event = await readEvent(await req.text(), req.headers.get('paddle-signature') || '');\n  if (event.eventType === 'transaction.completed') await save(event);\n  return Response.json({ ok: true });\n}",
  });
  assert.equal(f['pay-hook-signed'].detail, "lib/paddle.ts:3 checks Paddle's signature and refuses events that fail it");

  // A Paddle checkout the server makes, and nothing to hear about the payment.
  f = scan({ 'app/api/checkout/route.ts': "import { Paddle } from '@paddle/paddle-node-sdk';\nconst paddle = new Paddle(process.env.PADDLE_API_KEY!);\nexport async function POST() { return Response.json(await paddle.transactions.create({ items: [] })); }" });
  assert.equal(f['pay-hook-found'].ok, false);
  assert.match(f['pay-hook-found'].detail, /opens a checkout \(app\/api\/checkout\/route\.ts:3\) but nothing handles Paddle's webhook/);
});

// ---------- events a payment service couldn't deliver ----------

const PADDLE_SB = 'https://sandbox-api.paddle.com';
const PADDLE_DEST = { data: [{ id: 'ntfset_mine', type: 'url', active: true, destination: 'https://paddleshop.app/api/paddle/webhook', subscribed_events: [{ name: 'transaction.completed' }] }, { id: 'ntfset_other', type: 'url', active: true, destination: 'https://other.app/hook', subscribed_events: [] }] };

test('Paddle: notifications that need a retry or failed, for this app’s destination, after a quarter of an hour', async () => {
  const s = webApp('paddleshop', { 'package.json': { name: 'paddleshop', dependencies: { next: '15', '@paddle/paddle-node-sdk': '1' } } });
  const calls = [];
  const world = (failed) => fakeFetch({ [`GET ${PADDLE_SB}/notification-settings`]: PADDLE_DEST, [`GET ${PADDLE_SB}/notifications`]: { data: failed, meta: { pagination: { has_more: false } } } }, calls);
  const env = { PADDLE_API_KEY: 'pdl_sdbx_apikey_01abc' };
  let r = (await by(s, ['pay-delivery'], { env, fetch: world([]) }))['pay-delivery'];
  assert.equal(r.ok, true, r.detail);
  assert.equal(r.detail, 'Paddle delivered every event to your webhook in the last 7 days (sandbox)');
  const q = new URL(calls.find((c) => c.url.includes('/notifications?')).url);
  assert.equal(q.searchParams.get('notification_setting_id'), 'ntfset_mine', 'only this app’s destination');
  assert.equal(q.searchParams.get('status'), 'needs_retry,failed');
  assert.equal(q.searchParams.get('to'), ago(15), 'younger notifications may still be on their way');
  assert.equal(q.searchParams.get('from'), ago(7 * 24 * 60));
  assert.ok(r.proof.some((p) => p.kind === 'request' && /sandbox-api\.paddle\.com/.test(p.url || '')), JSON.stringify(r.proof));

  r = (await by(s, ['pay-delivery'], { env, fetch: world([
    { id: 'ntf_1', type: 'transaction.completed', status: 'needs_retry', occurred_at: ago(90) },
    { id: 'ntf_2', type: 'transaction.completed', status: 'failed', occurred_at: ago(3000) },
    { id: 'ntf_3', type: 'subscription.updated', status: 'needs_retry', occurred_at: ago(60) },
  ]) }))['pay-delivery'];
  assert.equal(r.ok, false);
  assert.equal(r.detail, "Paddle couldn't deliver 3 events to your webhook since 2026-11-28 (sandbox): transaction.completed ×2, subscription.updated. Paddle has stopped retrying 1 of them: replay it from Paddle once the webhook is fixed.");

  // A key without the permission, and an app with no address yet.
  r = (await by(s, ['pay-delivery'], { env, fetch: fakeFetch({ [`GET ${PADDLE_SB}/notification-settings`]: new Response('{}', { status: 403 }) }) }))['pay-delivery'];
  assert.equal(r.ok, null);
  assert.match(r.detail, /can't read notifications/);
  r = (await by({ ...s, liveUrl: null }, ['pay-delivery'], { env, fetch: world([]) }))['pay-delivery'];
  assert.equal(r.ok, null);
  assert.match(r.detail, /add the live address/);
  assert.equal(canProve(s, 'pay-delivery', { uses: { payments: 'paddle' } }), true);
});

test('Polar: a failed delivery counts only when no later delivery of that event succeeded', async () => {
  const s = webApp('polarshop', { 'package.json': { name: 'polarshop', dependencies: { next: '15', '@polar-sh/sdk': '0.30' } } });
  const SB = 'https://sandbox-api.polar.sh';
  const calls = [];
  const fetch = fakeFetch({
    'GET https://api.polar.sh/v1/products/': new Response('{}', { status: 401 }),
    [`GET ${SB}/v1/webhooks/endpoints`]: { items: [{ id: 'we_mine', url: 'https://polarshop.app/api/polar', format: 'raw', events: ['order.paid'] }, { id: 'we_other', url: 'https://other.app/hook', format: 'raw', events: [] }] },
    [`GET ${SB}/v1/webhooks/deliveries?endpoint_id=we_mine&succeeded=false`]: { items: [
      { id: 'd1', succeeded: false, created_at: ago(120), webhook_event: { id: 'ev_retried', type: 'order.paid', created_at: ago(120) } },
      { id: 'd2', succeeded: false, created_at: ago(200), webhook_event: { id: 'ev_lost', type: 'order.paid', created_at: ago(200) } },
      { id: 'd3', succeeded: false, created_at: ago(100), webhook_event: { id: 'ev_lost2', payload: '{"type":"subscription.revoked"}', created_at: ago(100) } },
      { id: 'd4', succeeded: false, created_at: ago(5), webhook_event: { id: 'ev_new', type: 'order.paid', created_at: ago(5) } },
    ] },
    [`GET ${SB}/v1/webhooks/deliveries?endpoint_id=we_mine&succeeded=true`]: { items: [{ id: 'd5', succeeded: true, webhook_event: { id: 'ev_retried' } }] },
  }, calls);
  const r = (await by(s, ['pay-delivery'], { env: { POLAR_ACCESS_TOKEN: 'polar_oat_x' }, fetch }))['pay-delivery'];
  assert.equal(r.ok, false);
  assert.equal(r.detail, "Polar couldn't deliver 2 events to your webhook since 2026-11-30 (sandbox): order.paid, subscription.revoked. Redeliver them from Polar once the webhook is fixed.");
  assert.ok(!calls.some((c) => c.url.includes('we_other')), 'another app’s endpoint isn’t asked');
});

test('Lemon Squeezy and PayPal don’t share deliveries: the check says so, and stays the owner’s', async () => {
  const lemon = webApp('lemonshop', { 'package.json': { name: 'lemonshop', dependencies: { next: '15', '@lemonsqueezy/lemonsqueezy.js': '4' } } });
  let r = (await by(lemon, ['pay-delivery', 'pay-e2e'], { env: { LEMONSQUEEZY_API_KEY: 'eyJ.x.y' }, fetch: fakeFetch({}) }));
  assert.equal(r['pay-delivery'].ok, null);
  assert.equal(r['pay-delivery'].detail, "Lemon Squeezy doesn't share webhook deliveries, so Liftoff can't check this: watch its webhook page");
  assert.match(r['pay-e2e'].detail, /^Lemon Squeezy doesn't share webhook deliveries, so Liftoff can't prove a test purchase/);
  const paypal = webApp('ppshop', { 'package.json': { name: 'ppshop', dependencies: { next: '15', '@paypal/react-paypal-js': '8' } } });
  r = await by(paypal, ['pay-delivery'], { env: {}, fetch: fakeFetch({}) });
  assert.match(r['pay-delivery'].detail, /^PayPal doesn't share webhook deliveries, so Liftoff can't check this/);
  for (const p of ['lemonsqueezy', 'paypal']) {
    assert.equal(canProve(paypal, 'pay-delivery', { uses: { payments: p } }), false, `${p}: the owner ticks it`);
    assert.equal(canProve(paypal, 'pay-e2e', { uses: { payments: p } }), false);
  }
});

test('Stripe and PayPal side by side: Stripe’s deliveries count and PayPal is named; live mode needs both', async () => {
  const s = webApp('both', {
    'package.json': { name: 'both', dependencies: { next: '15', stripe: '17', '@paypal/react-paypal-js': '8' } },
    'app/api/paypal/webhook/route.ts': PAYPAL_GOOD,
  });
  const STRIPE = {
    'GET https://api.stripe.com/v1/webhook_endpoints': { data: [{ id: 'we_1', status: 'enabled', url: 'https://both.app/api/stripe/webhook', enabled_events: ['*'] }] },
    'GET https://api.stripe.com/v1/events': { data: [], has_more: false },
    'GET https://api.stripe.com/v1/account': { charges_enabled: true, payouts_enabled: true },
    'GET https://both.app': new Response('<html><script src="https://www.paypal.com/sdk/js?client-id=sb&currency=USD"></script><script>Stripe("pk_live_abcdefghijkl")</script></html>'),
  };
  let r = await by(s, ['pay-delivery', 'pay-live'], { env: { STRIPE_SECRET_KEY: 'rk_live_x' }, fetch: fakeFetch(STRIPE) });
  assert.equal(r['pay-delivery'].ok, true, r['pay-delivery'].detail);
  assert.equal(r['pay-delivery'].detail, "Stripe delivered every event to your webhook in the last 7 days; PayPal doesn't share deliveries, so its aren't checked");
  assert.equal(r['pay-live'].ok, null, 'Stripe is live, but PayPal isn’t checked: no pass');
  assert.equal(r['pay-live'].detail, 'PayPal not connected');

  // PayPal connected with live keys: the live site still loads PayPal's sandbox.
  const PAYPAL = {
    'POST https://api-m.paypal.com/v1/oauth2/token': { access_token: 'A21_live' },
    'GET https://api-m.paypal.com/v1/notifications/webhooks': { webhooks: [{ id: 'WH-1', url: 'https://both.app/api/paypal/webhook', event_types: [{ name: 'PAYMENT.CAPTURE.COMPLETED' }] }] },
  };
  r = await by(s, ['pay-live'], { env: { STRIPE_SECRET_KEY: 'rk_live_x', PAYPAL_CLIENT_ID: 'AbcLive', PAYPAL_CLIENT_SECRET: 'EfgLive' }, fetch: fakeFetch({ ...STRIPE, ...PAYPAL }) });
  assert.equal(r['pay-live'].ok, false);
  assert.equal(r['pay-live'].detail, "PayPal: the live site still loads PayPal's sandbox (client-id=sb in the home page): set the live client id on your host and redeploy");
});

// ---------- test or sandbox keys left in the live app ----------

test('Paddle live mode: a live destination at the live address, no sandbox on the site or pinned in the code', async () => {
  const pkg = { 'package.json': { name: 'paddleshop', dependencies: { next: '15', '@paddle/paddle-js': '1' } } };
  const LIVE = 'https://api.paddle.com';
  const world = (page, dests = PADDLE_DEST) => fakeFetch({ [`GET ${LIVE}/notification-settings`]: { data: dests.data.map((d) => ({ ...d })) }, 'GET https://paddleshop.app': new Response(page) });
  const env = { PADDLE_API_KEY: 'pdl_live_apikey_01abc' };
  let s = webApp('paddleshop', pkg);
  let r = (await by(s, ['pay-live'], { env, fetch: world('<script>Paddle.Initialize({ token: "live_7d279f61a3499fed520f7cd8c08" })</script>') }))['pay-live'];
  assert.equal(r.ok, true, r.detail);
  assert.equal(r.detail, 'live Paddle key, and a live webhook points at paddleshop.app');

  r = (await by(s, ['pay-live'], { env, fetch: world('<script>Paddle.Environment.set("sandbox"); Paddle.Initialize({ token: "test_7d279f61a3499fed520f7cd8c08" })</script>') }))['pay-live'];
  assert.equal(r.ok, false);
  assert.match(r.detail, /^the live site still opens Paddle's sandbox \(sandbox setting in the home page\)/);

  r = (await by(s, ['pay-live'], { env, fetch: world('', { data: [] }) }))['pay-live'];
  assert.equal(r.ok, false);
  assert.match(r.detail, /no live Paddle webhook points at paddleshop\.app: sandbox and live webhooks are separate/);

  // The server pins the sandbox; a file that picks by a setting is fine.
  s = webApp('paddleshop', { ...pkg, 'lib/paddle.ts': "import { Paddle, Environment } from '@paddle/paddle-node-sdk';\nexport const paddle = new Paddle(process.env.PADDLE_API_KEY!, { environment: Environment.sandbox });" });
  r = (await by(s, ['pay-live'], { env, fetch: world('') }))['pay-live'];
  assert.equal(r.ok, false);
  assert.equal(r.detail, "lib/paddle.ts:2 uses Paddle's sandbox, so the live app takes no real payments: pick it with a setting on your host");
  s = webApp('paddleshop', { ...pkg, 'lib/paddle.ts': "import { Paddle, Environment } from '@paddle/paddle-node-sdk';\nexport const paddle = new Paddle(process.env.PADDLE_API_KEY!, { environment: process.env.PADDLE_ENV === 'production' ? Environment.production : Environment.sandbox });" });
  r = (await by(s, ['pay-live'], { env, fetch: world('') }))['pay-live'];
  assert.equal(r.ok, true, r.detail);

  // A sandbox key isn't a failure before launch.
  r = (await by(s, ['pay-live'], { env: { PADDLE_API_KEY: 'pdl_sdbx_apikey_01abc' }, fetch: world('') }))['pay-live'];
  assert.equal(r.ok, null);
  assert.match(r.detail, /sandbox key for now/);
});

test('Polar live mode: the live site links to a sandbox checkout', async () => {
  const s = webApp('polarshop', { 'package.json': { name: 'polarshop', dependencies: { next: '15', '@polar-sh/sdk': '0.30' } } });
  const fetch = (page) => fakeFetch({
    'GET https://api.polar.sh/v1/products/': { items: [] },
    'GET https://api.polar.sh/v1/webhooks/endpoints': { items: [{ id: 'we_1', url: 'https://polarshop.app/api/polar', format: 'raw', events: ['order.paid'] }] },
    'GET https://polarshop.app': new Response(page),
  });
  let r = (await by(s, ['pay-live'], { env: { POLAR_ACCESS_TOKEN: 'polar_oat_x' }, fetch: fetch('<a href="https://sandbox-api.polar.sh/v1/checkout-links/polar_cl_x/redirect">Buy</a>') }))['pay-live'];
  assert.equal(r.ok, false);
  assert.match(r.detail, /^the live site still links to Polar's sandbox/);
  r = (await by(s, ['pay-live'], { env: { POLAR_ACCESS_TOKEN: 'polar_oat_x' }, fetch: fetch('<a href="https://buy.polar.sh/polar_cl_x">Buy</a>') }))['pay-live'];
  assert.equal(r.ok, true, r.detail);
});

test('Lemon Squeezy live mode: what the key sees is marked test_mode', async () => {
  const s = webApp('lemonshop', { 'package.json': { name: 'lemonshop', dependencies: { next: '15', '@lemonsqueezy/lemonsqueezy.js': '4' } } });
  const hooks = (test_mode) => fakeFetch({ 'GET https://api.lemonsqueezy.com/v1/webhooks': { data: [{ attributes: { url: 'https://lemonshop.app/api/lemon', events: ['order_created'], test_mode } }] } });
  const env = { LEMONSQUEEZY_API_KEY: 'eyJ.x.y' };
  let r = (await by(s, ['pay-live'], { env, fetch: hooks(true) }))['pay-live'];
  assert.equal(r.ok, null);
  assert.match(r.detail, /^Lemon Squeezy key is a test-mode key for now/);
  r = (await by(s, ['pay-live'], { env, fetch: hooks(false) }))['pay-live'];
  assert.equal(r.ok, true, r.detail);
  assert.equal(r.detail, 'live-mode Lemon Squeezy key, and a live webhook points at lemonshop.app');
});

test('PayPal: the keys say live or sandbox, the webhook gets the payment events, and orders need no products', async () => {
  const s = webApp('ppshop', {
    'package.json': { name: 'ppshop', dependencies: { next: '15', '@paypal/react-paypal-js': '8' } },
    'app/api/orders/route.ts': "export async function POST() { const r = await fetch(`${process.env.PAYPAL_API_URL}/v2/checkout/orders`, { method: 'POST', body: JSON.stringify({ intent: 'CAPTURE', purchase_units: [{ amount: { currency_code: 'USD', value: '12.00' } }] }), signal: AbortSignal.timeout(5000) }); return r; }",
    'app/api/paypal/webhook/route.ts': PAYPAL_GOOD,
  });
  const SB = 'https://api-m.sandbox.paypal.com';
  const calls = [];
  const fetch = (events = ['PAYMENT.CAPTURE.COMPLETED']) => fakeFetch({
    'POST https://api-m.paypal.com/v1/oauth2/token': new Response('{"error":"invalid_client"}', { status: 401 }),
    [`POST ${SB}/v1/oauth2/token`]: { access_token: 'A21_sandbox' },
    [`GET ${SB}/v1/notifications/webhooks`]: { webhooks: [{ id: 'WH-1', url: 'https://ppshop.app/api/paypal/webhook', event_types: events.map((name) => ({ name })) }] },
    'POST https://ppshop.app/api/paypal/webhook': new Response('bad', { status: 400 }),
  }, calls);
  const env = { PAYPAL_CLIENT_ID: 'AbcSandbox', PAYPAL_CLIENT_SECRET: 'EfgSandbox' };
  let r = await by(s, ['pay-products', 'pay-webhook', 'pay-live', 'pay-portal'], { env, fetch: fetch() });
  assert.equal(r['pay-products'].ok, true);
  assert.equal(r['pay-products'].detail, 'PayPal orders take their amount from the code, so nothing is needed in PayPal');
  assert.equal(r['pay-webhook'].ok, true, r['pay-webhook'].detail);
  assert.equal(r['pay-live'].ok, null);
  assert.match(r['pay-live'].detail, /^PayPal keys are sandbox keys for now/);
  assert.equal(r['pay-portal'].ok, true, r['pay-portal'].detail);
  // One token for every check, live tried first and then the sandbox.
  assert.equal(calls.filter((c) => c.url.endsWith('/v1/oauth2/token')).length, 2);
  assert.match(calls.find((c) => c.url.endsWith('/v1/oauth2/token')).headers.authorization, /^Basic /);
  // The proof of a keyed request keeps no key.
  assert.ok(!JSON.stringify(r['pay-webhook'].proof || []).includes('A21_sandbox'));

  r = await by(s, ['pay-webhook'], { env, fetch: fetch(['CHECKOUT.ORDER.APPROVED']) });
  assert.equal(r['pay-webhook'].ok, false);
  assert.match(r['pay-webhook'].detail, /PayPal webhook is missing PAYMENT\.CAPTURE\.COMPLETED/);
  r = await by(s, ['pay-webhook'], { env: { PAYPAL_CLIENT_ID: 'AbcSandbox' }, fetch: fetch() });
  assert.equal(r['pay-webhook'].detail, 'PayPal not connected', 'both the id and the secret are needed');
});

test('the hourly delivery watch asks Stripe, Paddle or Polar, whichever the app sells through and is connected', () => {
  const s = { platforms: ['web'], payments: ['paddle'], integrations: { paddle: true }, steps: {}, profile: { set: { payments: true } } };
  assert.equal(deliverySeller(s, { connected: (id) => id === 'paddle' }), 'paddle');
  assert.equal(deliverySeller(s, { connected: () => false }), null, 'not connected: nothing to ask');
  assert.equal(deliverySeller({ ...s, payments: ['lemonsqueezy'], integrations: { lemonsqueezy: true } }, { connected: () => true }), null, 'Lemon Squeezy has no delivery records to read');
  assert.equal(deliverySeller({ ...s, payments: ['stripe'], integrations: { stripe: true } }, { connected: (id) => id === 'stripe' }), 'stripe');
  assert.equal(deliverySeller({ ...s, platforms: ['ios'] }, { connected: () => true }), null);
});

// ---------- event copies (Liftoff Cloud): Lemon Squeezy and PayPal ----------

const LEMON_HOOK = `import crypto from 'node:crypto';
export async function POST(req: Request) {
  const raw = await req.text();
  const digest = crypto.createHmac('sha256', process.env.LEMONSQUEEZY_WEBHOOK_SECRET!).update(raw).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(req.headers.get('x-signature') || ''))) return new Response('bad', { status: 401 });
  const event = JSON.parse(raw);
  if (event.meta.event_name === 'order_created') await grant(event.data.attributes.user_email);
  CHECKIN
  return new Response('ok');
}`;
const CHECKIN = "await fetch(process.env.LIFTOFF_CHECKIN_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event), signal: AbortSignal.timeout(3000) }).catch(() => {});";
const lemonApp = (checkIn = true, extra = {}) => webApp('inkwell', {
  'package.json': { name: 'inkwell', dependencies: { next: '15', '@lemonsqueezy/lemonsqueezy.js': '4' } },
  'app/api/lemon/webhook/route.ts': LEMON_HOOK.replace('CHECKIN', checkIn ? CHECKIN : ''),
}, { deliveryCopy: { provider: 'lemonsqueezy', at: ago(3 * 24 * 60) }, ...extra });
const copy = (key, type, min, test = false) => ({ key, type, at: ago(min), test });

test('the webhook’s check-in line is found, and isn’t counted as a call to another service', () => {
  const dir = makeApp({ 'app/api/lemon/webhook/route.ts': LEMON_HOOK.replace('CHECKIN', CHECKIN) });
  const m = readMoney(dir, walk(dir));
  assert.deepEqual(m.checkIn, { file: 'app/api/lemon/webhook/route.ts', line: 8 });
  assert.equal(m.calls.length, 0);
  assert.equal(Object.fromEntries(checksFrom(m).map((f) => [f.id, f]))['pay-hook-calls'].ok, true);
});

test('event copies: an event Liftoff got a copy of that the app never checked in for didn’t reach it', async () => {
  const env = { LEMONSQUEEZY_API_KEY: 'eyJ.x.y' };
  // Copies are proven, once on.
  const s = lemonApp();
  assert.equal(canProve(s, 'pay-delivery'), true);
  assert.equal(canProve(s, 'pay-e2e'), true);
  assert.equal(canProve({ ...s, deliveryCopy: null }, 'pay-delivery'), false);
  // In Liftoff Cloud with copies off, the check points at them.
  let r = await by({ ...s, deliveryCopy: null }, ['pay-delivery'], { env, fetch: fakeFetch({}), copies: {} });
  assert.equal(r['pay-delivery'].detail, "Lemon Squeezy doesn't share webhook deliveries, so Liftoff can't check this on its own");

  const log = (copies, handled) => ({ lemonsqueezy: { at: ago(3 * 24 * 60), mode: 'live', copies, handled: handled.map((key) => ({ key, at: ago(1) })) } });
  // Every copy checked in for: passes, with how many as proof.
  r = await by(s, ['pay-delivery'], { env, fetch: fakeFetch({}), copies: log([copy('a', 'order_created', 120), copy('b', 'order_created', 60)], ['a', 'b']) });
  assert.equal(r['pay-delivery'].ok, true, r['pay-delivery'].detail);
  assert.match(r['pay-delivery'].detail, /^every payment event Lemon Squeezy sent since 2026-11-27 reached the app \(2 events\)/);
  assert.ok(r['pay-delivery'].proof.some((p) => p.kind === 'note' && /got 2 copies/.test(p.text)));
  // One the app never checked in for, more than 15 minutes old: fails, saying where to resend it.
  r = await by(s, ['pay-delivery'], { env, fetch: fakeFetch({}), copies: log([copy('a', 'order_created', 120), copy('b', 'order_created', 60), copy('c', 'order_created', 5)], ['a']) });
  assert.equal(r['pay-delivery'].ok, false);
  assert.equal(r['pay-delivery'].detail, "1 payment event Lemon Squeezy sent since 2026-11-30 didn't reach the app: order_created. Resend it from the webhook page in Lemon Squeezy once the webhook is fixed.");
  // Event types the webhook's code never names aren't counted: it may skip them before checking in.
  r = await by(s, ['pay-delivery'], { env, fetch: fakeFetch({}), copies: log([copy('a', 'order_created', 120), copy('u', 'subscription_updated', 60)], ['a']) });
  assert.equal(r['pay-delivery'].ok, true);
  // No check-in line, and nothing checked in: it says to add it.
  const bare = lemonApp(false);
  r = await by(bare, ['pay-delivery'], { env, fetch: fakeFetch({}), copies: log([copy('a', 'order_created', 120)], []) });
  assert.equal(r['pay-delivery'].ok, false);
  assert.match(r['pay-delivery'].detail, /doesn't tell Liftoff which events it handled: add the check-in line/);
  r = await by(bare, ['pay-delivery'], { env, fetch: fakeFetch({}), copies: log([], []) });
  assert.equal(r['pay-delivery'].ok, null);
  // The line is there but the address isn't set: nothing checked in.
  r = await by(s, ['pay-delivery'], { env, fetch: fakeFetch({}), copies: log([copy('a', 'order_created', 120)], []) });
  assert.match(r['pay-delivery'].detail, /never checked in \(app\/api\/lemon\/webhook\/route\.ts:8\): set LIFTOFF_CHECKIN_URL/);
  // Nothing sold yet: passes, while the line is there.
  r = await by(s, ['pay-delivery'], { env, fetch: fakeFetch({}), copies: log([], []) });
  assert.equal(r['pay-delivery'].ok, true);
  assert.match(r['pay-delivery'].detail, /^no payment events from Lemon Squeezy since 2026-11-27 yet/);
  // The hourly watch asks once copies are on and Lemon Squeezy is connected.
  assert.equal(deliverySeller(s, { connected: (id) => id === 'lemonsqueezy' }), 'lemonsqueezy');
  assert.equal(deliverySeller({ ...s, deliveryCopy: null }, { connected: () => true }), null);
});

test('event copies prove a test purchase reached the app, and for a plan its cancellation too', async () => {
  const env = { LEMONSQUEEZY_API_KEY: 'eyJ.x.y' };
  const s = lemonApp();
  const log = (copies, handled) => ({ lemonsqueezy: { at: ago(3 * 24 * 60), mode: 'test', copies, handled: handled.map((key) => ({ key, at: ago(1) })) } });
  let r = await by(s, ['pay-e2e'], { env, fetch: fakeFetch({}), copies: log([copy('o', 'order_created', 90, true)], ['o']) });
  assert.equal(r['pay-e2e'].ok, true);
  assert.equal(r['pay-e2e'].detail, 'the test purchase on 2026-11-30 reached the app (order_created)');
  // Live-mode orders don't count.
  r = await by(s, ['pay-e2e'], { env, fetch: fakeFetch({}), copies: log([copy('o', 'order_created', 90, false)], ['o']) });
  assert.equal(r['pay-e2e'].ok, false);
  assert.match(r['pay-e2e'].detail, /^no test purchase through Lemon Squeezy in the last 30 days/);
  // Bought but never checked in for.
  r = await by(s, ['pay-e2e'], { env, fetch: fakeFetch({}), copies: log([copy('o', 'order_created', 90, true)], []) });
  assert.match(r['pay-e2e'].detail, /\(order_created\) didn't reach the app/);
  // A plan: its cancellation must reach the app too.
  r = await by(s, ['pay-e2e'], { env, fetch: fakeFetch({}), copies: log([copy('s', 'subscription_created', 90, true)], ['s']) });
  assert.equal(r['pay-e2e'].ok, null);
  assert.match(r['pay-e2e'].detail, /wasn't cancelled yet/);
  r = await by(s, ['pay-e2e'], { env, fetch: fakeFetch({}), copies: log([copy('s', 'subscription_created', 90, true), copy('x', 'subscription_cancelled', 30, true)], ['s', 'x']) });
  assert.equal(r['pay-e2e'].ok, true);
  assert.match(r['pay-e2e'].detail, /and its cancellation too$/);
  // Live webhooks never get test purchases.
  r = await by(s, ['pay-e2e'], { env, fetch: fakeFetch({}), copies: { lemonsqueezy: { ...log([], []).lemonsqueezy, mode: 'live' } } });
  assert.equal(r['pay-e2e'].detail, 'checked with a Lemon Squeezy test-mode webhook only; the last result stands');
  // PayPal: sandbox keys only.
  const pp = webApp('tipjar', { 'package.json': { name: 'tipjar', dependencies: { next: '15', '@paypal/react-paypal-js': '8' } } }, { deliveryCopy: { provider: 'paypal', at: ago(60) } });
  r = await by(pp, ['pay-e2e'], { env: {}, fetch: fakeFetch({}), copies: { paypal: { at: ago(60), mode: 'live', copies: [], handled: [] } } });
  assert.equal(r['pay-e2e'].detail, 'checked with PayPal sandbox keys only; the last result stands');
});
