// Liftoff's own legal pages: public, drawn from the same settings billing
// uses, with marked placeholders until the business details are set, and
// linked from sign-in, checkout and every public page.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { legalConfig, legalMissing, renderLegal } from '../lib/legal.mjs';
import { loadConfig } from '../lib/config.mjs';
import { FIXTURES, signIn, startTest, tmpDir } from './helpers.mjs';

const PAID = { LIFTOFF_STRIPE_SECRET_KEY: 'sk_test_liftoff_own_account', LIFTOFF_STRIPE_WEBHOOK_SECRET: 'whsec_test_x' };
const DETAILS = { LIFTOFF_LEGAL_NAME: 'Rocket Works LLC', LIFTOFF_LEGAL_EMAIL: 'help@rocketworks.example', LIFTOFF_LEGAL_ADDRESS: '1 Launch Way, Austin, TX 78701', LIFTOFF_LEGAL_JURISDICTION: 'the State of Texas, United States' };

const page = async (base, p) => {
  const r = await fetch(`${base}${p}`, { redirect: 'manual' });
  return { status: r.status, headers: r.headers, html: await r.text() };
};

test('the privacy, terms and refund pages are public, and show placeholders until the details are set', async () => {
  const t = await startTest({ env: PAID });
  try {
    for (const p of ['/privacy', '/terms', '/refunds']) {
      const r = await page(t.base, p);
      assert.equal(r.status, 200, p);
      assert.match(r.headers.get('content-type'), /text\/html/);
      assert.match(r.headers.get('content-security-policy'), /script-src 'self'/, 'the same strict policy as every page');
      assert.doesNotMatch(r.html, /<script/i, 'no scripts at all');
      assert.match(r.html, /<mark class="fill">\[Contact email\]<\/mark>/, `${p} marks what's missing`);
      assert.match(r.html, /Last updated November 29, 2026/);
    }
    const terms = (await page(t.base, '/terms')).html;
    assert.match(terms, /<mark class="fill">\[Business name\]<\/mark> \(“Liftoff”/);
    assert.match(terms, /\$99, or what Stripe’s checkout page shows/, 'the price billing charges');
    assert.match(terms, /Pro is \$29 a month per app/);
    assert.match(terms, /5,000 tokens for runs/);
    assert.match(terms, /Pilot works in a private sandbox with a copy of your code\./);
    assert.doesNotMatch(terms, /Claude|Anthropic/);
    const refunds = (await page(t.base, '/refunds')).html;
    assert.match(refunds, /Within 14 days of buying it, you get a full refund if the pass has used fewer than 1,500 of its tokens/);
    assert.match(refunds, /A dispute of any Pro payment ends Pro straight away/);
    const privacy = (await page(t.base, '/privacy')).html;
    assert.match(privacy, /<code>repo<\/code>, <code>workflow<\/code> and <code>read:user<\/code>/, 'it names every GitHub permission Liftoff asks for');
    assert.match(privacy, /AES-256-GCM/);
  } finally {
    await t.stop();
  }
});

test('with the details set, the pages use them, follow the prices, and escape what they show', async () => {
  const t = await startTest({ env: { ...PAID, ...DETAILS, LIFTOFF_LEGAL_NAME: 'Rocket <b>Works</b> & Co', LIFTOFF_PASS_USD: '89', LIFTOFF_PRO_USD: '19', LIFTOFF_REFUND_DAYS: '30', LIFTOFF_ASSISTANT_NAME: 'Houston' } });
  try {
    const terms = (await page(t.base, '/terms')).html;
    assert.doesNotMatch(terms, /mark class="fill"/);
    assert.match(terms, /Rocket &lt;b&gt;Works&lt;\/b&gt; &amp; Co \(“Liftoff”/);
    assert.match(terms, /\$89, or what Stripe’s checkout page shows/);
    assert.match(terms, /Pro is \$19 a month per app/);
    assert.match(terms, /governed by the laws of the State of Texas, United States/);
    assert.match(terms, /Houston, the launch assistant/);
    assert.match(terms, /<a href="mailto:help@rocketworks.example">help@rocketworks.example<\/a>/);
    assert.match((await page(t.base, '/refunds')).html, /Within 30 days of buying it/);
  } finally {
    await t.stop();
  }
});

test('what counts as set', () => {
  const dir = tmpDir();
  const cfg = (env) => loadConfig({ LIFTOFF_DATA_DIR: dir, ...env });
  assert.deepEqual(legalMissing(cfg({})).map((m) => m.env), ['LIFTOFF_LEGAL_NAME', 'LIFTOFF_LEGAL_EMAIL', 'LIFTOFF_LEGAL_ADDRESS', 'LIFTOFF_LEGAL_JURISDICTION']);
  assert.deepEqual(legalMissing(cfg(DETAILS)), []);
  assert.equal(legalConfig({ LIFTOFF_LEGAL_EMAIL: 'not an email' }).email, null, 'an email that isn’t one stays a placeholder');
  assert.equal(legalConfig({ LIFTOFF_LEGAL_EMAIL: 'a@b.co"onmouseover="x' }).email, null);
  assert.equal(legalConfig({ LIFTOFF_LEGAL_NAME: '   ' }).name, null);
  assert.equal(legalConfig({ LIFTOFF_REFUND_DAYS: '-3' }).refundDays, 14);
  assert.equal(legalConfig({ LIFTOFF_REFUND_DAYS: '0' }).refundDays, 0);
  assert.equal(legalConfig({ LIFTOFF_LEGAL_UPDATED: 'yesterday' }).updated, '2026-11-29');
  assert.equal(renderLegal('nope', cfg({})), null);
});

test('sign-in, checkout, the app and public pages link to them, and admins see what is missing', async () => {
  const stripeForms = [];
  const fetchStripe = async (url, opts = {}) => {
    const form = Object.fromEntries(new URLSearchParams(opts.body || ''));
    stripeForms.push(form);
    const id = `cs_test_${crypto.randomBytes(8).toString('hex')}`;
    return new Response(JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const t = await startTest({ env: { ...PAID, LIFTOFF_ADMIN_LOGINS: 'you' }, fetch: fetchStripe });
  try {
    const login = (await page(t.base, '/login')).html;
    assert.match(login, /By continuing, you agree to Liftoff’s <a href="\/terms">Terms of Service<\/a> and <a href="\/privacy">Privacy Policy<\/a>/);
    assert.match(login, /<a href="\/refunds">Refunds<\/a>/);

    const me = await signIn(t.base);
    const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
    const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
    const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
    t.ctx.store.updateApp(uid, slug, (s) => { s.liveUrl = 'https://invoicely.example/'; });

    // Stripe's Checkout pages say where the terms are, under the pay button.
    assert.equal((await me.post(`/api/apps/${slug}/pass`)).status, 200);
    assert.equal(stripeForms.at(-1)['custom_text[submit][message]'], `By paying, you agree to Liftoff's terms (${t.base}/terms) and refund policy (${t.base}/refunds).`);
    assert.equal((await me.post(`/api/apps/${slug}/pro`)).status, 200);
    assert.match(stripeForms.at(-1)['custom_text[submit][message]'], /^Renews monthly until you cancel\. By paying, you agree to Liftoff's terms/);

    // Admins see the placeholders left; others don't see the card at all.
    const mine = (await me.get('/api/me')).body;
    assert.deepEqual(mine.legal.missing.map((m) => m.env), ['LIFTOFF_LEGAL_NAME', 'LIFTOFF_LEGAL_EMAIL', 'LIFTOFF_LEGAL_ADDRESS', 'LIFTOFF_LEGAL_JURISDICTION']);
    assert.equal(mine.legal.payments, true);
    t.ctx.config.adminLogins = [];
    assert.equal((await me.get('/api/me')).body.legal, null);

    // A report link that doesn't work still links to them.
    assert.match((await page(t.base, '/r/rp_aaaaaaaaaaaaaaaaaaaa')).html, /<nav class="legal-links"/);
  } finally {
    await t.stop();
  }
});
