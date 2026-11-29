// Watch, the small monthly plan next to Pro: every check again each day and
// alerts, without the weekly check-up. Checkout for it, switching an app
// between Watch and Pro on the same Stripe subscription, cancelling, the
// webhook keeping the plan in step, and servers that don't offer it.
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

// Liftoff's own Stripe account: Checkout, products, and subscriptions whose
// one item can change price.
function fakeStripe() {
  const s = { sessions: new Map(), subs: new Map(), created: [], products: [], updates: [], failSubUpdates: false };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  s.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host !== 'api.stripe.com') return json({ error: { message: `fake: ${u.host}` } }, 404);
    const form = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : {};
    if (u.pathname === '/v1/checkout/sessions' && opts.method === 'POST') {
      const id = `cs_test_${rand()}`;
      const session = { id, object: 'checkout.session', mode: form.mode, url: `https://checkout.stripe.com/c/pay/${id}`, status: 'open', payment_status: 'unpaid', subscription: null, customer: form.customer || null, livemode: false, metadata: { kind: form['metadata[kind]'], uid: form['metadata[uid]'], slug: form['metadata[slug]'], plan: form['metadata[plan]'] }, form };
      s.sessions.set(id, session);
      s.created.push(form);
      return json(session);
    }
    let m = /^\/v1\/checkout\/sessions\/(cs_\w+)$/.exec(u.pathname);
    if (m && opts.method === 'GET') return s.sessions.has(m[1]) ? json(s.sessions.get(m[1])) : json({ error: { message: 'No such checkout.session' } }, 404);
    if (u.pathname === '/v1/products' && opts.method === 'POST') {
      const product = { id: `prod_test_${rand()}`, object: 'product', name: form.name, description: form.description };
      s.products.push(product);
      return json(product);
    }
    m = /^\/v1\/subscriptions\/(sub_\w+)$/.exec(u.pathname);
    if (m && opts.method === 'GET') return s.subs.has(m[1]) ? json(s.subs.get(m[1])) : json({ error: { message: 'No such subscription' } }, 404);
    if (m && opts.method === 'POST') {
      if (s.failSubUpdates) return json({ error: { message: 'fake: down' } }, 500);
      const sub = s.subs.get(m[1]);
      if (!sub) return json({ error: { message: 'No such subscription' } }, 404);
      s.updates.push({ id: sub.id, form });
      if ('cancel_at_period_end' in form) sub.cancel_at_period_end = form.cancel_at_period_end === 'true';
      if (form['items[0][id]']) {
        const item = sub.items.data.find((i) => i.id === form['items[0][id]']);
        if (!item) return json({ error: { message: 'No such subscription item' } }, 400);
        item.price = { id: `price_test_${rand()}`, product: form['items[0][price_data][product]'], unit_amount: Number(form['items[0][price_data][unit_amount]']), recurring: { interval: form['items[0][price_data][recurring][interval]'] } };
      }
      for (const [k, v] of Object.entries(form)) {
        const mm = /^metadata\[(\w+)\]$/.exec(k);
        if (mm) sub.metadata[mm[1]] = v;
      }
      return json(sub);
    }
    return json({ error: { message: `fake: no route ${u.pathname}` } }, 404);
  };
  // The person pays on Checkout: Stripe makes the subscription, with one
  // item at the price Checkout asked for.
  s.subscribe = (sessionId) => {
    const session = s.sessions.get(sessionId);
    const f = session.form;
    const trialEnd = f['subscription_data[trial_end]'] ? Number(f['subscription_data[trial_end]']) : null;
    const id = `sub_test_${rand()}`;
    const metadata = {};
    for (const [k, v] of Object.entries(f)) {
      const mm = /^subscription_data\[metadata\]\[(\w+)\]$/.exec(k);
      if (mm) metadata[mm[1]] = v;
    }
    const sub = {
      id,
      object: 'subscription',
      status: trialEnd ? 'trialing' : 'active',
      customer: f.customer || `cus_test_${rand()}`,
      cancel_at_period_end: false,
      cancel_at: null,
      trial_end: trialEnd,
      livemode: false,
      items: { data: [{ id: `si_test_${rand()}`, current_period_end: trialEnd || Math.floor((Date.now() + 30 * DAY) / 1000), price: { id: `price_test_${rand()}`, product: `prod_test_${rand()}`, unit_amount: Number(f['line_items[0][price_data][unit_amount]']) } }] },
      metadata,
    };
    s.subs.set(id, sub);
    Object.assign(session, { status: 'complete', payment_status: trialEnd ? 'no_payment_required' : 'paid', subscription: id, customer: sub.customer });
    return sub;
  };
  s.pay = (id) => Object.assign(s.sessions.get(id), { status: 'complete', payment_status: 'paid', amount_total: 9900, currency: 'usd' });
  s.last = () => [...s.sessions.values()].at(-1);
  return s;
}

