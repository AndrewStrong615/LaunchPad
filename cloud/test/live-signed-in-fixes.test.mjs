// Fixes from testing the live site signed in (Nov 29): an app under a path
// (a GitHub Pages project site) is checked and watched at its own address,
// proofs of an old live address are taken back, Pilot's files from a GitHub
// run can be downloaded, and the GitHub sign-in lets Pilot push CI workflows.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { validateLiveUrl } from '../lib/tools.mjs';
import { GITHUB_SCOPES } from '../lib/github.mjs';
import { SYSTEM_PROMPT } from '../lib/agent.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, tarGz, treeEntries, until } from './helpers.mjs';

const MIN = 60_000;
const DAY = 86_400_000;
const PAGES = 'https://me.github.io/greenrow/';

test('a pasted live address keeps the folder the app lives in, and only that', () => {
  // GitHub Pages project sites live under the repo's name.
  assert.equal(validateLiveUrl('https://andrewstrong615.github.io/SAT_STUDY-GAME/'), 'https://andrewstrong615.github.io/SAT_STUDY-GAME/');
  assert.equal(validateLiveUrl('https://andrewstrong615.github.io/SAT_STUDY-GAME'), 'https://andrewstrong615.github.io/SAT_STUDY-GAME/');
  assert.equal(validateLiveUrl('me.github.io/greenrow/play.html?level=2#top'), PAGES, 'a page of the project means the project');
  assert.equal(validateLiveUrl('https://me.gitlab.io/greenrow/docs/'), 'https://me.gitlab.io/greenrow/');
  // A user site is at the root, so a page there means the root.
  assert.equal(validateLiveUrl('https://me.github.io/about.html'), 'https://me.github.io');
  assert.equal(validateLiveUrl('https://me.github.io/'), 'https://me.github.io');
  // Elsewhere a pasted page means the site; a folder (ending in /) is kept.
  assert.equal(validateLiveUrl('https://greenrow.app/pricing?x=1'), 'https://greenrow.app');
  assert.equal(validateLiveUrl('https://example.com/apps/greenrow/'), 'https://example.com/apps/greenrow/');
});

