// The key-use log (lib/keylog.mjs): every time Liftoff uses one of a
// person's keys, a line says which key, what for, on which app, and the
// hosts it went to. The key itself is never in the log.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { KeyLog, tracker } from '../lib/keylog.mjs';
import { runTool } from '../lib/tools.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, until } from './helpers.mjs';

const STRIPE = `sk_test_${'51KeyLogT3stK3y00aa11bb22'}`;
const CREEM_KEY = 'creem_test_6f1d2a9b8c7e4f30';
const CREEM = { name: 'Creem', category: 'email', docs: 'https://docs.creem.io/api-reference', hosts: 'test-api.creem.io', keyName: 'CREEM_API_KEY', scheme: 'header', header: 'x-api-key', value: CREEM_KEY, test: 'https://test-api.creem.io/v1/products/search' };

// The live site, Stripe and Creem.
function fakeNet() {
  const net = { calls: [] };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  net.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    net.calls.push({ host: u.hostname, path: u.pathname });
    if (u.hostname === 'api.stripe.com') {
      if (u.pathname === '/v1/balance') return json({ object: 'balance', livemode: false });
      if (u.pathname === '/v1/account') return json({ id: 'acct_1', charges_enabled: true });
      return json({ object: 'list', data: [] });
    }
    if (u.hostname === 'test-api.creem.io') return json({ items: [] });
    if (u.protocol === 'http:') return new Response(null, { status: 301, headers: { location: `https://invoicely.app${u.pathname}` } });
    if (u.hostname === 'www.invoicely.app') return new Response(null, { status: 301, headers: { location: 'https://invoicely.app/' } });
    return new Response('<title>Invoicely</title>', { status: 200 });
  };
  return net;
}

async function setup(opts = {}) {
  const net = fakeNet();
  const t = await startTest({ safeFetch: net.fetch, env: { LIFTOFF_CHECK_KEYS: '1', LIFTOFF_WATCH: '0' }, ...opts });
  const me = await signIn(t.base);
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'), { prefix: 'next-saas/' });
  const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
  await me.post(`/api/apps/${slug}/live`, { url: 'https://invoicely.app' });
  const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
  return { t, me, net, slug, uid };
}

test('every use of a key is logged: what for, which app, and the hosts it went to', async () => {
  const { t, me, slug, uid } = await setup();
  try {
    const log = async (q = '') => (await me.get(`/api/me/keylog${q}`)).body;
    assert.deepEqual((await log()).entries, []);

    // Connecting a key checks it once, at the service.
    assert.equal((await me.post('/api/accounts/stripe', { values: { STRIPE_SECRET_KEY: STRIPE } })).status, 200);
    assert.equal((await me.post('/api/accounts/custom', CREEM)).status, 200);
    let l = await log();
    assert.deepEqual(l.entries.map((e) => [e.account, e.key, e.use, e.hosts.join(' ')]), [
      ['custom-creem', 'CREEM_API_KEY', 'check', 'test-api.creem.io'],
      ['stripe', 'STRIPE_SECRET_KEY', 'check', 'api.stripe.com'],
    ]);
    assert.equal(l.entries[1].said, 'Checked when it was connected');
    assert.equal(l.entries[1].label, 'Stripe');

    // Verify, pressed by the person: Stripe's key went to Stripe only, and Creem's nowhere.
    assert.equal((await me.post(`/api/apps/${slug}/verify`)).status, 200);
    l = await log();
    const v = l.entries[0];
    assert.deepEqual([v.account, v.use, v.app, v.by, v.hosts], ['stripe', 'verify', slug, 'you', ['api.stripe.com']]);
    assert.equal(v.said, 'Verify on Invoicely');
    assert.ok(!l.entries.some((e) => e.account === 'custom-creem' && e.use === 'verify'));

    // From a run: verify, and a call to the person's own service.
    const run = { uid, slug, id: 'r_keylog', branch: 'liftoff/launch' };
    let out = await runTool(t.ctx, run, 'liftoff_verify', { only: ['pay-webhook'] });
    assert.equal(out.isError, false, out.text);
    out = await runTool(t.ctx, run, 'liftoff_call', { service: 'Creem', method: 'GET', url: 'https://test-api.creem.io/v1/products/search?limit=5' });
    assert.equal(out.isError, false, out.text);
    l = await log();
    assert.deepEqual(l.entries.slice(0, 2).map((e) => [e.account, e.use, e.by, e.run, e.said]), [
      ['custom-creem', 'call', 'run', 'r_keylog', 'Pilot called GET /v1/products/search on Invoicely'],
      ['stripe', 'verify', 'run', 'r_keylog', 'Verify on Invoicely, in Pilot’s run'],
    ]);
    assert.equal((await log('?account=custom-creem')).entries.length, 2);

    // Each account says when its key was last used.
    const accounts = (await me.get('/api/accounts')).body;
    assert.match(accounts.find((a) => a.id === 'stripe').lastUse.said, /^Verify on Invoicely, in Pilot’s run$/);
    assert.match(accounts.find((a) => a.id === 'custom-creem').lastUse.said, /^Pilot called GET/);
    assert.equal(accounts.find((a) => a.id === 'sentry').lastUse, undefined);

    // The keys themselves are never in the log.
    const raw = fs.readFileSync(path.join(t.ctx.store.userDir(uid), 'keylog.json'), 'utf8');
    for (const k of [STRIPE, CREEM_KEY]) {
      assert.ok(!raw.includes(k));
      assert.ok(!JSON.stringify(l).includes(k));
    }
  } finally {
    await t.stop();
  }
});

