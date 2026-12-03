// The sign-up test's browser side: the app's own sign-up form (found by test
// ids or the way a person would), an email that needs confirming (the test
// waits while the cloud confirms it), Clerk-style codes, and failures that
// say why. The apps are fake pages on this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { runSignup } from '../signup.mjs';
import { createWorker } from '../server.mjs';
import { signRequest, HEADER } from '../protocol.mjs';

const SECRET = 'test-secret-test-secret-test-secret-42';

const FAST = { page: 8000, form: 3000, after: 5000, confirm: 5000 };
const PASSWORD = 'Lf-test-pass-9!';

// Pages: /auto (signs in straight away), /confirm (asks to confirm; sign-in on
// the same page), /clerk (email, then password, then a 6-digit code),
// /taken (the app refuses the email), /blank (no form at all).
async function startApp() {
  const users = new Map(); // email → { password, confirmed }
  const page = (body) => `<!doctype html><html><head><title>App</title></head><body>${body}</body></html>`;
  const supabaseSession = "localStorage.setItem('sb-abcdefghijklmnopqrst-auth-token', JSON.stringify({ access_token: 'eyJ.x.y', user: { email } }))";
  const pages = {
    '/auto': page(`<h1>Join Notely</h1><form id="f">
      <input name="fullName" required placeholder="Name"><input type="email" name="email" required><input type="password" required><input type="password" placeholder="Repeat" required>
      <label><input type="checkbox" required> I agree to the terms</label>
      <button type="button">Show password</button><button type="submit">Create account</button></form>
      <script>document.getElementById('f').onsubmit = (e) => { e.preventDefault(); const email = e.target.email.value; if (!e.target.fullName.value || !e.target.querySelector('[type=checkbox]').checked) return; ${supabaseSession}; document.body.innerHTML = '<h1>Welcome</h1>'; };</script>`),
    '/confirm': page(`<div id="app"></div><script>
      const app = document.getElementById('app');
      const show = (mode) => {
        app.innerHTML = mode === 'in'
          ? '<h1>Welcome back</h1><form><input type="email" name="email"><input type="password" name="pw"><button type="submit">Sign in</button></form><p>No account? <a href="#" id="t">Sign up</a></p><div id="msg"></div>'
          : '<h1>Create your account</h1><p>We will send you a confirmation email.</p><form><input type="email" name="email"><input type="password" name="pw"><button type="submit">Sign up</button></form><div id="msg"></div>';
        const t = document.getElementById('t'); if (t) t.onclick = (e) => { e.preventDefault(); show('up'); };
        app.querySelector('form').onsubmit = async (e) => {
          e.preventDefault();
          const email = e.target.email.value;
          const r = await fetch(mode === 'in' ? '/api/signin' : '/api/signup', { method: 'POST', body: JSON.stringify({ email, password: e.target.pw.value }) });
          const out = await r.json();
          if (out.error) document.getElementById('msg').innerHTML = '<div role="alert">' + out.error + '</div>';
          else if (mode === 'in') { ${supabaseSession}; app.innerHTML = '<h1>Your notes</h1>'; }
          else app.innerHTML = '<p>Check your email for the confirmation link.</p>';
        };
      };
      show('in');
    </script>`),
    '/clerk': page(`<div id="c"><form id="f"><label>Email address <input name="identifier" type="text" autocomplete="username"></label><button type="submit">Continue</button></form></div><script>
      const f = document.getElementById('f'); let stage = 0;
      f.onsubmit = (e) => {
        e.preventDefault();
        if (stage === 0) { stage = 1; f.insertAdjacentHTML('beforeend', '<input type="password" name="password">'); return; }
        if (stage === 1) { stage = 2; document.getElementById('c').innerHTML = '<p>Verify your email</p>' + [0,1,2,3,4,5].map(() => '<input inputmode="numeric" maxlength="1">').join('');
          const boxes = [...document.querySelectorAll('input')];
          boxes.forEach((b, i) => b.addEventListener('input', () => { if (boxes[i + 1]) boxes[i + 1].focus(); if (boxes.map((x) => x.value).join('') === '424242') document.cookie = '__client_uat=' + Math.floor(Date.now() / 1000) + '; path=/'; }));
        }
      };
      document.cookie = '__client_uat=0; path=/';
    </script>`),
    '/taken': page(`<form id="f"><input type="email"><input type="password"><button>Sign up</button></form><script>document.getElementById('f').onsubmit = (e) => { e.preventDefault(); document.body.insertAdjacentHTML('beforeend', '<div role="alert">User already registered</div>'); };</script>`),
    '/blank': page('<h1>Coming soon</h1>'),
  };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const json = (body) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/api/signup') {
      const { email, password } = JSON.parse(raw);
      if (users.has(email)) return json({ error: 'User already registered' });
      users.set(email, { password, confirmed: false });
      return json({ ok: true });
    }
    if (req.url === '/api/signin') {
      const { email, password } = JSON.parse(raw);
      const u = users.get(email);
      if (!u || u.password !== password) return json({ error: 'Invalid login credentials' });
      if (!u.confirmed) return json({ error: 'Email not confirmed' });
      return json({ ok: true });
    }
    const body = pages[req.url.split('?')[0]];
    if (!body) return res.writeHead(404).end('nope');
    res.writeHead(200, { 'content-type': 'text/html' }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, users, close: () => new Promise((r) => server.close(() => r())) };
}

