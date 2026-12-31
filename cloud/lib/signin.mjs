// Signing in without GitHub: Google, Apple, or a code sent by email.
//
// GitHub stays the recommended way in, because Liftoff reads repositories and
// opens pull requests through it. People who come in another way upload a
// zip, and can connect GitHub to their account later (the GitHub callback in
// lib/app.mjs adds it to the account that's signed in).
//
// Each way is off until its settings are set, like one-click connect:
//   Google  LIFTOFF_SIGNIN_GOOGLE_ID + LIFTOFF_SIGNIN_GOOGLE_SECRET (an OAuth client, free)
//   Apple   LIFTOFF_SIGNIN_APPLE_ID (a Services ID; needs the paid Apple Developer Program)
//   Email   LIFTOFF_SIGNIN_EMAIL_KEY (a Resend API key) + LIFTOFF_SIGNIN_EMAIL_FROM
//
// Google and Apple use OpenID Connect. Google's ID token comes straight from
// its token endpoint over HTTPS, so it's trusted without checking its
// signature (OpenID Connect Core 3.1.3.7). Apple posts its ID token through
// the browser, so its signature is checked against Apple's published keys.
// Neither needs a private key on this server.
import crypto from 'node:crypto';
import { HttpError } from './http.mjs';
import { signInEmail } from './signin-email.mjs';

const whole = (v, fallback) => (v !== undefined && v !== '' && Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : fallback);
const clip = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');
const b64 = (n = 24) => crypto.randomBytes(n).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// An address that looks like one: something@domain.tld, nothing odd.
const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export const cleanEmail = (v) => {
  const s = String(v ?? '').trim().toLowerCase();
  return s.length <= 254 && EMAIL.test(s) ? s : null;
};
// a••••@example.com, for saying where a code went.
export const maskEmail = (email) => {
  const [name, domain] = String(email).split('@');
  return `${name.slice(0, 1)}${'•'.repeat(Math.min(4, Math.max(1, name.length - 1)))}@${domain}`;
};

const CODE_MINUTES = 15;
const CODE_TRIES = 5;
// Per address: a few codes each quarter hour, and a day's worth.
// Per address: 3 codes in 15 minutes and 10 a day, with a wait between them
// that grows (30 seconds after the first code, a minute after the second).
const PER_ADDRESS = { window: 15 * 60_000, max: 3, day: 10, gap: 30_000 };
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function signinConfig(env = {}, production = env.NODE_ENV === 'production') {
  // Tests and the free test kit point these at stand-ins. Production never does.
  const at = (name, fallback) => (!production && env[name] ? String(env[name]).replace(/\/+$/, '') : fallback);
  const appleWeb = at('LIFTOFF_SIGNIN_APPLE_URL', 'https://appleid.apple.com');
  return {
    google: {
      clientId: env.LIFTOFF_SIGNIN_GOOGLE_ID || null,
      clientSecret: env.LIFTOFF_SIGNIN_GOOGLE_SECRET || null,
      auth: at('LIFTOFF_SIGNIN_GOOGLE_AUTH_URL', 'https://accounts.google.com/o/oauth2/v2/auth'),
      token: at('LIFTOFF_SIGNIN_GOOGLE_TOKEN_URL', 'https://oauth2.googleapis.com/token'),
      issuers: ['https://accounts.google.com', 'accounts.google.com', ...(production || !env.LIFTOFF_SIGNIN_GOOGLE_ISSUER ? [] : [env.LIFTOFF_SIGNIN_GOOGLE_ISSUER])],
    },
    apple: {
      clientId: env.LIFTOFF_SIGNIN_APPLE_ID || null,
      web: appleWeb,
      issuer: appleWeb,
    },
    email: {
      key: env.LIFTOFF_SIGNIN_EMAIL_KEY || null,
      from: env.LIFTOFF_SIGNIN_EMAIL_FROM || null,
      api: at('LIFTOFF_SIGNIN_EMAIL_API', 'https://api.resend.com'),
      // Resend's free plan sends 100 emails a day, so that's the default.
      daily: whole(env.LIFTOFF_SIGNIN_EMAIL_DAILY, 100),
      // Off production, LIFTOFF_SIGNIN_EMAIL_KEY=log prints the email instead of sending it.
      log: !production && env.LIFTOFF_SIGNIN_EMAIL_KEY === 'log',
    },
  };
}

// What a JWT says, without checking anything.
function claimsOf(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    return { header: JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')), claims: JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')), parts };
  } catch {
    return null;
  }
}

