// Done for you (lib/done.mjs): a Launch Pass at its own price with more
// tokens, where Pilot does every step in one run, and a guarantee: if the app
// isn't Launch certified within its days, Liftoff refunds the payment by
// itself, as long as the owner merged Pilot's last pull request. Liftoff's own
// Stripe account and GitHub are fakes here: nothing real is charged.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { toTokens } from '../lib/brand.mjs';
import { requiredChecks } from '../lib/report.mjs';
import { verifyApp } from '../lib/tools.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, tarGz, treeEntries, until } from './helpers.mjs';

const DAY = 86_400_000;
const PAID = { LIFTOFF_STRIPE_SECRET_KEY: 'sk_test_liftoff_own_account', LIFTOFF_STRIPE_WEBHOOK_SECRET: 'whsec_test_liftoff' };
const rand = () => crypto.randomBytes(10).toString('hex');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Liftoff's Stripe account (Checkout, charges, refunds) and GitHub (acme/shop),
// behind one fetch.
function fakes() {
  const f = { sessions: new Map(), charges: new Map(), refunds: [], keys: new Map(), created: [], pulls: [], prs: new Map(), githubDown: false };
  f.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const M = opts.method || 'GET';
    const q = u.searchParams;
    if (u.host === 'api.stripe.com') {
      const form = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : {};
      if (u.pathname === '/v1/checkout/sessions' && M === 'POST') {
        const id = `cs_test_${rand()}`;
        const metadata = Object.fromEntries(Object.entries(form).filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v]));
        const s = { id, object: 'checkout.session', mode: form.mode, url: `https://checkout.stripe.com/c/pay/${id}`, status: 'open', payment_status: 'unpaid', payment_intent: null, amount_total: Number(form['line_items[0][price_data][unit_amount]']), currency: 'usd', livemode: false, metadata };
        f.sessions.set(id, s);
        f.created.push(form);
        return json(s);
      }
      if (u.pathname === '/v1/checkout/sessions' && M === 'GET') return json({ object: 'list', data: [...f.sessions.values()].filter((x) => x.payment_intent === q.get('payment_intent')) });
      let m = /^\/v1\/checkout\/sessions\/(cs_\w+)$/.exec(u.pathname);
      if (m) return f.sessions.has(m[1]) ? json(f.sessions.get(m[1])) : json({ error: { message: 'No such session' } }, 404);
      m = /^\/v1\/charges\/(ch_\w+)$/.exec(u.pathname);
      if (m) return f.charges.has(m[1]) ? json(f.charges.get(m[1])) : json({ error: { message: 'No such charge' } }, 404);
      if (u.pathname === '/v1/disputes') return json({ object: 'list', data: [] });
      if (u.pathname === '/v1/refunds' && M === 'POST') {
        // Stripe does a request with the same idempotency key only once.
        const key = opts.headers?.['idempotency-key'];
        if (key && f.keys.has(key)) return json(f.keys.get(key));
        const ch = [...f.charges.values()].find((c) => c.payment_intent === form.payment_intent);
        if (!ch) return json({ error: { message: 'No such payment_intent' } }, 400);
        Object.assign(ch, { refunded: true, amount_refunded: ch.amount });
        const r = { id: `re_test_${rand()}`, object: 'refund', amount: ch.amount, charge: ch.id, payment_intent: ch.payment_intent, status: 'succeeded', metadata: Object.fromEntries(Object.entries(form).filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v])) };
        f.refunds.push({ ...r, key });
        if (key) f.keys.set(key, r);
        return json(r);
      }
      return json({ error: { message: `fake stripe: no route ${M} ${u.pathname}` } }, 404);
    }
    if (u.host === 'api.github.com') {
      const p = u.pathname;
      if (f.githubDown) return json({ message: 'fake github: down' }, 503);
      if (p === '/repos/acme/shop') return json({ owner: { login: 'acme' }, name: 'shop', full_name: 'acme/shop', html_url: 'https://github.com/acme/shop', default_branch: 'main', private: true });
      if (p === '/repos/acme/shop/tarball/main') return new Response(tarGz(treeEntries(path.join(FIXTURES, 'next-saas'), 'acme-shop-x')), { status: 200 });
      if (p === '/repos/acme/shop/commits/main') return json({ sha: 'abc1234' });
      if (p === '/repos/acme/shop/pulls' && M === 'POST') {
        const n = 40 + f.pulls.length + 1;
        f.pulls.push(JSON.parse(opts.body));
        f.prs.set(n, { number: n, state: 'open', merged_at: null });
        return json({ number: n, html_url: `https://github.com/acme/shop/pull/${n}`, draft: true }, 201);
      }
      const m = /^\/repos\/acme\/shop\/pulls\/(\d+)$/.exec(p);
      if (m && f.prs.has(Number(m[1]))) return json(f.prs.get(Number(m[1])));
      return json({ message: `fake github: no route ${M} ${p}` }, 404);
    }
    return json({ error: { message: `fake: ${u.host}` } }, 404);
  };
  // Pay on Checkout: the payment and its charge.
  f.pay = (id) => {
    const s = f.sessions.get(id);
    const pi = `pi_test_${rand()}`;
    const ch = `ch_test_${rand()}`;
    f.charges.set(ch, { id: ch, object: 'charge', payment_intent: pi, amount: s.amount_total, amount_refunded: 0, refunded: false, livemode: false });
    Object.assign(s, { status: 'complete', payment_status: 'paid', payment_intent: pi });
    return ch;
  };
  f.merge = (n) => Object.assign(f.prs.get(n), { state: 'closed', merged_at: new Date().toISOString() });
  f.close = (n) => Object.assign(f.prs.get(n), { state: 'closed' });
  return f;
}

