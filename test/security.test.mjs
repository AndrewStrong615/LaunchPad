// The deeper security checks (lib/checks-security.mjs, the webhook's
// signature in lib/money.mjs), test mode left in a live app, and the proof
// kept with every check (lib/evidence.mjs). No network: fetch is faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-security-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';

const { applyVerify, runVerify } = await import('../lib/verify.mjs');
const { applyScan, storeScan, walk } = await import('../lib/scan.mjs');
const { checklistFor, CHECKLIST } = await import('../lib/catalog.mjs');
const { lockedPackages } = await import('../lib/checks-security.mjs');
const { mask, cleanUrl } = await import('../lib/evidence.mjs');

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
    calls.push({ method, url: String(url), body: opts.body, headers: opts.headers || {} });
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

// ---------- the catalog ----------

test('the new checks are in the catalog, with what a pass doesn’t prove', () => {
  const ids = checklistFor(['web'], ALL_ON).map((c) => c.id);
  for (const id of ['sec-owner', 'sec-deps', 'pay-hook-signed', 'sec-rate']) assert.ok(ids.includes(id), id);
  const item = (id) => CHECKLIST.find((c) => c.id === id);
  for (const id of ['sec-owner', 'sec-deps', 'sec-keys', 'sec-rate', 'pay-hook-signed', 'host-env']) assert.ok(item(id).limits, `${id} says what it doesn't prove`);
  assert.match(item('sec-owner').fail, /someone else/);
  // No accounts: nobody else's records to open.
  assert.ok(!checklistFor(['web'], { ...ALL_ON, accounts: false }).some((c) => c.id === 'sec-owner'));
});

// ---------- the webhook's signature ----------

const HOOK = (body) => ({ 'package.json': { name: 'shop', dependencies: { next: '15', stripe: '17' } }, 'app/api/webhook/route.ts': body });
const signedOf = (dir) => storeScan(dir, { payments: ['stripe'] }).find((f) => f.id === 'pay-hook-signed');