export class SignIn {
  constructor(ctx, fetchImpl = globalThis.fetch, { now = () => Date.now() } = {}) {
    this.ctx = ctx;
    this.cfg = ctx.config.signin;
    this.fetch = fetchImpl;
    this.now = now;
    // Email codes waiting to be used, in memory: a restart only means asking again.
    this.codes = new Map();
    this.byLink = new Map();
    this.asked = new Map();
    this.sent = { day: null, n: 0 };
    // Apple's answers between its form post and the browser coming back (see appleHandoff).
    this.handoffs = new Map();
    this.appleKeys = null;
  }

  get google() {
    return !!(this.cfg.google.clientId && this.cfg.google.clientSecret);
  }
  get apple() {
    return !!this.cfg.apple.clientId;
  }
  get email() {
    return !!(this.cfg.email.key && this.cfg.email.from);
  }
  on(id) {
    return ['google', 'apple', 'email'].includes(id) && this[id];
  }
  options() {
    return { google: this.google, apple: this.apple, email: this.email };
  }

  callbackUrl(id) {
    return `${this.ctx.config.publicUrl}/auth/${id}/callback`;
  }

  // For admins: which ways in are on, and for the rest, what to register.
  setup() {
    const url = new URL(this.ctx.config.publicUrl);
    return [
      { id: 'google', label: 'Google', on: this.google, register: 'https://console.cloud.google.com/auth/clients', kind: 'an OAuth client (Web application)', callback: this.callbackUrl('google'), origin: url.origin, env: ['LIFTOFF_SIGNIN_GOOGLE_ID', 'LIFTOFF_SIGNIN_GOOGLE_SECRET'], cost: 'Free.' },
      { id: 'apple', label: 'Apple', on: this.apple, register: 'https://developer.apple.com/account/resources/identifiers/list/serviceId', kind: 'a Services ID with Sign in with Apple', callback: this.callbackUrl('apple'), domain: url.hostname, env: ['LIFTOFF_SIGNIN_APPLE_ID'], cost: 'Needs the Apple Developer Program: 99 USD a year.' },
      { id: 'email', label: 'Email', on: this.email, register: 'https://resend.com/domains', kind: 'a Resend account, with your domain added', callback: null, env: ['LIFTOFF_SIGNIN_EMAIL_KEY', 'LIFTOFF_SIGNIN_EMAIL_FROM'], cost: `Resend’s free plan: 100 emails a day. Liftoff stops at ${this.cfg.email.daily} a day.`, today: this.sentToday() },
    ];
  }

  // ---------- Google and Apple ----------

  // Off to the provider. What comes back must match the state, nonce and
  // PKCE verifier kept in the browser's cookie (lib/app.mjs).
  start(id) {
    const state = b64(16);
    const nonce = b64(16);
    if (id === 'google') {
      const verifier = b64(32);
      const q = new URLSearchParams({
        client_id: this.cfg.google.clientId,
        redirect_uri: this.callbackUrl('google'),
        response_type: 'code',
        scope: 'openid email profile',
        state,
        nonce,
        code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        prompt: 'select_account',
      });
      return { location: `${this.cfg.google.auth}?${q}`, state, nonce, verifier };
    }
    if (id === 'apple') {
      // Asking for the name and email means Apple posts its answer as a form.
      const q = new URLSearchParams({
        client_id: this.cfg.apple.clientId,
        redirect_uri: this.callbackUrl('apple'),
        response_type: 'code id_token',
        response_mode: 'form_post',
        scope: 'name email',
        state,
        nonce,
      });
      return { location: `${this.cfg.apple.web}/auth/authorize?${q}`, state, nonce };
    }
    throw new HttpError(404, 'Not found');
  }

