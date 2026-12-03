// Liftoff's sign-up test, from the cloud side: a (fake) test browser signs up
// on the app's form, this server confirms the email in (fake) Supabase or
// hands over Clerk's test code, the service's records decide auth-signin, and
// the test user is deleted after.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { runTool } from '../lib/tools.mjs';
import { CUSTOM_TOOLS, systemPrompt } from '../lib/agent.mjs';
import { checkSignature, HEADER } from '../../proof/protocol.mjs';
import { FIXTURES, signIn, startTest, until } from './helpers.mjs';

const SECRET = 'proof-secret-proof-secret-proof-secret';
const REF = 'abcdefghijklmnopqrst';
const LIVE = 'https://notely.app';
const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex').toString('base64');
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// The sign-in services, as this server reads and changes them.
function services() {
  const net = { users: new Map(), sql: [], clerk: [], signIn: (email) => { const u = net.users.get(email); if (u) u.last_sign_in_at = new Date().toISOString(); } };
  net.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host === 'api.supabase.com' && u.pathname === `/v1/projects/${REF}/database/query`) {
      const q = JSON.parse(opts.body).query;
      net.sql.push(q);
      const email = /email = '([^']+)'/.exec(q)?.[1];
      const id = /id = '([^']+)'/.exec(q)?.[1];
      const byId = [...net.users.values()].find((x) => x.id === id);
      if (/^select id, email_confirmed_at/.test(q)) return json(200, net.users.has(email) ? [net.users.get(email)] : []);
      if (/^update auth\.users set email_confirmed_at/.test(q) && byId) byId.email_confirmed_at = new Date().toISOString();
      if (/^delete from auth\.users/.test(q) && byId) net.users.delete(byId.email);
      return json(200, []);
    }
    if (u.host === 'api.clerk.com') {
      net.clerk.push(`${opts.method || 'GET'} ${u.pathname}${u.search}`);
      if (u.pathname === '/v1/users' && (opts.method || 'GET') === 'GET') {
        const e = u.searchParams.get('email_address');
        const x = net.users.get(e);
        return json(200, x ? [{ id: x.clerkId, last_sign_in_at: x.last_sign_in_at ? Date.parse(x.last_sign_in_at) : null }] : []);
      }
      const del = /^\/v1\/users\/(user_\w+)$/.exec(u.pathname);
      if (del && opts.method === 'DELETE') {
        for (const [e, x] of net.users) if (x.clerkId === del[1]) net.users.delete(e);
        return json(200, { deleted: true });
      }
    }
    return json(404, {});
  };
  return net;
}

// A stand-in for proof/server.mjs running sign-up jobs.
// outcome: 'confirm' | 'auto' | 'code' | 'not-authorized' | 'browser-only' (signs in, but the service never sees it)
async function fakeBrowser(net) {
  const b = { outcome: 'confirm', jobs: new Map(), continued: [] };
  const step = (name, detail) => ({ name, ok: true, detail, shot: JPEG });
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const url = new URL(req.url, 'http://x');
    const send = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (!checkSignature(SECRET, req.headers[HEADER], req.method, url.pathname, raw).ok) return send(401, { error: 'bad signature' });
    const body = raw ? JSON.parse(raw) : {};
    const parts = url.pathname.split('/').filter(Boolean);
    if (req.method === 'POST' && parts.length === 1) {
      assert.equal(body.kind, 'signup');
      const id = `j_${String(b.jobs.size + 1).padStart(16, '0')}`;
      b.jobs.set(id, { id, body, polls: 0 });
      // The app's form creates the user in the service.
      if (b.outcome !== 'not-authorized') net.users.set(body.email, { id: `0000000${b.jobs.size}-aaaa-bbbb-cccc-dddddddddddd`, clerkId: `user_${b.jobs.size}abc`, email: body.email, email_confirmed_at: b.outcome === 'auto' ? new Date().toISOString() : null, last_sign_in_at: null });
      return send(202, { id });
    }
    const job = b.jobs.get(parts[1]);
    if (!job) return send(404, {});
    const email = job.body.email;
    if (parts[2] === 'continue') {
      b.continued.push(body);
      job.answer = body;
      return send(200, { id: job.id, phase: 'running' });
    }
    if (parts[2] === 'stop') return send(200, {});
    job.polls++;
    const early = [step('open', 'Opened notely.app'), step('sign-up', `Signed up as ${email}`)];
    if (b.outcome === 'not-authorized') return send(200, { id: job.id, phase: 'done', result: { ok: false, failedAt: 'sign-up', detail: `After pressing Sign up, the app said: "Email address "${email}" cannot be used as it is not authorized"`, steps: [early[0], { name: 'sign-up', ok: false, detail: 'x', shot: JPEG }] } });
    if (b.outcome === 'auto' || b.outcome === 'browser-only') {
      if (b.outcome === 'auto') net.signIn(email);
      return send(200, { id: job.id, phase: 'done', result: { ok: true, signedIn: 'Supabase', confirmed: false, detail: 'Signed up and signed in straight away', steps: [...early, { name: 'confirm', ok: true, detail: 'Not needed', shot: null }] } });
    }
    if (!job.answer) return send(200, { id: job.id, kind: 'signup', phase: job.polls > 1 ? 'waiting' : 'running', need: b.outcome === 'code' ? 'code' : 'confirm', steps: early.map(({ shot, ...s }) => ({ ...s, shot: true })) });
    if (job.answer.error) return send(200, { id: job.id, phase: 'done', result: { ok: false, failedAt: 'confirm', outside: true, detail: job.answer.error, steps: [...early, { name: 'confirm', ok: false, detail: job.answer.error, shot: JPEG }] } });
    const u = net.users.get(email);
    const confirmed = b.outcome === 'code' ? job.answer.code === '424242' : !!u?.email_confirmed_at;
    if (!confirmed) return send(200, { id: job.id, phase: 'done', result: { ok: false, failedAt: 'sign-in', detail: 'After pressing Sign in, the app said: "Email not confirmed"', steps: [...early, { name: 'sign-in', ok: false, detail: 'no', shot: JPEG }] } });
    net.signIn(email);
    return send(200, { id: job.id, phase: 'done', result: { ok: true, signedIn: 'Supabase', confirmed: true, detail: 'Signed up, confirmed without an inbox, and signed in', steps: [...early, { name: 'confirm', ok: true, detail: job.answer.detail, shot: null }, step('sign-in', `Signed in as ${email}`)] } });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  b.url = `http://127.0.0.1:${server.address().port}`;
  b.close = () => new Promise((r) => server.close(() => r()));
  return b;
}

