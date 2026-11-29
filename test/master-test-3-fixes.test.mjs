// Fixes from the third master test (29 Nov 2026): no lockfile isn't read as
// a hole a fresh install wouldn't have, another app's Stripe records don't
// pass this app's checks before it has an address, every result says how it
// was reached, and the details read right. No network: fetch is faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-mt3-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';

const { runVerify } = await import('../lib/verify.mjs');
const { walk } = await import('../lib/scan.mjs');
const { CHECKLIST } = await import('../lib/catalog.mjs');

let n = 0;
function makeApp(files) {
  const dir = path.join(tmp, `app${n++}`);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  return dir;
}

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
    if (typeof v === 'string') return new Response(v, { status: 200, headers: { 'content-type': 'text/html' } });
    return new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

const ALL_ON = { payments: true, accounts: true, database: true, email: true, ai: true, uploads: true, community: true };
const appState = (dir, extra = {}) => ({
  root: dir, name: 'Notely', slug: 'notely', framework: 'Next.js', platforms: ['web'], integrations: {}, auth: null, payments: ['stripe'],
  steps: {}, checklist: {}, config: {}, deploys: [], tasks: [], log: [], liveUrl: null, profile: { set: ALL_ON }, ...extra,
});
const run = async (s, only, opts = {}) => Object.fromEntries((await runVerify(s, { env: {}, files: walk(s.root), only, fetch: fakeFetch({}), repo: null, ...opts })).map((r) => [r.id, r]));

// ---------- no lockfile ----------

const CRIT = {
  id: 'GHSA-f82v-jwr5-mffw', summary: 'Authorization bypass in Next.js middleware', database_specific: { severity: 'CRITICAL' },
  affected: [{ package: { name: 'next', ecosystem: 'npm' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '15.0.0' }, { fixed: '15.2.3' }] }] }],
};
const osv = fakeFetch({
  'POST https://api.osv.dev/v1/querybatch': (url, opts) => ({ results: JSON.parse(opts.body).queries.map((q) => ({ vulns: q.package.name === 'next' ? [{ id: CRIT.id }] : [] })) }),
  [`GET https://api.osv.dev/v1/vulns/${CRIT.id}`]: CRIT,
  'GET https://api.npmjs.org/downloads/point/last-week/': { next: { downloads: 9000000 } },
});