  // Google: the code for an ID token, then who it says the person is.
  async googleProfile(code, verifier, nonce) {
    const g = this.cfg.google;
    const res = await this.fetch(g.token, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: g.clientId, client_secret: g.clientSecret, redirect_uri: this.callbackUrl('google'), grant_type: 'authorization_code', code_verifier: verifier }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.id_token) throw new Error(`Google answered ${res.status}${body.error ? ` (${body.error})` : ''}`);
    const jwt = claimsOf(body.id_token);
    if (!jwt) throw new Error('Google sent an ID token that could not be read');
    const c = jwt.claims;
    this.checkClaims(c, { issuers: g.issuers, aud: g.clientId, nonce });
    return {
      sub: String(c.sub),
      email: cleanEmail(c.email),
      emailVerified: c.email_verified === true || c.email_verified === 'true',
      name: clip(c.name, 100) || null,
      avatar: /^https:\/\/[a-z0-9-]+\.googleusercontent\.com\//.test(String(c.picture || '')) ? String(c.picture).slice(0, 500) : null,
    };
  }

  // Apple's published keys, kept for an hour (and fetched again for a key
  // id it doesn't have yet, when Apple rotates them).
  async appleKey(kid) {
    const fresh = this.appleKeys && this.now() - this.appleKeys.at < 3_600_000;
    let key = fresh ? this.appleKeys.keys.find((k) => k.kid === kid) : null;
    if (key) return key;
    const res = await this.fetch(`${this.cfg.apple.web}/auth/keys`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(body.keys)) throw new Error(`Apple's keys answered ${res.status}`);
    this.appleKeys = { at: this.now(), keys: body.keys };
    key = body.keys.find((k) => k.kid === kid);
    if (!key) throw new Error('Apple signed the ID token with a key it does not publish');
    return key;
  }

  // Apple: the ID token from its form post, checked against Apple's keys.
  // `user` (its name) comes only the first time someone signs in.
  async appleProfile(idToken, nonce, user) {
    const jwt = claimsOf(idToken);
    if (!jwt || jwt.header.alg !== 'RS256') throw new Error('Apple sent an ID token that could not be read');
    const jwk = await this.appleKey(jwt.header.kid);
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const [h, p, s] = jwt.parts;
    if (!crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) throw new Error('The ID token is not signed by Apple');
    const c = jwt.claims;
    this.checkClaims(c, { issuers: [this.cfg.apple.issuer], aud: this.cfg.apple.clientId, nonce });
    let name = null;
    try {
      const u = typeof user === 'string' && user ? JSON.parse(user.slice(0, 2000)) : null;
      name = clip([u?.name?.firstName, u?.name?.lastName].filter((x) => typeof x === 'string').join(' '), 100) || null;
    } catch {}
    return {
      sub: String(c.sub),
      email: cleanEmail(c.email),
      // Apple only gives addresses it has checked, its private relay ones too.
      emailVerified: c.email_verified === true || c.email_verified === 'true',
      name,
      avatar: null,
    };
  }

  checkClaims(c, { issuers, aud, nonce }) {
    const now = this.now() / 1000;
    const auds = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!issuers.includes(c.iss)) throw new Error(`ID token from ${c.iss}`);
    if (!auds.includes(aud)) throw new Error('ID token is for another app');
    if (!(Number(c.exp) > now - 60)) throw new Error('ID token expired');
    if (!same(String(c.nonce || ''), nonce)) throw new Error('ID token nonce does not match');
    if (!c.sub || String(c.sub).length > 255) throw new Error('ID token without a subject');
  }

  // Apple posts its answer from appleid.apple.com, and browsers don't send
  // this site's sign-in cookie with another site's form post. So the answer
  // waits here, under a one-time key, while the browser comes back with a
  // normal visit that does carry the cookie (/auth/apple/finish).
  appleHandoff(form) {
    const now = this.now();
    for (const [k, v] of this.handoffs) if (now - v.at > 5 * 60_000) this.handoffs.delete(k);
    if (this.handoffs.size > 2000) throw new HttpError(429, 'Too many sign-ins at once. Try again in a minute.');
    const key = b64(24);
    this.handoffs.set(key, { at: now, state: clip(form.get('state'), 200), idToken: String(form.get('id_token') || '').slice(0, 8000), user: String(form.get('user') || '').slice(0, 2000), error: clip(form.get('error'), 100) });
    return key;
  }
  takeHandoff(key) {
    const v = typeof key === 'string' ? this.handoffs.get(key) : null;
    if (!v) return null;
    this.handoffs.delete(key);
    return this.now() - v.at > 5 * 60_000 ? null : v;
  }

  // ---------- email codes ----------

  sentToday() {
    return this.sent.day === new Date(this.now()).toISOString().slice(0, 10) ? this.sent.n : 0;
  }

  // When this address can get its next code, and what it's waiting for.
  nextSend(email, now = this.now()) {
    const times = (this.asked.get(email) || []).filter((t) => now - t < 86_400_000);
    const recent = times.filter((t) => now - t < PER_ADDRESS.window);
    if (times.length >= PER_ADDRESS.day) return { at: times[times.length - PER_ADDRESS.day] + 86_400_000, why: 'day' };
    if (recent.length >= PER_ADDRESS.max) return { at: recent[recent.length - PER_ADDRESS.max] + PER_ADDRESS.window, why: 'window' };
    if (recent.length) return { at: recent.at(-1) + PER_ADDRESS.gap * recent.length, why: 'gap' };
    return { at: now, why: null };
  }

  // Seconds until this address can get another code (0 means now).
  againIn(email, now = this.now()) {
    return Math.max(0, Math.ceil((this.nextSend(email, now).at - now) / 1000));
  }

  // A code and a link for this address. Says nothing about whether an
  // account has it. Returns the code's id, kept in the browser's cookie so
  // the code only works where it was asked for (the link works anywhere),
  // and how many seconds until it can ask again.
  async sendCode(email) {
    const now = this.now();
    const day = new Date(now).toISOString().slice(0, 10);
    if (this.sent.day !== day) this.sent = { day, n: 0 };
    if (this.sent.n >= this.cfg.email.daily) throw new HttpError(503, 'Email sign-in is busy today. Use another way in, or try again tomorrow.');
    const wait = this.nextSend(email, now);
    if (wait.at > now) {
      const secs = Math.ceil((wait.at - now) / 1000);
      if (wait.why === 'day') throw new HttpError(429, 'That’s 10 codes for this address today. Use another way in, or try again tomorrow.');
      if (wait.why === 'window') throw new HttpError(429, `Three codes went to this address just now. Check your inbox and spam, or ask again in ${plural(Math.ceil(secs / 60), 'minute')}.`);
      throw new HttpError(429, `Wait ${plural(secs, 'second')}, then ask for a new code.`);
    }
    const times = (this.asked.get(email) || []).filter((t) => now - t < 86_400_000);
    const id = b64(18);
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const link = b64(32);
    const entry = { id, email, code: sha(code), link: sha(link), exp: now + CODE_MINUTES * 60_000, tries: 0 };
    await this.mail(email, code, `${this.ctx.config.publicUrl}/login?signin=${link}`);
    // Older codes for this address stop working: only the newest one counts.
    for (const [old, c] of this.codes) if (c.email === email || now > c.exp) this.drop(old);
    times.push(now);
    this.asked.set(email, times);
    if (this.asked.size > 20000) for (const [k, v] of this.asked) if (!v.some((t) => now - t < 86_400_000)) this.asked.delete(k);
    this.codes.set(id, entry);
    this.byLink.set(entry.link, id);
    return { id, again: this.againIn(email, now) };
  }

  drop(id) {
    const c = this.codes.get(id);
    if (!c) return;
    this.byLink.delete(c.link);
    this.codes.delete(id);
  }

  // The 6 digits typed on the sign-in page. Five tries, then a new code.
  useCode(id, typed) {
    const c = typeof id === 'string' ? this.codes.get(id) : null;
    if (!c || this.now() > c.exp) {
      if (c) this.drop(id);
      throw new HttpError(400, 'That code expired. Send a new code.');
    }
    if (c.tries >= CODE_TRIES) throw new HttpError(429, 'Too many tries. Send a new code.');
    c.tries++;
    const digits = String(typed ?? '').replace(/\D/g, '');
    if (!same(sha(digits), c.code)) throw new HttpError(400, c.tries >= CODE_TRIES ? 'Too many tries. Send a new code.' : 'That code isn’t right. Check the email and try again.');
    this.drop(id);
    return c.email;
  }

  // The link in the email, on any device.
  useLink(token) {
    const id = typeof token === 'string' && /^[A-Za-z0-9_-]{40,50}$/.test(token) ? this.byLink.get(sha(token)) : null;
    const c = id && this.codes.get(id);
    if (!c || this.now() > c.exp) {
      if (c) this.drop(id);
      throw new HttpError(400, 'That sign-in link expired or was already used. Ask for a new code.');
    }
    this.drop(id);
    return c.email;
  }

  // One email through Resend. Everything sent counts toward the day's total,
  // since the free plan's 100 a day covers feedback emails (lib/feedback.mjs) too.
  async deliver({ to, subject, text, html, replyTo }) {
    const e = this.cfg.email;
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (this.sent.day !== day) this.sent = { day, n: 0 };
    if (e.log) {
      this.sent.n++;
      console.log(`[liftoff-cloud] email to ${to}: ${subject}\n${text}`);
      return;
    }
    const res = await this.fetch(`${e.api}/emails`, {
      method: 'POST',
      headers: { authorization: `Bearer ${e.key}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ from: e.from, to: [to], subject, text, ...(html ? { html } : {}), ...(replyTo ? { reply_to: replyTo } : {}) }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(`Resend answered ${res.status}: ${clip(body.message || body.name, 300)}`);
    }
    this.sent.n++;
  }

  async mail(to, code, link) {
    const { subject, text, html } = signInEmail({ code, link, minutes: CODE_MINUTES, publicUrl: this.ctx.config.publicUrl });
    try {
      await this.deliver({ to, subject, text, html });
    } catch (err) {
      console.error('[liftoff-cloud] sign-in email:', err?.message || err);
      throw new HttpError(502, 'Couldn’t send the email just now. Try again in a minute.');
    }
  }
}
