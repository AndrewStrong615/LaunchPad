// GitHub turning a token down ("Bad credentials"): Liftoff sets it aside,
// falls back to the next token, and asks for a new sign-in when none is left.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { FIXTURES, startTest, tarGz, treeEntries } from './helpers.mjs';

// GitHub with two repositories, acme/shop (private) and acme/site (public).
// Each sign-in hands out a new token; `gh.revoke(token)` makes GitHub turn it down.
function fakeGitHub() {
  const gh = { issued: 0, valid: new Set(), calls: [] };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const repo = (name, isPrivate) => ({ owner: { login: 'acme' }, name, full_name: `acme/${name}`, html_url: `https://github.com/acme/${name}`, default_branch: 'main', private: isPrivate });
  gh.revoke = (token) => gh.valid.delete(token);
  gh.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const p = u.pathname;
    if (u.host === 'github.com' && p === '/login/oauth/access_token') {
      const token = `gho_token${++gh.issued}`;
      gh.valid.add(token);
      return json(200, { access_token: token, scope: 'repo,read:user' });
    }
    const token = String(opts.headers?.authorization || '').replace(/^Bearer /, '') || null;
    gh.calls.push({ p, token });
    if (token && !gh.valid.has(token)) return json(401, { message: 'Bad credentials', documentation_url: 'https://docs.github.com/rest' });
    if (p === '/user') return json(200, { id: 42, login: 'octo', name: 'Octo Cat', avatar_url: null });
    if (p === '/user/repos') return json(200, [repo('shop', true)]);
    const m = /^\/repos\/acme\/(shop|site)(\/.*)?$/.exec(p);
    if (m) {
      // A private repository is "not found" without a token.
      if (m[1] === 'shop' && !token) return json(404, { message: 'Not Found' });
      if (!m[2]) return json(200, repo(m[1], m[1] === 'shop'));
      if (m[2] === '/tarball/main') return new Response(tarGz(treeEntries(path.join(FIXTURES, 'next-saas'), `acme-${m[1]}-abc123`)), { status: 200 });
      if (m[2] === '/commits/main') return json(200, { sha: 'abc123' });
    }
    return json(404, { message: `fake github: no route ${p}` });
  };
  return gh;
}