// The live site and Slack.
function fakeWeb() {
  const web = { hooks: [] };
  web.fetch = async (url, opts = {}) => {
    if (new URL(url).host === 'hooks.slack.com') {
      web.hooks.push(JSON.parse(opts.body).text);
      return new Response('ok');
    }
    return new Response('<title>Shop</title>', { status: 200 });
  };
  return web;
}

async function setup(scenario = async (s, tools) => tools.end('100'), env = { LIFTOFF_DONE_USD: '499' }) {
  const f = fakes();
  const web = fakeWeb();
  const clock = { now: Date.now() };
  const client = fakeAnthropic(scenario);
  const t = await startTest({ anthropic: client, env: { ...PAID, ...env }, fetch: f.fetch, safeFetch: web.fetch, watch: { now: () => clock.now } });
  const me = await signIn(t.base);
  assert.equal((await me.post('/api/accounts/github', { values: { GITHUB_TOKEN: `ghp_${'a'.repeat(36)}` } })).status, 200);
  const imp = await me.post('/api/import/github', { url: 'acme/shop' });
  assert.equal(imp.status, 200, imp.text);
  const slug = imp.body.slug;
  await me.post(`/api/apps/${slug}/live`, { url: 'https://shop.example' });
  await me.post('/api/me/alerts', { url: 'https://hooks.slack.com/services/T000AAAA/B000BBBB/abcdefghijklmnopqrstuvwx' });
  web.hooks.length = 0;
  const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
  const app = async (s = slug) => (await me.get(`/api/apps/${s}`)).body;
  // Buy Done for you on (fake) Checkout and come back.
  const buy = async () => {
    const r = await me.post(`/api/apps/${slug}/pass`, { plan: 'done' });
    assert.equal(r.status, 200, r.text);
    const id = [...f.sessions.keys()].at(-1);
    f.pay(id);
    const back = await fetch(`${t.base}/billing/done?session_id=${id}`, { redirect: 'manual', headers: { cookie: me.cookie } });
    assert.equal(back.headers.get('location'), `/?pass=done#${slug}`);
    return id;
  };
  // Pilot does every step, and the run ends.
  const everyStep = async () => {
    const r = await me.post(`/api/apps/${slug}/runs`, { every: true });
    assert.equal(r.status, 200, r.text);
    await until(async () => ['finished', 'stopped', 'failed'].includes((await me.get(`/api/apps/${slug}/runs/${r.body.id}`)).body.status));
    return r.body;
  };
  // Every required check proven, then verify runs, as after the owner merges and deploys.
  const certify = async () => {
    t.ctx.store.updateApp(uid, slug, (s) => {
      for (const id of requiredChecks(s)) s.checklist[id] = { done: true, by: 'verified', at: new Date().toISOString(), verify: { ok: true, detail: 'Verified' } };
    });
    await verifyApp(t.ctx, uid, slug, ['host-previews']);
  };
  const daysOver = async () => {
    clock.now = Date.parse((await app()).cloud.done.until) + 60_000;
    await t.ctx.done.tick();
  };
  const activity = async () => (await app()).log.map((l) => l.msg);
  return { t, me, f, web, clock, client, slug, uid, app, buy, everyStep, certify, daysOver, activity };
}

