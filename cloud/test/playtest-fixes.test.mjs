// Fixes from the 2026-11-28 playtest's smaller findings: what you bought and
// its receipts, GitHub through the sign-in, the run meter while a run works,
// approval wording, GitHub's 404, and why a report isn't certified.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { GitHub } from '../lib/github.mjs';
import { assess, renderReport } from '../lib/report.mjs';
import { approvalText } from '../lib/tools.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, until } from './helpers.mjs';

const KEY = 'sk_test_liftoff_own_account';
const PAID = { LIFTOFF_STRIPE_SECRET_KEY: KEY, LIFTOFF_STRIPE_WEBHOOK_SECRET: 'whsec_test_liftoff' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Liftoff's own Stripe account: Checkout, and each payment's receipt.
function fakeStripe() {
  const s = { sessions: new Map(), asked: [] };
  s.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host !== 'api.stripe.com') return json({ error: { message: `fake: ${u.host}` } }, 404);
    if (u.pathname === '/v1/checkout/sessions' && opts.method === 'POST') {
      const form = Object.fromEntries(new URLSearchParams(opts.body));
      const id = `cs_test_${crypto.randomBytes(12).toString('hex')}`;
      const session = { id, url: `https://checkout.stripe.com/c/pay/${id}`, status: 'complete', payment_status: 'paid', payment_intent: `pi_${crypto.randomBytes(10).toString('hex')}`, amount_total: Number(form['line_items[0][price_data][unit_amount]']), currency: 'usd', livemode: false, metadata: { kind: form['metadata[kind]'], uid: form['metadata[uid]'], slug: form['metadata[slug]'] } };
      s.sessions.set(id, session);
      return json(session);
    }
    let m = /^\/v1\/checkout\/sessions\/(cs_\w+)$/.exec(u.pathname);
    if (m) return json(s.sessions.get(m[1]));
    m = /^\/v1\/payment_intents\/(pi_\w+)$/.exec(u.pathname);
    if (m) {
      s.asked.push(m[1]);
      return json({ id: m[1], latest_charge: { id: 'ch_1', receipt_url: `https://pay.stripe.com/receipts/${m[1]}` } });
    }
    return json({ error: { message: `fake: no route ${u.pathname}` } }, 404);
  };
  return s;
}

async function importApp(me) {
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  return (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body;
}

test('Account settings lists what you bought, with Stripe’s receipt for your own payments only', async () => {
  const stripe = fakeStripe();
  const t = await startTest({ env: PAID, fetch: stripe.fetch });
  try {
    const me = await signIn(t.base);
    const app = await importApp(me);
    let r = await me.get('/api/me/purchases');
    assert.deepEqual(r.body, { enabled: true, items: [], billingSlug: null });

    await me.post(`/api/apps/${app.slug}/pass`);
    const s = [...stripe.sessions.values()].at(-1);
    await fetch(`${t.base}/billing/done?session_id=${s.id}`, { redirect: 'manual', headers: { cookie: me.cookie } });
    r = await me.get('/api/me/purchases');
    assert.equal(r.body.items.length, 1);
    const [buy] = r.body.items;
    assert.equal(buy.kind, 'pass');
    assert.equal(buy.app, app.name);
    assert.equal(buy.amount, 14900);
    assert.equal(buy.tokens, 5000);
    assert.equal(buy.test, true);
    assert.equal(buy.receipt, true);

    r = await me.post('/api/me/purchases/receipt', { payment: buy.payment });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.url, `https://pay.stripe.com/receipts/${buy.payment}`);
    // A payment that isn't yours never reaches Stripe.
    r = await me.post('/api/me/purchases/receipt', { payment: 'pi_someoneelse0000001' });
    assert.equal(r.status, 404);
    assert.deepEqual(stripe.asked, [buy.payment]);
  } finally {
    await t.stop();
  }
});

test('with payments off there is nothing to list', async () => {
  const t = await startTest();
  try {
    const me = await signIn(t.base);
    assert.deepEqual((await me.get('/api/me/purchases')).body, { enabled: false, items: [], billingSlug: null });
  } finally {
    await t.stop();
  }
});

test('signing in with GitHub counts as GitHub connected, and a token takes its place', async () => {
  const t = await startTest();
  try {
    const me = await signIn(t.base);
    const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
    const github = async () => (await me.get('/api/accounts')).body.find((a) => a.id === 'github');
    assert.equal((await github()).connected, false);

    const secrets = t.ctx.store.getSecrets(uid);
    secrets.github = t.ctx.store.encrypt('gho_test');
    secrets.githubScope = 'read:user';
    t.ctx.store.saveSecrets(uid, secrets);
    assert.equal((await github()).connected, false, 'without repo scope it can’t set secrets or open pull requests');

    secrets.githubScope = 'repo,read:user';
    t.ctx.store.saveSecrets(uid, secrets);
    let g = await github();
    assert.equal(g.connected, true);
    assert.equal(g.via, 'signin');
    assert.match(g.note, /GitHub sign-in/);

    const r = await me.post('/api/accounts/github', { values: { GITHUB_TOKEN: 'github_pat_11ABCDEF_abcdef' } });
    assert.equal(r.status, 200, r.text);
    g = await github();
    assert.equal(g.connected, true);
    assert.equal(g.via, undefined, 'a token of its own');
  } finally {
    await t.stop();
  }
});