async function setup() {
  const gh = fakeGitHub();
  const srv = await startTest({ fetch: gh.fetch, env: { GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'csecret' } });
  const origin = srv.base;
  // GitHub sign-in, from scratch or from inside the app (with `next` and the current cookie).
  const signInWithGitHub = async ({ next = null, cookie: had = '' } = {}) => {
    let r = await fetch(`${srv.base}/auth/github${next ? `?next=${encodeURIComponent(next)}` : ''}`, { redirect: 'manual', headers: { cookie: had } });
    const state = new URL(r.headers.get('location')).searchParams.get('state');
    const stateCookie = r.headers.getSetCookie()[0].split(';')[0];
    r = await fetch(`${srv.base}/auth/github/callback?code=c&state=${state}`, { redirect: 'manual', headers: { cookie: [stateCookie, had].filter(Boolean).join('; ') } });
    const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('lc_sid='));
    return { cookie, location: r.headers.get('location') };
  };
  const client = (cookie) => async (method, p, body) => {
    const res = await fetch(`${srv.base}${p}`, { method, headers: { cookie, origin, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  const first = await signInWithGitHub();
  const uid = () => srv.ctx.store.findUserByGithubId(42).id;
  return { gh, srv, signInWithGitHub, client, cookie: first.cookie, call: client(first.cookie), uid };
}

test('a sign-in GitHub turned down: rescan asks to sign in again, and signing in again fixes it', async (t) => {
  const { gh, srv, signInWithGitHub, client, cookie, call, uid } = await setup();
  t.after(() => srv.stop());

  let r = await call('POST', '/api/import/github', { url: 'acme/shop' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const slug = r.body.slug;

  // The token is revoked on GitHub (taken back, or the OAuth app changed).
  gh.revoke('gho_token1');
  r = await call('POST', `/api/apps/${slug}/rescan`);
  assert.equal(r.status, 403);
  assert.equal(r.body.action, 'github-signin');
  assert.match(r.body.error, /Sign in to GitHub again/);
  assert.doesNotMatch(r.body.error, /Bad credentials/);

  // The account says so, for the notice and the Accounts row.
  r = await call('GET', '/api/me');
  assert.equal(r.body.github.problem, 'signin');
  assert.equal(r.body.github.token, false);
  assert.equal(r.body.github.signedIn, true);
  r = await call('GET', '/api/accounts');
  const row = r.body.find((a) => a.id === 'github');
  assert.equal(row.via, 'signin');
  assert.equal(row.refused, true);
  assert.equal(row.connected, false);

  // The repository picker has nothing to list, rather than an error.
  r = await call('GET', '/api/github/repos');
  assert.deepEqual(r.body, []);

  // The turned-down token isn't sent again.
  const before = gh.calls.length;
  r = await call('POST', `/api/apps/${slug}/rescan`);
  assert.equal(r.status, 403);
  assert.ok(gh.calls.slice(before).every((c) => c.token !== 'gho_token1'));

  // Signing in again from the app comes back to the same view with a new token.
  const again = await signInWithGitHub({ next: `#${slug}`, cookie });
  assert.equal(again.location, `/#${slug}`);
  assert.equal(srv.ctx.store.getSession(cookie.slice('lc_sid='.length)), null, 'the old session in this browser is replaced');
  const call2 = client(again.cookie);
  r = await call2('GET', '/api/me');
  assert.equal(r.body.github.problem, null);
  assert.equal(r.body.github.token, true);
  r = await call2('POST', `/api/apps/${slug}/rescan`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.log.at(-1).msg, /Rescanned acme\/shop@main/);
  assert.equal(gh.calls.at(-1).token, 'gho_token2');
  assert.equal(srv.ctx.store.getSecrets(uid()).githubRefused, undefined);

  // A `next` that isn't one of the app's own views goes home.
  const odd = await signInWithGitHub({ next: '//evil.example' });
  assert.equal(odd.location, '/');
});

test('a token added under Accounts that GitHub turned down gives way to the sign-in', async (t) => {
  const { gh, srv, call, uid } = await setup();
  t.after(() => srv.stop());
  const added = `ghp_${'a'.repeat(36)}`;
  gh.valid.add(added);
  assert.equal((await call('POST', '/api/accounts/github', { values: { GITHUB_TOKEN: added } })).status, 200);
  let r = await call('POST', '/api/import/github', { url: 'acme/shop' });
  assert.equal(r.status, 200);
  assert.equal(gh.calls.at(-1).token, added, 'a token added under Accounts goes first');

  // It expires: the rescan goes through with the sign-in instead.
  gh.revoke(added);
  r = await call('POST', `/api/apps/${r.body.slug}/rescan`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(gh.calls.at(-1).token, 'gho_token1');

  r = await call('GET', '/api/me');
  assert.equal(r.body.github.problem, null);
  assert.equal(r.body.github.token, true);
  r = await call('GET', '/api/accounts');
  const row = r.body.find((a) => a.id === 'github');
  assert.equal(row.refused, true);
  assert.equal(row.check.ok, false);
  assert.match(row.check.detail, /turned this token down/);

  // Both gone: sign in again.
  gh.revoke('gho_token1');
  r = await call('GET', '/api/github/repos');
  assert.equal(r.status, 403);
  assert.equal(r.body.action, 'github-signin');
  const secrets = srv.ctx.store.getSecrets(uid());
  assert.ok(secrets.accounts.github.refused);
  r = await call('POST', '/api/import/github', { url: 'acme/shop' });
  assert.equal(r.status, 403);
  assert.equal(r.body.action, 'github-signin');
  assert.equal((await call('GET', '/api/me')).body.github.problem, 'signin');

  // A new token under Accounts clears its own refusal.
  const fresh = `ghp_${'b'.repeat(36)}`;
  gh.valid.add(fresh);
  assert.equal((await call('POST', '/api/accounts/github', { values: { GITHUB_TOKEN: fresh } })).status, 200);
  assert.equal((await call('GET', '/api/me')).body.github.problem, null);
  assert.equal((await call('POST', '/api/import/github', { url: 'acme/shop' })).status, 200);
});

test('a public repository still rescans when GitHub turned the token down, and the notice shows', async (t) => {
  const { gh, srv, call } = await setup();
  t.after(() => srv.stop());
  let r = await call('POST', '/api/import/github', { url: 'acme/site' });
  assert.equal(r.status, 200);
  gh.revoke('gho_token1');
  r = await call('POST', `/api/apps/${r.body.slug}/rescan`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(gh.calls.at(-1).token, null, 'fetched without a token');
  assert.equal((await call('GET', '/api/me')).body.github.problem, 'signin');
});

test('the watcher hears about a turned-down token instead of seeing "no new code"', async (t) => {
  const { gh, srv, call, uid } = await setup();
  t.after(() => srv.stop());
  await call('POST', '/api/import/github', { url: 'acme/shop' });
  gh.revoke('gho_token1');
  // What the watcher's GitHub calls go through.
  const token = srv.ctx.store.decrypt(srv.ctx.store.getSecrets(uid()).github);
  const err = await srv.ctx.github.latestCommit(token, 'acme', 'shop', 'main').catch((e) => e);
  assert.equal(err.githubAuth, true, 'latestCommit no longer hides a turned-down token');
  const { noteRefusal } = await import('../lib/github-auth.mjs');
  assert.equal(noteRefusal(srv.ctx.store, uid(), err), 'signin');
  assert.equal((await call('GET', '/api/me')).body.github.problem, 'signin');
  // Noting it twice changes nothing.
  assert.equal(noteRefusal(srv.ctx.store, uid(), err), 'signin');
});

test('a run on a GitHub app asks for a new sign-in before it starts, not after', async (t) => {
  const { fakeAnthropic } = await import('./fake-anthropic.mjs');
  const gh = fakeGitHub();
  const client = fakeAnthropic(async () => {});
  const srv = await startTest({ fetch: gh.fetch, anthropic: client, env: { GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'csecret' } });
  t.after(() => srv.stop());
  let r = await fetch(`${srv.base}/auth/github`, { redirect: 'manual' });
  const state = new URL(r.headers.get('location')).searchParams.get('state');
  r = await fetch(`${srv.base}/auth/github/callback?code=c&state=${state}`, { redirect: 'manual', headers: { cookie: r.headers.getSetCookie()[0].split(';')[0] } });
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('lc_sid='));
  const call = async (method, p, body) => {
    const res = await fetch(`${srv.base}${p}`, { method, headers: { cookie, origin: srv.base, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  r = await call('POST', '/api/import/github', { url: 'acme/shop' });
  const slug = r.body.slug;
  gh.revoke('gho_token1');
  // Found out on the rescan; the run then refuses to start as an upload instead.
  assert.equal((await call('POST', `/api/apps/${slug}/rescan`)).status, 403);
  r = await call('POST', `/api/apps/${slug}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.action, 'github-signin');
  assert.equal(client.calls.filter((c) => c[0] === 'sessions.create').length, 0, 'no session was started');
});
