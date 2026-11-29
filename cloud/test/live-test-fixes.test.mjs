// Fixes from the full test of 29 Nov 2026: before Stripe is live, a stranger
// can't buy a pass or a plan with Stripe's test card (Pilot stays locked for
// them, so it bought nothing); and a Python app from a zip is named after the
// zip, with a plain note that its code is read lightly.
// Liftoff's own Stripe account is a fake here: nothing real is charged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { FIXTURES, signIn, startTest, tmpDir } from './helpers.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fakeStripe = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host === 'api.stripe.com' && u.pathname === '/v1/checkout/sessions' && opts.method === 'POST') return json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1', status: 'open' });
  return json({ error: { message: `fake: ${u.pathname}` } }, 404);
};

function stranger(t, login) {
  const user = t.ctx.store.createUser({ login, name: login, avatar: null, githubId: 7000 + login.length });
  const cookie = `lc_sid=${t.ctx.store.createSession(user.id)}`;
  const call = async (method, p, body, headers = {}) => {
    const buf = Buffer.isBuffer(body);
    const r = await fetch(`${t.base}${p}`, { method, headers: { cookie, origin: t.base, 'content-type': buf ? 'application/zip' : 'application/json', ...headers }, body: body === undefined ? undefined : buf ? body : JSON.stringify(body) });
    const text = await r.text();
    let b = null;
    try {
      b = JSON.parse(text);
    } catch {}
    return { status: r.status, body: b, text };
  };
  return { uid: user.id, call, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b) };
}

test('before Stripe is live, only the team can buy: a stranger sees why, and checkout refuses', async () => {
  const t = await startTest({ env: { LIFTOFF_STRIPE_SECRET_KEY: 'sk_test_liftoff_own', LIFTOFF_STRIPE_WEBHOOK_SECRET: 'whsec_x', LIFTOFF_ADMIN_LOGINS: 'you', LIFTOFF_FREE_LOGINS: 'tess' }, fetch: fakeStripe });
  try {
    t.ctx.config.production = true;
    const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
    const mal = stranger(t, 'mallory');
    const slug = (await mal.call('POST', '/api/import/zip?name=invoicely.zip', zip)).body.slug;
    const pass = (await mal.get(`/api/apps/${slug}`)).body.cloud.pass;
    assert.equal(pass.notYet, true);
    for (const [p, body] of [[`/api/apps/${slug}/pass`, {}], [`/api/apps/${slug}/pass`, { plan: 'done' }], [`/api/apps/${slug}/pro`, { plan: 'watch' }], [`/api/apps/${slug}/pro`, { plan: 'pro' }]]) {
      const r = await mal.post(p, body);
      assert.equal(r.status, 403, `${p} ${JSON.stringify(body)}`);
      assert.match(r.body.error, /isn’t taking payments yet/);
    }
    // The paid parts don't send them to buy what they can't.
    const run = await mal.post(`/api/apps/${slug}/runs`, {});
    assert.equal(run.status, 402);
    assert.match(run.body.error, /opens once Liftoff takes payments/);

    // The team still can: an admin and a free login test the purchase.
    const me = await signIn(t.base);
    const mine = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
    assert.equal((await me.get(`/api/apps/${mine}`)).body.cloud.pass.notYet, false);
    const r = await me.post(`/api/apps/${mine}/pass`);
    assert.equal(r.status, 200, r.text);
    const tess = stranger(t, 'tess');
    const hers = (await tess.call('POST', '/api/import/zip?name=invoicely.zip', zip)).body.slug;
    assert.equal((await tess.get(`/api/apps/${hers}`)).body.cloud.pass.notYet, false);

    // Live Stripe: anyone can buy.
    t.ctx.config.billing.secretKey = 'sk_live_liftoff_own';
    assert.equal((await mal.get(`/api/apps/${slug}`)).body.cloud.pass.notYet, false);
    assert.equal((await mal.post(`/api/apps/${slug}/pass`, {})).status, 200);
  } finally {
    await t.stop();
  }
});

test('a Flask app from a zip is named after the zip, with its stack and a note on how closely it is read', async () => {
  const t = await startTest();
  try {
    const me = await signIn(t.base);
    const dir = tmpDir('lc-flask-');
    fs.writeFileSync(path.join(dir, 'requirements.txt'), 'flask==3.0.3\nstripe==11.1.0\n');
    fs.writeFileSync(path.join(dir, 'app.py'), 'import stripe\nfrom flask import Flask, request\napp = Flask(__name__)\n@app.post("/webhook")\ndef webhook():\n    return "ok"\n');
    const r = await me.call('POST', '/api/import/zip?name=flask-shop.zip', zipDirectory(dir), { 'content-type': 'application/zip' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.name, 'Flask Shop');
    assert.equal(r.body.framework, 'Flask');
    assert.equal(r.body.codeRead, 'Python');
    assert.deepEqual(r.body.payments, ['stripe']);
    const signed = r.body.checklist.find((c) => c.id === 'pay-hook-signed');
    assert.equal(signed.done, false);
    assert.ok(r.body.cloud.scan.failing.some((f) => f.id === 'pay-hook-signed' && /app\.py:4 .* never checks Stripe's signature/.test(f.detail)), JSON.stringify(r.body.cloud.scan.failing));
  } finally {
    await t.stop();
  }
});