test('the webhook checks Stripe’s signature, on the raw body, and stops when it fails', () => {
  const good = signedOf(makeApp(HOOK([
    "import Stripe from 'stripe';",
    'const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);',
    'export async function POST(req: Request) {',
    '  const body = await req.text();',
    '  let event;',
    '  try {',
    "    event = stripe.webhooks.constructEvent(body, req.headers.get('stripe-signature')!, process.env.STRIPE_WEBHOOK_SECRET!);",
    '  } catch {',
    "    return new Response('bad signature', { status: 400 });",
    '  }',
    "  if (event.type === 'checkout.session.completed') await fulfil(event);",
    '  return Response.json({ received: true });',
    '}',
  ].join('\n'))));
  assert.equal(good.ok, true, good.detail);
  assert.match(good.detail, /route\.ts:7 checks Stripe's signature/);
  // The finding carries the line it's about.
  assert.equal(good.proof[0].kind, 'code');
  assert.match(good.proof[0].text, /constructEvent/);

  const unsigned = signedOf(makeApp(HOOK("export async function POST(req) {\n  const event = await req.json();\n  if (event.type === 'checkout.session.completed') await markPaid(event);\n  return Response.json({ ok: true });\n}\n")));
  assert.equal(unsigned.ok, false);
  assert.match(unsigned.detail, /route\.ts:3 handles checkout\.session\.completed but never checks Stripe's signature, so anyone could send a fake payment/);

  const ignored = signedOf(makeApp(HOOK("export async function POST(req) {\n  const body = await req.text();\n  let event;\n  try {\n    event = stripe.webhooks.constructEvent(body, sig, process.env.STRIPE_WEBHOOK_SECRET);\n  } catch (e) {\n    console.log(e);\n    event = JSON.parse(body);\n  }\n  return Response.json({ ok: true });\n}\n")));
  assert.equal(ignored.ok, false);
  assert.match(ignored.detail, /catches a failed signature check and carries on/);

  const parsed = signedOf(makeApp(HOOK("export async function POST(req) {\n  const body = await req.json();\n  const event = stripe.webhooks.constructEvent(JSON.stringify(body), sig, process.env.STRIPE_WEBHOOK_SECRET);\n  return Response.json({ ok: true });\n}\n")));
  assert.equal(parsed.ok, false);
  assert.match(parsed.detail, /parsed body, so every real Stripe event fails: pass the raw body/);

  const express = signedOf(makeApp({
    'package.json': { name: 'shop', dependencies: { express: '5', stripe: '17' } },
    'server/index.js': "app.use(express.json());\napp.post('/webhook', (req, res) => {\n  const event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);\n  res.json({ received: true });\n});\n",
  }));
  assert.equal(express.ok, false, 'express.json() parses the body before the check');

  const inCode = signedOf(makeApp(HOOK("export async function POST(req) {\n  const event = stripe.webhooks.constructEvent(await req.text(), sig, 'whsec_abcdefghijklmnop1234');\n  return Response.json({ ok: true });\n}\n")));
  assert.equal(inCode.ok, false);
  assert.match(inCode.detail, /signing secret is written in/);

  const fetched = signedOf(makeApp(HOOK("export async function POST(req) {\n  const { id } = await req.json();\n  const event = await stripe.events.retrieve(id);\n  if (event.type === 'checkout.session.completed') await fulfil(event);\n  return Response.json({ ok: true });\n}\n")));
  assert.equal(fetched.ok, true, 'fetching the event back from Stripe proves it too');
});

// ---------- whose record is it ----------

test('a route that opens a record by its id must check it’s the person’s own', async () => {
  const route = (body) => makeApp({ 'package.json': { name: 'notely', dependencies: { next: '15' } }, 'app/api/notes/[id]/route.ts': body });
  const open = await run(appState(route([
    "import { auth } from '@/auth';",
    "import { db } from '@/lib/db';",
    'export async function GET(req, { params }) {',
    '  const session = await auth();',
    "  if (!session) return new Response('sign in', { status: 401 });",
    '  const note = await db.note.findUnique({ where: { id: params.id } });',
    '  return Response.json(note);',
    '}',
  ].join('\n'))), ['sec-owner']);
  assert.equal(open['sec-owner'].ok, false);
  assert.match(open['sec-owner'].detail, /app\/api\/notes\/\[id\]\/route\.ts:6 opens a record by the id in the request and checks sign-in, but not that it's the person's own/);
  assert.ok(open['sec-owner'].proof.some((p) => p.kind === 'code' && /findUnique/.test(p.text)), 'the line is in the proof');

  const owned = await run(appState(route([
    "import { auth } from '@/auth';",
    'export async function GET(req, { params }) {',
    '  const session = await auth();',
    '  const note = await db.note.findFirst({ where: { id: params.id, userId: session.user.id } });',
    '  return Response.json(note);',
    '}',
  ].join('\n'))), ['sec-owner']);
  assert.equal(owned['sec-owner'].ok, true, owned['sec-owner'].detail);
  assert.match(owned['sec-owner'].detail, /^1 route that opens a record by id also checks it's the person's own/, 'one route, said as one');

  const compared = await run(appState(route("export async function DELETE(req, { params }) {\n  const { data: { user } } = await supabase.auth.getUser();\n  const { data } = await admin.from('notes').select().eq('id', params.id).single();\n  if (data.user_id !== user.id) return new Response('no', { status: 403 });\n}\n")), ['sec-owner']);
  assert.equal(compared['sec-owner'].ok, true, compared['sec-owner'].detail);

  const rls = await run(appState(route("import { createServerClient } from '@supabase/ssr';\nexport async function GET(req, { params }) {\n  const supabase = createServerClient(url, anon, { cookies });\n  const { data: { user } } = await supabase.auth.getUser();\n  return Response.json(await supabase.from('notes').select().eq('id', params.id));\n}\n")), ['sec-owner']);
  assert.equal(rls['sec-owner'].ok, true, rls['sec-owner'].detail);
  assert.match(rls['sec-owner'].detail, /row-level security decides/);

  // Several routes in one file: each is judged on its own.
  const express = await run(appState(makeApp({
    'package.json': { name: 'notely', dependencies: { express: '5' } },
    'server/routes.js': [
      "router.get('/notes', requireAuth, async (req, res) => {",
      '  res.json(await Note.find({ owner: req.user.id }));',
      '});',
      "router.get('/notes/:id', requireAuth, async (req, res) => {",
      '  res.json(await Note.findById(req.params.id));',
      '});',
    ].join('\n'),
  })), ['sec-owner']);
  assert.equal(express['sec-owner'].ok, false, express['sec-owner'].detail);
  assert.match(express['sec-owner'].detail, /server\/routes\.js:5/);

  const none = await run(appState(makeApp({ 'package.json': { name: 'x', dependencies: { next: '15' } }, 'app/page.tsx': 'export default () => <h1>Hi</h1>;\n' })), ['sec-owner']);
  assert.equal(none['sec-owner'].ok, null);

  // No route of its own: the pages read Supabase as the person, so row-level security decides.
  const direct = await run(appState(makeApp({
    'package.json': { name: 'habits', dependencies: { next: '15', '@supabase/ssr': '0.6', '@supabase/supabase-js': '2' } },
    'lib/supabase/client.js': "import { createBrowserClient } from '@supabase/ssr';\nexport const createClient = () => createBrowserClient(url, anon);\n",
    'app/app/page.jsx': "const { data } = await supabase.from('habits').select('id, name');\n",
  })), ['sec-owner']);
  assert.equal(direct['sec-owner'].ok, true, direct['sec-owner'].detail);
  assert.match(direct['sec-owner'].detail, /no server route opens a record by an id; the app reads Supabase as the signed-in person \(lib\/supabase\/client\.js\), so row-level security decides/);
});

// ---------- rate limits ----------

test('sign-in, AI and email routes need a rate limit; a sign-in service limits its own', async () => {
  const app = (files, extra) => appState(makeApp({ 'package.json': { name: 'x', dependencies: { next: '15', openai: '5' } }, ...files }), extra);
  const bare = await run(app({
    'app/api/ask/route.ts': "import OpenAI from 'openai';\nexport async function POST() { return Response.json(await new OpenAI().responses.create({})); }\n",
    'app/api/register/route.ts': "import bcrypt from 'bcryptjs';\nexport async function POST(req) { const hash = await bcrypt.hash(pw, 10); }\n",
  }), ['sec-rate']);
  assert.equal(bare['sec-rate'].ok, false);
  assert.match(bare['sec-rate'].detail, /no rate limit on the sign-up and AI routes: app\/api\/register\/route\.ts, app\/api\/ask\/route\.ts/, 'a sign-up route is called one');
  // The proof: where Liftoff looked, and the line in each route that does the costly thing.
  const proof = bare['sec-rate'].proof;
  assert.match(proof[0].text, /Looked for a rate limit in middleware.*\(2 routes to check\)/);
  assert.equal(proof[0].looked, true, 'shown as what Liftoff checked, not something it found');
  assert.deepEqual(proof.filter((p) => p.kind === 'code').map((p) => `${p.file}:${p.line}`).sort(), ['app/api/ask/route.ts:2', 'app/api/register/route.ts:2']);

  const limited = await run(app({
    'app/api/ask/route.ts': "import OpenAI from 'openai';\nimport { ratelimit } from '@/lib/limit';\nexport async function POST(req) { await ratelimit.limit(ip); }\n",
    'lib/limit.ts': "import { Ratelimit } from '@upstash/ratelimit';\nexport const ratelimit = new Ratelimit({});\n",
  }, { auth: 'supabaseAuth' }), ['sec-rate']);
  assert.equal(limited['sec-rate'].ok, true, limited['sec-rate'].detail);
  assert.match(limited['sec-rate'].detail, /AI routes check a rate limit \(app\/api\/ask\/route\.ts:3\); Supabase Auth limits sign-in attempts/);

  const managed = await run(app({ 'app/page.tsx': 'export default () => null;\n' }, { auth: 'clerk' }), ['sec-rate']);
  assert.equal(managed['sec-rate'].ok, true);
  assert.match(managed['sec-rate'].detail, /Clerk limits sign-up and sign-in attempts/);

  const global = await run(app({ 'server/index.js': "const rateLimit = require('express-rate-limit');\napp.use(rateLimit({ windowMs: 60000, max: 100 }));\n", 'server/routes/email.js': "export async function send() { await resend.emails.send({ to }); }\n" }), ['sec-rate']);
  assert.equal(global['sec-rate'].ok, true, global['sec-rate'].detail);
  assert.match(global['sec-rate'].detail, /server\/index\.js:2/);
});

// ---------- packages ----------

const LOCK = {
  name: 'notely', lockfileVersion: 3,
  packages: {
    '': { name: 'notely', dependencies: { next: '14.1.0', 'tiny-json-x': '1.0.0' }, devDependencies: { vitest: '1.0.0' } },
    'node_modules/next': { version: '14.1.0', resolved: 'https://registry.npmjs.org/next/-/next-14.1.0.tgz' },
    'node_modules/tiny-json-x': { version: '1.0.0', resolved: 'https://registry.npmjs.org/tiny-json-x/-/tiny-json-x-1.0.0.tgz' },
    'node_modules/vitest': { version: '1.0.0', dev: true, resolved: 'https://registry.npmjs.org/vitest/-/vitest-1.0.0.tgz' },
    'node_modules/@acme/secret-sdk': { version: '2.0.0', resolved: 'https://npm.pkg.github.com/@acme/secret-sdk/-/secret-sdk-2.0.0.tgz' },
    'node_modules/next/node_modules/postcss': { version: '8.4.31', resolved: 'https://registry.npmjs.org/postcss/-/postcss-8.4.31.tgz' },
  },
};
const PKG = { name: 'notely', dependencies: { next: '14.1.0', 'tiny-json-x': '1.0.0' }, devDependencies: { vitest: '1.0.0' } };

test('packages: OSV.dev’s advisories for the exact versions installed, and npm for the app’s own', async () => {
  const s = appState(makeApp({ 'package.json': PKG, 'package-lock.json': LOCK }));
  const calls = [];
  const osv = (vulns) => fakeFetch({
    'POST https://api.osv.dev/v1/querybatch': (url, opts) => {
      const q = JSON.parse(opts.body).queries;
      return { results: q.map((x) => ({ vulns: vulns[x.package.name] ? [{ id: vulns[x.package.name] }] : [] })) };
    },
    'GET https://api.osv.dev/v1/vulns/GHSA-crit': { id: 'GHSA-crit', summary: 'Authorization bypass in middleware', database_specific: { severity: 'CRITICAL' }, affected: [{ package: { name: 'next', ecosystem: 'npm' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '14.1.1' }] }] }] },
    'GET https://api.osv.dev/v1/vulns/GHSA-low': { id: 'GHSA-low', summary: 'Minor', database_specific: { severity: 'LOW' }, affected: [] },
    'GET https://api.osv.dev/v1/vulns/MAL-2026-1': { id: 'MAL-2026-1', summary: 'Malicious code in tiny-json-x', affected: [] },
    'GET https://api.npmjs.org/downloads/point/last-week/': { next: { downloads: 9000000 }, 'tiny-json-x': { downloads: 3000 } },
  }, calls);

  let by = await run(s, ['sec-deps'], { fetch: osv({ next: 'GHSA-crit' }) });
  assert.equal(by['sec-deps'].ok, false);
  assert.match(by['sec-deps'].detail, /^next@14\.1\.0 has a critical security hole \(GHSA-crit, fixed in 14\.1\.1\)/);
  const asked = JSON.parse(calls.find((c) => c.url.endsWith('/querybatch')).body).queries.map((q) => q.package.name).sort();
  assert.deepEqual(asked, ['next', 'postcss', 'tiny-json-x'], 'dev-only packages and a private registry’s are never sent');
  const proof = by['sec-deps'].proof;
  assert.match(proof[0].text, /Asked OSV\.dev about 3 packages from package-lock\.json; 1 used only while building/);
  assert.ok(proof.some((p) => p.kind === 'note' && /next@14\.1\.0: critical \(GHSA-crit\), fixed in 14\.1\.1\. Authorization bypass/.test(p.text)));
  assert.ok(proof.some((p) => p.kind === 'request' && p.method === 'POST' && /api\.osv\.dev\/v1\/querybatch/.test(p.url) && p.status === 200));

  by = await run(s, ['sec-deps'], { fetch: osv({ 'tiny-json-x': 'MAL-2026-1' }) });
  assert.match(by['sec-deps'].detail, /tiny-json-x@1\.0\.0 is marked malicious/);

  by = await run(s, ['sec-deps'], { fetch: osv({ postcss: 'GHSA-low' }) });
  assert.equal(by['sec-deps'].ok, true, by['sec-deps'].detail);
  assert.match(by['sec-deps'].detail, /no serious known holes \(3 packages checked on OSV\.dev\); 1 lower-risk advisory/);

  // A package npm doesn't have: made up, or removed.
  const gone = fakeFetch({
    'POST https://api.osv.dev/v1/querybatch': { results: [] },
    'GET https://api.npmjs.org/downloads/point/last-week/': { next: { downloads: 9000000 }, 'tiny-json-x': null },
  });
  by = await run(s, ['sec-deps'], { fetch: gone });
  assert.equal(by['sec-deps'].ok, false);
  assert.match(by['sec-deps'].detail, /tiny-json-x isn't on npm/);

  const rare = fakeFetch({
    'POST https://api.osv.dev/v1/querybatch': { results: [] },
    'GET https://api.npmjs.org/downloads/point/last-week/': { next: { downloads: 9000000 }, 'tiny-json-x': { downloads: 12 } },
  });
  by = await run(s, ['sec-deps'], { fetch: rare });
  assert.equal(by['sec-deps'].ok, true);
  assert.match(by['sec-deps'].detail, /look at tiny-json-x: almost nobody uses it/);

  const none = await run(appState(makeApp({ 'index.html': '<h1>hi</h1>' })), ['sec-deps']);
  assert.equal(none['sec-deps'].ok, null);
});