test('a cloud run is logged once, with the keys it was given and where they can go', async () => {
  const client = fakeAnthropic(async (s, tools) => tools.end());
  const { t, me, slug } = await setup({ anthropic: client, env: { LIFTOFF_CHECK_KEYS: '0', LIFTOFF_WATCH: '0' } });
  try {
    await me.post('/api/accounts/stripe', { values: { STRIPE_SECRET_KEY: STRIPE } });
    const r = await me.post(`/api/apps/${slug}/runs`, { steps: [] });
    assert.equal(r.status, 200, r.text);
    await until(() => client.calls.some((c) => c[0] === 'sessions.create'));
    await until(async () => (await me.get('/api/me/keylog')).body.entries.length > 0);
    const [e] = (await me.get('/api/me/keylog')).body.entries;
    assert.deepEqual([e.account, e.key, e.use, e.run, e.hosts], ['stripe', 'STRIPE_SECRET_KEY', 'run', r.body.id, ['api.stripe.com']]);
    assert.match(e.said, /^Given to Pilot’s run on Invoicely as a placeholder\. Only calls to these hosts get the real key$/);
  } finally {
    await t.stop();
  }
});

test('a request counts when the key is in its address, headers or body', async () => {
  const keys = [
    { account: 'stripe', name: 'STRIPE_SECRET_KEY', value: STRIPE },
    { account: 'twilio', name: 'TWILIO_AUTH_TOKEN', value: 'tw_auth_token_123456' },
    { account: 'x', name: 'SHORT', value: 'abc' },
  ];
  const seen = [];
  const t = tracker(keys, async (url) => {
    seen.push(String(url));
    return new Response('ok');
  });
  await t.fetch('https://example.com/nothing', { headers: { accept: 'text/html' }, body: 'abc' });
  assert.deepEqual(t.used(), [], 'no key, nothing logged, and a value too short to tell apart is ignored');
  await t.fetch('https://api.stripe.com/v1/balance', { headers: new Headers({ authorization: `Bearer ${STRIPE}` }) });
  await t.fetch('https://api.twilio.com/2010-04-01/Accounts', { headers: { Authorization: `Basic ${Buffer.from(`AC123:${keys[1].value}`).toString('base64')}` } });
  await t.fetch(`https://files.stripe.com/x?key=${encodeURIComponent(STRIPE)}`);
  await t.fetch('https://hooks.example.com/in', { method: 'POST', body: new URLSearchParams({ token: keys[1].value }) });
  assert.deepEqual(t.used(), [
    { account: 'stripe', name: 'STRIPE_SECRET_KEY', hosts: ['api.stripe.com', 'files.stripe.com'] },
    { account: 'twilio', name: 'TWILIO_AUTH_TOKEN', hosts: ['api.twilio.com', 'hooks.example.com'] },
  ]);
  assert.equal(seen.length, 5, 'every request still goes out');
});

