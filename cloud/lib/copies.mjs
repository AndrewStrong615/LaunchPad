// Event copies, for apps that sell through Lemon Squeezy or PayPal. Neither
// shares how its webhook deliveries went, so Liftoff adds a webhook of its
// own next to the app's, with the same events, and gets a copy of each one.
// The app's webhook tells Liftoff each event it handled: one line that posts
// the event to LIFTOFF_CHECKIN_URL. An event Liftoff got a copy of that the
// app never checked in for didn't reach it (lib/verify.mjs copyDelivery),
// and the hourly watch alerts about it like Stripe's (lib/watch.mjs).
//
// Liftoff is never between the payment service and the app: its webhook is
// a second one, so payments keep reaching the app when Liftoff is down.
// Only each event's key, type and time are kept, never the event itself.
//
// The record is <appDir>/copies.json: { provider, id, webhookId, mode,
// events, secret (encrypted, Lemon Squeezy), at, copies: [{ key, type, at,
// test }], handled: [{ key, at }] }. state.deliveryCopy = { provider, at }
// says it's on (lib/verify.mjs canProve reads it). Both addresses carry the
// same unguessable id: /hooks/copy/<id> and /hooks/handled/<id>.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { COPY_SELLERS, sameApp } from '../../lib/verify.mjs';
import { PAY_NAME } from '../../lib/money.mjs';
import { hostOf } from '../../lib/check-kit.mjs';
import { accountModes, listUserAccounts, userEnv, usesFor } from './accounts.mjs';
import { readJson, writeJson } from './store.mjs';
import { HttpError } from './http.mjs';

const DAY = 86_400_000;
const KEEP_MS = 31 * DAY; // the purchase test looks 30 days back
const MAX = 3000;
const TIMEOUT = 10_000;
const LEMON = 'https://api.lemonsqueezy.com/v1';
const PAYPAL = { live: 'https://api-m.paypal.com', sandbox: 'https://api-m.sandbox.paypal.com' };

// The same event, whether it came as Liftoff's copy or the app's check-in.
// PayPal events carry an id. Lemon Squeezy's don't, so the event name and
// the object's id and update time stand in for one.
export function eventKey(provider, ev) {
  if (!ev || typeof ev !== 'object') return null;
  if (provider === 'paypal') return typeof ev.id === 'string' && ev.id && ev.id.length <= 100 ? ev.id : null;
  const name = ev.meta?.event_name;
  const id = ev.data?.id;
  if (typeof name !== 'string' || !name || (typeof id !== 'string' && typeof id !== 'number')) return null;
  return `${name}:${ev.data.type || ''}:${id}:${ev.data.attributes?.updated_at || ''}`.slice(0, 200);
}
const typeOf = (p, ev) => String((p === 'paypal' ? ev.event_type : ev.meta?.event_name) || 'event').slice(0, 80);

export class Copies {
  constructor(ctx, { now = Date.now } = {}) {
    this.ctx = ctx;
    this.now = now;
  }

  file(uid, slug) {
    return path.join(this.ctx.store.appDir(uid, slug), 'copies.json');
  }

  load(uid, slug) {
    return readJson(this.file(uid, slug), null);
  }

  // The service the app sells through, when it's one whose events Liftoff copies.
  sellerOf(uid, state) {
    const p = usesFor(this.ctx.store, uid, state).payments;
    return COPY_SELLERS.includes(p) ? p : null;
  }

  connected(uid, p) {
    return listUserAccounts(this.ctx.store, uid).some((a) => a.id === p && a.connected);
  }

  // For verify: { [provider]: record } while copies are on, else {} (which
  // still tells verify that Liftoff Cloud can turn them on).
  logFor(uid, state) {
    const rec = state?.deliveryCopy ? this.load(uid, state.slug) : null;
    if (!rec || rec.provider !== state.deliveryCopy.provider) return {};
    return { [rec.provider]: { at: rec.at, mode: rec.mode, copies: rec.copies, handled: rec.handled } };
  }