const sign = (raw, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${crypto.createHmac('sha256', WHSEC).update(`${t}.${raw}`).digest('hex')}`;

async function setup({ env = PAID } = {}) {
  const stripe = fakeStripe();
  const t = await startTest({ env, fetch: stripe.fetch });
  const me = await signIn(t.base);
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
  const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
  t.ctx.store.updateApp(uid, slug, (s) => { s.liveUrl = 'https://invoicely.example/'; });
  const app = async () => (await me.get(`/api/apps/${slug}`)).body;
  const back = (id) => fetch(`${t.base}/billing/done?session_id=${id}`, { redirect: 'manual', headers: { cookie: me.cookie } });
  const hook = (event) => {
    const raw = JSON.stringify(event);
    return fetch(`${t.base}/billing/stripe-webhook`, { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'stripe-signature': sign(raw) } });
  };
  const log = () => fs.readFileSync(path.join(t.dataDir, 'billing', 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  // Start Watch on Checkout and come back from it.
  const startWatch = async () => {
    const r = await me.post(`/api/apps/${slug}/pro`, { plan: 'watch' });
    assert.equal(r.status, 200, r.text);
    const id = stripe.last().id;
    const sub = stripe.subscribe(id);
    return { sub, back: await back(id) };
  };
  return { t, me, stripe, slug, uid, app, back, hook, log, startWatch };
}

test('Watch: $9 a month on Checkout, and the app is watched without the weekly check-up', async () => {
  const { t, me, stripe, slug, uid, app, log, startWatch } = await setup();
  try {
    let a = await app();
    assert.deepEqual(a.cloud.pass.watch, { usd: 9 }, 'the price the Plan tab shows');
    assert.equal(a.cloud.pass.price.usd, 99, 'the Launch Pass is $99 by default');
    assert.equal(a.cloud.watch.pro.level, null);

    const { sub, back } = await startWatch();
    const form = stripe.created.at(-1);
    assert.equal(form.mode, 'subscription');
    assert.equal(form['line_items[0][price_data][unit_amount]'], '900');
    assert.equal(form['line_items[0][price_data][recurring][interval]'], 'month');
    assert.equal(form['line_items[0][price_data][product_data][name]'], 'Liftoff Watch');
    assert.match(form['line_items[0][price_data][product_data][description]'], /every launch check again each day, leaked keys included/);
    assert.equal(form['metadata[plan]'], 'watch');
    assert.equal(form['subscription_data[metadata][plan]'], 'watch');
    assert.equal(back.headers.get('location'), `/?pro=ok&watch=1#${slug}`, 'the page says Watch, not Pro');

    a = await app();
    assert.equal(a.cloud.watch.watching, true);
    assert.equal(a.cloud.watch.pro.via, 'pro');
    assert.equal(a.cloud.watch.pro.level, 'watch');
    assert.equal(a.cloud.checkups.offer, null, 'no weekly check-up on Watch');
    assert.equal(a.cloud.checkups.why, 'watch-plan');
    assert.equal(a.cloud.pass.unlocked, false, 'Watch is watching, not the Launch Pass parts');
    assert.ok(a.log.some((l) => l.msg === 'Watch started'));

    // One plan per app: a second Checkout points at switching instead.
    let r = await me.post(`/api/apps/${slug}/pro`, { plan: 'watch' });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /already on Watch/);
    r = await me.post(`/api/apps/${slug}/pro`);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /on Watch\. Switch plans on its Plan tab/);

    // Purchases say which plan, at its price.
    const buys = (await me.get('/api/me/purchases')).body.items;
    assert.deepEqual(buys.map((x) => [x.kind, x.plan, x.usd, x.on]), [['pro', 'watch', 9, true]]);
    assert.ok(log().some((l) => l.event === 'pro-checkout' && l.plan === 'watch' && l.usd === 9));
    assert.equal(log().find((l) => l.event === 'pro').plan, 'watch');
    assert.equal(t.ctx.billing.subscription(uid, slug).plan, 'watch');
    assert.equal(t.ctx.billing.subscription(uid, slug).usd, 9);
    assert.equal(sub.metadata.plan, 'watch');
  } finally {
    await t.stop();
  }
});

