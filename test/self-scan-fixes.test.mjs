// Fixes from scanning Liftoff's own repo (1 Jan 2027). Most of what it found
// was the scanner reading code that looks for a problem as the problem. Each
// false alarm here has its real case next to it, which must still be found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-self-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';

const { codeOnly, readMoney, checksFrom } = await import('../lib/money.mjs');
const { scanSecrets, walk } = await import('../lib/scan.mjs');
const { CODE_CHECKS } = await import('../lib/checks-code.mjs');
const { SECURITY_CHECKS } = await import('../lib/checks-security.mjs');
const { runVerify } = await import('../lib/verify.mjs');

let n = 0;
function makeApp(files) {
  const dir = path.join(tmp, `app${n++}`);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return dir;
}
const hooks = (files) => {
  const dir = makeApp(files);
  const m = readMoney(dir, walk(dir));
  return { m, ...Object.fromEntries(checksFrom(m).map((f) => [f.id.replace('pay-hook-', ''), f])) };
};
const ctxOf = (files, state = {}) => {
  const root = makeApp(files);
  return { root, files: walk(root), memo: {}, env: {}, config: {}, state };
};

// ---------- the private key ----------

test('a private key is found by its key, not by its header', () => {
  const kinds = (body, name = 'lib/a.js') => scanSecrets(makeApp({ [name]: body })).map((h) => `${h.kind}:${h.line}`);
  // Code that checks what was pasted, a hint, a placeholder.
  assert.deepEqual(kinds("check: (v) => (/^-----BEGIN PRIVATE KEY-----[\\s\\S]+-----END PRIVATE KEY-----$/.test(v) ? null : 'Paste the whole .p8 file, from -----BEGIN PRIVATE KEY----- to -----END PRIVATE KEY-----.'),"), []);
  assert.deepEqual(kinds("const KEY = '-----BEGIN PRIVATE KEY-----\\nYOUR_KEY_HERE\\n-----END PRIVATE KEY-----';"), []);
  assert.deepEqual(kinds(`const KEY = \`-----BEGIN PRIVATE KEY-----\n${'x'.repeat(64)}\n-----END PRIVATE KEY-----\`;`), []);

  // Real keys, made here, in the ways they end up in code.
  const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const pem = ec.export({ type: 'pkcs8', format: 'pem' });
  const old = rsa.export({ type: 'pkcs1', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'x' });
  assert.match(old, /Proc-Type: 4,ENCRYPTED/);
  assert.deepEqual(kinds(`const KEY = \`${pem}\`;`), ['private key:1']);
  assert.deepEqual(kinds(`const KEY = ${JSON.stringify(pem)};`), ['private key:1'], 'one line, with \\n');
  assert.deepEqual(kinds(JSON.stringify({ private_key: rsa.export({ type: 'pkcs8', format: 'pem' }) }).replaceAll('/', '\\/'), 'key.json'), ['private key:1'], 'a service account file');
  assert.deepEqual(kinds(`const KEY = [\n${pem.trim().split('\n').map((l) => `  '${l}',`).join('\n')}\n].join('\\n');`), ['private key:2'], 'line by line');
  assert.deepEqual(kinds(`const KEY = \`${rsa.export({ type: 'pkcs1', format: 'pem' })}\`;`), ['private key:1']);
  assert.deepEqual(kinds(`const KEY = \`${old}\`;`), ['private key:1'], 'with an old Proc-Type line');
  // A real one further down a file that checks the header first.
  assert.deepEqual(kinds(`const ok = (v) => v.startsWith('-----BEGIN PRIVATE KEY-----');\nconst KEY = \`${pem}\`;`), ['private key:2']);
});

// ---------- what counts as code ----------