  // What the Live tab shows. null for apps that don't sell through either.
  view(uid, state) {
    const rec = state.deliveryCopy ? this.load(uid, state.slug) : null;
    const provider = rec?.provider || this.sellerOf(uid, state);
    if (!provider) return null;
    const settled = this.now() - 15 * 60_000;
    const handled = new Set((rec?.handled || []).map((h) => h.key));
    return {
      provider,
      name: PAY_NAME[provider],
      connected: this.connected(uid, provider),
      hasLive: !!state.liveUrl,
      on: !!rec,
      at: rec?.at || null,
      mode: rec?.mode || null,
      checkinUrl: rec ? `${this.ctx.config.publicUrl}/hooks/handled/${rec.id}` : null,
      copies: rec ? rec.copies.length : 0,
      checkedIn: rec ? rec.copies.filter((c) => handled.has(c.key)).length : 0,
      missed: rec ? rec.copies.filter((c) => Date.parse(c.at) <= settled && !handled.has(c.key)).length : 0,
      lastCopyAt: rec?.copies.at(-1)?.at || null,
      lastCheckInAt: rec?.handled.at(-1)?.at || null,
    };
  }

  // On: find the app's own webhook (the one at its live address), add
  // Liftoff's next to it with the same events. Off: remove Liftoff's.
  async setOn(uid, slug, on) {
    const state = this.ctx.store.loadApp(uid, slug);
    if (!state) throw new HttpError(404, 'No such app');
    if (!on) return this.turnOff(uid, slug);
    if (state.deliveryCopy && this.load(uid, slug)) return state;
    const p = this.sellerOf(uid, state);
    if (!p) throw new HttpError(400, 'Event copies are for apps that sell through Lemon Squeezy or PayPal.');
    if (!this.connected(uid, p)) throw new HttpError(400, `Connect ${PAY_NAME[p]} on the Accounts page first.`);
    const live = state.liveUrl ? hostOf(state.liveUrl) : null;
    if (!live) throw new HttpError(400, 'Add the live address first, so Liftoff can find the app’s webhook.');
    const id = this.ctx.store.newPublicId('dw');
    const url = `${this.ctx.config.publicUrl}/hooks/copy/${id}`;
    const keys = this.ctx.keylog?.track(uid);
    const fetch = keys?.fetch || this.ctx.safeFetch;
    let made;
    try {
      made = p === 'lemonsqueezy'
        ? await this.lemonCreate(fetch, userEnv(this.ctx.store, uid), live, url)
        : await this.paypalCreate(fetch, userEnv(this.ctx.store, uid), accountModes(this.ctx.store, uid).paypal, live, url);
    } finally {
      keys?.done({ use: 'event copies', app: slug, by: 'you' });
    }
    const at = new Date(this.now()).toISOString();
    this.ctx.store.publish(id, { uid, slug });
    writeJson(this.file(uid, slug), { provider: p, id, webhookId: made.webhookId, mode: made.mode, events: made.events, secret: made.secret ? this.ctx.store.encrypt(made.secret) : null, at, copies: [], handled: [] });
    return this.ctx.store.updateApp(uid, slug, (s) => {
      s.deliveryCopy = { provider: p, at };
    });
  }

  async turnOff(uid, slug) {
    const rec = this.load(uid, slug);
    if (rec) {
      const keys = this.ctx.keylog?.track(uid);
      // Best effort: left behind, Liftoff's webhook only reaches an address that's gone.
      await this.removeWebhook(keys?.fetch || this.ctx.safeFetch, uid, rec).catch(() => {});
      keys?.done({ use: 'event copies', app: slug, by: 'you' });
      this.ctx.store.unpublish(rec.id);
      fs.rmSync(this.file(uid, slug), { force: true });
    }
    return this.ctx.store.updateApp(uid, slug, (s) => {
      delete s.deliveryCopy;
      // What the copies proved doesn't stand without them.
      for (const id of ['pay-delivery', 'pay-e2e']) {
        const c = s.checklist?.[id];
        if (c?.by === 'verified') Object.assign(c, { done: false, by: null, at: null });
      }
    });
  }

  // ---------- what comes in ----------