test('switching between Watch and Pro changes the same subscription, and Stripe puts the difference on the next bill', async () => {
  const { t, me, stripe, slug, uid, app, log, startWatch } = await setup();
  try {
    const { sub } = await startWatch();
    const item = sub.items.data[0].id;

    assert.equal((await me.post(`/api/apps/${slug}/pro/switch`, { plan: 'gold' })).status, 400);
    assert.equal((await me.post(`/api/apps/${slug}/pro/switch`, { plan: 'watch' })).status, 409, 'already on it');

    let r = await me.post(`/api/apps/${slug}/pro/switch`, { plan: 'pro' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.cloud.watch.pro.level, 'pro');
    assert.equal(r.body.cloud.watch.watching, true);
    assert.equal(stripe.products.at(-1).name, 'Liftoff Pro', 'receipts and invoices say Pro from now on');
    const up = stripe.updates.at(-1).form;
    assert.equal(up['items[0][id]'], item, 'the same item, so no second subscription');
    assert.equal(up['items[0][price_data][product]'], stripe.products.at(-1).id);
    assert.equal(up['items[0][price_data][unit_amount]'], '2900');
    assert.equal(up['items[0][price_data][recurring][interval]'], 'month');
    assert.equal(up['metadata[plan]'], 'pro');
    assert.equal(up.proration_behavior, 'create_prorations');
    assert.equal(stripe.subs.size, 1);
    assert.equal(t.ctx.billing.subscription(uid, slug).plan, 'pro');
    assert.equal(t.ctx.billing.subscription(uid, slug).usd, 29, 'the price Stripe now charges');
    let a = await app();
    assert.ok(a.log.some((l) => l.msg === 'Switched to Pro'));
    assert.notEqual(a.cloud.checkups.why, 'watch-plan', 'the check-up comes with Pro');
    assert.ok(log().some((l) => l.event === 'pro-switch' && l.from === 'watch' && l.to === 'pro' && l.usd === 29));

    // And back to Watch.
    r = await me.post(`/api/apps/${slug}/pro/switch`, { plan: 'watch' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.cloud.watch.pro.level, 'watch');
    assert.equal(stripe.updates.at(-1).form['items[0][price_data][unit_amount]'], '900');
    assert.equal(stripe.products.at(-1).name, 'Liftoff Watch');
    a = await app();
    assert.ok(a.log.some((l) => l.msg === 'Switched to Watch'));
    const buys = (await me.get('/api/me/purchases')).body.items;
    assert.deepEqual(buys.map((x) => [x.plan, x.usd]), [['watch', 9]]);

    // Stripe down: nothing changes, and the person is told so.
    stripe.failSubUpdates = true;
    r = await me.post(`/api/apps/${slug}/pro/switch`, { plan: 'pro' });
    assert.equal(r.status, 502);
    assert.match(r.body.error, /stays on Watch/);
    assert.equal(t.ctx.billing.subscription(uid, slug).plan, 'watch');
  } finally {
    await t.stop();
  }
});

test('cancelling Watch keeps it Watch, and a plan set to end is kept before it can switch', async () => {
  const { t, me, stripe, slug, uid, app, startWatch } = await setup();
  try {
    const { sub } = await startWatch();
    let r = await me.post(`/api/apps/${slug}/pro/renew`, { renew: false });
    assert.equal(r.status, 200, r.text);
    assert.equal(stripe.subs.get(sub.id).cancel_at_period_end, true);
    assert.equal(r.body.cloud.watch.pro.level, 'watch', 'cancelling doesn’t turn it into Pro');
    assert.ok(r.body.cloud.watch.pro.plan.endsAt);
    assert.equal(t.ctx.billing.subscription(uid, slug).plan, 'watch');
    let a = await app();
    assert.ok(a.log.some((l) => /^Watch set to end on /.test(l.msg)));

    r = await me.post(`/api/apps/${slug}/pro/switch`, { plan: 'pro' });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /Watch is set to end\. Keep it first, then switch/);

    r = await me.post(`/api/apps/${slug}/pro/renew`, { renew: true });
    assert.equal(r.status, 200);
    a = await app();
    assert.ok(a.log.some((l) => l.msg === 'Watch set to renew again'));
    assert.equal((await me.post(`/api/apps/${slug}/pro/switch`, { plan: 'pro' })).status, 200);
  } finally {
    await t.stop();
  }
});

test("Stripe's webhook keeps the plan in step, and a plan from before Watch stays Pro", async () => {
  const { t, me, stripe, slug, uid, app, hook, startWatch } = await setup();
  try {
    const { sub } = await startWatch();
    // Changed in Stripe's Dashboard: the event's copy is ignored, Stripe's own word is kept.
    stripe.subs.get(sub.id).metadata.plan = 'pro';
    assert.equal((await hook({ id: 'evt_1', type: 'customer.subscription.updated', data: { object: { id: sub.id, metadata: { ...sub.metadata, plan: 'watch' } } } })).status, 200);
    assert.equal((await app()).cloud.watch.pro.level, 'pro');

    // A subscription with no plan in its metadata was bought as Pro.
    delete stripe.subs.get(sub.id).metadata.plan;
    await hook({ id: 'evt_2', type: 'customer.subscription.updated', data: { object: { id: sub.id, metadata: sub.metadata } } });
    assert.equal((await app()).cloud.watch.pro.level, 'pro');
    assert.equal(t.ctx.billing.subscription(uid, slug).plan, 'pro');

    // Watch ending says Watch ended.
    stripe.subs.get(sub.id).metadata.plan = 'watch';
    await hook({ id: 'evt_3', type: 'customer.subscription.updated', data: { object: { id: sub.id, metadata: sub.metadata } } });
    stripe.subs.get(sub.id).status = 'canceled';
    await hook({ id: 'evt_4', type: 'customer.subscription.deleted', data: { object: { id: sub.id, metadata: sub.metadata } } });
    const a = await app();
    assert.equal(a.cloud.watch.watching, false);
    assert.equal(a.cloud.watch.pro.level, null);
    assert.ok(a.log.some((l) => l.msg === 'Watch ended'));
    assert.equal((await me.post(`/api/apps/${slug}/pro/switch`, { plan: 'pro' })).status, 404, 'nothing to switch');
  } finally {
    await t.stop();
  }
});

test('Watch added during the Launch Pass days charges nothing until they end', async () => {
  const { t, me, stripe, slug, app, back } = await setup();
  try {
    await me.post(`/api/apps/${slug}/pass`);
    const passSession = stripe.last().id;
    stripe.pay(passSession);
    await back(passSession);
    let a = await app();
    assert.equal(a.cloud.watch.pro.via, 'pass');
    assert.equal(a.cloud.watch.pro.level, 'watch', 'the pass’s days are watching, without the check-up');
    const until = a.cloud.watch.pro.until;
    assert.equal((await me.post(`/api/apps/${slug}/pro`, { plan: 'watch' })).status, 200);
    assert.equal(stripe.created.at(-1)['subscription_data[trial_end]'], String(Math.floor(Date.parse(until) / 1000)));
    const id = stripe.last().id;
    stripe.subscribe(id);
    await back(id);
    a = await app();
    assert.equal(a.cloud.watch.pro.plan.status, 'trialing');
    assert.equal(a.cloud.watch.pro.level, 'watch');
  } finally {
    await t.stop();
  }
});

test('a server can stop offering Watch, and the pages say what each plan costs', async () => {
  let { t, me, slug } = await setup({ env: { ...PAID, LIFTOFF_WATCH_USD: '0' } });
  try {
    const a = (await me.get(`/api/apps/${slug}`)).body;
    assert.equal(a.cloud.pass.watch, null);
    const r = await me.post(`/api/apps/${slug}/pro`, { plan: 'watch' });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /Watch isn’t offered on this server/);
    assert.equal((await me.post(`/api/apps/${slug}/pro`)).status, 200, 'Pro still is');
    const terms = await (await fetch(`${t.base}/terms`)).text();
    assert.match(terms, /7\. Pro</);
    assert.doesNotMatch(terms, /Watch is/);
  } finally {
    await t.stop();
  }
  ({ t, me, slug } = await setup({ env: { ...PAID, LIFTOFF_WATCH_USD: '12' } }));
  try {
    assert.deepEqual((await me.get(`/api/apps/${slug}`)).body.cloud.pass.watch, { usd: 12 });
    const terms = await (await fetch(`${t.base}/terms`)).text();
    assert.match(terms, /7\. Watch and Pro/);
    assert.match(terms, /Watch is \$12 a month per app/);
    assert.match(terms, /Pro is \$29 a month per app: everything in Watch/);
    assert.match(terms, /switch an app between Watch and Pro/);
    const refunds = await (await fetch(`${t.base}/refunds`)).text();
    assert.match(refunds, /Watch and Pro/);
  } finally {
    await t.stop();
  }
  // Payments off: the Plan tab still lists Watch at its price.
  ({ t, me, slug } = await setup({ env: {} }));
  try {
    assert.equal((await me.get(`/api/apps/${slug}`)).body.cloud.pass.off.watchUsd, 9);
  } finally {
    await t.stop();
  }
});