test('lockfiles: npm, pnpm, yarn and bun', () => {
  const pnpm = "lockfileVersion: '6.0'\n\npackages:\n\n  /next@14.1.0:\n    resolution: {integrity: sha512-x}\n    dev: false\n\n  /@types/node@20.1.0:\n    resolution: {integrity: sha512-y}\n    dev: true\n";
  assert.deepEqual(lockedPackages('pnpm-lock.yaml', pnpm).map((p) => [p.name, p.version, p.dev]), [['next', '14.1.0', false], ['@types/node', '20.1.0', true]]);
  const pnpm9 = "lockfileVersion: '9.0'\n\npackages:\n\n  '@babel/core@7.24.0':\n    resolution: {integrity: sha512-x}\n\n  react@18.3.1:\n    resolution: {integrity: sha512-y}\n";
  assert.deepEqual(lockedPackages('pnpm-lock.yaml', pnpm9).map((p) => [p.name, p.version]), [['@babel/core', '7.24.0'], ['react', '18.3.1']]);
  const yarn = '# yarn lockfile v1\n\n"@scope/pkg@^1.0.0", "@scope/pkg@^1.1.0":\n  version "1.2.3"\n  resolved "https://registry.yarnpkg.com/x"\n\nlodash@^4.17.0:\n  version "4.17.21"\n\n"local@workspace:packages/local":\n  version: 0.0.0\n';
  assert.deepEqual(lockedPackages('yarn.lock', yarn).map((p) => [p.name, p.version]), [['@scope/pkg', '1.2.3'], ['lodash', '4.17.21']]);
  const bun = '{\n  "lockfileVersion": 1,\n  "packages": {\n    "next": ["next@14.1.0", "", {}, "sha512-x"],\n    "@scope/a": ["@scope/a@2.0.0", "", {}, "sha512-y"],\n  }\n}\n';
  assert.deepEqual(lockedPackages('bun.lock', bun).map((p) => [p.name, p.version]), [['next', '14.1.0'], ['@scope/a', '2.0.0']]);
});

