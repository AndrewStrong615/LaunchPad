// Signing in with Google, Apple or an emailed code (lib/signin.mjs), and
// connecting GitHub to such an account later.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startTest } from './helpers.mjs';
import { cleanEmail, maskEmail } from '../lib/signin.mjs';

const PUBLIC = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'public');
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ALL = {
  LIFTOFF_SIGNIN_GOOGLE_ID: 'gid.apps.googleusercontent.com',
  LIFTOFF_SIGNIN_GOOGLE_SECRET: 'gsecret',
  LIFTOFF_SIGNIN_APPLE_ID: 'app.liftoff.signin',
  LIFTOFF_SIGNIN_EMAIL_KEY: 're_test',
  LIFTOFF_SIGNIN_EMAIL_FROM: 'Liftoff <signin@liftoff.test>',
  GITHUB_CLIENT_ID: 'cid',
  GITHUB_CLIENT_SECRET: 'csecret',
};

// Google, Apple, Resend and GitHub behind the fetch the server uses.
function fakes() {
  const apple = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const f = {
    google: null, // the next person Google signs in: { sub, email, email_verified, name, picture, nonce, aud, iss }
    googleCalls: [],
    mail: [],
    mailStatus: 200,
    gh: { id: 42, login: 'octo' },
    appleKeyFetches: 0,
  };
  f.appleToken = (claims, { key = apple.privateKey, kid = 'k1' } = {}) => {
    const h = b64u({ alg: 'RS256', kid });
    const p = b64u({ iss: 'https://appleid.apple.com', aud: ALL.LIFTOFF_SIGNIN_APPLE_ID, exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000), ...claims });
    return `${h}.${p}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key).toString('base64url')}`;
  };
  f.otherKey = other.privateKey;
  f.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (u.host === 'oauth2.googleapis.com' && u.pathname === '/token') {
      const form = new URLSearchParams(String(opts.body));
      f.googleCalls.push(Object.fromEntries(form));
      if (!f.google) return json(400, { error: 'invalid_grant' });
      const claims = { iss: 'https://accounts.google.com', aud: ALL.LIFTOFF_SIGNIN_GOOGLE_ID, exp: Math.floor(Date.now() / 1000) + 600, ...f.google };
      return json(200, { access_token: 'ya29.x', id_token: `${b64u({ alg: 'RS256', kid: 'g' })}.${b64u(claims)}.sig` });
    }
    if (u.host === 'appleid.apple.com' && u.pathname === '/auth/keys') {
      f.appleKeyFetches++;
      return json(200, { keys: [{ ...apple.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
    }
    if (u.host === 'api.resend.com' && u.pathname === '/emails') {
      if (f.mailStatus !== 200) return json(f.mailStatus, { name: 'rate_limit_exceeded', message: 'Too many' });
      const body = JSON.parse(opts.body);
      assert.equal(opts.headers.authorization, `Bearer ${ALL.LIFTOFF_SIGNIN_EMAIL_KEY}`);
      f.mail.push(body);
      return json(200, { id: `em_${f.mail.length}` });
    }
    if (u.host === 'github.com' && u.pathname === '/login/oauth/access_token') return json(200, { access_token: `gho_${f.gh.id}`, scope: 'repo,read:user' });
    if (u.pathname === '/user') return json(200, { id: f.gh.id, login: f.gh.login, name: 'Octo Cat', avatar_url: 'https://avatars.githubusercontent.com/u/42' });
    if (u.pathname === '/user/repos') return json(200, [{ full_name: 'octo/shop', owner: { login: 'octo' }, name: 'shop', private: true, default_branch: 'main', pushed_at: null, description: null, html_url: 'https://github.com/octo/shop' }]);
    return json(404, { message: 'Not Found' });
  };
  // The latest email's code and link.
  f.lastCode = () => /code: (\d{3}) (\d{3})/.exec(f.mail.at(-1).text).slice(1).join('');
  f.lastLink = () => /signin=([A-Za-z0-9_-]+)/.exec(f.mail.at(-1).text)[1];
  return f;
}

// A browser: keeps cookies by name (paths are ignored; the server sets few).
function browser(base, { ip = '198.51.100.20' } = {}) {
  const jar = new Map();
  const take = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (!value || attrs.some((a) => /max-age=0/i.test(a.trim()))) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const b = {
    jar,
    get: async (p, headers = {}) => take(await fetch(`${base}${p}`, { redirect: 'manual', headers: { cookie: cookie(), 'x-forwarded-for': ip, ...headers } })),
    post: async (p, body, headers = {}) => {
      const res = take(await fetch(`${base}${p}`, { method: 'POST', redirect: 'manual', headers: { cookie: cookie(), origin: base, 'content-type': 'application/json', 'x-forwarded-for': ip, ...headers }, body: JSON.stringify(body ?? {}) }));
      return { status: res.status, body: await res.json().catch(() => null), res };
    },
    api: async (p) => {
      const res = await b.get(p);
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    // Out to Google and back with whatever the fake says.
    google: async (person, { tamper } = {}) => {
      let r = await b.get('/auth/google');
      assert.equal(r.status, 302);
      const loc = new URL(r.headers.get('location'));
      const q = Object.fromEntries(loc.searchParams);
      b.lastGoogle = q;
      bForFake.google = person ? { nonce: q.nonce, ...person } : null;
      const state = tamper === 'state' ? 'forged' : q.state;
      r = await b.get(`/auth/google/callback?code=c0de&state=${encodeURIComponent(state)}${tamper === 'denied' ? '&error=access_denied' : ''}`);
      return r.headers.get('location');
    },
    // Out to Apple; Apple posts its answer as a form; the browser follows.
    apple: async (makeToken, { user, error } = {}) => {
      let r = await b.get('/auth/apple');
      assert.equal(r.status, 302);
      const q = Object.fromEntries(new URL(r.headers.get('location')).searchParams);
      b.lastApple = q;
      const form = new URLSearchParams({ state: q.state, code: 'c', ...(makeToken ? { id_token: makeToken(q.nonce) } : {}), ...(user ? { user: JSON.stringify(user) } : {}), ...(error ? { error } : {}) });
      // From appleid.apple.com: no cookie of ours, another origin.
      r = await fetch(`${base}/auth/apple/callback`, { method: 'POST', redirect: 'manual', headers: { origin: 'https://appleid.apple.com', 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip }, body: form.toString() });
      assert.equal(r.status, 303);
      const finish = r.headers.get('location');
      assert.match(finish, /^\/auth\/apple\/finish\?k=/);
      r = await b.get(finish);
      return r.headers.get('location');
    },
  };
  let bForFake = null;
  b.use = (f) => {
    bForFake = f;
    return b;
  };
  return b;
}

async function start(env = ALL) {
  const f = fakes();
  const srv = await startTest({ fetch: f.fetch, env });
  return { srv, f, open: (opts) => browser(srv.base, opts).use(f) };
}

test('each way in is off until its settings are set, and the sign-in page says GitHub is best', async (t) => {
  const { srv } = await start({});
  t.after(() => srv.stop());
  let r = await (await fetch(`${srv.base}/login/options`)).json();
  assert.deepEqual([r.google, r.apple, r.email], [false, false, false]);
  for (const p of ['/auth/google', '/auth/apple', '/auth/google/callback?state=x&code=y']) assert.equal((await fetch(`${srv.base}${p}`, { redirect: 'manual' })).status, 404, p);
  r = await fetch(`${srv.base}/auth/email`, { method: 'POST', headers: { origin: srv.base, 'content-type': 'application/json' }, body: '{"email":"a@b.co"}' });
  assert.equal(r.status, 404);
  r = await fetch(`${srv.base}/auth/apple/callback`, { method: 'POST', redirect: 'manual', headers: { origin: 'https://appleid.apple.com', 'content-type': 'application/x-www-form-urlencoded' }, body: 'state=x' });
  assert.equal(r.status, 404);

  const on = await start();
  t.after(() => on.srv.stop());
  r = await (await fetch(`${on.srv.base}/login/options`)).json();
  assert.deepEqual([r.github, r.google, r.apple, r.email], [true, true, true, true]);

  // GitHub stays the main button, marked as the best way in; no inline scripts or styles (CSP).
  const html = fs.readFileSync(path.join(PUBLIC, 'login.html'), 'utf8');
  assert.match(html, /class="btn primary big" id="github"/);
  assert.match(html, />Recommended</);
  assert.match(html, /Best for Liftoff: it imports your repos and opens pull requests for you\./);
  assert.match(html, /Continue with Google/);
  assert.match(html, /Continue with Apple/);
  assert.match(html, /Email me a code/);
  assert.match(html, /id="code-again" disabled>Send a new code</);
  assert.match(html, /id="code-back">Use another address</);
  assert.doesNotMatch(html, /style=|<script>[^<]/);
  assert.match(fs.readFileSync(path.join(PUBLIC, 'login.js'), 'utf8'), /signups: 'Too many new accounts from this network today/);
});

test('the sign-in email: logo, a big code, a one-tap button, dark mode and a plain-text copy', async (t) => {
  const { srv, f, open } = await start();
  t.after(() => srv.stop());
  await open().post('/auth/email', { email: 'mo@example.org' });
  const mail = f.mail.at(-1);
  const code = f.lastCode();
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  assert.equal(mail.subject, `${spaced} is your Liftoff sign-in code`);
  // HTML for email apps: tables, a hosted logo by the name in text, dark mode where supported.
  assert.match(mail.html, new RegExp(`<img src="${srv.base.replace(/[.:/]/g, '\\$&')}/email/logo\\.png" width="36" height="36" alt=""`));
  assert.match(mail.html, /<meta name="color-scheme" content="light dark">/);
  assert.match(mail.html, /@media \(prefers-color-scheme:dark\)/);
  assert.match(mail.html, /\[data-ogsc\] \.ink/);
  assert.match(mail.html, /<meta name="format-detection" content="telephone=no/);
  assert.match(mail.html, new RegExp(`>${spaced}</span>`));
  assert.match(mail.html, /<a href="[^"]+\/login\?signin=[A-Za-z0-9_-]+" target="_blank"[^>]*>Sign in to Liftoff<\/a>/);
  assert.match(mail.html, /It works once, for 15 minutes\. Didn’t ask for it\? Ignore this email\./, 'preview text');
  assert.doesNotMatch(mail.html, /<svg|<script|font:\d/);
  // The same thing in plain text.
  assert.match(mail.text, new RegExp(`^Your Liftoff sign-in code: ${spaced}\n`));
  assert.match(mail.text, /Nobody can sign in without the code\./);
  assert.match(mail.text, /\/login\?signin=/);
  // The logo is served to any email app.
  const r = await fetch(`${srv.base}/email/logo.png`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'cross-origin');
  const png = Buffer.from(await r.arrayBuffer());
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 108);
});

test('Google: a new account by its checked address, the same one next time, and every check on the way back', async (t) => {
  const { srv, f, open } = await start();
  t.after(() => srv.stop());
  const b = open();

  assert.equal(await b.google({ sub: 'g-1', email: 'Ada@Example.com', email_verified: true, name: 'Ada Lovelace', picture: 'https://lh3.googleusercontent.com/a/ada' }), '/');
  // What went to Google: the right client, the callback, PKCE and a nonce.
  assert.equal(b.lastGoogle.client_id, ALL.LIFTOFF_SIGNIN_GOOGLE_ID);
  assert.equal(b.lastGoogle.redirect_uri, `${srv.base}/auth/google/callback`);
  assert.equal(b.lastGoogle.scope, 'openid email profile');
  assert.equal(b.lastGoogle.code_challenge_method, 'S256');
  const sent = f.googleCalls.at(-1);
  assert.equal(crypto.createHash('sha256').update(sent.code_verifier).digest('base64url'), b.lastGoogle.code_challenge);
  assert.equal(sent.client_secret, 'gsecret');

  let me = await b.api('/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.login, 'ada@example.com', 'the address is the login, so it can never match a GitHub username');
  assert.equal(me.body.user.name, 'Ada Lovelace');
  assert.equal(me.body.user.via, 'google');
  assert.equal(me.body.user.email, 'ada@example.com');
  assert.deepEqual(me.body.user.methods, ['google', 'email']);
  assert.equal(me.body.user.avatar, 'https://lh3.googleusercontent.com/a/ada');
  assert.equal(me.body.github.signedIn, false);
  assert.equal(me.body.github.oauth, true);
  assert.equal(me.body.signinSetup, null, 'only admins see the setup card');
  const uid = srv.ctx.store.findUserBy('google', 'g-1').id;

  // Next time, from another browser: the same account, with Google's new name.
  const b2 = open();
  assert.equal(await b2.google({ sub: 'g-1', email: 'ada@example.com', email_verified: true, name: 'Ada K.' }), '/');
  me = await b2.api('/api/me');
  assert.equal(me.body.user.name, 'Ada K.');
  assert.equal(srv.ctx.store.findUserBy('google', 'g-1').id, uid);
  assert.equal(srv.ctx.store.listUsers().length, 1);

  // A state this browser didn't start, a cancel, a nonce from another sign-in,
  // another app's token, an address Google hasn't checked: all turned away.
  const b3 = open();
  assert.equal(await b3.google({ sub: 'g-2', email: 'x@example.com', email_verified: true }, { tamper: 'state' }), '/login?error=state&with=google');
  assert.equal(await b3.google(null, { tamper: 'denied' }), '/login?error=denied&with=google');
  assert.equal(await b3.google({ sub: 'g-2', email: 'x@example.com', email_verified: true, nonce: 'someone-elses' }), '/login?error=failed&with=google');
  assert.equal(await b3.google({ sub: 'g-2', email: 'x@example.com', email_verified: true, aud: 'other-app' }), '/login?error=failed&with=google');
  assert.equal(await b3.google({ sub: 'g-2', email: 'x@example.com', email_verified: true, exp: 1000 }), '/login?error=failed&with=google');
  assert.equal(await b3.google({ sub: 'g-2', email: 'x@example.com', email_verified: false }), '/login?error=unverified&with=google');
  assert.equal(await b3.google(null), '/login?error=failed&with=google', 'Google refused the code');
  assert.equal((await b3.api('/api/me')).status, 401);
  assert.equal(srv.ctx.store.listUsers().length, 1);

  // The callback without the browser's cookie at all.
  const r = await fetch(`${srv.base}/auth/google/callback?code=c&state=abc`, { redirect: 'manual' });
  assert.equal(r.headers.get('location'), '/login?error=state&with=google');
});

test('Apple: its form post waits for the browser, and the token must be signed by Apple, for Liftoff, with this nonce', async (t) => {
  const { srv, f, open } = await start();
  t.after(() => srv.stop());
  const b = open();
  const loc = await b.apple((nonce) => f.appleToken({ sub: 'a-1', email: 'x7@privaterelay.appleid.com', email_verified: 'true', nonce }), { user: { name: { firstName: 'Grace', lastName: 'Hopper' } } });
  assert.equal(loc, '/');
  assert.equal(b.lastApple.response_mode, 'form_post');
  assert.equal(b.lastApple.redirect_uri, `${srv.base}/auth/apple/callback`);
  assert.equal(b.lastApple.scope, 'name email');
  let me = await b.api('/api/me');
  assert.equal(me.body.user.name, 'Grace Hopper');
  assert.equal(me.body.user.login, 'x7@privaterelay.appleid.com');
  assert.equal(me.body.user.via, 'apple');

  // Apple sends the name only the first time; the account keeps it.
  const b2 = open();
  assert.equal(await b2.apple((nonce) => f.appleToken({ sub: 'a-1', email: 'x7@privaterelay.appleid.com', email_verified: true, nonce })), '/');
  me = await b2.api('/api/me');
  assert.equal(me.body.user.name, 'Grace Hopper');
  assert.equal(f.appleKeyFetches, 1, "Apple's keys are kept for a while");

  const bad = open();
  assert.equal(await bad.apple((nonce) => f.appleToken({ sub: 'a-2', nonce }, { key: f.otherKey })), '/login?error=failed&with=apple', 'not signed by Apple');
  assert.equal(await bad.apple((nonce) => f.appleToken({ sub: 'a-2', nonce, aud: 'someone.else' })), '/login?error=failed&with=apple', 'for another app');
  assert.equal(await bad.apple(() => f.appleToken({ sub: 'a-2', nonce: 'replayed' })), '/login?error=failed&with=apple', 'another nonce');
  assert.equal(await bad.apple(null, { error: 'user_cancelled_authorize' }), '/login?error=denied&with=apple');
  assert.equal((await bad.api('/api/me')).status, 401);

  // An answer posted for a sign-in this browser didn't start.
  const eve = open();
  let r = await eve.get('/auth/apple');
  const evesState = new URL(r.headers.get('location')).searchParams.get('state');
  r = await fetch(`${srv.base}/auth/apple/callback`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ state: evesState, id_token: f.appleToken({ sub: 'a-3', nonce: 'n' }) }).toString() });
  const victim = open();
  r = await victim.get(r.headers.get('location'));
  assert.equal(r.headers.get('location'), '/login?error=state&with=apple');
  // Each handoff works once.
  r = await victim.get('/auth/apple/finish?k=nope');
  assert.equal(r.headers.get('location'), '/login?error=state&with=apple');
  assert.equal(srv.ctx.store.listUsers().length, 1);
});

test('Email: a code that works once where it was asked for, a link that works once anywhere, and limits on both', async (t) => {
  const { srv, f, open } = await start();
  t.after(() => srv.stop());
  // The sign-in clock, moved on by hand to get past the wait between codes.
  let shift = 0;
  srv.ctx.signin.now = () => Date.now() + shift;
  const b = open();
  let r = await b.post('/auth/email', { email: 'not an email' });
  assert.equal(r.status, 400);
  r = await b.post('/auth/email', { email: '  Lin@Example.org ' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { sent: true, to: 'l••@example.org', again: 30 });
  const mail = f.mail.at(-1);
  assert.deepEqual(mail.to, ['lin@example.org']);
  assert.equal(mail.from, ALL.LIFTOFF_SIGNIN_EMAIL_FROM);
  assert.match(mail.subject, /^\d{3} \d{3} is your Liftoff sign-in code$/);
  assert.match(mail.text, new RegExp(`${srv.base.replace(/[.:/]/g, '\\$&')}/login\\?signin=`));
  assert.match(mail.html, /Sign in to Liftoff/);
  const code = f.lastCode();

  // From another browser, the code means nothing.
  const elsewhere = open();
  r = await elsewhere.post('/auth/email/code', { code });
  assert.equal(r.status, 400);

  // Wrong, then right (spaces are fine).
  r = await b.post('/auth/email/code', { code: code === '000000' ? '111111' : '000000' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /isn’t right/);
  r = await b.post('/auth/email/code', { code: `${code.slice(0, 3)} ${code.slice(3)}` });
  assert.equal(r.status, 200);
  assert.equal(r.body.next, '/');
  let me = await b.api('/api/me');
  assert.equal(me.body.user.login, 'lin@example.org');
  assert.equal(me.body.user.via, 'email');
  assert.equal(me.body.user.name, null);
  assert.deepEqual(me.body.user.methods, ['email']);
  // Used up.
  r = await b.post('/auth/email/code', { code });
  assert.equal(r.status, 400);

  // The link, on another device, once. The sign-in page opens even for someone signed in.
  shift += 31_000;
  r = await b.post('/auth/email', { email: 'lin@example.org' });
  const link = f.lastLink();
  assert.equal((await b.get(`/login?signin=${link}`)).status, 200);
  const phone = open();
  r = await phone.post('/auth/email/link', { token: link });
  assert.equal(r.status, 200);
  me = await phone.api('/api/me');
  assert.equal(me.body.user.login, 'lin@example.org');
  r = await open().post('/auth/email/link', { token: link });
  assert.equal(r.status, 400);
  assert.equal(srv.ctx.store.listUsers().length, 1);

  // Five wrong tries and the code is done, even the right one after.
  const c = open();
  await c.post('/auth/email', { email: 'try@example.org' });
  const right = f.lastCode();
  const wrong = right === '123456' ? '654321' : '123456';
  for (let i = 0; i < 5; i++) r = await c.post('/auth/email/code', { code: wrong });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Too many tries/);
  r = await c.post('/auth/email/code', { code: right });
  assert.equal(r.status, 429);

  // Send a new code: a short wait first (30 seconds, then a minute), and
  // only the newest code for an address works.
  const d = open();
  r = await d.post('/auth/email', { email: 'two@example.org' });
  assert.equal(r.body.again, 30);
  const first = f.lastCode();
  const firstLink = f.lastLink();
  const sent = f.mail.length;
  r = await d.post('/auth/email', { email: 'two@example.org' });
  assert.equal(r.status, 429);
  assert.equal(r.body.error, 'Wait 30 seconds, then ask for a new code.');
  assert.equal(f.mail.length, sent, 'nothing sent while waiting');
  shift += 31_000;
  r = await d.post('/auth/email', { email: 'two@example.org' });
  assert.equal(r.status, 200);
  assert.equal(r.body.again, 60);
  if (first !== f.lastCode()) assert.equal((await d.post('/auth/email/code', { code: first })).status, 400);
  assert.equal((await open().post('/auth/email/link', { token: firstLink })).status, 400);
  // The new code works.
  r = await d.post('/auth/email/code', { code: f.lastCode() });
  assert.equal(r.status, 200);

  // Three codes per address per quarter hour, then the wait says how long.
  shift += 61_000;
  r = await d.post('/auth/email', { email: 'two@example.org' });
  assert.equal(r.status, 200);
  assert.equal(r.body.again, 15 * 60 - 92);
  shift += 61_000;
  r = await d.post('/auth/email', { email: 'two@example.org' });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /^Three codes went to this address just now\. Check your inbox and spam, or ask again in 13 minutes\.$/);

  // Ten a day per address, whatever the network.
  for (let i = 0; i < 10; i++) {
    shift += 16 * 60_000;
    r = await open({ ip: `203.0.113.${50 + i}` }).post('/auth/email', { email: 'busy@example.org' });
    assert.equal(r.status, 200, `code ${i + 1}`);
  }
  shift += 16 * 60_000;
  r = await open({ ip: '203.0.113.70' }).post('/auth/email', { email: 'busy@example.org' });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /10 codes for this address today/);

  // Resend saying no: a plain message, nothing about Resend.
  f.mailStatus = 429;
  r = await open({ ip: '203.0.113.9' }).post('/auth/email', { email: 'new@example.org' });
  assert.equal(r.status, 502);
  assert.equal(r.body.error, 'Couldn’t send the email just now. Try again in a minute.');
  f.mailStatus = 200;

  // The day's emails stop at the cap (Resend's free plan: 100).
  srv.ctx.signin.cfg.email.daily = srv.ctx.signin.sentToday();
  r = await open({ ip: '203.0.113.10' }).post('/auth/email', { email: 'late@example.org' });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /busy today/);

  // A page on another site can't ask for codes.
  r = await fetch(`${srv.base}/auth/email`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{"email":"a@b.co"}' });
  assert.equal(r.status, 403);
});

test('one person, one account: Google, Apple and an emailed code with the same address all find it', async (t) => {
  const { srv, f, open } = await start();
  t.after(() => srv.stop());
  const b = open();
  await b.post('/auth/email', { email: 'sam@example.com' });
  await b.post('/auth/email/code', { code: f.lastCode() });
  const uid = (await b.api('/api/me')).body && srv.ctx.store.findUserBy('email', 'sam@example.com').id;

  assert.equal(await open().google({ sub: 'g-sam', email: 'sam@example.com', email_verified: true, name: 'Sam' }), '/');
  assert.equal(await open().apple((nonce) => f.appleToken({ sub: 'a-sam', email: 'SAM@example.com', email_verified: true, nonce })), '/');
  assert.equal(srv.ctx.store.listUsers().length, 1);
  const user = srv.ctx.store.getUser(uid);
  assert.equal(user.googleSub, 'g-sam');
  assert.equal(user.appleSub, 'a-sam');
  assert.equal(user.name, 'Sam');
  const me = await b.api('/api/me');
  assert.deepEqual(me.body.user.methods, ['google', 'apple', 'email']);
});

test('connecting GitHub later joins it to the account; a GitHub account with its own Liftoff account is turned away', async (t) => {
  const { srv, f, open } = await start({ ...ALL, LIFTOFF_ADMIN_LOGINS: 'octo' });
  t.after(() => srv.stop());

  // Someone signed in with Google. Accounts offers GitHub in one click.
  const b = open();
  await b.google({ sub: 'g-9', email: 'nine@example.com', email_verified: true, name: 'Nine' });
  let me = await b.api('/api/me');
  assert.equal(me.body.admin, false);
  let accounts = await b.api('/api/accounts');
  assert.deepEqual(accounts.body.find((a) => a.id === 'github').connect, { start: '/auth/github' });
  assert.deepEqual((await b.api('/api/github/repos')).body, [], 'no repos before GitHub is connected');

  let r = await b.get('/auth/github?next=%23!add');
  const state = new URL(r.headers.get('location')).searchParams.get('state');
  r = await b.get(`/auth/github/callback?code=c&state=${state}`);
  assert.equal(r.headers.get('location'), '/?github=connected#!add');
  me = await b.api('/api/me');
  assert.equal(me.body.user.login, 'octo', 'the GitHub username becomes the login');
  assert.equal(me.body.user.name, 'Nine', 'the name stays');
  assert.equal(me.body.user.via, 'github');
  assert.deepEqual(me.body.user.methods, ['github', 'google', 'email']);
  assert.equal(me.body.user.email, 'nine@example.com');
  assert.equal(me.body.github.signedIn, true);
  assert.equal(me.body.admin, true, 'admins are GitHub logins, so joining GitHub makes octo one');
  assert.ok(me.body.signinSetup.some((x) => x.id === 'apple' && x.callback === `${srv.base}/auth/apple/callback` && /99 USD a year/.test(x.cost)));
  r = await b.api('/api/github/repos');
  assert.equal(r.body[0].fullName, 'octo/shop');
  accounts = await b.api('/api/accounts');
  assert.equal(accounts.body.find((a) => a.id === 'github').via, 'signin');

  // Signing in with GitHub, or Google, finds the same account.
  const c = open();
  r = await c.get('/auth/github');
  r = await c.get(`/auth/github/callback?code=c&state=${new URL(r.headers.get('location')).searchParams.get('state')}`);
  assert.equal(r.headers.get('location'), '/');
  assert.equal((await c.api('/api/me')).body.user.email, 'nine@example.com');
  assert.equal(srv.ctx.store.listUsers().length, 1);

  // Someone else, by email, tries to connect that same GitHub account.
  const d = open();
  await d.post('/auth/email', { email: 'other@example.com' });
  await d.post('/auth/email/code', { code: f.lastCode() });
  r = await d.get('/auth/github');
  r = await d.get(`/auth/github/callback?code=c&state=${new URL(r.headers.get('location')).searchParams.get('state')}`);
  assert.equal(r.headers.get('location'), '/?github=taken#!settings');
  me = await d.api('/api/me');
  assert.equal(me.body.user.login, 'other@example.com', 'still their own account');
  assert.equal(me.body.github.signedIn, false);
  assert.equal(srv.ctx.store.findUserByGithubId(42).email, 'nine@example.com');
});

test('the sign-up cap counts new accounts made with Google, Apple and email; signing in again never is', async (t) => {
  const { srv, f, open } = await start({ ...ALL, LIFTOFF_SIGNUPS_PER_NETWORK: '2' });
  t.after(() => srv.stop());
  const ip = '198.51.100.77';
  assert.equal(await open({ ip }).google({ sub: 'g-a', email: 'a@example.com', email_verified: true }), '/');
  assert.equal(await open({ ip }).apple((nonce) => f.appleToken({ sub: 'a-b', email: 'b@example.com', email_verified: true, nonce })), '/');
  // The third new account from this network: Google, Apple and email all stop.
  assert.equal(await open({ ip }).google({ sub: 'g-c', email: 'c@example.com', email_verified: true }), '/login?error=signups');
  assert.equal(await open({ ip }).apple((nonce) => f.appleToken({ sub: 'a-c', email: 'c2@example.com', email_verified: true, nonce })), '/login?error=signups');
  const sentBefore = f.mail.length;
  const r = await open({ ip }).post('/auth/email', { email: 'c3@example.com' });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /Too many new accounts from this network today/);
  assert.equal(f.mail.length, sentBefore, 'no email went out');
  assert.equal(srv.ctx.store.listUsers().length, 2);
  // Existing accounts still get in, by any way.
  assert.equal(await open({ ip }).google({ sub: 'g-a', email: 'a@example.com', email_verified: true }), '/');
  const e = open({ ip });
  assert.equal((await e.post('/auth/email', { email: 'b@example.com' })).status, 200);
  assert.equal((await e.post('/auth/email/code', { code: f.lastCode() })).status, 200);
  // Another network is fine.
  assert.equal(await open({ ip: '203.0.113.50' }).google({ sub: 'g-c', email: 'c@example.com', email_verified: true }), '/');
});

