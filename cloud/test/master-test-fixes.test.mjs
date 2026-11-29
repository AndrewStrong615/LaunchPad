// Fixes from the 29 November 2026 master test: the CI check reads GitHub with
// the sign-in when no token was added, and a shop that sells one-time orders
// isn't sold (or run) the purchase test, which signs up and buys Pro.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { appLines } from '../lib/digest.mjs';
import { FIXTURES, signIn, startTest, tmpDir } from './helpers.mjs';

const uidOf = (t) => JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;

// next-saas, with a Stripe Checkout that sells `mode` (payment or subscription).
function shop(mode) {
  const dir = tmpDir('lc-shop-');
  fs.cpSync(path.join(FIXTURES, 'next-saas'), dir, { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  pkg.dependencies.stripe = '17.0.0';
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  fs.mkdirSync(path.join(dir, 'app/api/checkout'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app/api/checkout/route.ts'), `import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
export async function POST() {
  const session = await stripe.checkout.sessions.create({ mode: '${mode}', line_items: [{ price: process.env.PRICE_ID, quantity: 1 }], success_url: 'https://example.com/thanks' });
  return Response.json({ url: session.url });
}
`);
  return dir;
}

test('the CI check uses the GitHub sign-in when no token was added, and the use is logged', async () => {
  const seen = [];
  const safeFetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host === 'api.github.com' && u.pathname === '/repos/acme/invoicely/actions/runs') {
      seen.push(opts.headers?.authorization);
      return Response.json({ workflow_runs: [{ status: 'completed', conclusion: 'success', name: 'CI' }] });
    }
    return new Response('nope', { status: 404 });
  };
  const t = await startTest({ safeFetch });
  try {
    const me = await signIn(t.base);
    const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
    const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
    const uid = uidOf(t);
    const { store } = t.ctx;
    store.updateApp(uid, slug, (s) => { s.config['github.repo'] = 'acme/invoicely'; });
    const ci = async () => (await me.post(`/api/apps/${slug}/verify`)).body.checklist.find((c) => c.id === 'ci-tests');

    // No GitHub at all: still "GitHub not connected".
    assert.match((await ci()).verify.detail, /GitHub not connected/);

    // Signed in with GitHub, no token added under Accounts.
    const secrets = store.getSecrets(uid);
    secrets.github = store.encrypt('gho_signin_token_0123456789');
    store.saveSecrets(uid, secrets);
    const item = await ci();
    assert.equal(item.verify.ok, true, item.verify.detail);
    assert.equal(item.by, 'verified');
    assert.deepEqual(seen, ['Bearer gho_signin_token_0123456789']);
    const log = t.ctx.keylog.load(uid).filter((e) => e.account === 'github-signin' && e.use === 'verify');
    assert.equal(log.length, 1);
    assert.deepEqual(log[0].hosts, ['api.github.com']);
  } finally {
    await t.stop();
  }
});

test('a shop that sells one-time orders isn’t sold or run the purchase test; a subscription app still is', async () => {
  const env = { LIFTOFF_STRIPE_SECRET_KEY: 'sk_test_liftoff_own_account', LIFTOFF_STRIPE_WEBHOOK_SECRET: 'whsec_test_liftoff', LIFTOFF_PROOF_URL: 'http://127.0.0.1:9', LIFTOFF_PROOF_SECRET: 'proof-secret-proof-secret-proof-secret' };
  const t = await startTest({ env });
  try {
    const me = await signIn(t.base);
    const add = async (mode) => (await me.call('POST', `/api/import/zip?name=${mode}.zip`, zipDirectory(shop(mode)), { 'content-type': 'application/zip' })).body.slug;
    const bakery = await add('payment');
    const saas = await add('subscription');
    await me.post('/api/accounts/stripe', { values: { STRIPE_SECRET_KEY: 'sk_test_shop_account' } });
    const cloud = async (slug) => (await me.get(`/api/apps/${slug}`)).body.cloud;

    const b = await cloud(bakery);
    assert.equal(t.ctx.store.loadApp(uidOf(t), bakery).lastScan.sells, 'orders');
    assert.ok(!b.pass.includes.some((l) => /purchase test/.test(l)), JSON.stringify(b.pass.includes));
    assert.match(b.pass.later, /doesn’t run on one-time orders yet/);
    assert.equal(b.proof.applies, false);
    const r = await me.post(`/api/apps/${bakery}/proof`);
    assert.notEqual(r.status, 200);

    const s = await cloud(saas);
    assert.equal(t.ctx.store.loadApp(uidOf(t), saas).lastScan.sells, 'subscriptions');
    assert.ok(s.pass.includes.some((l) => /purchase test/.test(l)), JSON.stringify(s.pass.includes));
    assert.equal(s.pass.later, null);
    assert.equal(s.proof.applies, true);

    // Apps scanned before this was kept are read once, from their code.
    t.ctx.store.updateApp(uidOf(t), bakery, (st) => { delete st.lastScan.sells; });
    assert.equal((await cloud(bakery)).proof.applies, false);
  } finally {
    await t.stop();
  }
});

test('the digest says "since" the day watching began, when that was this week', () => {
  const a = { name: 'Invoicely', host: 'invoicely.app', uptime: 99.5, outages: 0, downMs: 0, downNow: false, broken: [], fixed: [], checks: null, badge: null, prs: null, pulse: null, fixable: false };
  assert.match(appLines({ ...a, watchedFrom: '2026-11-27T10:00:00.000Z' }).join('\n'), /• Up 99\.5% since 27 Nov, no outages/);
  assert.match(appLines({ ...a, watchedFrom: null }).join('\n'), /• Up 99\.5% of the week, no outages/);
});