// ---------- test mode in a live app ----------

test('live: a live-mode webhook at the live site, and no Stripe test key on the live site', async () => {
  const dir = makeApp({ 'package.json': { name: 'shop', dependencies: { next: '15', stripe: '17' } } });
  const s = appState(dir, { liveUrl: 'https://shop.app' });
  const live = (eps, script) => fakeFetch({
    'GET https://api.stripe.com/v1/account': { charges_enabled: true, payouts_enabled: true },
    'GET https://api.stripe.com/v1/webhook_endpoints': { data: eps },
    'GET https://shop.app/_next/static/app.js': new Response(script, { status: 200, headers: { 'content-type': 'application/javascript' } }),
    'GET https://shop.app': '<html><head><title>Shop</title><script src="/_next/static/app.js"></script></head><body><h1>Shop</h1></body></html>',
  });
  const env = { STRIPE_SECRET_KEY: 'sk_live_abcdefghijklmnop' };
  let by = await run(s, ['pay-live'], { env, fetch: live([], 'x') });
  assert.equal(by['pay-live'].ok, false);
  assert.match(by['pay-live'].detail, /no live-mode Stripe webhook points at shop\.app: test and live webhooks are separate/);

  const ep = [{ url: 'https://shop.app/api/webhook', status: 'enabled', enabled_events: ['*'] }];
  by = await run(s, ['pay-live'], { env, fetch: live(ep, 'const stripe = loadStripe("pk_test_51AbCdEfGhIjKlMnOp");') });
  assert.equal(by['pay-live'].ok, false);
  assert.match(by['pay-live'].detail, /the live site still loads Stripe with a test key \(pk_test_… in \/_next\/static\/app\.js\)/);
  assert.ok(!JSON.stringify(by['pay-live']).includes('51AbCdEfGhIjKlMnOp'), 'the key itself never goes in the result');

  by = await run(s, ['pay-live'], { env, fetch: live(ep, 'loadStripe("pk_live_51AbCdEfGhIjKlMnOp")') });
  assert.equal(by['pay-live'].ok, true, by['pay-live'].detail);
  assert.match(by['pay-live'].detail, /a live webhook points at shop\.app/);
});