test('without a lockfile, a range whose fix a fresh install gets passes; one it can’t reach "may have" the hole', async () => {
  // ^15.1.0 allows 15.2.3: the host's install gets the fix.
  let by = await run(appState(makeApp({ 'package.json': { name: 'a', dependencies: { next: '^15.1.0' } } })), ['sec-deps'], { fetch: osv });
  assert.equal(by['sec-deps'].ok, true, by['sec-deps'].detail);
  assert.match(by['sec-deps'].detail, /with no lockfile, a fresh install gets the fixed next: commit the lockfile to be sure/);
  assert.ok(by['sec-deps'].proof.some((p) => /next@15\.1\.0: critical \(GHSA-f82v-jwr5-mffw\), fixed in 15\.2\.3, which \^15\.1\.0 allows/.test(p.text)));

  // ~15.1.0 stops at 15.2.0, below the fix.
  by = await run(appState(makeApp({ 'package.json': { name: 'b', dependencies: { next: '~15.1.0' } } })), ['sec-deps'], { fetch: osv });
  assert.equal(by['sec-deps'].ok, false);
  assert.match(by['sec-deps'].detail, /^next@15\.1\.0 may have a critical security hole \(GHSA-f82v-jwr5-mffw, fixed in 15\.2\.3\); there's no lockfile, so this is the lowest version ~15\.1\.0 allows: commit the lockfile/);

  // Pinned, it's the version that installs.
  by = await run(appState(makeApp({ 'package.json': { name: 'c', dependencies: { next: '15.1.0' } } })), ['sec-deps'], { fetch: osv });
  assert.equal(by['sec-deps'].ok, false);
  assert.match(by['sec-deps'].detail, /^next@15\.1\.0 has a critical security hole/);
  assert.match(CHECKLIST.find((c) => c.id === 'sec-deps').limits, /Without a lockfile, the lowest version package\.json allows/);
});

// ---------- another app's Stripe records ----------

const SELLS = { 'package.json': { name: 'notely', dependencies: { next: '15.2.3', stripe: '17.0.0' } }, 'app/api/checkout/route.ts': "export const x = (s) => s.checkout.sessions.create({ mode: 'subscription' });\n" };
const now = Math.floor(Date.now() / 1000);
const bakery = fakeFetch({
  'GET https://api.stripe.com/v1/webhook_endpoints': { data: [{ id: 'we_1', status: 'enabled', url: 'https://crumbbakery.shop/api/stripe', enabled_events: ['*'] }] },
  'GET https://api.stripe.com/v1/prices': { data: [{ id: 'p', type: 'recurring', recurring: { interval: 'month' } }] },
  'GET https://api.stripe.com/v1/checkout/sessions': { data: [{ id: 'cs_test_bakery0000001', status: 'complete', payment_status: 'paid', mode: 'payment', created: now - 3600, success_url: 'https://crumbbakery.shop/thanks' }] },
  'GET https://api.stripe.com/v1/events': { data: [{ id: 'evt_1', type: 'checkout.session.completed', pending_webhooks: 0, data: { object: { id: 'cs_test_bakery0000001' } } }] },
  'POST https://crumbbakery.shop/api/stripe': new Response('no signature', { status: 400 }),
  'POST https://notely.app/api/stripe': new Response('no signature', { status: 400 }),
});
const env = { STRIPE_SECRET_KEY: 'sk_test_abcdefghijklmnop' };

test('before an app has an address, the bakery’s webhook and test purchase on the same Stripe account don’t pass its checks', async () => {
  const s = appState(makeApp(SELLS));
  let by = await run(s, ['pay-webhook', 'pay-e2e', 'pay-delivery'], { env, fetch: bakery });
  assert.equal(by['pay-webhook'].ok, null, by['pay-webhook'].detail);
  assert.match(by['pay-webhook'].detail, /1 enabled Stripe webhook on the account: add the live address so Liftoff can tell which is this app's/);
  assert.equal(by['pay-e2e'].ok, null, by['pay-e2e'].detail);
  assert.match(by['pay-e2e'].detail, /add the live address first/);
  assert.equal(by['pay-delivery'].ok, null);

  // With its own address, only its own webhook counts.
  s.liveUrl = 'https://notely.app';
  by = await run(s, ['pay-webhook', 'pay-e2e'], { env, fetch: bakery });
  assert.equal(by['pay-webhook'].ok, false);
  assert.equal(by['pay-webhook'].detail, 'no enabled Stripe webhook points at notely.app');
  assert.equal(by['pay-e2e'].ok, false);
  assert.match(by['pay-e2e'].detail, /no paid test checkout on notely\.app/);

  // The bakery itself still passes on them.
  const shop = appState(makeApp(SELLS), { liveUrl: 'https://crumbbakery.shop' });
  by = await run(shop, ['pay-webhook', 'pay-e2e'], { env, fetch: bakery });
  assert.equal(by['pay-webhook'].ok, true, by['pay-webhook'].detail);
  assert.equal(by['pay-e2e'].ok, true, by['pay-e2e'].detail);
});

// ---------- proof on every result ----------

test('every check that passed or failed says how Liftoff checked it, DNS and mail lookups included', async () => {
  const s = appState(makeApp({ 'package.json': { name: 'bare', dependencies: { next: '15.2.3' } }, 'app/page.tsx': 'export default () => <h1>Hi</h1>;\n' }), { liveUrl: 'https://bare.example' });
  const page = '<html><head><title>Bare</title></head><body><h1>Bare</h1><a href="mailto:support@bare.example">Email us</a></body></html>';
  const site = fakeFetch({ 'GET https://bare.example': page, 'GET http://bare.example': new Response(null, { status: 301, headers: { location: 'https://bare.example/' } }) });
  const results = await runVerify(s, {
    env: {}, files: walk(s.root), fetch: site, repo: null,
    resolve4: async () => ['203.0.113.7'],
    resolveMx: async () => { throw Object.assign(new Error('no data'), { code: 'ENODATA' }); },
  });
  const decided = results.filter((r) => r.ok === true || r.ok === false);
  assert.ok(decided.length > 10, `${decided.length} decided`);
  for (const r of decided) assert.ok(r.proof?.length, `${r.id} has a proof (${r.detail})`);
  const by = Object.fromEntries(results.map((r) => [r.id, r]));
  assert.match(by['ana-sdk'].proof[0].text, /^Looked in package\.json and the code for analytics \(\d+ files? read\)$/);
  assert.match(by['host-domain'].proof[0].text, /Looked up bare\.example's address \(DNS A record\): 203\.0\.113\.7/);
  assert.equal(by['land-support'].ok, false);
  assert.ok(by['land-support'].proof.some((p) => /Looked up bare\.example's mail servers \(MX records\): the lookup failed \(ENODATA\)/.test(p.text)), JSON.stringify(by['land-support'].proof));
  for (const id of ['land-support', 'mon-uptime']) assert.ok(CHECKLIST.find((c) => c.id === id).limits, `${id} says what it doesn't prove`);
});

// ---------- the details ----------

test('the AI limit points at the line that checks it, not the import', async () => {
  const s = appState(makeApp({
    'package.json': { name: 'ai', dependencies: { next: '15.2.3', '@anthropic-ai/sdk': '0.30.0' } },
    'app/api/ask/route.ts': "import Anthropic from '@anthropic-ai/sdk';\nimport { rateLimit } from '@/lib/limit';\n\nexport async function POST(req) {\n  const user = await auth(req);\n  await rateLimit(user.id);\n  return Response.json(await new Anthropic().messages.create({ model: 'x', max_tokens: 10, messages: [] }));\n}\n",
  }));
  const by = await run(s, ['ai-limits']);
  assert.equal(by['ai-limits'].ok, true, by['ai-limits'].detail);
  assert.match(by['ai-limits'].detail, /\(app\/api\/ask\/route\.ts:6\)/);
});

test('the purchase flow isn’t called broken before anyone tests it', () => {
  assert.equal(CHECKLIST.find((c) => c.id === 'pay-e2e').fail, 'The purchase flow isn’t proven end to end yet');
});

test('what the scan finds says how it was found too, even with no line to point at', async () => {
  const { applyScan } = await import('../lib/scan.mjs');
  const s = appState(makeApp({ 'package.json': { name: 'x' } }));
  applyScan(s, [{ id: 'pay-hook-retry', ok: true, detail: 'errors in app/api/stripe/webhook/route.ts reach Stripe as a failure' }, { id: 'pay-hook-found', ok: null, detail: 'no checkout' }]);
  assert.deepEqual(s.checklist['pay-hook-retry'].verify.proof, [{ kind: 'note', looked: true, text: 'Read the webhook handler for errors it hides from the payment service' }]);
  assert.equal(s.checklist['pay-hook-found'].verify.proof, undefined, 'nothing to show for a check that waits');
});