// Pilot opens one pull request and finishes.
const opensPull = (seen = {}) => async (session, tools) => {
  seen.brief = session.params.initial_events[0].content[0].text;
  seen.budget = session.params.budget;
  seen.model = session.params.agent.model.id;
  const branch = seen.brief.match(/Create the branch (\S+?) from it/)[1];
  seen.pr = await tools.custom('open_pull_request', { branch, title: 'Launch', body: 'Every step' });
  tools.end('2500');
};

test('Done for you: its own price and tokens, Pilot does every step in Cruise, and certified in time meets the guarantee', async (t) => {
  const seen = {};
  const s = await setup(opensPull(seen));
  t.after(() => s.t.stop());
  const rate = s.t.config.tokensPerUsd;

  // The terms and the refund policy say how it works.
  const refunds = await (await fetch(`${s.t.base}/refunds`)).text();
  assert.match(refunds, /<h2 id="guarantee">The Done for you guarantee<\/h2>/);
  assert.match(refunds, /isn’t Launch certified within 30 days of buying Done for you, Liftoff refunds the whole payment by itself/);
  assert.match(refunds, /merge the last pull request Pilot opens and deploy it/);
  assert.match(await (await fetch(`${s.t.base}/terms`)).text(), /<b>Done for you<\/b> is a Launch Pass for a small or medium web app from GitHub at \$499/);

  // Offered beside the Launch Pass, for a web app from GitHub.
  let a = await s.app();
  assert.deepEqual(a.cloud.pass.done, { usd: 499, tokens: toTokens(100, rate), days: 30 });
  assert.equal(a.cloud.done, null);

  const session = await s.buy();
  const form = s.f.created.at(-1);
  assert.equal(form['line_items[0][price_data][unit_amount]'], '49900');
  assert.equal(form['line_items[0][price_data][product_data][name]'], 'Liftoff Done for you');
  assert.match(form['line_items[0][price_data][product_data][description]'], /does every launch step for you.+If it isn't Launch certified within 30 days, Liftoff refunds this payment\./);
  assert.equal(form['metadata[plan]'], 'done');
  assert.equal(form['payment_intent_data[metadata][plan]'], 'done');

  a = await s.app();
  assert.equal(a.cloud.pass.unlocked, true);
  assert.equal(a.cloud.pass.pass.tokens.included, toTokens(100, rate), 'Done for you’s tokens, not the Launch Pass’s');
  assert.equal(a.cloud.pass.done, null, 'once per app');
  assert.equal(a.cloud.done.outcome, null);
  assert.equal(a.cloud.done.usd, 499);
  assert.ok(Math.abs(Date.parse(a.cloud.done.until) - (Date.now() + 30 * DAY)) < 60_000);
  assert.ok((await s.activity()).includes('Done for you bought'));
  assert.equal((await s.me.post(`/api/apps/${s.slug}/pass`, { plan: 'done' })).status, 409);
  const billing = s.t.ctx.billing.load(s.uid).passes[s.slug];
  assert.equal(billing.done.session, session);
  assert.equal(billing.paid[0].plan, 'done');

  // Every step, in one run, in Cruise (the tokens go further), with every token on the pass.
  const run = await s.everyStep();
  const steps = (await s.me.get(`/api/apps/${s.slug}/steps`)).body.map((x) => x.id);
  assert.deepEqual(run.steps, steps);
  assert.equal(run.tier, 'cruise');
  assert.equal(run.done, true);
  assert.equal(seen.model, 'claude-sonnet-5-5');
  assert.deepEqual(seen.budget, { type: 'limit', max_list_cost: { amount: '10000', currency: 'USD' } });
  assert.match(seen.brief, /The owner bought Done for you: do every step, end to end, in this one run/);
  assert.equal(seen.pr.isError, false);
  a = await s.app();
  assert.deepEqual(a.cloud.done.pull, { number: 41, url: 'https://github.com/acme/shop/pull/41' });
  assert.equal(a.cloud.done.busy, false);
  const rec = JSON.parse(fs.readFileSync(path.join(s.t.dataDir, 'records', 'runs', `${run.id}.json`), 'utf8'));
  assert.equal(rec.done, true);

  // The owner merges and deploys; verify proves every required check in time.
  await s.certify();
  a = await s.app();
  assert.equal(a.cloud.done.outcome, 'met');
  assert.ok(a.cloud.done.metAt);
  assert.ok((await s.activity()).includes('Launch certified, so Done for you’s guarantee is met'));

  // The days end: nothing to refund.
  await s.daysOver();
  assert.equal(s.f.refunds.length, 0);
  const review = s.t.ctx.done.review();
  assert.deepEqual([review.sold, review.open, review.met, review.refunded, review.spent], [1, 0, 1, 0, 25]);
});

test('not certified when the days end, with Pilot’s pull request merged: the payment is refunded once, and the pass is taken back', async (t) => {
  const s = await setup(opensPull());
  t.after(() => s.t.stop());
  const session = await s.buy();
  await s.everyStep();
  s.f.merge(41);

  // Still inside the days: nothing happens.
  await s.t.ctx.done.tick();
  assert.equal(s.f.refunds.length, 0);

  // GitHub can't be reached: wait, and say why.
  s.f.githubDown = true;
  await s.daysOver();
  let a = await s.app();
  assert.equal(a.cloud.done.outcome, null);
  assert.match(a.cloud.done.waiting, /Couldn’t read pull request #41 on GitHub/);
  assert.equal(s.f.refunds.length, 0);

  s.f.githubDown = false;
  await s.t.ctx.done.tick();
  assert.equal(s.f.refunds.length, 1);
  const r = s.f.refunds[0];
  assert.equal(r.key, `liftoff-done-guarantee-${session}`);
  assert.equal(r.amount, 49900);
  assert.equal(r.metadata.kind, 'done_guarantee');

  a = await s.app();
  assert.equal(a.cloud.done.outcome, 'refunded');
  assert.deepEqual([a.cloud.done.refund.usd, a.cloud.done.waiting], [499, null]);
  // Taken back like any refunded pass, and the page says why.
  assert.equal(a.cloud.pass.unlocked, false);
  assert.equal(a.cloud.pass.revoked.why, 'refund');
  assert.equal(a.cloud.pass.revoked.guarantee, true);
  assert.equal(a.cloud.pass.done, null, 'the guarantee comes once per app');
  assert.ok((await s.activity()).includes('Done for you refunded under its guarantee. Runs, the purchase test and new reports are locked again.'));
  assert.equal(s.web.hooks.length, 1);
  assert.match(s.web.hooks[0], /wasn’t Launch certified within Done for you’s 30 days, so Liftoff refunded your \$499 under its guarantee/);
  assert.equal((await s.me.post(`/api/apps/${s.slug}/pass`, { plan: 'done' })).status, 409);
  assert.equal((await s.me.post(`/api/apps/${s.slug}/runs`, { every: true })).status, 409);

  // Once: another look changes nothing.
  await s.t.ctx.done.settle(s.uid, s.slug);
  await s.t.ctx.done.tick();
  assert.equal(s.f.refunds.length, 1);
  assert.equal(s.web.hooks.length, 1);
  const review = s.t.ctx.done.review();
  assert.deepEqual([review.sold, review.refunded, review.refundedUsd], [1, 1, 499]);
  // Account settings lists it as Done for you, refunded under the guarantee.
  const buys = (await s.me.get('/api/me/purchases')).body.items;
  assert.deepEqual(buys.map((x) => [x.kind, x.plan, x.guarantee, x.back?.why, x.amount]), [['pass', 'done', true, 'refund', 49900]]);
  const log = fs.readFileSync(path.join(s.t.dataDir, 'billing', 'log.jsonl'), 'utf8');
  assert.match(log, /"event":"done-refund"/);
});

test('the guarantee doesn’t apply when Pilot’s last pull request wasn’t merged', async (t) => {
  const s = await setup(opensPull());
  t.after(() => s.t.stop());
  await s.buy();
  await s.everyStep();
  s.f.close(41);
  await s.daysOver();
  const a = await s.app();
  assert.equal(a.cloud.done.outcome, 'lapsed');
  assert.equal(a.cloud.done.why, 'closed');
  assert.deepEqual(a.cloud.done.unmerged, { number: 41, url: 'https://github.com/acme/shop/pull/41' });
  assert.equal(s.f.refunds.length, 0);
  assert.equal(a.cloud.pass.unlocked, true, 'the pass stays');
  assert.ok((await s.activity()).some((m) => /The guarantee doesn’t apply, because Pilot’s pull request #41 was closed without merging/.test(m)));
  assert.match(s.web.hooks[0], /pull request https:\/\/github\.com\/acme\/shop\/pull\/41 was closed without merging, so the guarantee doesn’t apply\. You can still ask for a refund/);
  assert.equal(s.t.ctx.done.review().lapsed, 1);
});

test('only small and medium web apps from GitHub can buy Done for you, and only on a server that set its price', async (t) => {
  const s = await setup();
  t.after(() => s.t.stop());
  // Its code size is measured at import.
  assert.deepEqual(s.t.ctx.store.loadApp(s.uid, s.slug).size, { files: 2, lines: 4 });
  // A zip has no pull requests to merge.
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'), { prefix: 'next-saas/' });
  const z = (await s.me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
  assert.equal((await s.app(z)).cloud.pass.done, null);
  const r = await s.me.post(`/api/apps/${z}/pass`, { plan: 'done' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /needs the app from GitHub/);
  // Every step comes with Done for you, not the plain Launch Pass.
  const every = await s.me.post(`/api/apps/${s.slug}/runs`, { every: true });
  assert.equal(every.status, 409);
  assert.match(every.body.error, /Letting Pilot do every step comes with Done for you/);

  // Off until LIFTOFF_DONE_USD is set.
  const off = await setup(undefined, {});
  t.after(() => off.t.stop());
  assert.equal((await off.app()).cloud.pass.done, null);
  const o = await off.me.post(`/api/apps/${off.slug}/pass`, { plan: 'done' });
  assert.equal(o.status, 409);
  assert.match(o.body.error, /isn’t offered on this server/);
  // The plain Launch Pass still works, at its own price.
  assert.equal((await off.me.post(`/api/apps/${off.slug}/pass`)).status, 200);
  assert.equal(off.f.created.at(-1)['line_items[0][price_data][unit_amount]'], '14900');
  assert.equal(off.f.created.at(-1)['metadata[plan]'], undefined);
  assert.equal(off.t.ctx.done.review().on, false);
  assert.doesNotMatch(await (await fetch(`${off.t.base}/refunds`)).text(), /Done for you/);

  // Bigger apps than LIFTOFF_DONE_MAX_FILES get the Launch Pass only.
  const big = await setup(undefined, { LIFTOFF_DONE_USD: '499', LIFTOFF_DONE_MAX_FILES: '1' });
  t.after(() => big.t.stop());
  assert.equal((await big.app()).cloud.pass.done, null);
  const b = await big.me.post(`/api/apps/${big.slug}/pass`, { plan: 'done' });
  assert.equal(b.status, 409);
  assert.match(b.body.error, /for small and medium apps for now/);
  // Measured once for an app imported before sizes were kept.
  big.t.ctx.store.updateApp(big.uid, big.slug, (st) => { delete st.size; });
  assert.equal((await big.app()).cloud.pass.done, null);
  assert.equal(big.t.ctx.billing.sizes.size, 1);
});
