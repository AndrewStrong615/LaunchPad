// Fixes from the master check of the live site (Nov 30): the uptime check
// of a static site, GitHub's own workflows not counted as tests, apps in a
// repo's folders, and Pulse forgetting an old address.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-master-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';
const { detectProject } = await import('../lib/detect.mjs');
const { liveAddressChanged, newState } = await import('../lib/state.mjs');
const { runVerify } = await import('../lib/verify.mjs');

function makeApp(name, files) {
  const dir = path.join(tmp, name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return dir;
}

const page = (status, body = '') => new Response(body, { status, headers: { 'content-type': 'text/html' } });

test('a static site’s uptime check asks for its page, not /api/health', async () => {
  const root = makeApp('streak', { 'index.html': '<title>SAT Streak</title><h1>Study</h1>' });
  const s = { ...newState(), root, framework: 'Static site', platforms: ['web'], liveUrl: 'https://me.github.io/streak/' };
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    return url === 'https://me.github.io/streak/' ? page(200, '<title>SAT Streak</title>') : page(404);
  };
  const [r] = await runVerify(s, { env: {}, only: ['mon-uptime'], fetch, files: [] });
  assert.deepEqual(asked, ['https://me.github.io/streak/']);
  assert.equal(r.detail, '/streak/ ok but no uptime workflow', 'what Liftoff Cloud turns into a pass while it watches the app');

  // An app with a server still uses /api/health, and the failure names the whole path.
  const [api] = await runVerify({ ...s, framework: 'Node.js' }, { env: {}, only: ['mon-uptime'], fetch, files: [] });
  assert.equal(api.ok, false);
  assert.equal(api.detail, '/streak/api/health answered 404');
});

test('GitHub’s own workflows (Pages, Dependabot) aren’t the app’s tests', async () => {
  const s = { ...newState(), root: makeApp('ci', { 'index.html': '<h1>x</h1>', '.github/workflows/ci.yml': 'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n' }), framework: 'Static site', platforms: ['web'] };
  let runs = [];
  const fetch = async (url) => (String(url).includes('/actions/runs') ? new Response(JSON.stringify({ workflow_runs: runs }), { headers: { 'content-type': 'application/json' } }) : page(404));
  const check = async () => (await runVerify(s, { env: { GITHUB_TOKEN: 'gho_x' }, only: ['ci-tests'], fetch, repo: 'me/streak', files: [] }))[0];

  runs = [{ name: 'pages build and deployment', event: 'dynamic', path: 'dynamic/pages/pages-build-deployment', status: 'completed', conclusion: 'success' }];
  let r = await check();
  assert.equal(r.ok, false);
  assert.match(r.detail, /no workflow of the app's own has run/);

  runs = [
    { name: 'pages build and deployment', event: 'dynamic', path: 'dynamic/pages/pages-build-deployment', status: 'completed', conclusion: 'success' },
    { name: 'CI', event: 'push', path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'failure' },
  ];
  r = await check();
  assert.equal(r.ok, false);
  assert.equal(r.detail, 'latest run "CI" failure');

  runs = [{ name: 'CI', event: 'push', path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success' }];
  assert.equal((await check()).ok, true);
});

test('a repo with an app in each folder and nothing at its root is read as one product', () => {
  const root = makeApp('MEDHELP-V2', {
    'README.md': '# MedHelp',
    'backend/requirements.txt': 'fastapi==0.115\nstripe\nuvicorn\n',
    'backend/app/main.py': 'from fastapi import FastAPI\napp = FastAPI()\n',
    'mobile/package.json': { name: 'mobile', dependencies: { expo: '^52.0.0', 'react-native': '0.76.0' } },
    'mobile/app.json': { expo: { slug: 'mobile' } },
    'docs/package.json': { name: 'docs-site' },
  });
  const p = detectProject(root);
  assert.equal(p.framework, 'FastAPI + Expo');
  assert.deepEqual(p.platforms, ['android', 'ios', 'web']);
  assert.deepEqual(p.apps.map((a) => a.path), ['backend', 'mobile'], 'docs/ isn’t an app');
  assert.equal(p.name, 'MEDHELP-V2', 'named for the repo, not the "backend" or "mobile" folder');
  assert.ok(p.payments.includes('stripe'));

  // A repo whose root is an app keeps reading just the root.
  const single = makeApp('site', { 'index.html': '<h1>x</h1>', 'tools/package.json': { name: 'tools', dependencies: { next: '15' } } });
  assert.equal(detectProject(single).framework, 'Static site');
});

test('a new live address clears Pulse’s answer from the old one', () => {
  const s = newState();
  s.liveUrl = 'https://me.github.io';
  s.pulse = { latest: { at: '2026-11-29T22:30:00Z', uptime: { up: false, status: 404 }, stripe: { mrr: 0 } }, history: [] };
  s.liveUrl = 'https://me.github.io/streak/';
  liveAddressChanged(s, 'https://me.github.io');
  assert.equal(s.pulse.latest.uptime, undefined);
  assert.deepEqual(s.pulse.latest.stripe, { mrr: 0 }, 'the rest of Pulse stays');
});
