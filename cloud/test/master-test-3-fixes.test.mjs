// Fixes from the third master test (29 Nov 2026): importing runs Verify, so
// the first screen shows what the free security checks found; and a Launch
// Pass bought for an app already on Watch or Pro covers the plan's next
// payment instead of selling days of watching it already pays for.
// Liftoff's own Stripe account is a fake here: nothing real is charged.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { FIXTURES, signIn, startTest, tmpDir } from './helpers.mjs';

const KEY = 'sk_test_liftoff_own_account';
const WHSEC = 'whsec_test_liftoff_webhook_secret';
const PAID = { LIFTOFF_STRIPE_SECRET_KEY: KEY, LIFTOFF_STRIPE_WEBHOOK_SECRET: WHSEC };
const DAY = 86_400_000;
const rand = () => crypto.randomBytes(10).toString('hex');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// ---------- import runs Verify ----------

// Taskpad as the test found it: a Next.js with a critical hole, a list route
// anyone signed in can open, and an AI route with no limit.
function taskpad() {
  const dir = tmpDir('lc-taskpad-');
  const files = {
    'package.json': JSON.stringify({ name: 'taskpad', private: true, dependencies: { next: '15.1.0', react: '19.0.0', openai: '4.73.0', '@supabase/supabase-js': '2.46.1' } }),
    'app/page.tsx': 'export default function Home() { return <h1>Taskpad</h1>; }\n',
    'app/api/lists/[id]/route.ts': [
      "import { createClient } from '@supabase/supabase-js';",
      'const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);',
      'export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {',
      '  const { id } = await params;',
      "  const { data: { user } } = await admin.auth.getUser(req.headers.get('authorization')?.slice(7));",
      "  if (!user) return new Response('Sign in first', { status: 401 });",
      "  const { data } = await admin.from('lists').select('*').eq('id', id).single();",
      '  return Response.json(data);',
      '}',
    ].join('\n'),
    'app/api/summarize/route.ts': "import OpenAI from 'openai';\nconst openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });\nexport async function POST(req: Request) {\n  const { text } = await req.json();\n  const r = await openai.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: text }] });\n  return Response.json({ summary: r.choices[0].message.content });\n}\n",
  };
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return zipDirectory(dir);
}

// OSV.dev and npm, as the package check asks them.
const CRIT = { id: 'GHSA-f82v-jwr5-mffw', summary: 'Authorization bypass in Next.js middleware', database_specific: { severity: 'CRITICAL' }, affected: [{ package: { name: 'next', ecosystem: 'npm' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '15.0.0' }, { fixed: '15.2.3' }] }] }] };
async function advisories(url, opts = {}) {
  const u = new URL(String(url));
  if (u.host === 'api.osv.dev' && u.pathname === '/v1/querybatch') return json({ results: JSON.parse(opts.body).queries.map((q) => ({ vulns: q.package.name === 'next' ? [{ id: CRIT.id }] : [] })) });
  if (u.host === 'api.osv.dev' && u.pathname === `/v1/vulns/${CRIT.id}`) return json(CRIT);
  if (u.host === 'api.npmjs.org') return json(Object.fromEntries(['next', 'react', 'openai', '@supabase/supabase-js'].map((n) => [n, { downloads: 1e6 }])));
  return new Response('not found', { status: 404 });
}

test('importing runs the free checks: the first screen shows the security problems, the most serious first', async () => {
  const t = await startTest({ safeFetch: advisories });
  try {
    const me = await signIn(t.base);
    const r = await me.call('POST', '/api/import/zip?name=taskpad.zip', taskpad(), { 'content-type': 'application/zip' });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.lastVerifiedAt, 'Verify ran at import');
    const found = r.body.cloud.scan.failing.map((f) => f.id);
    assert.deepEqual(found.slice(0, 3), ['sec-deps', 'sec-owner', 'sec-rate'], found.join(', '));
    assert.ok(found.includes('ai-limits'), found.join(', '));
    const deps = r.body.cloud.scan.failing.find((f) => f.id === 'sec-deps');
    assert.match(deps.detail, /next@15\.1\.0 has a critical security hole \(GHSA-f82v-jwr5-mffw, fixed in 15\.2\.3\)/);
    assert.match(r.body.cloud.scan.failing.find((f) => f.id === 'sec-owner').detail, /app\/api\/lists\/\[id\]\/route\.ts:7/);
    // The Checks tab says the same: they failed Verify, not "waiting".
    const check = (id) => r.body.checklist.find((c) => c.id === id);
    for (const id of ['sec-deps', 'sec-owner', 'sec-rate']) assert.equal(check(id).verify?.ok, false, id);
  } finally {
    await t.stop();
  }
});