const run = (app, path, extra = {}) => runSignup({ chromium, url: `${app.url}${path}`, email: 'liftoff+s1@example.com', password: PASSWORD, allowPrivate: true, timeouts: FAST, onWait: async () => ({ error: 'no wait expected' }), ...extra });

test('an app that signs new users in straight away', async () => {
  const app = await startApp();
  try {
    const out = await run(app, '/auto');
    assert.equal(out.ok, true, out.detail);
    assert.deepEqual(out.steps.map((s) => s.name), ['open', 'sign-up', 'confirm']);
    assert.match(out.steps[1].detail, /Signed up as liftoff\+s1@example\.com through the form on the page, and the new user was signed in straight away \(Supabase holds the session\)/);
    assert.match(out.steps[2].detail, /Not needed/);
    assert.equal(out.signedIn, 'Supabase');
    assert.equal(out.steps[0].shot.subarray(0, 3).toString('hex'), 'ffd8ff');
  } finally {
    await app.close();
  }
});

test('an app that asks to confirm the email: Liftoff confirms it, then the browser signs in', async () => {
  const app = await startApp();
  try {
    let asked = null;
    const out = await run(app, '/confirm', {
      onWait: async (need) => {
        asked = need;
        app.users.get('liftoff+s1@example.com').confirmed = true;
        return { confirmed: true, detail: 'Liftoff confirmed the email in Supabase' };
      },
    });
    assert.equal(out.ok, true, out.detail);
    assert.equal(asked, 'confirm');
    assert.deepEqual(out.steps.map((s) => s.name), ['open', 'sign-up', 'confirm', 'sign-in']);
    assert.match(out.steps[1].detail, /asks to confirm the email$/);
    assert.equal(out.steps[2].detail, 'Liftoff confirmed the email in Supabase');
    assert.match(out.steps[3].detail, /Signed in as liftoff\+s1@example\.com \(Supabase holds the session\)/);
    assert.equal(out.confirmed, true);

    // Without the confirmation, signing in fails and says what the app said.
    const app2 = await startApp();
    const bad = await runSignup({ chromium, url: `${app2.url}/confirm`, email: 'liftoff+s2@example.com', password: PASSWORD, allowPrivate: true, timeouts: FAST, onWait: async () => ({ confirmed: true }) });
    await app2.close();
    assert.equal(bad.ok, false);
    assert.equal(bad.failedAt, 'sign-in');
    assert.match(bad.detail, /the app said: "Email not confirmed"/);
    assert.equal(bad.outside, false, "the app's own failure");

    // The cloud couldn't confirm it: not the app's fault.
    const app3 = await startApp();
    const outside = await runSignup({ chromium, url: `${app3.url}/confirm`, email: 'liftoff+s3@example.com', password: PASSWORD, allowPrivate: true, timeouts: FAST, onWait: async () => ({ error: 'Supabase didn’t answer' }) });
    await app3.close();
    assert.equal(outside.failedAt, 'confirm');
    assert.equal(outside.outside, true);
  } finally {
    await app.close();
  }
});