  // A copy from the payment service, signed: Lemon Squeezy with the secret
  // Liftoff gave its webhook, PayPal checked by PayPal itself.
  async receiveCopy(id, headers, raw) {
    const { ref, rec } = this.recordFor(id);
    const ev = parse(raw);
    if (rec.provider === 'lemonsqueezy') {
      const want = crypto.createHmac('sha256', this.ctx.store.decrypt(rec.secret)).update(raw).digest();
      const got = Buffer.from(String(headers['x-signature'] || ''), 'hex');
      if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new HttpError(401, 'Bad signature');
    } else if (!(await this.paypalVerified(ref.uid, rec, headers, ev))) {
      throw new HttpError(401, 'Bad signature');
    }
    const key = eventKey(rec.provider, ev);
    if (!key) return { ok: true };
    const test = rec.provider === 'lemonsqueezy' ? ev.meta?.test_mode === true : rec.mode === 'sandbox';
    this.note(ref, (r) => {
      if (!r.copies.some((c) => c.key === key)) r.copies.push({ key, type: typeOf(rec.provider, ev), at: new Date(this.now()).toISOString(), test });
    });
    return { ok: true };
  }

  // The app's webhook handled an event: it posts the event as it came in.
  checkIn(id, raw) {
    const { ref, rec } = this.recordFor(id);
    const key = eventKey(rec.provider, parse(raw));
    if (!key) throw new HttpError(400, `Send the ${PAY_NAME[rec.provider]} event as it came in.`);
    this.note(ref, (r) => {
      if (!r.handled.some((h) => h.key === key)) r.handled.push({ key, at: new Date(this.now()).toISOString() });
    });
    return { ok: true };
  }

  recordFor(id) {
    const ref = this.ctx.store.published(id);
    const rec = ref && id.startsWith('dw_') ? this.load(ref.uid, ref.slug) : null;
    if (!rec || rec.id !== id) throw new HttpError(404, 'Not found');
    return { ref, rec };
  }

  // Load, change, keep a month, save: synchronous, so two at once can't clash.
  note(ref, fn) {
    const r = this.load(ref.uid, ref.slug);
    if (!r) return;
    fn(r);
    const since = this.now() - KEEP_MS;
    r.copies = r.copies.filter((c) => Date.parse(c.at) >= since).slice(-MAX);
    r.handled = r.handled.filter((h) => Date.parse(h.at) >= since).slice(-MAX);
    writeJson(this.file(ref.uid, ref.slug), r);
  }

  // ---------- the payment services ----------

  async call(fetch, url, opts, name) {
    let res;
    try {
      res = await fetch(url, { ...opts, signal: AbortSignal.timeout(TIMEOUT) });
    } catch {
      throw new HttpError(502, `Couldn’t reach ${name}. Try again in a minute.`);
    }
    let body = null;
    try {
      body = await res.json();
    } catch {}
    if (res.status === 401 || res.status === 403) throw new HttpError(400, `${name} turned the key down. Connect ${name} again on the Accounts page.`);
    if (!res.ok) {
      const why = body?.name || body?.errors?.[0]?.detail || body?.message || `it answered ${res.status}`;
      throw new HttpError(res.status >= 500 ? 502 : 400, `${name} didn’t add Liftoff’s webhook (${String(why).slice(0, 120)}).`);
    }
    return body || {};
  }

  async lemonCreate(fetch, env, live, url) {
    const headers = { authorization: `Bearer ${env.LEMONSQUEEZY_API_KEY}`, accept: 'application/vnd.api+json', 'content-type': 'application/vnd.api+json' };
    const list = await this.call(fetch, `${LEMON}/webhooks?page[size]=50`, { headers }, 'Lemon Squeezy');
    const app = (Array.isArray(list.data) ? list.data : []).map((w) => ({ id: w.id, ...w.attributes })).find((w) => w.url && !w.url.includes('/hooks/copy/') && sameApp(hostOf(w.url), live));
    if (!app) throw new HttpError(400, `No Lemon Squeezy webhook points at ${live} yet. Add the app’s webhook in Lemon Squeezy first.`);
    const secret = crypto.randomBytes(24).toString('base64url');
    const body = {
      data: {
        type: 'webhooks',
        attributes: { url, events: app.events || [], secret, test_mode: !!app.test_mode },
        relationships: { store: { data: { type: 'stores', id: String(app.store_id) } } },
      },
    };
    const made = await this.call(fetch, `${LEMON}/webhooks`, { method: 'POST', headers, body: JSON.stringify(body) }, 'Lemon Squeezy');
    return { webhookId: String(made.data?.id || ''), mode: app.test_mode ? 'test' : 'live', events: app.events || [], secret };
  }

