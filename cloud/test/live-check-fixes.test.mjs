// Fixes from the 30 November 2026 live check on the server: an address that
// starts with "//" gets an answer instead of hanging, a page that doesn't
// exist is a page, and signing in to GitHub with the workflow permission
// settles the to-do Pilot left when GitHub refused a CI file.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { FIXTURES, startTest, tarGz, treeEntries } from './helpers.mjs';

// A raw request, so "//" reaches the server as it was typed.
function raw(base, pathname, headers = {}) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, path: pathname, method: 'GET', headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', body }));
    });
    req.setTimeout(3000, () => req.destroy(new Error(`no answer for ${pathname}`)));
    req.on('error', reject);
    req.end();
  });
}

test('an address that starts with // gets an answer, and an unknown page is a page', async (t) => {
  const srv = await startTest();
  t.after(() => srv.stop());
  const slashes = await raw(srv.base, '//');
  assert.ok(slashes.status < 500, `answered ${slashes.status}`);
  const login = await raw(srv.base, '//login');
  assert.equal(login.status, 200, 'the same as /login');

  const page = await raw(srv.base, '/nope', { accept: 'text/html,application/xhtml+xml' });
  assert.equal(page.status, 404);
  assert.match(page.type, /^text\/html/);
  assert.match(page.body, /This page isn't here/);
  assert.match(page.body, /<link rel="stylesheet" href="\/report\.css">/, 'the public pages’ own look; inline styles are blocked');
  assert.doesNotMatch(page.body, /<style/);
  // Scripts and the API still get JSON.
  const api = await raw(srv.base, '/nope', { accept: 'application/json' });
  assert.equal(api.status, 404);
  assert.match(api.type, /json/);
});

function fakeGitHub(scope) {
  return async (url, opts = {}) => {
    const u = new URL(url);
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const p = u.pathname;
    if (u.host === 'github.com' && p === '/login/oauth/access_token') return json(200, { access_token: 'gho_testtoken', scope });
    if (p === '/user') return json(200, { id: 42, login: 'octo', name: 'Octo Cat', avatar_url: 'https://avatars.githubusercontent.com/u/42' });
    if (p === '/repos/acme/shop') return json(200, { owner: { login: 'acme' }, name: 'shop', full_name: 'acme/shop', html_url: 'https://github.com/acme/shop', default_branch: 'main', private: false });
    if (p === '/repos/acme/shop/tarball/main') return new Response(tarGz(treeEntries(path.join(FIXTURES, 'next-saas'), 'acme-shop-abc123')), { status: 200 });
    if (p === '/repos/acme/shop/commits/main') return json(200, { sha: 'abc123' });
    return json(404, { message: `fake github: no route ${opts.method || 'GET'} ${p}` });
  };
}

async function gitHubSignIn(srv, cookie = null) {
  let r = await fetch(`${srv.base}/auth/github`, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  const loc = new URL(r.headers.get('location'));
  const state = loc.searchParams.get('state');
  const stateCookie = r.headers.getSetCookie()[0].split(';')[0];
  r = await fetch(`${srv.base}/auth/github/callback?code=c&state=${state}`, { redirect: 'manual', headers: { cookie: [stateCookie, cookie].filter(Boolean).join('; ') } });
  const sid = r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('lc_sid=')) || cookie;
  const call = async (method, p, body) => {
    const res = await fetch(`${srv.base}${p}`, { method, headers: { cookie: sid, origin: srv.base, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { call, cookie: sid };
}

test('signing in with the workflow permission settles Pilot’s to-do about it', async (t) => {
  let scope = 'repo,read:user';
  const github = fakeGitHub('x');
  const srv = await startTest({ fetch: (url, opts) => (String(url).includes('/login/oauth/access_token') ? fakeGitHub(scope)(url, opts) : github(url, opts)), env: { GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'csecret' } });
  t.after(() => srv.stop());
  let me = await gitHubSignIn(srv);
  const imported = await me.call('POST', '/api/import/github', { url: 'https://github.com/acme/shop' });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  const slug = imported.body.slug;
  // What Pilot writes when GitHub refuses .github/workflows (lib/agent.mjs), an older wording, and an unrelated to-do.
  for (const title of ['Sign in to GitHub again from Account settings (Connections), then run CI/CD again', 'Let Liftoff push .github/workflows: reconnect GitHub with the workflow permission (the sign-in only allows the repo scope)', 'Buy the domain']) {
    const r = await me.call('POST', `/api/apps/${slug}/tasks`, { title });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const open = async () => (await me.call('GET', `/api/apps/${slug}`)).body.tasks.filter((x) => !x.done && !x.key).map((x) => x.title);
  assert.equal((await open()).length, 3);

  // A sign-in without the permission changes nothing.
  me = await gitHubSignIn(srv, me.cookie);
  assert.equal((await open()).length, 3);

  scope = 'repo,workflow,read:user';
  me = await gitHubSignIn(srv, me.cookie);
  assert.deepEqual(await open(), ['Buy the domain']);
  const app = (await me.call('GET', `/api/apps/${slug}`)).body;
  assert.match(app.log.at(-1).msg, /workflow permission now: 2 to-dos are done/);
});

test('HEAD gets the same answer as GET, without a body', async (t) => {
  const srv = await startTest();
  t.after(() => srv.stop());
  for (const p of ['/login', '/privacy', '/board.js']) {
    const get = await fetch(`${srv.base}${p}`, { redirect: 'manual' });
    const head = await fetch(`${srv.base}${p}`, { method: 'HEAD', redirect: 'manual' });
    assert.equal(head.status, get.status, p);
    assert.equal(await head.text(), '', `${p}: no body`);
  }
});
