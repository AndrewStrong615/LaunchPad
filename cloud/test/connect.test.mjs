// One-click account connect (lib/connect.mjs): sign in at the service, come
// back connected, and tokens that expire are renewed before they're used.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { syncVault, userEnv } from '../lib/accounts.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { signIn, startTest } from './helpers.mjs';

const ENV = {
  LIFTOFF_CONNECT_SUPABASE_ID: 'sb_client',
  LIFTOFF_CONNECT_SUPABASE_SECRET: 'sb_secret',
  LIFTOFF_CONNECT_VERCEL_ID: 'vc_client',
  LIFTOFF_CONNECT_VERCEL_SECRET: 'vc_secret',
  LIFTOFF_CONNECT_VERCEL_SLUG: 'liftoff-cloud',
  LIFTOFF_CONNECT_NETLIFY_ID: 'nf_client',
  // Polar has an id but no secret: not on.
  LIFTOFF_CONNECT_POLAR_ID: 'pl_client',
  LIFTOFF_WATCH: '0',
  LIFTOFF_ADMIN_LOGINS: 'you',
};
const basic = (id, secret) => `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;

// Supabase's and Vercel's token endpoints, and whatever the checks read.
function fakeServices() {
  const s = { calls: [], challenge: null, revoked: false, n: 1, vercelN: 1 };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  s.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const form = typeof opts.body === 'string' ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
    const auth = opts.headers?.authorization || null;
    s.calls.push({ host: u.host, path: u.pathname, form, auth });
    if (u.host === 'api.supabase.com' && u.pathname === '/v1/oauth/token') {
      if (auth !== basic('sb_client', 'sb_secret')) return json({ error: 'invalid_client' }, 401);
      if (form.grant_type === 'authorization_code') {
        const ok = form.code === 'sb_code' && crypto.createHash('sha256').update(form.code_verifier || '').digest('base64url') === s.challenge;
        return ok ? json({ access_token: 'sbp_oauth_access_1', refresh_token: 'sb_refresh_1', expires_in: 3600, token_type: 'Bearer' }) : json({ error: 'invalid_grant' }, 400);
      }
      if (form.grant_type === 'refresh_token') {
        if (s.revoked || form.refresh_token !== `sb_refresh_${s.n}`) return json({ error: 'invalid_grant', error_description: 'Refresh token was revoked' }, 400);
        s.n += 1;
        return json({ access_token: `sbp_oauth_access_${s.n}`, refresh_token: `sb_refresh_${s.n}`, expires_in: 3600 });
      }
    }
    // Sentry registered as a public client: the id and PKCE, never a secret.
    if (u.host === 'sentry.io' && u.pathname === '/oauth/token/') {
      if (form.client_id !== 'st_client' || 'client_secret' in form || auth) return json({ error: 'invalid_client' }, 401);
      if (form.grant_type === 'authorization_code') {
        const ok = form.code === 'st_code' && crypto.createHash('sha256').update(form.code_verifier || '').digest('base64url') === s.challenge;
        return ok ? json({ access_token: 'sntrys_oauth_1', refresh_token: 'st_refresh_1', expires_in: 2592000 }) : json({ error: 'invalid_grant' }, 400);
      }
      if (form.grant_type === 'refresh_token' && form.refresh_token === 'st_refresh_1') return json({ access_token: 'sntrys_oauth_2', refresh_token: 'st_refresh_2', expires_in: 2592000 });
      return json({ error: 'invalid_grant' }, 400);
    }
    if (u.host === 'api.vercel.com' && u.pathname === '/v2/oauth/access_token') {
      if (form.grant_type === 'client_credentials') {
        if (auth !== basic('vc_client', 'vc_secret') || form.installation_id !== 'icfg_1') return json({ error: 'invalid_client' }, 401);
        s.vercelN += 1;
        return json({ access_token: `vc_short_${s.vercelN}`, token_type: 'Bearer', expires_in: 3600, installation_id: 'icfg_1', team_id: 'team_1' });
      }
      if (form.client_id !== 'vc_client' || form.client_secret !== 'vc_secret' || form.code !== 'vc_code') return json({ error: 'invalid_grant' }, 400);
      return json({ access_token: 'vc_short_1', token_type: 'Bearer', installation_id: 'icfg_1', user_id: 'u1', team_id: 'team_1', expires_in: 3600 });
    }
    return json({});
  };
  return s;
}

async function setup(opts = {}) {
  const svc = fakeServices();
  const t = await startTest({ safeFetch: svc.fetch, env: { ...ENV, ...(opts.env || {}) }, anthropic: opts.anthropic });
  const me = await signIn(t.base);
  const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
  let jar = '';
  // A browser step: our cookies, no following redirects.
  const visit = async (p, { method = 'GET', body } = {}) => {
    const r = await fetch(p.startsWith('http') ? p : `${t.base}${p}`, {
      method,
      redirect: 'manual',
      headers: { cookie: [me.cookie, jar].filter(Boolean).join('; '), ...(body ? { 'content-type': 'application/json', origin: t.base } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of r.headers.getSetCookie()) {
      const [pair] = c.split(';');
      if (pair.startsWith('lc_connect=')) jar = /lc_connect=;|Max-Age=0/.test(c) ? '' : pair;
    }
    return { status: r.status, location: r.headers.get('location'), text: await r.text() };
  };
  return { t, me, uid, svc, visit };
}

test('a service connects in one click, with state and PKCE checked, and comes back to where you were', async () => {
  const { t, me, uid, svc, visit } = await setup();
  try {
    let accounts = (await me.get('/api/accounts')).body;
    assert.equal(accounts.find((a) => a.id === 'supabase').connect.start, '/connect/supabase');
    assert.equal(accounts.find((a) => a.id === 'sentry').connect, null, 'no secret, no one-click');
    assert.equal(accounts.find((a) => a.id === 'stripe').connect, null);

    // Off to Supabase, with PKCE.
    let r = await visit('/connect/supabase?next=%23!welcome');
    assert.equal(r.status, 302);
    const out = new URL(r.location);
    assert.equal(out.origin + out.pathname, 'https://api.supabase.com/v1/oauth/authorize');
    assert.equal(out.searchParams.get('client_id'), 'sb_client');
    assert.equal(out.searchParams.get('redirect_uri'), `${t.base}/connect/supabase/callback`);
    assert.equal(out.searchParams.get('response_type'), 'code');
    assert.equal(out.searchParams.get('code_challenge_method'), 'S256');
    svc.challenge = out.searchParams.get('code_challenge');
    const state = out.searchParams.get('state');

    // A state that isn't this browser's is turned away, and nothing is saved.
    r = await visit(`/connect/supabase/callback?code=sb_code&state=${'x'.repeat(state.length)}`);
    assert.equal(r.location, '/?connect=expired&service=supabase#accounts');
    assert.equal(userEnv(t.ctx.store, uid).SUPABASE_ACCESS_TOKEN, undefined);

    // Cancelled on Supabase's side.
    r = await visit('/connect/supabase?next=%23!welcome');
    let st = new URL(r.location).searchParams;
    svc.challenge = st.get('code_challenge');
    r = await visit(`/connect/supabase/callback?error=access_denied&state=${st.get('state')}`);
    assert.equal(r.location, '/?connect=denied&service=supabase#!welcome');

    // Approved: the code becomes a token, and the person is back in the tour.
    r = await visit('/connect/supabase?next=%23!welcome');
    st = new URL(r.location).searchParams;
    svc.challenge = st.get('code_challenge');
    r = await visit(`/connect/supabase/callback?code=sb_code&state=${st.get('state')}`);
    assert.equal(r.location, '/?connected=supabase#!welcome');
    assert.equal(userEnv(t.ctx.store, uid).SUPABASE_ACCESS_TOKEN, 'sbp_oauth_access_1');
    accounts = (await me.get('/api/accounts')).body;
    const sb = accounts.find((a) => a.id === 'supabase');
    assert.deepEqual([sb.connected, sb.source], [true, 'oauth']);
    assert.ok(!JSON.stringify(accounts).includes('sbp_oauth_access_1') && !JSON.stringify(accounts).includes('sb_refresh_1'));
    const raw = fs.readFileSync(path.join(t.ctx.store.userDir(uid), 'secrets.json'), 'utf8');
    assert.ok(!raw.includes('sbp_oauth_access_1') && !raw.includes('sb_refresh_1'), 'stored encrypted');

    // The same callback again (a replayed address) does nothing: the state was used up.
    const before = svc.calls.length;
    r = await visit(`/connect/supabase/callback?code=sb_code&state=${st.get('state')}`);
    assert.equal(r.location, '/?connect=expired&service=supabase#accounts');
    assert.equal(svc.calls.length, before);

    // From a tab of an app's page (Settings), back to that tab.
    r = await visit('/connect/supabase?next=%23greenrow%2Fsettings');
    st = new URL(r.location).searchParams;
    svc.challenge = st.get('code_challenge');
    r = await visit(`/connect/supabase/callback?code=sb_code&state=${st.get('state')}`);
    assert.equal(r.location, '/?connected=supabase#greenrow/settings');

    // A next that isn't a place in the app falls back to Accounts.
    r = await visit('/connect/supabase?next=https%3A%2F%2Fevil.example');
    st = new URL(r.location).searchParams;
    svc.challenge = st.get('code_challenge');
    r = await visit(`/connect/supabase/callback?code=sb_code&state=${st.get('state')}`);
    assert.equal(r.location, '/?connected=supabase#accounts');

    // Admins see what's on and what to register for the rest.
    const setupList = (await me.get('/api/me')).body.connectSetup;
    assert.deepEqual(setupList.filter((x) => x.on).map((x) => x.id).sort(), ['netlify', 'supabase', 'vercel']);
    const polar = setupList.find((x) => x.id === 'polar');
    assert.equal(polar.callback, `${t.base}/connect/polar/callback`);
    assert.deepEqual(polar.env, ['LIFTOFF_CONNECT_POLAR_ID', 'LIFTOFF_CONNECT_POLAR_SECRET']);
  } finally {
    await t.stop();
  }
});

test('a token that expires is renewed before use, once, and a taken-back one says so', async () => {
  const { t, me, uid, svc, visit } = await setup();
  try {
    let r = await visit('/connect/supabase');
    const st = new URL(r.location).searchParams;
    svc.challenge = st.get('code_challenge');
    await visit(`/connect/supabase/callback?code=sb_code&state=${st.get('state')}`);
    let clock = Date.now();
    t.ctx.connect.now = () => clock;

    // Still fresh: nothing renewed.
    assert.deepEqual(await t.ctx.connect.freshen(uid), []);
    // Two uses at once near the end of its hour share one renewal (refresh tokens rotate).
    clock += 58 * 60_000;
    const both = await Promise.all([t.ctx.connect.freshen(uid), t.ctx.connect.freshen(uid)]);
    assert.deepEqual(both, [['supabase'], ['supabase']]);
    assert.equal(svc.calls.filter((c) => c.form?.grant_type === 'refresh_token').length, 1);
    assert.equal(userEnv(t.ctx.store, uid).SUPABASE_ACCESS_TOKEN, 'sbp_oauth_access_2');
    const log = (await me.get('/api/me/keylog')).body.entries;
    assert.deepEqual([log[0].account, log[0].use, log[0].hosts], ['supabase', 'renew', ['api.supabase.com']]);
    assert.ok(!JSON.stringify(log).includes('sb_refresh_'));

    // Taken back on Supabase: the account says to connect it again, and Liftoff stops asking.
    svc.revoked = true;
    clock += 60 * 60_000;
    assert.deepEqual(await t.ctx.connect.freshen(uid), []);
    const sb = (await me.get('/api/accounts')).body.find((a) => a.id === 'supabase');
    assert.equal(sb.check.ok, false);
    assert.match(sb.check.detail, /^Supabase wouldn’t renew Liftoff’s access \(Refresh token was revoked\)\. Connect it again\.$/);
    const asked = svc.calls.length;
    await t.ctx.connect.freshen(uid);
    assert.equal(svc.calls.length, asked);
    // The log says the renewal was refused, not that it worked.
    const refused = (await me.get('/api/me/keylog')).body.entries[0];
    assert.deepEqual([refused.use, refused.said], ['renew', 'Tried to renew Liftoff’s access, and the service refused']);

    // Connecting again puts it right.
    svc.revoked = false;
    svc.n = 1;
    r = await visit('/connect/supabase');
    const again = new URL(r.location).searchParams;
    svc.challenge = again.get('code_challenge');
    await visit(`/connect/supabase/callback?code=sb_code&state=${again.get('state')}`);
    assert.equal((await me.get('/api/accounts')).body.find((a) => a.id === 'supabase').check, null);
  } finally {
    await t.stop();
  }
});

test('Vercel installs as an integration, keeps its team, and a run gets renewed tokens in place', async () => {
  const client = fakeAnthropic(async (s, tools) => tools.end());
  const { t, uid, svc, visit } = await setup({ anthropic: client });
  try {
    let r = await visit('/connect/vercel');
    const out = new URL(r.location);
    assert.equal(out.origin + out.pathname, 'https://vercel.com/integrations/liftoff-cloud/new');
    const state = out.searchParams.get('state');
    r = await visit(`/connect/vercel/callback?code=vc_code&configurationId=icfg_1&teamId=team_1&next=x&state=${state}`);
    assert.equal(r.location, '/?connected=vercel#accounts');
    const exchange = svc.calls.find((c) => c.path === '/v2/oauth/access_token');
    assert.equal(exchange.form.grant_type, undefined, 'Vercel’s code exchange takes no grant_type');
    assert.equal(exchange.form.redirect_uri, `${t.base}/connect/vercel/callback`);
    const env = userEnv(t.ctx.store, uid);
    assert.deepEqual([env.VERCEL_TOKEN, env.VERCEL_TEAM_ID], ['vc_short_1', 'team_1']);

    // The run's vault has the token; an hour on, the watcher's pass renews it in place.
    await syncVault(client, t.ctx.store, uid);
    let clock = Date.now();
    t.ctx.connect.now = () => clock;
    clock += 50 * 60_000;
    await t.ctx.connect.keepRunsFresh([{ uid }]);
    const renew = svc.calls.find((c) => c.form?.grant_type === 'client_credentials');
    assert.equal(renew.auth, basic('vc_client', 'vc_secret'));
    assert.equal(userEnv(t.ctx.store, uid).VERCEL_TOKEN, 'vc_short_2');
    const upd = client.calls.find((c) => c[0] === 'vaults.credentials.update');
    assert.equal(upd[2].auth.secret_value, 'vc_short_2');
    assert.ok(!client.calls.some((c) => c[0] === 'vaults.credentials.archive'));
  } finally {
    await t.stop();
  }
});

test('Netlify hands the token back in the address fragment, which only reaches the server with the right state', async () => {
  const { t, uid, visit } = await setup();
  try {
    let r = await visit('/connect/netlify?next=%23accounts');
    const out = new URL(r.location);
    assert.equal(out.origin + out.pathname, 'https://app.netlify.com/authorize');
    assert.equal(out.searchParams.get('response_type'), 'token');
    const state = out.searchParams.get('state');
    r = await visit('/connect/netlify/callback');
    assert.equal(r.status, 200);
    assert.match(r.text, /<script src="\/connect\.js"><\/script>/);

    r = await visit('/connect/netlify/finish', { method: 'POST', body: { state: 'nope', access_token: 'nf_token_123456' } });
    assert.equal(r.status, 400);
    assert.equal(userEnv(t.ctx.store, uid).NETLIFY_AUTH_TOKEN, undefined);
    r = await visit('/connect/netlify/finish', { method: 'POST', body: { state, access_token: 'nf_token_123456' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(JSON.parse(r.text).next, '/?connected=netlify#accounts');
    assert.equal(userEnv(t.ctx.store, uid).NETLIFY_AUTH_TOKEN, 'nf_token_123456');

    // Writes still need the site's own origin.
    const bad = await fetch(`${t.base}/connect/netlify/finish`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' });
    assert.equal(bad.status, 403);
  } finally {
    await t.stop();
  }
});

test('Sentry registered as a public client connects and renews with only its id', async () => {
  let clock = Date.now();
  const { t, me, uid, visit, svc } = await setup({ env: { LIFTOFF_CONNECT_SENTRY_ID: 'st_client' } });
  t.ctx.connect.now = () => clock;
  try {
    let r = await visit('/connect/sentry?next=%23accounts');
    const q = new URL(r.location).searchParams;
    assert.equal(q.get('client_id'), 'st_client');
    assert.equal(q.get('code_challenge_method'), 'S256');
    svc.challenge = q.get('code_challenge');
    r = await visit(`/connect/sentry/callback?code=st_code&state=${q.get('state')}`);
    assert.equal(r.location, '/?connected=sentry#accounts');
    assert.equal(userEnv(t.ctx.store, uid).SENTRY_AUTH_TOKEN, 'sntrys_oauth_1');

    // Near the end of its 30 days, the refresh sends the id alone too.
    clock += 30 * 24 * 60 * 60_000 - 60_000;
    assert.deepEqual(await t.ctx.connect.freshen(uid), ['sentry']);
    assert.equal(userEnv(t.ctx.store, uid).SENTRY_AUTH_TOKEN, 'sntrys_oauth_2');
    const sentry = (await me.get('/api/me')).body.connectSetup.find((x) => x.id === 'sentry');
    assert.equal(sentry.on, true);
  } finally {
    await t.stop();
  }
});

test('services without an app registered, and people not signed in, get no one-click', async () => {
  const { t, visit } = await setup();
  try {
    assert.equal((await visit('/connect/sentry')).status, 404);
    assert.equal((await visit('/connect/stripe')).status, 404);
    assert.equal((await visit('/connect/nope')).status, 404);
    const anon = await fetch(`${t.base}/connect/supabase`, { redirect: 'manual' });
    assert.deepEqual([anon.status, anon.headers.get('location')], [302, '/login']);
  } finally {
    await t.stop();
  }
});