test('codeOnly blanks comments and patterns and keeps strings and places', () => {
  const src = "a = b / c / d; x(/we'bhook\\/[/]/g); `t ${a ? `/x/` : /q/} //no`; // gone\nconst u = 'https://x/*y'; /* gone */ z();\n<p>Don't</p>";
  const out = codeOnly(src);
  assert.equal(out.length, src.length);
  assert.ok(!/gone|hook|q/.test(out), out);
  assert.match(out, /a = b \/ c \/ d;/);
  assert.match(out, /\/x\/` : \/ \/\} \/\/no`/);
  assert.match(out, /'https:\/\/x\/\*y';\s+z\(\);\n<p>Don't<\/p>/);
  assert.ok(codeOnly(src, { patterns: true }).includes("/we'bhook\\/[/]/g"));
  assert.ok(!/https/.test(codeOnly(src, { strings: false })));
});

// ---------- the payment webhook ----------

test('code that looks for webhooks, or tries one without a signature, isn’t a webhook', () => {
  const { m } = hooks({
    'lib/rules.js': "const PAYPAL = /verify-webhook-signature|paypal-transmission-sig/;\nconst STRIPE = /\\.webhooks\\.constructEvent\\(/;\nexport const has = (s) => { try { return PAYPAL.test(s) || STRIPE.test(s); } catch {} };",
    'lib/probe.js': "export const probe = (url) => refusesUnsigned(url, 'Paddle-Signature');\nexport const post = (url, headers) => fetch(url, { method: 'POST', headers: { 'Stripe-Signature': 'none', ...headers } });",
  });
  assert.deepEqual(m.handlers, []);
  // Reading the header is handling events, however it's read.
  for (const how of ["req.headers['stripe-signature']", "request.headers.get('stripe-signature')", "c.req.header('stripe-signature')", "getHeader(event, 'stripe-signature')"]) {
    assert.equal(hooks({ 'server/pay.js': `export async function pay(req) { const sig = ${how}; check(sig); }` }).m.handlers.length, 1, how);
  }
  assert.equal(hooks({ 'lib/pay.js': "export function pay(req) { const { 'stripe-signature': sig } = req.headers; check(sig); }" }).m.handlers.length, 1);
  // PayPal asked, and its answer never read: still a hole.
  const bad = hooks({ 'api/webhook.js': "export default async function h(req, res) { await fetch(`${BASE}/v1/notifications/verify-webhook-signature`, { method: 'POST', body: '{}', signal: AbortSignal.timeout(5000) }); res.status(200).end(); }" });
  assert.equal(bad.signed.ok, false);
  assert.match(bad.signed.detail, /never reads its answer/);
});

const SERVER = (route, rest = '') => `import express from 'express';
import Stripe from 'stripe';
import { saveOrder, listPosts } from './orders.js';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const app = express();
app.get('/posts', async (req, res) => {
  try {
    res.json(await listPosts());
  } catch (e) {
    console.error(e);
    res.json([]);
  }
});
app.get('/weather', async (req, res) => res.json(await (await fetch('https://api.weather.example/now')).json()));
${route}
${rest}
app.listen(3000);`;
const ORDERS = `export async function saveOrder(o) {
  await db.insert(o);
}
export async function listPosts() {
  try { return await db.posts(); } catch {}
}`;

test('in a file with many routes, only the webhook’s own code is its business', () => {
  const good = hooks({
    'server.js': SERVER(`app.post('/stripe/webhook', express.raw({ type: '*/*' }), async (req, res) => {
  const event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.WHSEC);
  await saveOrder(event.data.object);
  res.json({ received: true });
});`),
    'orders.js': ORDERS,
  });
  assert.equal(good.retry.ok, true, good.retry.detail);
  assert.equal(good.calls.ok, true, good.calls.detail);
  assert.match(good.alert.detail, /nothing in the webhook reports a failure/);

  // The same file with the webhook's own failures: in the route, in a
  // handler named elsewhere in the file, and in the helper it uses.
  const inRoute = hooks({
    'server.js': SERVER(`app.post('/stripe/webhook', express.raw({ type: '*/*' }), async (req, res) => {
  const event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.WHSEC);
  try { await saveOrder(event.data.object); } catch (e) { console.error(e); }
  res.json({ received: true });
});`),
    'orders.js': ORDERS,
  });
  assert.match(inRoute.retry.detail, /^server\.js:17 catches the error and carries on, so Stripe/);

  const byName = hooks({
    'server.js': SERVER("app.post('/stripe/webhook', express.raw({ type: '*/*' }), onStripe);", `const handlers = { 'checkout.session.completed': fulfil };
async function onStripe(req, res) {
  const event = verified(req);
  await handlers[event.type]?.(event.data.object);
  res.json({ received: true });
}
function verified(req) {
  return stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.WHSEC);
}
async function fulfil(o) {
  try { await saveOrder(o); } catch (e) { console.error(e); }
  await fetch('https://kitchen.example/orders', { method: 'POST' });
}`),
    'orders.js': ORDERS,
  });
  assert.match(byName.retry.detail, /^server\.js:26 catches the error and carries on, so Stripe/);
  assert.match(byName.calls.detail, /server\.js:27 calls kitchen\.example with no time limit/);

  const inHelper = hooks({
    'server.js': SERVER(`app.post('/stripe/webhook', express.raw({ type: '*/*' }), async (req, res) => {
  const event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.WHSEC);
  await saveOrder(event.data.object);
  res.json({ received: true });
});`),
    'orders.js': ORDERS.replace('await db.insert(o);', 'try { await db.insert(o); } catch {}'),
  });
  assert.match(inHelper.retry.detail, /^orders\.js:2 catches the error and carries on, so Stripe/);
});

test('a catch around the whole server answers for the webhook inside it', () => {
  const app = (end) => hooks({
    'server.js': `import http from 'node:http';
import Stripe from 'stripe';
const stripe = new Stripe(process.env.KEY);
http.createServer(async (req, res) => {
  try {
    if (req.url === '/api/webhook') {
      const event = stripe.webhooks.constructEvent(await raw(req), req.headers['stripe-signature'], process.env.WHSEC);
      await save(event);
      return res.end('ok');
    }
    res.end('hello');
  } catch (e) {
    ${end}
  }
}).listen(3000);`,
  });
  assert.match(app("console.error(e); res.end('ok');").retry.detail, /server\.js:12 catches the error and carries on/);
  assert.equal(app('console.error(e); res.writeHead(500); res.end();').retry.ok, true);
});

// The webhook route hands the signature to a method of an object it didn't import.
const HANDED = (method) => ({
  'server/app.js': `export const handle = (ctx) => async (req, res) => {
  if (req.url === '/billing/webhook') return res.end(JSON.stringify(await ctx.billing.webhook(req.raw, req.headers['stripe-signature'])));
  try { await page(req, res); } catch {}
};`,
  'server/billing.js': `import crypto from 'node:crypto';
// Stripe
export class Billing {
  page() { try { draw(); } catch {} }
  async webhook(raw, sig) {
    const want = crypto.createHmac('sha256', this.secret).update(raw).digest();
    if (!crypto.timingSafeEqual(want, Buffer.from(sig, 'hex'))) throw new Error('Bad signature');
    await this.grant(JSON.parse(raw));
  }
  async grant(ev) {
    ${method}
  }
}`,
});

test('a signature handed to another file’s method is followed there', () => {
  const bad = hooks(HANDED('try { await this.save(ev); } catch (e) { console.error(e); }'));
  assert.match(bad.retry.detail, /^server\/billing\.js:11 catches the error and carries on, so Stripe/);
  assert.match(bad.signed.detail, /server\/billing\.js checks Stripe's signature itself/);
  assert.equal(hooks(HANDED('await this.save(ev);')).retry.ok, true);
});

test('an error kept and thrown at the end, and a failed alert, aren’t a webhook saying OK', () => {
  const later = hooks(HANDED('let failed = null;\n    for (const x of ev.items) { try { await this.save(x); } catch (e) { failed = e; console.error(e); } }\n    if (failed) throw failed;'));
  assert.equal(later.retry.ok, true, later.retry.detail);
  const kept = hooks(HANDED('let failed = null;\n    for (const x of ev.items) { try { await this.save(x); } catch (e) { failed = e; } }\n    if (failed) console.error(failed);'));
  assert.equal(kept.retry.ok, false, 'kept and never thrown');

  const told = hooks(HANDED('try { await this.save(ev); } catch (e) { await sendSlack(`Order failed: ${e}`).catch(() => {}); throw e; }'));
  assert.equal(told.retry.ok, true, told.retry.detail);
  assert.equal(told.alert.ok, true, told.alert.detail);
  // Telling the kitchen is the order itself.
  const kitchen = hooks(HANDED('await this.save(ev); await notifyKitchen(ev).catch(() => {});'));
  assert.equal(kitchen.retry.ok, false);
});

// ---------- AI ----------

const SDK = "import Anthropic from '@anthropic-ai/sdk';\nconst client = new Anthropic();\n";
const ASK = "await client.messages.create({ model: 'm', messages: [] })";
const ai = (files) => {
  const ctx = ctxOf({ 'package.json': { dependencies: { '@anthropic-ai/sdk': '1' } }, ...files });
  return { limits: CODE_CHECKS['ai-limits'](ctx), cap: CODE_CHECKS['ai-cap'](ctx), rate: SECURITY_CHECKS['sec-rate'](ctx) };
};

test('a script the owner runs has no visitors to limit, and a bot does', () => {
  const setup = ai({ 'setup.mjs': `#!/usr/bin/env node\n${SDK}await provision(client);` });
  assert.equal(setup.limits.ok, null);
  assert.match(setup.limits.detail, /scripts you run yourself/);
  assert.equal(setup.rate.ok, true);
  assert.equal(setup.cap.ok, null, 'it asks the AI nothing');
  // It does ask: no visitors, but a reply that can still be as long as it likes.
  const seed = ai({ 'scripts/seed.mjs': `${SDK}${ASK};` });
  assert.equal(seed.limits.ok, null);
  assert.equal(seed.cap.ok, false);

  for (const [name, files] of Object.entries({
    bot: { 'bot.mjs': `#!/usr/bin/env node\nimport { Client } from 'discord.js';\n${SDK}discord.on('messageCreate', async () => ${ASK});` },
    server: { 'bin/serve.mjs': `#!/usr/bin/env node\n${SDK}http.createServer(async (q, s) => s.end(${ASK})).listen(1);` },
    used: { 'scripts/ask.mjs': `${SDK}function ask() { return ${ASK}; }\nmodule.ask = ask;`, 'app/api/chat/route.js': "import '../../../scripts/ask.mjs';\nimport x from '../../../scripts/ask.mjs';" },
    route: { 'app/api/chat/route.js': `${SDK}export async function POST() { return Response.json(${ASK}); }` },
  })) {
    const r = ai(files);
    assert.equal(r.limits.ok, false, name);
    assert.equal(r.rate.ok, false, name);
  }
});

test('a limit in the routes in front of a shared AI file counts, when they all have one', () => {
  const lib = { 'lib/ai.js': `${SDK}export const ask = async () => ${ASK};` };
  const limited = "import { ask } from '../../../lib/ai.js';\nexport async function POST(req) { await rateLimit(req); return Response.json(await ask()); }";
  const open = limited.replace('await rateLimit(req); ', '');
  const both = ai({ ...lib, 'app/api/chat/route.js': limited });
  assert.match(both.limits.detail, /app\/api\/chat\/route\.js:2/);
  assert.match(both.rate.detail, /app\/api\/chat\/route\.js:2/);
  const one = ai({ ...lib, 'app/api/chat/route.js': limited, 'app/api/sum/route.js': open });
  assert.equal(one.limits.ok, false);
  assert.equal(one.rate.ok, false);
});

test('a budget on an agent’s session caps what it costs', () => {
  const call = (more) => ai({ 'server/run.js': `${SDK}export const run = () => client.beta.sessions.create({ agent: 'a'${more} });` }).cap.ok;
  assert.equal(call(", budget: { type: 'limit', max_list_cost: { amount: '300', currency: 'USD' } }"), true);
  assert.equal(call(''), false);
});

// ---------- the live site ----------

test('a health check at /healthz is found, and a broken one still fails', async () => {
  const run = async (paths, config = {}) => {
    const root = makeApp({ 'package.json': { name: 'x' }, '.github/workflows/uptime.yml': 'on: push' });
    const state = { root, liveUrl: 'https://x.example/', platforms: ['web'], config, checklist: {}, steps: {} };
    const fetch = async (u) => new Response('{}', { status: paths[new URL(u).pathname] || 404 });
    return (await runVerify(state, { only: ['mon-uptime'], fetch, env: {} })).find((r) => r.id === 'mon-uptime');
  };
  assert.match((await run({ '/api/health': 401, '/healthz': 200 })).detail, /^\/healthz ok/);
  assert.match((await run({ '/api/health': 500 })).detail, /^\/api\/health answered 500/);
  assert.match((await run({ '/up': 500, '/healthz': 200 }, { 'health.path': '/up' })).detail, /^\/up answered 500/);
});