test('the run meter reads what a working run has cost, not only when it pauses', async () => {
  let finish;
  const hold = new Promise((r) => { finish = r; });
  const client = fakeAnthropic(async (s, tools) => {
    s.cost = '320'; // spent so far, with no usage event yet
    await hold;
    tools.end('500');
  });
  let reads = 0;
  const retrieve = client.beta.sessions.retrieve;
  client.beta.sessions.retrieve = (...args) => {
    reads++;
    return retrieve(...args);
  };
  const t = await startTest({ anthropic: client });
  try {
    const me = await signIn(t.base);
    const app = await importApp(me);
    const run = (await me.post(`/api/apps/${app.slug}/runs`, { steps: ['hosting'] })).body;
    const tokens = await until(async () => {
      const r = (await me.get(`/api/apps/${app.slug}/runs/${run.id}`)).body;
      return r.status === 'running' && r.tokens === 320 && r.tokens;
    });
    assert.equal(tokens, 320);
    const before = reads;
    assert.ok(before >= 1);
    await me.get(`/api/apps/${app.slug}/runs/${run.id}`);
    await me.get(`/api/apps/${app.slug}/runs/${run.id}`);
    assert.equal(reads, before, 'read again at most every 15 seconds');
    finish();
    await until(async () => (await me.get(`/api/apps/${app.slug}/runs/${run.id}`)).body.status === 'finished');
  } finally {
    finish();
    await t.stop();
  }
});

test('an approval says when a command reaches past the sandbox', () => {
  for (const cmd of ['npx vercel deploy --prod', 'git push origin liftoff/launch', 'npx supabase db push', 'eas submit -p ios', 'stripe products create --name Pro']) {
    assert.match(approvalText(cmd), /reaches past the sandbox/, cmd);
  }
  for (const cmd of ['npm test', 'npm run build', 'ls -la', 'echo deployed']) assert.equal(approvalText(cmd), 'Run this command in the sandbox', cmd);
});

test("GitHub's 404 says what to check, and only asks to sign in when you haven't", async () => {
  const gh = new GitHub({ github: { api: 'https://api.github.test', web: 'https://github.test' }, publicUrl: 'http://localhost' }, async () => json({ message: 'Not Found' }, 404));
  await assert.rejects(gh.getRepo('gho_token', 'you', 'secret-app'), (e) => /Check the link/.test(e.message) && !/sign in with GitHub/.test(e.message) && !/Not Found/.test(e.message));
  await assert.rejects(gh.getRepo(null, 'you', 'secret-app'), /sign in with GitHub, or add a GitHub token/);
});

test('the owner sees why a required check failed; the public page never does', () => {
  const now = Date.now();
  const state = {
    name: 'Invoicely', slug: 'invoicely', platforms: ['web'], payments: ['stripe'], liveUrl: 'https://invoicely.app',
    detected: {}, profile: { set: { payments: true } },
    checklist: {
      'pay-webhook': { done: false, verify: { ok: false, detail: 'webhook is missing customer.subscription.updated', at: new Date(now).toISOString() } },
      'pay-sdk': { done: true, by: 'auto', at: new Date(now).toISOString() },
    },
  };
  const a = assess(state, { now, stripeConnected: true });
  const line = a.why.find((m) => /webhook/i.test(m));
  assert.match(line, /didn’t pass: webhook is missing customer\.subscription\.updated/);
  assert.ok(a.missing.every((m) => !/customer\.subscription/.test(m)), 'the stored report keeps no failure details');
  const html = renderReport({ id: 'rp_AAAAAAAAAAAAAAAAAAAA', createdAt: new Date(now).toISOString(), app: { name: 'Invoicely', framework: 'nextjs', platforms: ['web'], liveUrl: null }, ...a, purchase: null });
  assert.doesNotMatch(html, /customer\.subscription/);
  assert.match(html, /found in the code by Liftoff’s scan/);
  assert.doesNotMatch(html, /marked done by detected/);
});

test('a task can be long, up to 500 characters, and longer is refused rather than cut', async () => {
  const t = await startTest();
  try {
    const me = await signIn(t.base);
    const app = await importApp(me);
    const long = 'Ask the accountant about VAT registration '.repeat(11).trim();
    assert.ok(long.length > 400 && long.length <= 500);
    let r = await me.post(`/api/apps/${app.slug}/tasks`, { title: long });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.tasks.some((x) => x.title === long), 'kept whole');
    r = await me.post(`/api/apps/${app.slug}/tasks`, { title: 'x'.repeat(501) });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /under 500 characters/);
  } finally {
    await t.stop();
  }
});
