// Fixes from the 30 November 2026 live check: a self-hosted assistant like
// the real Jarvis is read as the owner's own (its chat isn't people posting,
// its passphrase locks it), the CI check counts only the branch that ships,
// and an app that sells through the stores isn't asked to activate Stripe.
// No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-livecheck-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';
for (const k of ['STRIPE_SECRET_KEY', 'VERCEL_TOKEN', 'GITHUB_TOKEN']) delete process.env[k];

const state = await import('../lib/state.mjs');
const { runVerify } = await import('../lib/verify.mjs');
const { walk } = await import('../lib/scan.mjs');
const { checklistFor } = await import('../lib/catalog.mjs');
const { featuresOf } = await import('../lib/profile.mjs');

function makeApp(name, files) {
  const dir = path.join(tmp, name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return dir;
}

// The real Jarvis's shape: a Fastify server and a Vite web app in workspaces,
// a chat screen whose other side is the assistant (driven through a CLI, so
// no AI library), a bcrypt passphrase, SQLite, reached over Tailscale.
const SELF_HOSTED = {
  'package.json': { name: 'jarvis', private: true, workspaces: ['server', 'web'] },
  'README.md': '# JARVIS v2\n\nA voice and text assistant that runs on one always-on Linux box, drives real coding sessions on your Claude plan, and costs $0 on top of that plan.\n',
  '.env.example': 'PORT=8080\nHOST=127.0.0.1\nJARVIS_PASSPHRASE_HASH=\nSESSION_SECRET=\nJARVIS_PUBLIC_URL=https://jarvis.example.ts.net\n',
  'server/package.json': { name: 'server', scripts: { dev: 'tsx watch src/index.ts' }, dependencies: { fastify: '5', '@fastify/cookie': '11', bcryptjs: '3', 'better-sqlite3': '12' } },
  'server/src/auth.ts': "import bcrypt from 'bcryptjs';\nexport async function login(pass: string, hash: string) {\n  const ok = hash !== '' && pass !== '' && (await bcrypt.compare(pass, hash));\n  return ok;\n}\n",
  'server/src/app.ts': "import Fastify from 'fastify';\nexport const app = Fastify();\napp.get('/api/health', async () => ({ ok: true }));\n",
  'web/package.json': { name: 'web', dependencies: { react: '19', 'react-dom': '19', vite: '6' } },
  'web/index.html': '<!doctype html><title>JARVIS</title><div id="root"></div>',
  'web/src/chat/ChatScreen.tsx': 'export function ChatScreen() { return <main />; }\n',
  'web/src/chat/store.ts': "export type Item = { role: 'user' | 'assistant'; text: string };\nexport function add(list: Item[], text: string) { return [...list, { role: 'assistant', text }]; }\n",
  'scripts/smoke.ts': "const pass = process.env.JARVIS_PASSPHRASE;\nconsole.log(!!pass);\n",
};

test('a self-hosted assistant with a passphrase is read as just for its owner, and its chat isn’t people posting', () => {
  const s = state.initProject(makeApp('jarvis-selfhosted', SELF_HOSTED));
  const p = state.summarize(s).profile;
  assert.equal(p.audience.value, 'personal', JSON.stringify(p.audience));
  assert.match(p.audience.why, /README says it’s for you/);
  const f = Object.fromEntries(p.features.map((x) => [x.id, x]));
  assert.equal(f.community.on, false, 'a chat with the assistant isn’t people posting for others');
  assert.equal(f.community.suggest, false);
  assert.equal(f.email.on, false, 'no password reset emails for an app just for you');
  assert.equal(f.accounts.on, true);
  assert.equal(f.accounts.why, 'Password sign-in (bcryptjs) is in the code');
  assert.doesNotMatch(p.looksLike, /community/);
});

test('a chat folder in an app for other people still hints that people post', () => {
  const s = state.initProject(makeApp('team-chat', {
    'package.json': { name: 'team-chat', dependencies: { next: '15', react: '19' } },
    'app/chat/page.tsx': 'export default function Chat() { return <ul />; }\n',
    'app/chat/messages.ts': "export type Message = { author: string; text: string };\n",
  }));
  const f = Object.fromEntries(state.summarize(s).profile.features.map((x) => [x.id, x]));
  assert.equal(f.community.on, true);
});

test('the passphrase check is the proof that only the owner can open it, and an app just for you has no account deletion check', async () => {
  const dir = makeApp('jarvis-lock', SELF_HOSTED);
  const s = state.initProject(dir);
  const ids = checklistFor(s.platforms, featuresOf(s)).map((c) => c.id);
  assert.ok(ids.includes('ai-lock'), 'a personal web app with data gets the lock check');
  assert.ok(!ids.includes('auth-delete'), 'nobody else has an account to delete');
  const [r] = await runVerify(s, { env: {}, files: walk(dir), only: ['ai-lock'], fetch: async () => new Response('', { status: 404 }) });
  assert.equal(r.ok, true, r.detail);
  assert.match(r.detail, /^server\/src\/auth\.ts:3 checks who's asking/, 'the check itself, not a script that reads the setting');
});

test('Tests run before anything ships: only runs on the branch that ships count', async () => {
  const dir = makeApp('ci-branch', { 'index.html': '<h1>x</h1>', '.github/workflows/ci.yml': 'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n' });
  const s = { ...state.initProject(dir), source: { type: 'github', fullName: 'me/streak', ref: 'main' } };
  let runs = [];
  const asked = [];
  const fetch = async (url) => {
    asked.push(String(url));
    // GitHub filters by branch when asked.
    const b = new URL(url).searchParams.get('branch');
    return String(url).includes('/actions/runs') ? Response.json({ workflow_runs: runs.filter((w) => !b || w.head_branch === b) }) : new Response('', { status: 404 });
  };
  const check = async (st = s) => (await runVerify(st, { env: { GITHUB_TOKEN: 'gho_x' }, only: ['ci-tests'], fetch, repo: 'me/streak', files: [] }))[0];

  // CI only ran on an unmerged pull request's branch.
  runs = [{ name: 'CI', event: 'push', head_branch: 'liftoff/launch-1', path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success' }];
  let r = await check();
  assert.equal(r.ok, false);
  assert.equal(r.detail, 'no workflow runs on main yet: "CI" only ran on liftoff/launch-1, so merge it first');
  assert.ok(asked.some((u) => u.includes('/actions/runs?') && u.includes('branch=main')), 'asks GitHub for that branch’s runs');

  runs = [{ name: 'CI', event: 'push', head_branch: 'main', path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success' }];
  r = await check();
  assert.equal(r.ok, true);
  assert.equal(r.detail, 'latest run "CI" on main passed');

  // No source branch: the repo's default branch.
  const { source, ...plain } = s;
  const withDefault = async (url) => (String(url) === 'https://api.github.com/repos/me/streak' ? Response.json({ default_branch: 'trunk' }) : fetch(url));
  runs = [{ name: 'CI', event: 'push', head_branch: 'trunk', status: 'completed', conclusion: 'failure' }];
  r = (await runVerify(plain, { env: { GITHUB_TOKEN: 'gho_x' }, only: ['ci-tests'], fetch: withDefault, repo: 'me/streak', files: [] }))[0];
  assert.equal(r.detail, 'latest run "CI" on trunk failure');
});

test('an app that sells only through the stores isn’t asked to activate Stripe', () => {
  const mobile = {
    'package.json': { name: 'medhelp', dependencies: { expo: '52', 'react-native': '0.76', 'react-dom': '19', 'react-native-web': '0.19', 'expo-iap': '2' } },
    'app.json': { expo: { slug: 'medhelp', platforms: ['ios', 'android', 'web'] } },
  };
  const s = state.initProject(makeApp('iap-only', mobile));
  const sum = state.summarize(s);
  assert.equal(featuresOf(s).payments, true, 'it takes payments');
  const keys = s.tasks.filter((t) => t.key && !t.done).map((t) => t.key);
  assert.ok(!keys.includes('stripe-activate'), keys.join(', '));
  assert.ok(!sum.tasks.some((t) => /Stripe/.test(t.title)), 'no Stripe to-do shown');

  // With Stripe in the code too, the Stripe paperwork is back.
  const both = state.initProject(makeApp('iap-and-stripe', { ...mobile, 'package.json': { ...mobile['package.json'], name: 'both', dependencies: { ...mobile['package.json'].dependencies, '@stripe/stripe-react-native': '0.38' } } }));
  assert.ok(both.tasks.some((t) => t.key === 'stripe-activate' && !t.done));
});

// ---------- round 1 of the live check loop (30 Nov 2026) ----------

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const boardJs = fs.readFileSync(path.join(ROOT, 'dashboard/board.js'), 'utf8');
const cloudJs = fs.readFileSync(path.join(ROOT, 'cloud/public/cloud.js'), 'utf8');
const fnOf = (src, name) => src.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\s*\\}\\n`))?.[0] || assert.fail(`no ${name}`);

test('the Blocks release tick on a new to-do survives the refresh every few seconds', () => {
  const card = fnOf(boardJs, 'needsYouCard');
  // Kept in state and drawn from it, so a background redraw can't clear it.
  assert.match(card, /type: 'checkbox', name: 'blocks', checked: !!state\.taskBlocks\[app\.slug\], onchange: \(e\) => \{ state\.taskBlocks\[app\.slug\] = e\.currentTarget\.checked; \}/);
  assert.match(card, /const blocksRelease = f\.blocks\.checked;\n\s*state\.taskBlocks\[app\.slug\] = false;/);
  assert.match(boardJs, /taskLen: \{\}, taskBlocks: \{\}/);
});

test('two apps with one name say where each came from on their cards', () => {
  const card = fnOf(boardJs, 'appCard');
  assert.match(card, /state\.apps\.some\(\(o\) => o\.slug !== a\.slug && o\.name === a\.name\) \? hook\('appSource', a\) \|\| a\.root : null/);
  assert.match(card, /from \? `\$\{sub\} · \$\{from\}` : sub/);
});

test('a Service details value the server turns down stays marked, with why, next to what was typed', () => {
  const card = cloudJs.slice(cloudJs.indexOf('function serviceSettingsCard('), cloudJs.indexOf('function removeCard('));
  assert.match(card, /C\.svcErr\[errKey\(k\)\] = \{ message: e\.message, value \};/);
  assert.match(card, /'aria-invalid': C\.svcErr\[errKey\(k\)\] \? 'true' : null/);
  assert.match(card, /value: C\.svcErr\[errKey\(k\)\] \? C\.svcErr\[errKey\(k\)\]\.value : app\.config\[k\] \|\| ''/);
  assert.match(card, /value\.trim\(\) \? `Saved \$\{k\}` : `Cleared \$\{k\}`/);
});

test('a static site with no build step needs no source maps: crash reports point at its own lines', async () => {
  const plain = makeApp('plain-static', { 'index.html': '<!doctype html><title>Mini</title><script src="app.js"></script>', 'app.js': 'console.log(1)\n' });
  const s = state.initProject(plain);
  assert.equal(s.framework, 'Static site');
  let [r] = await runVerify(s, { env: {}, files: walk(plain), only: ['crash-sourcemaps'], fetch: async () => new Response('', { status: 404 }) });
  assert.equal(r.ok, true, r.detail);
  assert.match(r.detail, /nothing is bundled or minified/);
  // One that builds with Vite still needs them uploaded.
  const built = makeApp('vite-static', { 'index.html': '<!doctype html><title>Mini</title>', 'package.json': { name: 'v', scripts: { build: 'vite build' } }, 'vite.config.js': 'export default {}\n' });
  const sb = { ...state.initProject(built), framework: 'Static site' };
  [r] = await runVerify(sb, { env: {}, files: walk(built), only: ['crash-sourcemaps'], fetch: async () => new Response('', { status: 404 }) });
  assert.equal(r.ok, false);
});

test('a README that says it’s for my own use reads as just for you', () => {
  const s = state.initProject(makeApp('focus-timer', { 'index.html': '<!doctype html><title>Focus Timer</title><p>A timer I use for my own study sessions.</p>', 'README.md': '# Focus Timer\n\nA small timer, just for my own study sessions.\n' }));
  const a = state.summarize(s).profile.audience;
  assert.equal(a.value, 'personal', JSON.stringify(a));
});

// ---------- from taking a test app to 100 (1 December 2026) ----------

const CI_YML = `name: CI
on:
  push:
  pull_request:
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: node --check app.js
  deploy:
    if: github.ref == 'refs/heads/main' && github.event_name == 'push'
    needs: [test]
    runs-on: ubuntu-latest
    steps:
      - run: npx vercel@latest deploy --prod --yes --token "\${{ secrets.VERCEL_TOKEN }}"
`;
const UPTIME_YML = `name: Uptime
on:
  schedule:
    - cron: '*/10 * * * *'
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - run: curl -fsS https://focus.example.com/health.json
      - name: Alert Slack
        if: failure()
        env:
          SLACK_WEBHOOK_URL: \${{ secrets.SLACK_WEBHOOK_URL }}
        run: |
          [ -z "$SLACK_WEBHOOK_URL" ] && exit 0
          curl -s -X POST "$SLACK_WEBHOOK_URL"
`;
const focusApp = (name) => makeApp(name, {
  'index.html': '<!doctype html><title>Focus Timer</title><script src="app.js"></script>',
  'app.js': 'console.log(1)\n',
  'README.md': '# Focus Timer\n\nA timer just for my own study sessions.\n',
  '.github/workflows/ci.yml': CI_YML,
  '.github/workflows/liftoff-uptime.yml': UPTIME_YML,
});

test('a deploy job that runs only on main counts as deploying main', async () => {
  const dir = focusApp('focus-deploy');
  const s = state.initProject(dir);
  const [r] = await runVerify(s, { env: {}, files: walk(dir), only: ['ci-deploy'], fetch: async () => new Response('', { status: 404 }) });
  assert.equal(r.ok, true, r.detail);
  assert.match(r.detail, /ci\.yml deploys main to production/);
});

test('a secret a workflow only uses when it is set (Slack in the uptime check) is optional', async () => {
  const dir = focusApp('focus-secrets');
  const s = state.initProject(dir);
  const fetch = async (url) => (String(url).includes('/actions/secrets') ? Response.json({ secrets: [{ name: 'VERCEL_TOKEN' }] }) : String(url).includes('organization-secrets') ? Response.json({ secrets: [] }) : new Response('', { status: 404 }));
  let [r] = await runVerify(s, { env: { GITHUB_TOKEN: 'gho_x' }, repo: 'me/focus', files: walk(dir), only: ['ci-secrets'], fetch });
  assert.equal(r.ok, true, r.detail);
  assert.equal(r.detail, 'no keys in the repo; the 1 secret the workflows need is set in GitHub, and SLACK_WEBHOOK_URL is optional and not set');
  // A secret used without a guard still has to be set.
  const fetch2 = async (url) => (String(url).includes('/actions/secrets') ? Response.json({ secrets: [] }) : String(url).includes('organization-secrets') ? Response.json({ secrets: [] }) : new Response('', { status: 404 }));
  [r] = await runVerify(s, { env: { GITHUB_TOKEN: 'gho_x' }, repo: 'me/focus', files: walk(dir), only: ['ci-secrets'], fetch: fetch2 });
  assert.equal(r.ok, false);
  assert.match(r.detail, /VERCEL_TOKEN/);
  assert.doesNotMatch(r.detail, /SLACK_WEBHOOK_URL/);
});

test('a static site with no package list installs no packages', async () => {
  const dir = focusApp('focus-deps');
  const s = state.initProject(dir);
  const [r] = await runVerify(s, { env: {}, files: walk(dir), only: ['sec-deps'], fetch: async () => new Response('', { status: 404 }) });
  assert.equal(r.ok, true, r.detail);
  assert.match(r.detail, /installs no packages/);
});

test('Sentry alerts are found on organizations without project rules (the newer alert workflows)', async () => {
  const dir = focusApp('focus-sentry');
  const s = { ...state.initProject(dir), config: { 'sentry.org': 'acme', 'sentry.project': 'focus' } };
  const routes = {
    '/api/0/projects/acme/focus/rules/': new Response('', { status: 404 }),
    '/api/0/projects/acme/focus/': Response.json({ id: '45', slug: 'focus' }),
    '/api/0/organizations/acme/detectors/': Response.json([{ id: '1', type: 'error', workflowIds: [] }, { id: '2', type: 'issue_stream', workflowIds: ['77'] }]),
    '/api/0/organizations/acme/workflows/': Response.json([{ id: '77', enabled: true }, { id: '88', enabled: true }]),
  };
  const asked = [];
  const fetch = async (url) => { const u = new URL(url); asked.push(u.pathname + u.search); return (routes[u.pathname] || new Response('', { status: 404 })).clone(); };
  const by = Object.fromEntries((await runVerify(s, { env: { SENTRY_AUTH_TOKEN: 'sntrys_x' }, files: walk(dir), only: ['crash-alerts', 'mon-alerts'], fetch })).map((r) => [r.id, r]));
  assert.equal(by['crash-alerts'].ok, true, by['crash-alerts'].detail);
  assert.equal(by['crash-alerts'].detail, '1 alert rule', 'only the workflow on this project’s detectors');
  assert.ok(asked.includes('/api/0/organizations/acme/detectors/?project=45'));
  assert.equal(by['mon-alerts'].ok, true, by['mon-alerts'].detail);
  assert.match(by['mon-alerts'].detail, /liftoff-uptime\.yml checks the site on a schedule.*Sentry has 1 alert rule/);
});

test('a CI run from a workflow the repo no longer has doesn’t count, and an unused Supabase project proves nothing', async () => {
  const dir = makeApp('ci-gone', { 'index.html': '<h1>x</h1>' });
  const s = state.initProject(dir);
  const fetch = async (url) => (String(url).includes('/actions/runs') ? Response.json({ workflow_runs: [{ name: 'CI', event: 'push', head_branch: 'main', path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success' }] }) : new Response('', { status: 404 }));
  let [r] = await runVerify(s, { env: { GITHUB_TOKEN: 'gho_x' }, only: ['ci-tests'], fetch, repo: 'me/x', files: walk(dir) });
  assert.equal(r.ok, false);
  assert.match(r.detail, /no CI workflow in \.github\/workflows now/);

  // Supabase connected, one project in the account, but the app's code has no Supabase.
  const app = { ...state.initProject(makeApp('no-supa', { 'package.json': { name: 'n', dependencies: { next: '15', react: '19' } } })), profile: { set: { database: true, accounts: true } } };
  const asked = [];
  const supaFetch = async (url) => { asked.push(String(url)); return String(url).endsWith('/v1/projects') ? Response.json([{ ref: 'someoneelse', status: 'ACTIVE_HEALTHY' }]) : Response.json([]); };
  const by = Object.fromEntries((await runVerify(app, { env: { SUPABASE_ACCESS_TOKEN: 'sbp_x' }, only: ['sec-rls', 'sec-backup'], uses: { database: 'supabase' }, fetch: supaFetch, files: walk(app.root) })).map((x) => [x.id, x]));
  for (const id of ['sec-rls', 'sec-backup']) {
    assert.equal(by[id].ok, null, `${id}: ${by[id].detail}`);
    assert.match(by[id].detail, /no Supabase in the app's code yet/);
  }
  assert.ok(!asked.some((u) => u.includes('someoneelse')), 'another app’s project isn’t read');
});
