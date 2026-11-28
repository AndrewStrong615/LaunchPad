// Money back: a refunded or disputed Launch Pass is taken back from its app
// (paid parts lock, watching days end, a Pro plan that hasn't charged yet
// ends, the certificate is withdrawn), a dispute that closes with the payment
// standing gives it back, a refunded or disputed Pro payment ends Pro, and
// deleting the account ends every Pro plan. Liftoff's own Stripe account is a
// fake here: nothing real is charged.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { FIXTURES, signIn, startTest } from './helpers.mjs';

const KEY = 'sk_test_liftoff_own_account';
const WHSEC = 'whsec_test_liftoff_webhook_secret';
const PAID = { LIFTOFF_STRIPE_SECRET_KEY: KEY, LIFTOFF_STRIPE_WEBHOOK_SECRET: WHSEC };
const DAY = 86_400_000;
const rand = () => crypto.randomBytes(10).toString('hex');

// Liftoff's own Stripe account: Checkout, charges, refunds, disputes,
// invoices and subscriptions. api: 'new' lists invoices under invoice
// payments (Stripe's newer API versions); 'old' puts the invoice on the charge.
function fakeStripe({ api = 'new' } = {}) {
  const s = { sessions: new Map(), charges: new Map(), disputes: [], invoices: new Map(), subs: new Map(), invoicePayments: [], created: [], deleted: [], down: false };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const missing = (what) => json({ error: { type: 'invalid_request_error', message: `No such ${what}` } }, 404);
  s.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host !== 'api.stripe.com') return json({ error: { message: `fake: ${u.host}` } }, 404);
    if (s.down) return json({ error: { message: 'fake: Stripe is down' } }, 500);
    const form = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : {};
    const q = u.searchParams;
    const M = opts.method || 'GET';
    if (u.pathname === '/v1/checkout/sessions' && M === 'POST') {
      const id = `cs_test_${rand()}`;
      const session = { id, object: 'checkout.session', mode: form.mode, url: `https://checkout.stripe.com/c/pay/${id}`, status: 'open', payment_status: 'unpaid', payment_intent: null, subscription: null, customer: form.customer || null, amount_total: Number(form['line_items[0][price_data][unit_amount]']), currency: 'usd', livemode: false, metadata: { kind: form['metadata[kind]'], uid: form['metadata[uid]'], slug: form['metadata[slug]'] }, form };
      s.sessions.set(id, session);
      s.created.push(form);
      return json(session);
    }
    if (u.pathname === '/v1/checkout/sessions' && M === 'GET') {
      return json({ object: 'list', data: [...s.sessions.values()].filter((x) => !q.get('payment_intent') || x.payment_intent === q.get('payment_intent')).slice(0, Number(q.get('limit') || 10)) });
    }
    let m = /^\/v1\/checkout\/sessions\/(cs_\w+)$/.exec(u.pathname);
    if (m && M === 'GET') return s.sessions.has(m[1]) ? json(s.sessions.get(m[1])) : missing('checkout.session');
    m = /^\/v1\/charges\/((?:ch|py)_\w+)$/.exec(u.pathname);
    if (m && M === 'GET') {
      const ch = s.charges.get(m[1]);
      if (!ch) return missing('charge');
      const { invoice, ...rest } = ch;
      return json(api === 'old' ? ch : rest);
    }
    if (u.pathname === '/v1/disputes' && M === 'GET') return json({ object: 'list', data: s.disputes.filter((d) => d.charge === q.get('charge')) });
    if (u.pathname === '/v1/invoice_payments' && M === 'GET') {
      if (api === 'old') return json({ error: { message: 'Unrecognized request URL' } }, 404);
      return json({ object: 'list', data: s.invoicePayments.filter((p) => p.payment.payment_intent === q.get('payment[payment_intent]')) });
    }
    m = /^\/v1\/invoices\/(in_\w+)$/.exec(u.pathname);
    if (m && M === 'GET') {
      const inv = s.invoices.get(m[1]);
      if (!inv) return missing('invoice');
      return json(api === 'old' ? { id: inv.id, subscription: inv.sub } : { id: inv.id, parent: { type: 'subscription_details', subscription_details: { subscription: inv.sub } } });
    }
    m = /^\/v1\/subscriptions\/(sub_\w+)$/.exec(u.pathname);
    if (m && M === 'GET') return s.subs.has(m[1]) ? json(s.subs.get(m[1])) : missing('subscription');
    if (m && M === 'POST') {
      const sub = s.subs.get(m[1]);
      if (!sub) return missing('subscription');
      if ('cancel_at_period_end' in form) sub.cancel_at_period_end = form.cancel_at_period_end === 'true';
      return json(sub);
    }
    if (m && M === 'DELETE') {
      const sub = s.subs.get(m[1]);
      if (!sub) return missing('subscription');
      sub.status = 'canceled';
      s.deleted.push(sub.id);
      return json(sub);
    }
    return json({ error: { message: `fake: no route ${M} ${u.pathname}` } }, 404);
  };
  // A Launch Pass paid on Checkout: its payment and the charge behind it.
  s.pay = (id) => {
    const session = s.sessions.get(id);
    const pi = `pi_test_${rand()}`;
    const ch = `ch_test_${rand()}`;
    s.charges.set(ch, { id: ch, object: 'charge', payment_intent: pi, amount: session.amount_total, amount_refunded: 0, refunded: false, livemode: false });
    Object.assign(session, { status: 'complete', payment_status: 'paid', payment_intent: pi });
    session.charge = ch;
    return ch;
  };
  s.refund = (ch, amount = s.charges.get(ch).amount) => {
    const c = s.charges.get(ch);
    c.amount_refunded = amount;
    c.refunded = amount >= c.amount;
  };
  s.dispute = (ch, status = 'needs_response') => {
    const cur = s.disputes.find((d) => d.charge === ch);
    if (cur) cur.status = status;
    else s.disputes.push({ id: `dp_test_${rand()}`, object: 'dispute', charge: ch, status });
    return s.disputes.find((d) => d.charge === ch);
  };
  // Pro on Checkout: Stripe makes the subscription.
  s.subscribe = (sessionId) => {
    const session = s.sessions.get(sessionId);
    const f = session.form;
    const trialEnd = f['subscription_data[trial_end]'] ? Number(f['subscription_data[trial_end]']) : null;
    const id = `sub_test_${rand()}`;
    const sub = { id, object: 'subscription', status: trialEnd ? 'trialing' : 'active', customer: f.customer || `cus_test_${rand()}`, cancel_at_period_end: false, cancel_at: null, trial_end: trialEnd, latest_invoice: null, livemode: false, items: { data: [{ current_period_end: trialEnd || Math.floor((Date.now() + 30 * DAY) / 1000) }] }, metadata: { kind: f['subscription_data[metadata][kind]'], uid: f['subscription_data[metadata][uid]'], slug: f['subscription_data[metadata][slug]'] } };
    s.subs.set(id, sub);
    Object.assign(session, { status: 'complete', payment_status: trialEnd ? 'no_payment_required' : 'paid', subscription: id, customer: sub.customer });
    return sub;
  };
  // A month of Pro paid: an invoice, its payment and its charge.
  s.bill = (subId) => {
    const inv = `in_test_${rand()}`;
    const pi = `pi_test_${rand()}`;
    const ch = `ch_test_${rand()}`;
    s.invoices.set(inv, { id: inv, sub: subId });
    s.invoicePayments.push({ id: `inpay_${rand()}`, invoice: inv, payment: { type: 'payment_intent', payment_intent: pi } });
    s.charges.set(ch, { id: ch, object: 'charge', payment_intent: pi, invoice: inv, amount: 2900, amount_refunded: 0, refunded: false, livemode: false });
    s.subs.get(subId).latest_invoice = inv;
    return ch;
  };
  s.last = () => [...s.sessions.values()].at(-1);
  return s;
}