async function setup({ auth = 'supabaseAuth', accounts = { supabase: { SUPABASE_ACCESS_TOKEN: 'sbp_test' } } } = {}) {
  const net = services();
  const browser = await fakeBrowser(net);
  const t = await startTest({ env: { LIFTOFF_PROOF_URL: browser.url.replace('http://', ''), LIFTOFF_PROOF_SECRET: SECRET, LIFTOFF_TEST_EMAIL_DOMAIN: 'getliftoff.app' }, safeFetch: net.fetch, proof: { pollMs: 20, settleMs: 20, timeoutMs: 20000 } });
  const me = await signIn(t.base);
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'), { prefix: 'next-saas/' });
  const slug = (await me.call('POST', '/api/import/zip?name=notely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
  const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
  t.ctx.store.updateApp(uid, slug, (s) => {
    s.auth = auth;
    s.platforms = ['web'];
    s.liveUrl = LIVE;
    s.config = { ...s.config, 'supabase.ref': REF, 'signup.path': '/signup', 'signin.path': '/login' };
  });
  const secrets = t.ctx.store.getSecrets(uid);
  for (const [id, values] of Object.entries(accounts)) secrets.accounts[id] = { connectedAt: new Date().toISOString(), source: 'key', values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, t.ctx.store.encrypt(v)])) };
  t.ctx.store.saveSecrets(uid, secrets);
  return { t, me, net, browser, uid, slug, run: { id: 'r_t', uid, slug }, close: async () => { await t.stop(); await browser.close(); } };
}

const check = (state) => state.checklist?.['auth-signin'];