test('deleting an account frees its Google account and address', async (t) => {
  const { srv, f, open } = await start();
  t.after(() => srv.stop());
  const b = open();
  await b.google({ sub: 'g-del', email: 'del@example.com', email_verified: true });
  const r = await fetch(`${srv.base}/api/me`, { method: 'DELETE', headers: { cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join('; '), origin: srv.base, 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'del@example.com' }) });
  assert.equal(r.status, 200);
  assert.equal(srv.ctx.store.findUserBy('google', 'g-del'), null);
  assert.equal(srv.ctx.store.findUserBy('email', 'del@example.com'), null);
  assert.equal(fs.existsSync(path.join(srv.dataDir, 'identities', 'google')) && fs.readdirSync(path.join(srv.dataDir, 'identities', 'google')).length, 0);
  // Coming back makes a fresh account.
  const again = open();
  await again.post('/auth/email', { email: 'del@example.com' });
  await again.post('/auth/email/code', { code: f.lastCode() });
  assert.equal((await again.api('/api/me')).body.user.methods.join(), 'email');
});

test('privacy and terms name the ways in that are on', async (t) => {
  const off = await start({});
  t.after(() => off.srv.stop());
  let html = await (await fetch(`${off.srv.base}/privacy`)).text();
  assert.doesNotMatch(html, /Resend|lc_signin/);
  assert.match(await (await fetch(`${off.srv.base}/terms`)).text(), /You sign in with GitHub\./);

  const on = await start();
  t.after(() => on.srv.stop());
  html = await (await fetch(`${on.srv.base}/privacy`)).text();
  assert.match(html, /When you sign in with Google, Apple or email/);
  assert.match(html, /<b>Resend\.<\/b> sends the sign-in codes/);
  assert.match(html, /lc_signin/);
  assert.match(html, /lc_email/);
  assert.match(await (await fetch(`${on.srv.base}/terms`)).text(), /You sign in with GitHub, Google, Apple or an emailed code\./);
});

test('addresses are checked and masked', () => {
  assert.equal(cleanEmail(' A.B+c@Sub.Example.co.uk '), 'a.b+c@sub.example.co.uk');
  for (const bad of ['a@b', 'a b@c.com', '@c.com', 'a@-c.com', 'a@c..com', `${'x'.repeat(65)}@c.com`, 'a@c.com<script>', null]) assert.equal(cleanEmail(bad), null, String(bad));
  assert.equal(maskEmail('lin@example.org'), 'l••@example.org');
  assert.equal(maskEmail('a@example.org'), 'a•@example.org');
});