// The live site, as verify sees it, so a report can be certified.
function fakeSite() {
  return async (url) => {
    const u = new URL(url);
    if (u.host !== 'invoicely.app' && u.host !== 'www.invoicely.app') return new Response('nope', { status: 404 });
    if (u.protocol === 'http:') return new Response(null, { status: 301, headers: { location: `https://invoicely.app${u.pathname}` } });
    if (u.host === 'www.invoicely.app') return new Response(null, { status: 301, headers: { location: 'https://invoicely.app/' } });
    if (u.pathname === '/privacy' || u.pathname === '/terms') return new Response('legal', { status: 200 });
    return new Response('<title>Invoicely</title><h1>Invoices</h1>', { status: 200 });
  };
}

const sign = (raw, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${crypto.createHmac('sha256', WHSEC).update(`${t}.${raw}`).digest('hex')}`;

async function setup({ env = {}, api } = {}) {
  const stripe = fakeStripe({ api });
  const probes = { cert: async () => ({ validTo: new Date(Date.now() + 60 * DAY).toISOString(), issuer: "Let's Encrypt", trusted: true, problem: null }), domain: async () => new Date(Date.now() + 200 * DAY).toISOString() };
  const t = await startTest({ env: { ...PAID, ...env }, fetch: stripe.fetch, safeFetch: fakeSite(), watch: { probes } });
  const me = await signIn(t.base);
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'), { prefix: 'next-saas/' });
  const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
  const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
  t.ctx.store.updateApp(uid, slug, (s) => { s.liveUrl = 'https://invoicely.app'; });
  const app = async () => (await me.get(`/api/apps/${slug}`)).body;
  const back = (id) => fetch(`${t.base}/billing/done?session_id=${id}`, { redirect: 'manual', headers: { cookie: me.cookie } });
  const hook = async (type, object) => {
    const raw = JSON.stringify({ id: `evt_${rand()}`, type, data: { object } });
    const r = await fetch(`${t.base}/billing/stripe-webhook`, { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'stripe-signature': sign(raw) } });
    assert.equal(r.status, 200, await r.text());
  };
  // Buy the Launch Pass on (fake) Checkout. Returns its charge.
  const buy = async () => {
    const r = await me.post(`/api/apps/${slug}/pass`);
    assert.equal(r.status, 200, r.text);
    const id = stripe.last().id;
    const ch = stripe.pay(id);
    assert.equal((await back(id)).headers.get('location'), `/?pass=ok#${slug}`);
    return ch;
  };
  const log = () => fs.readFileSync(path.join(t.dataDir, 'billing', 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const activity = async () => (await app()).log.map((l) => l.msg);
  return { t, me, stripe, slug, uid, app, back, hook, buy, log, activity, zip };
}

test('a full refund takes the Launch Pass back: paid parts lock, watching ends, the certificate is withdrawn', async () => {
  const { t, me, stripe, slug, uid, app, hook, buy, log, activity } = await setup();
  try {
    const ch = await buy();
    let r = await me.post(`/api/apps/${slug}/report`);
    assert.equal(r.status, 200, r.text);
    const report = r.body.cloud.report;
    assert.equal(report.latest.certified, true, JSON.stringify(report.now.missing));
    assert.equal(report.badge.says.certified, true);
    assert.equal((await app()).cloud.watch.pro.via, 'pass');
    // A run paused at its budget when the refund lands.
    t.ctx.store.saveRun({ id: 'r_paused0001', uid, slug, status: 'budget', cost: 3, budgetUsd: 15, createdAt: new Date().toISOString(), steps: [], pending: [], events: [], seq: 0 });

    // A partial refund is a goodwill credit: nothing changes.
    stripe.refund(ch, 2000);
    await hook('charge.refunded', stripe.charges.get(ch));
    let a = await app();
    assert.equal(a.cloud.pass.unlocked, true);
    assert.equal(a.cloud.pass.revoked, null);
    assert.ok(log().some((l) => l.event === 'pass-partial-refund'));

    // The whole payment back.
    stripe.refund(ch);
    // The event's own copy says nothing useful: Stripe is asked again.
    await hook('charge.refunded', { id: ch, object: 'charge' });
    a = await app();
    assert.equal(a.cloud.pass.unlocked, false);
    assert.equal(a.cloud.pass.pass, null);
    assert.equal(a.cloud.pass.revoked.why, 'refund');
    assert.equal(a.cloud.pass.revoked.open, false);
    for (const pathname of ['runs', 'proof', 'report']) assert.equal((await me.post(`/api/apps/${slug}/${pathname}`, {})).status, 402, pathname);
    assert.equal(a.cloud.watch.watching, false, 'the watching days went with the pass');
    assert.equal(a.cloud.watch.pro.via, 'none');
    assert.equal(t.ctx.store.loadRun(uid, slug, 'r_paused0001').status, 'stopped', 'its open run stopped');
    assert.ok((await activity()).some((m) => /^Launch Pass refunded\./.test(m)));

    // The certificate: withdrawn on the badge and on the report page.
    const says = a.cloud.report.badge.says;
    assert.equal(says.certified, false);
    assert.ok(says.withdrawn);
    const svg = await (await fetch(`${t.base}${new URL(a.cloud.report.badge.image).pathname}`)).text();
    assert.match(svg, />launch report</);
    assert.doesNotMatch(svg, /certified/);
    const page = await (await fetch(`${t.base}${new URL(a.cloud.report.latest.url).pathname}`)).text();
    assert.match(page, /Certificate withdrawn/);
    assert.doesNotMatch(page, /class="verdict ok"/);
    assert.doesNotMatch(page, /refunded|disput/i, 'the public page never says why');
    assert.match(page, /href="\/terms"/, 'it links to Liftoff’s own terms');

    // The same news again changes nothing, and other events about it are fine too.
    const lines = (await activity()).length;
    await hook('refund.created', { id: `re_${rand()}`, object: 'refund', charge: ch });
    await hook('charge.refunded', { id: ch, object: 'charge' });
    assert.equal((await activity()).length, lines);
    assert.equal(log().filter((l) => l.event === 'pass-taken-back').length, 1);
    assert.doesNotMatch(JSON.stringify(log()), /Local developer/);

    // Bought again: a new pass with its own 30 days, and the tokens used before still count.
    const before = Date.now();
    await buy();
    a = await app();
    assert.equal(a.cloud.pass.unlocked, true);
    assert.equal(a.cloud.pass.revoked, null);
    assert.ok(Date.parse(a.cloud.pass.pass.at) >= before - 1000, 'a fresh start for the watching days');
    assert.deepEqual(a.cloud.pass.pass.tokens, { included: 5000, used: 300, held: 0, left: 4700, usedUp: false });
    assert.equal(a.cloud.watch.pro.via, 'pass');
    assert.equal(a.cloud.report.badge.says.withdrawn, undefined, 'the badge can say certified again');
  } finally {
    await t.stop();
  }
});

test('a disputed pass is on hold until the dispute closes; won, it comes back, lost, it stays off', async () => {
  const { t, me, stripe, slug, app, hook, buy, activity } = await setup();
  try {
    const ch = await buy();
    const d = stripe.dispute(ch, 'needs_response');
    await hook('charge.dispute.created', d);
    let a = await app();
    assert.equal(a.cloud.pass.unlocked, false);
    assert.deepEqual([a.cloud.pass.revoked.why, a.cloud.pass.revoked.open], ['dispute', true]);
    assert.ok((await activity()).some((m) => /^Launch Pass on hold: its payment is disputed/.test(m)));
    assert.equal((await me.post(`/api/apps/${slug}/runs`, {})).status, 402);

    stripe.dispute(ch, 'won');
    await hook('charge.dispute.closed', d);
    a = await app();
    assert.equal(a.cloud.pass.unlocked, true, 'the payment stands, so the pass is back');
    assert.equal(a.cloud.pass.revoked, null);
    assert.ok((await activity()).some((m) => /^Launch Pass back on/.test(m)));

    // Another dispute on the same payment, lost this time.
    stripe.dispute(ch, 'under_review');
    await hook('charge.dispute.updated', d);
    assert.equal((await app()).cloud.pass.revoked.open, true);
    stripe.dispute(ch, 'lost');
    await hook('charge.dispute.closed', d);
    a = await app();
    assert.equal(a.cloud.pass.unlocked, false);
    assert.deepEqual([a.cloud.pass.revoked.why, a.cloud.pass.revoked.open], ['dispute', false]);
    assert.ok((await activity()).some((m) => /stays off/.test(m)));
  } finally {
    await t.stop();
  }
});

test('a refunded pass ends a Pro plan still in its free days, before it charges', async () => {
  const { t, me, stripe, slug, app, hook, buy, activity } = await setup();
  try {
    const ch = await buy();
    assert.equal((await me.post(`/api/apps/${slug}/pro`)).status, 200);
    const sub = stripe.subscribe(stripe.last().id);
    assert.equal(sub.status, 'trialing', 'added during the pass days, Pro waits to charge');
    await hook('customer.subscription.created', sub);
    assert.equal((await app()).cloud.watch.pro.via, 'pro');

    stripe.refund(ch);
    await hook('charge.refunded', { id: ch, object: 'charge' });
    assert.deepEqual(stripe.deleted, [sub.id], 'cancelled now, not at the end of the trial');
    const a = await app();
    assert.equal(a.cloud.watch.pro.via, 'none');
    assert.equal(a.cloud.watch.watching, false);
    assert.ok((await activity()).some((m) => /^Pro ended with the Launch Pass/.test(m)));

    // Stripe's own word about the cancellation changes nothing more.
    await hook('customer.subscription.deleted', stripe.subs.get(sub.id));
    assert.deepEqual(stripe.deleted, [sub.id]);
  } finally {
    await t.stop();
  }
});

test('if Stripe is down when a pass is refunded, the retried event finishes the job', async () => {
  const { t, me, stripe, slug, app, buy } = await setup();
  try {
    const ch = await buy();
    await me.post(`/api/apps/${slug}/pro`);
    const sub = stripe.subscribe(stripe.last().id);
    await fetch(`${t.base}/billing/done?session_id=${stripe.last().id}`, { redirect: 'manual', headers: { cookie: me.cookie } });
    stripe.refund(ch);
    // The pass goes, but cancelling the trial fails: Stripe gets a 502 and sends it again.
    t.ctx.billing.fetch = async (url, opts) => (opts?.method === 'DELETE' ? new Response('{"error":{"message":"down"}}', { status: 500 }) : stripe.fetch(url, opts));
    await assert.rejects(t.ctx.billing.moneyBack(ch, 'webhook'), /Stripe didn't take that/);
    assert.equal((await app()).cloud.pass.unlocked, false);
    assert.deepEqual(stripe.deleted, []);
    t.ctx.billing.fetch = stripe.fetch;
    await t.ctx.billing.moneyBack(ch, 'webhook');
    assert.deepEqual(stripe.deleted, [sub.id]);
  } finally {
    await t.stop();
  }
});

test("a pass refunded before it was granted isn't granted later, unless the refund fails", async () => {
  const { t, me, stripe, slug, app, back, hook } = await setup();
  try {
    await me.post(`/api/apps/${slug}/pass`);
    const id = stripe.last().id;
    const ch = stripe.pay(id);
    // The tab was closed and the webhook missed; then the payment was refunded.
    stripe.refund(ch);
    await hook('charge.refunded', { id: ch, object: 'charge' });
    await back(id);
    await hook('checkout.session.completed', stripe.sessions.get(id));
    assert.equal((await app()).cloud.pass.unlocked, false);
    // The refund didn't go through after all: the pass is granted now.
    Object.assign(stripe.charges.get(ch), { refunded: false, amount_refunded: 0 });
    await hook('charge.refund.updated', { object: 'refund', charge: ch });
    assert.equal((await app()).cloud.pass.unlocked, true);
  } finally {
    await t.stop();
  }
});

for (const api of ['new', 'old']) {
  test(`a refund of the Pro month the app is in ends Pro now; an earlier month's doesn't (${api} Stripe API)`, async () => {
    const { t, me, stripe, slug, app, hook, log, activity } = await setup({ api });
    try {
      assert.equal((await me.post(`/api/apps/${slug}/pro`)).status, 200);
      const sub = stripe.subscribe(stripe.last().id);
      assert.equal(sub.status, 'active', 'no pass, so no free days');
      await hook('customer.subscription.created', sub);
      const first = stripe.bill(sub.id);
      const second = stripe.bill(sub.id);
      assert.equal((await app()).cloud.watch.pro.via, 'pro');

      stripe.refund(first);
      await hook('charge.refunded', { id: first, object: 'charge' });
      assert.deepEqual(stripe.deleted, []);
      assert.equal((await app()).cloud.watch.pro.via, 'pro', 'an earlier month refunded is a credit');
      assert.ok(log().some((l) => l.event === 'pro-refund-earlier-month'));

      stripe.refund(second);
      await hook('charge.refunded', { id: second, object: 'charge' });
      assert.deepEqual(stripe.deleted, [sub.id]);
      assert.equal((await app()).cloud.watch.pro.via, 'none');
      assert.ok((await activity()).includes('Pro ended: its payment for this month was refunded.'));
      await hook('charge.refunded', { id: second, object: 'charge' });
      assert.deepEqual(stripe.deleted, [sub.id], 'once');
    } finally {
      await t.stop();
    }
  });
}

test('a dispute of any Pro payment ends Pro now', async () => {
  const { t, me, stripe, slug, app, hook, activity } = await setup();
  try {
    await me.post(`/api/apps/${slug}/pro`);
    const sub = stripe.subscribe(stripe.last().id);
    await hook('customer.subscription.created', sub);
    const first = stripe.bill(sub.id);
    stripe.bill(sub.id);
    await hook('charge.dispute.created', stripe.dispute(first));
    assert.deepEqual(stripe.deleted, [sub.id]);
    assert.equal((await app()).cloud.watch.pro.via, 'none');
    assert.ok((await activity()).includes('Pro ended: one of its payments is disputed.'));
  } finally {
    await t.stop();
  }
});

test("money back for charges that aren't Liftoff's, or unknown ones, changes nothing", async () => {
  const { t, stripe, app, hook, buy } = await setup();
  try {
    await buy();
    stripe.charges.set('ch_test_elsewhere01', { id: 'ch_test_elsewhere01', object: 'charge', payment_intent: 'pi_test_elsewhere01', amount: 500, amount_refunded: 500, refunded: true });
    await hook('charge.refunded', { id: 'ch_test_elsewhere01', object: 'charge' });
    await hook('charge.refunded', { id: 'ch_test_nosuchcharge', object: 'charge' });
    await hook('charge.refunded', { id: '../../v1/balance', object: 'charge' });
    assert.equal((await app()).cloud.pass.unlocked, true);
  } finally {
    await t.stop();
  }
});

test('deleting the account ends every Pro plan now, and waits if Stripe is down', async () => {
  const { t, me, stripe, slug } = await setup();
  try {
    await me.post(`/api/apps/${slug}/pro`);
    const sub = stripe.subscribe(stripe.last().id);
    await fetch(`${t.base}/billing/done?session_id=${stripe.last().id}`, { redirect: 'manual', headers: { cookie: me.cookie } });
    stripe.down = true;
    let r = await me.call('DELETE', '/api/me', { confirm: 'you' });
    assert.equal(r.status, 502);
    assert.match(r.body.error, /Couldn't end your Pro plans in Stripe just now, so nothing was deleted/);
    assert.equal((await me.get('/api/me')).status, 200, 'the account is still there');
    stripe.down = false;
    r = await me.call('DELETE', '/api/me', { confirm: 'you' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(stripe.deleted, [sub.id]);
  } finally {
    await t.stop();
  }
});