test('a Clerk-style form: email, then password, then the test code', async () => {
  const app = await startApp();
  try {
    let asked = null;
    const out = await run(app, '/clerk', { email: 'liftoff_s4+clerk_test@example.com', onWait: async (need) => { asked = need; return { code: '424242', detail: "Typed Clerk's test code" }; } });
    assert.equal(out.ok, true, out.detail);
    assert.equal(asked, 'code');
    assert.deepEqual(out.steps.map((s) => s.name), ['open', 'sign-up', 'confirm', 'sign-in']);
    assert.match(out.steps[1].detail, /asks to confirm the email with a code/);
    assert.equal(out.signedIn, 'Clerk');
  } finally {
    await app.close();
  }
});

test('failures say why', async () => {
  const app = await startApp();
  try {
    let out = await run(app, '/taken');
    assert.equal(out.failedAt, 'sign-up');
    assert.match(out.detail, /After pressing Sign up, the app said: "User already registered"/);
    assert.ok(out.steps.at(-1).shot, 'with a screenshot');
    out = await run(app, '/blank');
    assert.equal(out.failedAt, 'sign-up');
    assert.match(out.detail, /No sign-up form on .*\/blank.*Set signup\.path/);
    out = await run(app, '/auto', { allowPrivate: false });
    assert.equal(out.failedAt, 'open');
    assert.match(out.detail, /Liftoff blocked it/);
  } finally {
    await app.close();
  }
});

test('the worker runs a sign-up test and waits for the cloud to confirm the email', async () => {
  const app = await startApp();
  const worker = createWorker({ secret: SECRET, chromium, allowPrivate: true, timeouts: { signup: FAST } });
  await new Promise((r) => worker.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${worker.server.address().port}`;
  const call = async (method, path, body) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', [HEADER]: signRequest(SECRET, method, path, text) }, body: text || undefined });
    return { status: r.status, body: await r.json() };
  };
  const until = async (fn, ms = 20000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 150));
    }
  };
  try {
    const email = 'liftoff+s9@example.com';
    const started = await call('POST', '/jobs', { kind: 'signup', url: `${app.url}/confirm`, signinUrl: `${app.url}/confirm?again=1`, email, password: PASSWORD });
    assert.equal(started.status, 202);
    const { id } = started.body;
    const waiting = await until(async () => {
      const j = (await call('GET', `/jobs/${id}`)).body;
      return j.phase === 'waiting' && j;
    });
    assert.equal(waiting.kind, 'signup');
    assert.equal(waiting.need, 'confirm');
    assert.deepEqual(waiting.steps.map((x) => x.name), ['open', 'sign-up']);
    app.users.get(email).confirmed = true;
    assert.equal((await call('POST', `/jobs/${id}/continue`, { confirmed: true, detail: 'Liftoff confirmed the email in Supabase' })).status, 200);
    const finished = await until(async () => {
      const j = (await call('GET', `/jobs/${id}`)).body;
      return j.phase === 'done' && j;
    });
    assert.equal(finished.result.ok, true, finished.result.detail);
    assert.equal(finished.result.signedIn, 'Supabase');
    assert.equal(finished.result.confirmed, true);
    assert.deepEqual(finished.result.steps.map((x) => x.name), ['open', 'sign-up', 'confirm', 'sign-in']);
    assert.match(finished.result.steps[0].shot, /^\/9j\//);
  } finally {
    await worker.close();
    await app.close();
  }
});