test('an import stands when Verify can’t finish', async () => {
  const t = await startTest({ safeFetch: advisories });
  try {
    const me = await signIn(t.base);
    const real = t.ctx.store.updateApp.bind(t.ctx.store);
    let n = 0;
    // Verify's save fails once; the import's own saves go through.
    t.ctx.store.updateApp = (uid, slug, fn, o) => (new Error().stack.includes('verifyApp') && !n++ ? (() => { throw new Error('disk full'); })() : real(uid, slug, fn, o));
    const r = await me.call('POST', '/api/import/zip?name=taskpad.zip', taskpad(), { 'content-type': 'application/zip' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.name, 'Taskpad');
    assert.equal(n, 1);
  } finally {
    await t.stop();
  }
});

// ---------- a Launch Pass on Watch or Pro ----------

// Liftoff's own Stripe account: Checkout, subscriptions, customers and their
// balance, charges and refunds.
function fakeStripe() {
  const s = { sessions: new Map(), subs: new Map(), customers: new Map(), charges: new Map(), txns: [], created: [] };
  s.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host !== 'api.stripe.com') return json({ error: { message: `fake: ${u.host}` } }, 404);
    const form = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : {};
    const M = opts.method || 'GET';
    const q = u.searchParams;
    if (u.pathname === '/v1/checkout/sessions' && M === 'POST') {
      const id = `cs_test_${rand()}`;
      const session = { id, object: 'checkout.session', mode: form.mode, url: `https://checkout.stripe.com/c/pay/${id}`, status: 'open', payment_status: 'unpaid', payment_intent: null, subscription: null, customer: form.customer || null, amount_total: Number(form['line_items[0][price_data][unit_amount]']), currency: 'usd', livemode: false, metadata: { kind: form['metadata[kind]'], uid: form['metadata[uid]'], slug: form['metadata[slug]'], plan: form['metadata[plan]'] }, form };
      s.sessions.set(id, session);
      s.created.push(form);
      return json(session);
    }
    if (u.pathname === '/v1/checkout/sessions' && M === 'GET') return json({ data: [...s.sessions.values()].filter((x) => x.payment_intent === q.get('payment_intent')) });
    let m = /^\/v1\/checkout\/sessions\/(cs_\w+)$/.exec(u.pathname);
    if (m) return s.sessions.has(m[1]) ? json(s.sessions.get(m[1])) : json({ error: { message: 'No such checkout.session' } }, 404);
    m = /^\/v1\/subscriptions\/(sub_\w+)$/.exec(u.pathname);
    if (m) return s.subs.has(m[1]) ? json(s.subs.get(m[1])) : json({ error: { message: 'No such subscription' } }, 404);
    m = /^\/v1\/customers\/(cus_\w+)$/.exec(u.pathname);
    if (m && M === 'GET') return s.customers.has(m[1]) ? json(s.customers.get(m[1])) : json({ error: { message: 'No such customer' } }, 404);
    m = /^\/v1\/customers\/(cus_\w+)\/balance_transactions$/.exec(u.pathname);
    if (m && M === 'POST') {
      const cus = s.customers.get(m[1]);
      if (!cus) return json({ error: { message: 'No such customer' } }, 404);
      const key = opts.headers?.['idempotency-key'];
      const seen = s.txns.find((x) => x.key && x.key === key);
      if (seen) return json(seen.txn);
      const txn = { id: `cbtxn_${rand()}`, object: 'customer_balance_transaction', amount: Number(form.amount), currency: form.currency, customer: cus.id, description: form.description, metadata: { kind: form['metadata[kind]'], slug: form['metadata[slug]'], session: form['metadata[session]'] } };
      cus.balance += txn.amount;
      s.txns.push({ key, txn });
      return json(txn);
    }
    m = /^\/v1\/charges\/(ch_\w+)$/.exec(u.pathname);
    if (m) return s.charges.has(m[1]) ? json(s.charges.get(m[1])) : json({ error: { message: 'No such charge' } }, 404);
    if (u.pathname === '/v1/disputes') return json({ data: [] });
    return json({ error: { message: `fake: no route ${M} ${u.pathname}` } }, 404);
  };
  s.subscribe = (id) => {
    const session = s.sessions.get(id);
    const f = session.form;
    const trialEnd = f['subscription_data[trial_end]'] ? Number(f['subscription_data[trial_end]']) : null;
    const customer = f.customer || `cus_test_${rand()}`;
    if (!s.customers.has(customer)) s.customers.set(customer, { id: customer, object: 'customer', balance: 0 });
    const sub = {
      id: `sub_test_${rand()}`, object: 'subscription', status: trialEnd ? 'trialing' : 'active', customer, cancel_at_period_end: false, cancel_at: null, trial_end: trialEnd, livemode: false,
      items: { data: [{ id: `si_test_${rand()}`, current_period_end: trialEnd || Math.floor((Date.now() + 12 * DAY) / 1000), price: { unit_amount: Number(f['line_items[0][price_data][unit_amount]']) } }] },
      metadata: { kind: f['subscription_data[metadata][kind]'], uid: f['subscription_data[metadata][uid]'], slug: f['subscription_data[metadata][slug]'], plan: f['subscription_data[metadata][plan]'] },
    };
    s.subs.set(sub.id, sub);
    Object.assign(session, { status: 'complete', payment_status: trialEnd ? 'no_payment_required' : 'paid', subscription: sub.id, customer });
    return sub;
  };
  s.pay = (id) => {
    const session = s.sessions.get(id);
    const pi = `pi_test_${rand()}`;
    const ch = `ch_test_${rand()}`;
    s.charges.set(ch, { id: ch, object: 'charge', payment_intent: pi, amount: session.amount_total, amount_refunded: 0, refunded: false, livemode: false });
    Object.assign(session, { status: 'complete', payment_status: 'paid', payment_intent: pi });
    return ch;
  };
  s.refund = (ch) => Object.assign(s.charges.get(ch), { amount_refunded: s.charges.get(ch).amount, refunded: true });
  s.last = () => [...s.sessions.values()].at(-1);
  return s;
}