// A GitHub Pages project site: the host's root is someone else's (404), the app is under /greenrow/.
function pagesSite() {
  const site = { calls: [], up: true };
  site.fetch = async (url) => {
    const u = new URL(url);
    site.calls.push(u.href);
    const page = (status, body = '', headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/html', ...headers } });
    if (u.host !== 'me.github.io') return page(404);
    if (u.protocol === 'http:') return page(301, '', { location: `https://me.github.io${u.pathname}` });
    if (!site.up) return page(503);
    if (u.pathname === '/greenrow/') return page(200, '<title>Greenrow</title><h1>Plan your garden</h1>');
    if (['/greenrow/privacy', '/greenrow/terms'].includes(u.pathname)) return page(200, 'legal');
    return page(404);
  };
  return site;
}

async function importApp(me) {
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  return (await me.call('POST', '/api/import/zip?name=greenrow.zip', zip, { 'content-type': 'application/zip' })).body.slug;
}
const item = (app, id) => app.checklist.find((c) => c.id === id);

test('Verify checks an app under a path at its own address, not the host’s root', async () => {
  const site = pagesSite();
  const t = await startTest({ safeFetch: site.fetch });
  try {
    const me = await signIn(t.base);
    const slug = await importApp(me);
    let r = await me.post(`/api/apps/${slug}/live`, { url: 'https://me.github.io/greenrow/' });
    assert.equal(r.body.liveUrl, PAGES);

    r = await me.post(`/api/apps/${slug}/verify`);
    assert.equal(item(r.body, 'host-deploy').verify.ok, true, JSON.stringify(item(r.body, 'host-deploy').verify));
    assert.equal(item(r.body, 'land-legal').verify.ok, true, 'the privacy and terms pages are under the app’s path');
    assert.ok(site.calls.includes('https://me.github.io/greenrow/privacy'));
    assert.ok(!site.calls.includes('https://me.github.io/privacy'), 'never the host’s own /privacy');
    const https = item(r.body, 'host-https').verify;
    assert.equal(https.ok, true, JSON.stringify(https));
    assert.ok(site.calls.includes('http://me.github.io/greenrow/'), 'the http check asks for the app’s path');
    const domain = item(r.body, 'host-domain').verify;
    assert.equal(domain.ok, false, 'a github.io address is GitHub’s domain, not the owner’s');
    assert.match(domain.detail, /me\.github\.io is the host's default domain/);
  } finally {
    await t.stop();
  }
});

test('removing or changing the live address takes back what Verify proved there', async () => {
  const site = pagesSite();
  const t = await startTest({ safeFetch: site.fetch });
  try {
    const me = await signIn(t.base);
    const slug = await importApp(me);
    await me.post(`/api/apps/${slug}/live`, { url: PAGES });
    let r = await me.post(`/api/apps/${slug}/verify`);
    assert.equal(item(r.body, 'host-deploy').by, 'verified');
    assert.equal(item(r.body, 'land-legal').by, 'verified');

    // Gone: nothing proven at the old address still counts, and its results don't show.
    r = await me.post(`/api/apps/${slug}/live`, { url: '' });
    assert.equal(r.status, 200);
    for (const id of ['host-deploy', 'host-https', 'land-legal', 'land-page']) {
      assert.equal(item(r.body, id).done, false, id);
      assert.equal(item(r.body, id).verify, undefined, `${id} keeps no result from the old address`);
    }
    // The launch report doesn't count them as proven either.
    r = await me.post(`/api/apps/${slug}/report`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const page = await fetch(r.body.cloud.report.latest.url.replace(/^https?:\/\/[^/]+/, t.base));
    assert.equal(page.status, 200);
    const html = await page.text();
    const proven = html.split(/Didn.t pass|Not proven yet/)[0];
    assert.doesNotMatch(proven, /Production deploy is live/);
    assert.doesNotMatch(proven, /Privacy policy and terms pages/);

    // A failed check of one address doesn't follow the app to the next.
    site.up = false;
    await me.post(`/api/apps/${slug}/live`, { url: PAGES });
    r = await me.post(`/api/apps/${slug}/verify`);
    assert.equal(item(r.body, 'host-deploy').verify.ok, false);
    site.up = true;
    r = await me.post(`/api/apps/${slug}/live`, { url: 'https://me.github.io/greenrow-v2/' });
    assert.equal(item(r.body, 'host-deploy').verify, undefined, 'no "answered 503" left over from the old address');
    assert.doesNotMatch(JSON.stringify(r.body.nextAction || ''), /answered 503/);
  } finally {
    await t.stop();
  }
});

test('watching checks an app under a path there, and starts over when the address changes', async () => {
  const site = pagesSite();
  const clock = { t: Date.parse('2026-11-29T22:00:00Z') };
  const probes = {
    cert: async () => ({ validTo: new Date(clock.t + 60 * DAY).toISOString(), issuer: "Let's Encrypt", trusted: true, problem: null }),
    domain: async () => new Date(clock.t + 200 * DAY).toISOString(),
  };
  const t = await startTest({ safeFetch: site.fetch, watch: { now: () => clock.t, probes } });
  const events = [];
  t.ctx.watch.on((uid, s, ev) => events.push({ type: ev.type, key: ev.incident.key, title: ev.incident.title }));
  try {
    const me = await signIn(t.base);
    const slug = await importApp(me);
    const watch = async () => (await me.get(`/api/apps/${slug}`)).body.cloud.watch;

    // The old bug: an address cut down to the host. Its root is GitHub's 404.
    await me.post(`/api/apps/${slug}/live`, { url: 'https://me.github.io' });
    for (let i = 0; i < 3; i++) {
      await t.ctx.watch.runDue();
      clock.t += 5 * MIN;
    }
    let v = await watch();
    assert.equal(v.status, 'down');
    assert.ok(events.some((e) => e.type === 'opened' && e.key === 'down'));

    // The right address: watching asks for the app's path, and the old address's outage closes without an alert.
    const told = events.length;
    await me.post(`/api/apps/${slug}/live`, { url: PAGES });
    v = await watch();
    assert.equal(v.target, PAGES);
    await t.ctx.watch.runDue();
    v = await watch();
    assert.equal(v.status, 'up', JSON.stringify(v.uptime));
    assert.equal(v.uptime.day, 100, 'the old address’s failures don’t count against this one');
    assert.ok(site.calls.includes(PAGES));
    assert.equal(events.length, told, 'nobody is told the old address "answered again"');

    // Its name in an outage says where the app is.
    site.up = false;
    for (let i = 0; i < 3; i++) {
      clock.t += 5 * MIN;
      await t.ctx.watch.runDue();
    }
    const down = events.find((e) => e.type === 'opened' && e.key === 'down' && e.title.includes('greenrow'));
    assert.ok(down, JSON.stringify(events));
    assert.equal(down.title, 'me.github.io/greenrow is down');
  } finally {
    await t.stop();
  }
});

// Just enough GitHub for a sign-in, an import and a pull request.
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

async function gitHubSignIn(srv) {
  let r = await fetch(`${srv.base}/auth/github`, { redirect: 'manual' });
  const loc = new URL(r.headers.get('location'));
  const state = loc.searchParams.get('state');
  const stateCookie = r.headers.getSetCookie()[0].split(';')[0];
  r = await fetch(`${srv.base}/auth/github/callback?code=c&state=${state}`, { redirect: 'manual', headers: { cookie: stateCookie } });
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('lc_sid='));
  const call = async (method, p, body) => {
    const res = await fetch(`${srv.base}${p}`, { method, headers: { cookie, origin: srv.base, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null), res };
  };
  return { scope: loc.searchParams.get('scope'), call, cookie };
}

test('the GitHub sign-in asks for the workflow permission, so Pilot’s branches can add CI', async (t) => {
  assert.equal(GITHUB_SCOPES, 'repo workflow read:user');
  const srv = await startTest({ fetch: fakeGitHub('repo,workflow,read:user'), env: { GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'csecret' } });
  t.after(() => srv.stop());
  const me = await gitHubSignIn(srv);
  assert.equal(me.scope, 'repo workflow read:user');
  const r = await me.call('GET', '/api/me');
  assert.match(r.body.github.scope, /\bworkflow\b/);
  // The sign-in page says what that permission is for.
  const login = await (await fetch(`${srv.base}/login`)).text();
  assert.match(login, /Update GitHub Action workflows/);
});

test('files Pilot leaves in its outputs folder can be downloaded from a GitHub run', async (t) => {
  assert.match(SYSTEM_PROMPT, /\/mnt\/session\/outputs\/ and it shows as a download on the run/);
  const client = fakeAnthropic(async (s, tools) => {
    s.outputs = [{ id: 'file_wf', filename: 'sentry-release.yml', size_bytes: 9, body: 'name: ci\n' }];
    tools.emit({ type: 'agent.message', content: [{ type: 'text', text: 'The workflow file is ready as a download: sentry-release.yml' }] });
    tools.end('3');
  });
  const srv = await startTest({ fetch: fakeGitHub('repo,workflow,read:user'), anthropic: client, env: { GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'csecret' } });
  t.after(() => srv.stop());
  const me = await gitHubSignIn(srv);
  const imported = await me.call('POST', '/api/import/github', { url: 'https://github.com/acme/shop' });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  const slug = imported.body.slug;
  const r = await me.call('POST', `/api/apps/${slug}/runs`, { steps: ['crashes'] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.mode, 'github');
  const url = `/api/apps/${slug}/runs/${r.body.id}`;
  const run = await until(async () => { const x = (await me.call('GET', url)).body; return x.status === 'finished' && x.outputs.length && x; });
  assert.deepEqual(run.outputs.map((f) => f.filename), ['sentry-release.yml']);
  const dl = await fetch(`${srv.base}${url}/outputs/file_wf`, { headers: { cookie: me.cookie } });
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), 'name: ci\n');
});