test('host env: the webhook’s signing secret, and the names the code reads, set for production', async () => {
  const dir = makeApp({
    'package.json': { name: 'shop', dependencies: { next: '15', stripe: '17' } },
    'app/api/webhook/route.ts': "export async function POST(req) {\n  const event = stripe.webhooks.constructEvent(await req.text(), req.headers.get('stripe-signature'), process.env.STRIPE_WEBHOOK_SECRET);\n  return Response.json({});\n}\n",
    'components/Buy.tsx': "'use client';\nconst stripe = loadStripe(process.env.NEXT_PUBLIC_STRIPE_KEY);\n",
    'scripts/seed.ts': 'const url = process.env.SEED_DATABASE_URL;\n',
  });
  const s = appState(dir, { liveUrl: 'https://shop.app', integrations: { vercel: true } });
  const fetch = fakeFetch({
    'GET https://api.vercel.com/v9/projects?': { projects: [{ id: 'prj_1', name: 'shop', targets: { production: { alias: ['shop.app'] } } }] },
    'GET https://api.vercel.com/v9/projects/prj_1': { id: 'prj_1', name: 'shop' },
    'GET https://api.vercel.com/v10/projects/prj_1/env': { envs: [{ key: 'STRIPE_WEBHOOK_SECRET', target: ['preview', 'development'] }] },
  });
  const by = await run(s, ['host-env'], { env: { VERCEL_TOKEN: 'vercel_x' }, fetch });
  assert.equal(by['host-env'].ok, false);
  assert.match(by['host-env'].detail, /^STRIPE_WEBHOOK_SECRET \(preview and development only\), NEXT_PUBLIC_STRIPE_KEY aren't set for production in Vercel/);
  assert.ok(!/SEED_DATABASE_URL/.test(by['host-env'].detail), 'scripts that don’t run in production are left out');
  assert.ok(by['host-env'].proof.some((p) => p.kind === 'note' && /STRIPE_WEBHOOK_SECRET: the payment webhook’s signing secret/.test(p.text)));
});

// ---------- proof ----------

test('every result carries its proof: the request, what came back, the code; keys never', async () => {
  const dir = makeApp({
    'package.json': { name: 'shop', dependencies: { next: '15', stripe: '17' } },
    'app/api/chat/route.ts': "import OpenAI from 'openai';\nconst ai = new OpenAI({ apiKey: 'sk-proj-abcdefghijklmnopqrstuvwxyz' });\nexport async function POST() { return Response.json(await ai.responses.create({})); }\n",
  });
  const s = appState(dir, { liveUrl: 'https://shop.app' });
  const calls = [];
  const fetch = fakeFetch({
    'GET https://api.stripe.com/v1/webhook_endpoints': { data: [{ url: 'https://shop.app/api/webhook?token=supersecretvalue', status: 'enabled', enabled_events: ['*'] }] },
    'GET https://api.stripe.com/v1/prices': { data: [{ id: 'price_1', type: 'recurring' }] },
    'POST https://shop.app/api/webhook': new Response('{"error":"No signatures found matching the expected signature for payload"}', { status: 400, headers: { 'content-type': 'application/json' } }),
    'GET https://shop.app/privacy': '<html><title>Privacy</title></html>',
    'GET https://shop.app/terms': '<html><title>Terms</title></html>',
    'GET https://shop.app': '<html><head><title>Shop</title></head><body><h1>Shop</h1></body></html>',
  }, calls);
  const results = await runVerify(s, { env: { STRIPE_SECRET_KEY: 'sk_test_abcdefghijklmnop' }, files: walk(dir), only: ['pay-webhook', 'land-legal', 'land-page', 'host-deploy', 'ai-limits'], fetch, repo: null });
  const by = Object.fromEntries(results.map((r) => [r.id, r]));

  // The webhook probe: the request Liftoff sent, the status and what the webhook said.
  const probe = by['pay-webhook'].proof.find((p) => p.method === 'POST');
  assert.equal(probe.status, 400);
  assert.match(probe.said, /No signatures found/);
  assert.equal(probe.url, 'https://shop.app/api/webhook?token=%E2%80%A6', 'a secret-looking query value is cut');
  // Stripe's answer: a count, never its contents.
  const listed = by['pay-webhook'].proof.find((p) => /api\.stripe\.com\/v1\/webhook_endpoints/.test(p.url));
  assert.equal(listed.said, '1 item');
  // The home page, fetched once, is proof for each check that read it.
  for (const id of ['land-page', 'host-deploy']) assert.ok(by[id].proof.some((p) => p.url === 'https://shop.app/' || p.url === 'https://shop.app'), id);
  assert.equal(calls.filter((c) => c.url === 'https://shop.app').length, 2, 'land-page reads it once, host-deploy asks it itself');
  assert.match(by['land-legal'].proof.map((p) => p.said).join(' '), /a page titled "Privacy"/);
  // Code lines are masked.
  const code = JSON.stringify(by['ai-limits'].proof || []);
  assert.ok(!code.includes('abcdefghijklmnopqrstuvwxyz'));
  assert.ok(!JSON.stringify(results).includes('sk_test_abcdefghijklmnop'), 'the Stripe key never goes in');
  assert.ok(!JSON.stringify(results).includes('supersecretvalue'));
  for (const r of results) for (const p of r.proof || []) assert.ok(!('headers' in p) && !('body' in p), 'no headers or bodies are kept');

  // Verify keeps the proof with the check.
  applyVerify(s, results);
  assert.ok(Array.isArray(s.checklist['pay-webhook'].verify.proof));
  // A rescan keeps the code scan's proof the same way.
  applyScan(s, [{ id: 'pay-hook-signed', ok: true, detail: 'app/api/webhook/route.ts:1 checks it', proof: [{ kind: 'code', file: 'app/api/webhook/route.ts', line: 1, text: 'constructEvent()' }] }]);
  assert.equal(s.checklist['pay-hook-signed'].verify.proof.length, 1);
});

test('the key check shows where it looked, and the masked line a key is on', async () => {
  const clean = await run(appState(makeApp({ 'package.json': { name: 'x' }, 'app/page.tsx': 'export default () => null;\n' })), ['sec-keys']);
  assert.equal(clean['sec-keys'].ok, true);
  assert.match(clean['sec-keys'].proof[0].text, /Looked for 15 kinds of secret key in 2 files, build output included/);
  const leaky = await run(appState(makeApp({ 'package.json': { name: 'x' }, 'src/pay.js': "// pay\nconst stripe = new Stripe('sk_live_abcdefghijklmnopqrstu');\n" })), ['sec-keys']);
  assert.equal(leaky['sec-keys'].ok, false);
  const line = leaky['sec-keys'].proof.find((p) => p.kind === 'code');
  assert.deepEqual([line.file, line.line], ['src/pay.js', 2]);
  assert.match(line.text, /sk_live_••••/);
  assert.ok(!JSON.stringify(leaky).includes('abcdefghijklmnopqrstu'), 'the key itself never goes in');
});

test('a single record isn’t shown as a count of items', async () => {
  const { recorder } = await import('../lib/evidence.mjs');
  const answers = {
    'https://api.osv.dev/v1/vulns/GHSA-1': { id: 'GHSA-1', summary: 'x', affected: [{}], references: [{}, {}] },
    'https://api.stripe.com/v1/prices': { object: 'list', data: [{}, {}, {}], has_more: false, url: '/v1/prices' },
  };
  const rec = recorder(async (url) => new Response(JSON.stringify(answers[url]), { headers: { 'content-type': 'application/json' } }));
  for (const url of Object.keys(answers)) await (await rec.fetch(url)).json();
  const said = Object.fromEntries([...rec.log.values()].map((e) => [e.url, e.said]));
  assert.equal(said['https://api.osv.dev/v1/vulns/GHSA-1'], null);
  assert.equal(said['https://api.stripe.com/v1/prices'], '3 items');
});

test('masking: keys in answers and code, secret query values', () => {
  assert.equal(mask('key sk_live_51ABCDEFGHIJKLMNOP and whsec_abcdefgh123'), 'key sk_live_•••• and whsec_••••');
  assert.equal(mask('const k = "ghp_abcdefghijklmnopqrstuvwxyz0123"'), 'const k = "ghp_••••"');
  assert.match(mask("apiKey: 'abcdefgh12345678'"), /apiKey: '••••'/);
  assert.match(mask('eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.abcdefghijk'), /^eyJ••••$/);
  assert.equal(cleanUrl('https://user:pw@x.dev/a?access_token=abc&page=2'), 'https://x.dev/a?access_token=%E2%80%A6&page=2');
});