const sign = (raw, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${crypto.createHmac('sha256', WHSEC).update(`${t}.${raw}`).digest('hex')}`;

async function setup() {
  const stripe = fakeStripe();
  const t = await startTest({ env: PAID, fetch: stripe.fetch, safeFetch: async () => new Response('', { status: 404 }) });
  const me = await signIn(t.base);
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
  const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
  t.ctx.store.updateApp(uid, slug, (s) => { s.liveUrl = 'https://invoicely.example/'; });
  const app = async () => (await me.get(`/api/apps/${slug}`)).body;
  const back = (id) => fetch(`${t.base}/billing/done?session_id=${id}`, { redirect: 'manual', headers: { cookie: me.cookie } });
  const hook = async (type, object) => {
    const raw = JSON.stringify({ id: `evt_${rand()}`, type, data: { object } });
    const r = await fetch(`${t.base}/billing/stripe-webhook`, { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'stripe-signature': sign(raw) } });
    assert.equal(r.status, 200, await r.text());
  };
  const startPlan = async (plan) => {
    assert.equal((await me.post(`/api/apps/${slug}/pro`, { plan })).status, 200);
    const id = stripe.last().id;
    const sub = stripe.subscribe(id);
    await back(id);
    return sub;
  };
  const buyPass = async () => {
    const r = await me.post(`/api/apps/${slug}/pass`);
    assert.equal(r.status, 200, r.text);
    const s = stripe.last();
    const ch = stripe.pay(s.id);
    assert.equal((await back(s.id)).headers.get('location'), `/?pass=ok#${slug}`);
    return { session: s, ch };
  };
  const log = () => fs.readFileSync(path.join(t.dataDir, 'billing', 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { t, me, stripe, slug, uid, app, back, hook, startPlan, buyPass, log };
}

test('a Launch Pass bought on Watch covers Watch’s next payment, once, and a refund takes the credit back', async () => {
  const { t, me, stripe, slug, uid, app, hook, startPlan, buyPass, log } = await setup();
  try {
    const sub = await startPlan('watch');
    let a = await app();
    assert.ok(a.cloud.pass.includes.includes('Watch’s next payment covered ($9), in place of 30 days of watching'), a.cloud.pass.includes.join(' | '));
    assert.ok(!a.cloud.pass.includes.some((x) => /30 days of Liftoff watching/.test(x)), 'not sold days it already pays for');

    const { session, ch } = await buyPass();
    assert.match(session.form['line_items[0][price_data][product_data][description]'], /and Watch’s next payment \(\$9\)\.$/);
    assert.equal(stripe.txns.length, 1);
    const [{ key, txn }] = stripe.txns;
    assert.equal(txn.amount, -900, 'a $9 credit');
    assert.equal(txn.customer, sub.customer);
    assert.equal(key, `pass-credit-${session.id}`);
    assert.match(txn.description, /Launch Pass for .+: covers the next Watch payment/);
    assert.equal(stripe.customers.get(sub.customer).balance, -900);

    a = await app();
    const periodEnd = new Date(sub.items.data[0].current_period_end * 1000).toISOString();
    assert.deepEqual(a.cloud.watch.pro.plan.covered, { at: periodEnd, usd: 9 });
    assert.ok(a.log.some((l) => l.msg === 'The Launch Pass covers Watch’s next payment ($9)'));
    assert.ok(log().some((l) => l.event === 'pass-credit' && l.usd === 9 && l.plan === 'watch'));
    const buys = (await me.get('/api/me/purchases')).body.items;
    assert.deepEqual(buys.find((x) => x.kind === 'pass').covered, { plan: 'watch', usd: 9 });

    // Stripe's webhook for the same payment adds nothing more.
    await hook('checkout.session.completed', stripe.sessions.get(session.id));
    assert.equal(stripe.txns.length, 1);

    // Refunded: the credit Stripe hasn't used comes back off, and Watch carries on.
    stripe.refund(ch);
    await hook('charge.refunded', { id: ch, object: 'charge' });
    assert.equal(stripe.txns.length, 2);
    assert.equal(stripe.txns[1].txn.amount, 900);
    assert.equal(stripe.txns[1].key, `pass-credit-back-${session.id}`);
    assert.equal(stripe.customers.get(sub.customer).balance, 0);
    a = await app();
    assert.equal(a.cloud.watch.pro.via, 'pro', 'Watch was paid for, so it stays');
    assert.equal(a.cloud.watch.pro.plan.covered, undefined);
    assert.equal(t.ctx.billing.load(uid).passes[slug].paid[0].credit.back.usd, 9);
    // A retried refund event doesn't take it twice.
    await hook('charge.refunded', { id: ch, object: 'charge' });
    assert.equal(stripe.txns.length, 2);
  } finally {
    await t.stop();
  }
});

test('a credit Stripe already used isn’t charged again after a refund', async () => {
  const { t, stripe, slug, uid, hook, startPlan, buyPass } = await setup();
  try {
    const sub = await startPlan('pro');
    const { ch } = await buyPass();
    assert.equal(stripe.txns[0].txn.amount, -2900, 'Pro’s price');
    // The next invoice took the credit.
    stripe.customers.get(sub.customer).balance = 0;
    stripe.refund(ch);
    await hook('charge.refunded', { id: ch, object: 'charge' });
    assert.equal(stripe.txns.length, 1, 'nothing added back');
    assert.equal(t.ctx.billing.load(uid).passes[slug].paid[0].credit.back.usd, 0);
  } finally {
    await t.stop();
  }
});

test('the pass first, then a plan: the days come with the pass and nothing is credited', async () => {
  const { t, stripe, slug, uid, app, startPlan, buyPass } = await setup();
  try {
    let a = await app();
    assert.ok(a.cloud.pass.includes.includes('30 days of Liftoff watching the live app, with alerts'));
    await buyPass();
    const sub = await startPlan('watch');
    assert.equal(sub.status, 'trialing', 'free until the pass’s days end');
    assert.equal(stripe.txns.length, 0);
    assert.equal(t.ctx.billing.load(uid).passes[slug].paid[0].credit, false);
    a = await app();
    assert.ok(a.cloud.watch.pro.plan.chargesFrom);
    assert.equal(a.cloud.watch.pro.plan.covered, undefined);
  } finally {
    await t.stop();
  }
});

test('the policies say what a pass bought on a plan does', async () => {
  const { t } = await setup();
  try {
    const refunds = await (await fetch(`${t.base}/refunds`)).text();
    assert.match(refunds, /already on Watch or Pro, and it covers that plan’s next payment instead of its 30 days/);
    assert.match(refunds, /A plan payment the pass covered is charged as usual, unless Stripe already took the credit off an invoice/);
    const terms = await (await fetch(`${t.base}/terms`)).text();
    assert.match(terms, /A Launch Pass bought for an app already on a plan covers its next payment instead/);
  } finally {
    await t.stop();
  }
});