  // PayPal's client id and secret, traded for a token on the host that takes them.
  async paypalToken(fetch, env, mode) {
    const basic = `Basic ${Buffer.from(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`).toString('base64')}`;
    for (const m of mode === 'sandbox' ? ['sandbox', 'live'] : ['live', 'sandbox']) {
      let res;
      try {
        res = await fetch(`${PAYPAL[m]}/v1/oauth2/token`, { method: 'POST', headers: { authorization: basic, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: 'grant_type=client_credentials', signal: AbortSignal.timeout(TIMEOUT) });
      } catch {
        throw new HttpError(502, 'Couldn’t reach PayPal. Try again in a minute.');
      }
      if (res.ok) return { base: PAYPAL[m], mode: m, headers: { authorization: `Bearer ${(await res.json()).access_token}`, 'content-type': 'application/json', accept: 'application/json' } };
      if (res.status !== 401) throw new HttpError(502, `PayPal answered ${res.status}. Try again in a minute.`);
    }
    throw new HttpError(400, 'PayPal turned the client id and secret down. Connect PayPal again on the Accounts page.');
  }

  async paypalCreate(fetch, env, mode, live, url) {
    const t = await this.paypalToken(fetch, env, mode);
    const list = await this.call(fetch, `${t.base}/v1/notifications/webhooks`, { headers: t.headers }, 'PayPal');
    const app = (list.webhooks || []).find((w) => w.url && !w.url.includes('/hooks/copy/') && sameApp(hostOf(w.url), live));
    if (!app) throw new HttpError(400, `No PayPal webhook points at ${live} yet. Add the app’s webhook in PayPal first.`);
    const events = (app.event_types || []).map((e) => ({ name: e?.name || e })).filter((e) => typeof e.name === 'string');
    const made = await this.call(fetch, `${t.base}/v1/notifications/webhooks`, { method: 'POST', headers: t.headers, body: JSON.stringify({ url, event_types: events }) }, 'PayPal');
    return { webhookId: made.id, mode: t.mode, events: events.map((e) => e.name) };
  }

  async removeWebhook(fetch, uid, rec) {
    const env = userEnv(this.ctx.store, uid);
    if (rec.provider === 'lemonsqueezy') {
      await fetch(`${LEMON}/webhooks/${encodeURIComponent(rec.webhookId)}`, { method: 'DELETE', headers: { authorization: `Bearer ${env.LEMONSQUEEZY_API_KEY}`, accept: 'application/vnd.api+json' }, signal: AbortSignal.timeout(TIMEOUT) });
      return;
    }
    const t = await this.paypalToken(fetch, env, rec.mode);
    await fetch(`${t.base}/v1/notifications/webhooks/${encodeURIComponent(rec.webhookId)}`, { method: 'DELETE', headers: t.headers, signal: AbortSignal.timeout(TIMEOUT) });
  }

  // PayPal checks its own signature: the transmission headers and the webhook
  // the copy was sent to.
  async paypalVerified(uid, rec, headers, ev) {
    const fetch = this.ctx.safeFetch;
    const t = await this.paypalToken(fetch, userEnv(this.ctx.store, uid, ['paypal'], { strict: true }), rec.mode);
    const body = {
      auth_algo: headers['paypal-auth-algo'],
      cert_url: headers['paypal-cert-url'],
      transmission_id: headers['paypal-transmission-id'],
      transmission_sig: headers['paypal-transmission-sig'],
      transmission_time: headers['paypal-transmission-time'],
      webhook_id: rec.webhookId,
      webhook_event: ev,
    };
    if (!body.transmission_id || !body.transmission_sig) return false;
    const res = await fetch(`${t.base}/v1/notifications/verify-webhook-signature`, { method: 'POST', headers: t.headers, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT) });
    if (!res.ok) throw new HttpError(502, 'PayPal couldn’t check the signature');
    return (await res.json())?.verification_status === 'SUCCESS';
  }
}

function parse(raw) {
  try {
    return JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw));
  } catch {
    throw new HttpError(400, 'Send the event as JSON.');
  }
}