test('a full-access key is flagged where the service offers a limited one', async () => {
  const { t, me } = await setup({ env: { LIFTOFF_CHECK_KEYS: '0', LIFTOFF_WATCH: '0' } });
  try {
    const acct = async (id) => (await me.get('/api/accounts')).body.find((a) => a.id === id);
    // Before connecting: the dialog's advice, and nothing to flag yet.
    let s = await acct('stripe');
    assert.match(s.safer, /restricted key \(rk_…\)/);
    assert.equal(s.limited, null);
    assert.match((await acct('github')).safer, /fine-grained token/);
    assert.equal((await acct('sentry')).safer, null, 'no advice where there is nothing safer to make');

    await me.post('/api/accounts/stripe', { values: { STRIPE_SECRET_KEY: STRIPE } });
    assert.equal((await acct('stripe')).limited, false, 'sk_ is full access');
    await me.post('/api/accounts/stripe', { values: { STRIPE_SECRET_KEY: STRIPE.replace(/^sk_/, 'rk_') } });
    assert.equal((await acct('stripe')).limited, true, 'rk_ is restricted');

    await me.post('/api/accounts/github', { values: { GITHUB_TOKEN: `ghp_${'a'.repeat(36)}` } });
    assert.equal((await acct('github')).limited, false);
    await me.post('/api/accounts/github', { values: { GITHUB_TOKEN: `github_pat_${'B'.repeat(22)}_${'c'.repeat(59)}` } });
    assert.equal((await acct('github')).limited, true);

    // Only whether it's limited leaves the server, never the key.
    const raw = JSON.stringify((await me.get('/api/accounts')).body);
    assert.ok(!raw.includes(STRIPE.slice(8)) && !raw.includes('github_pat_B'));
  } finally {
    await t.stop();
  }
});

test('the same use again soon after adds to its line, for up to a day', async () => {
  const { t, me, uid } = await setup({ env: { LIFTOFF_CHECK_KEYS: '0', LIFTOFF_WATCH: '0' } });
  try {
    let clock = Date.parse('2026-11-02T09:00:00Z');
    const log = new KeyLog(t.ctx, { now: () => clock });
    const use = (detail = 'Checked pull requests', hosts = ['api.github.com']) => log.add(uid, [{ account: 'github', name: 'GITHUB_TOKEN', hosts }], { use: 'github', app: 'shop', detail });
    use();
    clock += 10 * 60_000;
    use(undefined, ['uploads.github.com']);
    clock += 5 * 60_000;
    use('Listed your repositories');
    let all = log.load(uid);
    assert.deepEqual(all.map((e) => [e.detail, e.count || 1]), [['Checked pull requests', 2], ['Listed your repositories', 1]]);
    assert.deepEqual(all[0].hosts, ['api.github.com', 'uploads.github.com']);
    assert.equal(all[0].first, '2026-11-02T09:00:00.000Z');

    // Every 10 minutes for a day: one line, then a new one.
    for (let i = 0; i < 6 * 24; i++) {
      clock += 10 * 60_000;
      use();
    }
    all = log.load(uid).filter((e) => e.detail === 'Checked pull requests');
    assert.deepEqual(all.map((e) => e.count || 1), [144, 2]);

    // More than an hour later: a line of its own.
    clock += 2 * 3_600_000;
    use();
    assert.deepEqual(log.load(uid).filter((e) => e.detail === 'Checked pull requests').map((e) => e.count || 1), [144, 2, 1]);
    const [top] = (await me.get('/api/me/keylog')).body.entries;
    assert.equal(top.count, undefined);
  } finally {
    await t.stop();
  }
});