test('Supabase asks to confirm: Liftoff confirms it, the records decide, the test user goes', async () => {
  const s = await setup();
  try {
    let r = await s.me.get(`/api/apps/${s.slug}`);
    const view = r.body.cloud.signupTest;
    assert.equal(view.applies, true);
    assert.equal(view.blocker, null, view.blocker);
    assert.equal(view.service, 'Supabase');
    assert.equal(view.url, 'https://notely.app/signup');

    r = await s.me.post(`/api/apps/${s.slug}/signup-test`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const done = await until(async () => {
      const a = (await s.me.get(`/api/apps/${s.slug}`)).body;
      return a.cloud.signupTest.latest?.status === 'passed' && a.checklist.find((c) => c.id === 'auth-signin')?.done && a;
    }, { timeout: 15000 });
    const last = done.cloud.signupTest.latest;
    assert.match(last.email, /^liftoff\+[a-f0-9]{12}@getliftoff\.app$/);
    assert.deepEqual(last.steps.map((x) => x.name), ['open', 'sign-up', 'confirm', 'sign-in', 'records']);
    assert.match(last.steps[2].detail, /Liftoff confirmed the email in Supabase, so no inbox was needed/);
    assert.match(last.steps[4].detail, /Supabase shows liftoff\+.* signed up and signed in/);
    assert.match(last.steps[0].shot, /^\/api\/apps\/.+\/signup-test\/s_[a-f0-9]{12}\/01-open\.jpg$/);
    const shot = await fetch(`${s.t.base}${last.steps[0].shot}`, { headers: { cookie: s.me.cookie } });
    assert.equal(shot.status, 200);
    assert.equal(shot.headers.get("content-type"), "image/jpeg");
    assert.equal(last.removed, true, 'the test user is deleted');
    assert.equal(s.net.users.size, 0);
    assert.ok(s.net.sql.some((q) => /^update auth\.users set email_confirmed_at = now\(\) where id = '[0-9a-f-]{36}'/.test(q)));
    assert.deepEqual(s.browser.continued, [{ confirmed: true, detail: 'Liftoff confirmed the email in Supabase, so no inbox was needed' }]);
    const tick = done.checklist.find((c) => c.id === 'auth-signin');
    assert.equal(tick.by, 'verified');
    const state = s.t.ctx.store.loadApp(s.uid, s.slug);
    assert.match(check(state).verify.detail, /sign-up test signed up a new user on the live site, confirmed the email without an inbox, and Supabase shows it signed in/);
  } finally {
    await s.close();
  }
});

test('Pilot runs it: signed in straight away, or the records disagree', async () => {
  const s = await setup();
  try {
    s.browser.outcome = 'auto';
    let out = await runTool(s.t.ctx, s.run, 'liftoff_prove_signup', {});
    assert.match(out.text, /^PASSED: Signed up and signed in straight away; Supabase’s records agree/);
    assert.match(out.text, /auth-signin is ticked as verified/);

    // The browser saw a session, but Supabase never recorded a sign-in.
    s.browser.outcome = 'browser-only';
    out = await runTool(s.t.ctx, s.run, 'liftoff_prove_signup', {});
    assert.match(out.text, /^FAILED: The browser looked signed in, but Supabase shows no sign-in/);
    assert.equal(s.net.users.size, 0, 'still cleaned up');
    const state = s.t.ctx.store.loadApp(s.uid, s.slug);
    assert.equal(!!check(state)?.done, false, 'a failure unticks auth-signin');
  } finally {
    await s.close();
  }
});

test('Supabase’s built-in email refusing the address is the app’s problem, said plainly', async () => {
  const s = await setup();
  try {
    s.browser.outcome = 'not-authorized';
    const out = await runTool(s.t.ctx, s.run, 'liftoff_prove_signup', {});
    assert.match(out.text, /^FAILED: .*not authorized.*Supabase’s built-in email, which only reaches your team, so real visitors can’t sign up either/);
  } finally {
    await s.close();
  }
});

test('Clerk: a test address and Clerk’s test code, then the user is deleted', async () => {
  const s = await setup({ auth: 'clerk', accounts: { clerk: { CLERK_SECRET_KEY: 'sk_test_abc' } } });
  try {
    s.browser.outcome = 'code';
    const out = await runTool(s.t.ctx, s.run, 'liftoff_prove_signup', {});
    assert.match(out.text, /^PASSED: Signed up, confirmed the email without an inbox, and signed in; Clerk’s records agree/, out.text);
    assert.deepEqual(s.browser.continued.map((x) => x.code), ['424242']);
    const job = [...s.browser.jobs.values()][0];
    assert.match(job.body.email, /^liftoff_[a-f0-9]{12}\+clerk_test@example\.com$/, 'a Clerk test address: no email is sent');
    assert.ok(s.net.clerk.some((c) => /^DELETE \/v1\/users\/user_/.test(c)));
    assert.equal(s.net.users.size, 0);
  } finally {
    await s.close();
  }
});

test('what blocks the test says what to do', async () => {
  const s = await setup({ accounts: {} });
  try {
    const view = (await s.me.get(`/api/apps/${s.slug}`)).body.cloud.signupTest;
    assert.match(view.blocker, /Connect Supabase on the Accounts page/);
    assert.equal((await s.me.post(`/api/apps/${s.slug}/signup-test`)).status, 400);
    s.t.ctx.store.updateApp(s.uid, s.slug, (st) => { st.auth = null; st.integrations = { ...st.integrations, supabaseAuth: false, clerk: false }; });
    const off = (await s.me.get(`/api/apps/${s.slug}`)).body.cloud.signupTest;
    assert.equal(off.applies, false);
  } finally {
    await s.close();
  }
  assert.ok(CUSTOM_TOOLS.some((x) => x.name === 'liftoff_prove_signup'));
  assert.match(systemPrompt(), /checking sign-up and sign-in work \(auth-signin\) → liftoff_prove_signup/);
});
