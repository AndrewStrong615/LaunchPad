// The checks that used to be the owner's own: what Liftoff now proves on the
// live site, in the code, in the services the app runs on and in the app
// stores, and the few that stay the owner's. No network: fetch, DNS and
// Google's token endpoint are faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-checks-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';

const { checklistFor } = await import('../lib/catalog.mjs');
const { ALL_FEATURES } = await import('../lib/profile.mjs');
const { canProve, runVerify } = await import('../lib/verify.mjs');
const { walk } = await import('../lib/scan.mjs');
const { ascToken } = await import('../lib/checks-stores.mjs');

function makeApp(name, files) {
  const dir = path.join(tmp, name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  return dir;
}

// Routes match on "METHOD url-prefix" (or "METHOD url$" for that URL only); the longest wins.
function fakeFetch(routes, calls = []) {
  return async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    calls.push({ method, url: String(url), headers: opts.headers || {}, body: opts.body });
    const key = Object.keys(routes).filter((k) => {
      const [m, prefix] = k.split(' ');
      return m === method && (prefix.endsWith('$') ? String(url) === prefix.slice(0, -1) : String(url).startsWith(prefix));
    }).sort((a, b) => b.length - a.length)[0];
    if (!key) return new Response('not found', { status: 404 });
    const r = routes[key];
    const v = typeof r === 'function' ? r(url, opts) : r;
    if (v instanceof Response) return v.clone();
    if (typeof v === 'string') return new Response(v, { status: 200, headers: { 'content-type': 'text/html' } });
    return new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

const ALL_ON = { payments: true, accounts: true, database: true, email: true, ai: true, uploads: true, community: true };
const appState = (dir, extra = {}) => ({
  root: dir,
  name: 'Sproutly',
  slug: 'sproutly',
  framework: 'Next.js',
  platforms: ['web'],
  integrations: {},
  auth: null,
  payments: ['stripe'],
  steps: {},
  checklist: {},
  config: {},
  deploys: [],
  tasks: [],
  log: [],
  liveUrl: null,
  profile: { set: ALL_ON },
  ...extra,
});
const run = async (s, only, opts = {}) => Object.fromEntries((await runVerify(s, { env: {}, files: walk(s.root), only, fetch: fakeFetch({}), repo: null, ...opts })).map((r) => [r.id, r]));

// ---------- which checks Liftoff proves ----------

test('almost every check on a web app is now proven by Liftoff; a few stay the owner’s', () => {
  const s = appState(tmp, { auth: 'supabaseAuth', liveUrl: 'https://sproutly.vercel.app' });
  const own = checklistFor(['web'], ALL_FEATURES).filter((c) => !canProve(s, c.id, { browser: true, stripeConnected: true })).map((c) => c.id);
  // The payment webhook checks are proven by the code scan (lib/money.mjs), not by verify.
  assert.deepEqual(own.filter((id) => !/^pay-hook-/.test(id)), ['sec-spend', 'sec-confirm']);

  const mobile = appState(tmp, { platforms: ['ios', 'android'], framework: 'Expo', auth: 'supabaseAuth', payments: ['revenuecat'] });
  const mine = checklistFor(['ios', 'android'], ALL_FEATURES).filter((c) => !canProve(mobile, c.id)).map((c) => c.id);
  for (const id of ['ios-nutrition', 'ios-iap-review', 'play-data-safety', 'play-content', 'play-target', 'play-testers', 'beta-android-signing', 'sec-spend', 'sec-confirm']) assert.ok(mine.includes(id), `${id} stays the owner's`);
  for (const id of ['beta-ios', 'beta-ios-testers', 'ios-listing', 'ios-screens', 'ios-age', 'ios-privacy-url', 'beta-android', 'play-listing', 'play-listing-upload', 'play-delete', 'pay-restore', 'auth-apple', 'ci-versioning', 'grow-review']) assert.ok(!mine.includes(id), `${id} is proven`);
});

test('a check is proven only where Liftoff can read it: the host, the sign-in service, the test browser', () => {
  const s = appState(tmp);
  assert.equal(canProve(s, 'host-env'), false, 'no known host yet');
  assert.equal(canProve({ ...s, liveUrl: 'https://sproutly.vercel.app' }, 'host-env'), true);
  assert.equal(canProve({ ...s, integrations: { netlify: true } }, 'host-previews'), true);
  assert.equal(canProve({ ...s, integrations: { cloudflare: true } }, 'ci-deploy'), false, 'Cloudflare: the owner’s');
  assert.equal(canProve(s, 'auth-signin'), false, 'Auth.js keeps users in the app’s own database');
  assert.equal(canProve({ ...s, auth: 'clerk' }, 'auth-signin'), true);
  assert.equal(canProve(s, 'auth-signin', { browser: true, stripeConnected: true }), true, 'the purchase test signs up');
  assert.equal(canProve(s, 'pay-entitlement'), false);
  assert.equal(canProve(s, 'pay-entitlement', { browser: true, stripeConnected: true }), true);
  assert.equal(canProve(s, 'email-flows', { uses: { email: 'mailgun-own' } }), false, 'a service of the user’s own');
  assert.equal(canProve(s, 'crash-sourcemaps', { uses: { crashes: 'bugsnag' } }), false);
});

// ---------- the code ----------

const GOOD = {
  'package.json': { name: 'sproutly', dependencies: { next: '15', stripe: '17', 'posthog-js': '1', '@upstash/ratelimit': '2', openai: '5', '@sentry/nextjs': '9' } },
  'next.config.mjs': "import { withSentryConfig } from '@sentry/nextjs';\nexport default withSentryConfig({});\n",
  'app/api/chat/route.ts': [
    "import OpenAI from 'openai';",
    "import { limit } from '@/lib/limits';",
    'export const maxDuration = 30;',
    'export async function POST(req) {',
    '  await limit(req);',
    '  try {',
    '    const r = await new OpenAI().responses.create({ model: "gpt-5", input: "hi" });',
    '    return Response.json(r);',
    '  } catch (e) { return new Response("AI is busy", { status: 503 }); }',
    '}',
  ].join('\n'),
  'lib/limits.ts': "import { Ratelimit } from '@upstash/ratelimit';\nexport const limit = (req) => new Ratelimit({}).limit(req.userId);\n",
  'app/api/account/route.ts': "export async function DELETE() { await supabase.auth.admin.deleteUser(user.id); }\n",
  'app/api/uploadthing/core.ts': "import { createUploadthing } from 'uploadthing/next';\nconst f = createUploadthing();\nexport const router = { photo: f({ image: { maxFileSize: '4MB' } }) };\n",
  'app/api/posts/route.ts': "const flagged = await openai.moderations.create({ input });\nexport async function DELETE() { await deletePost(id); }\nexport async function PATCH() { await banUser(id); }\n",
  'components/PostMenu.tsx': "'use client';\nexport function PostMenu() { return <><button onClick={() => reportPost(id)}>Report</button><button onClick={() => blockUser(id)}>Block</button></>; }\n",
  'components/Footer.tsx': "'use client';\nexport const Footer = () => <a href=\"mailto:help@sproutly.app?subject=Feedback\">Send feedback</a>;\n",
  'components/Chat.tsx': "'use client';\nimport { useChat } from '@ai-sdk/react';\nexport const Chat = () => { posthog.identify(user.id); posthog.capture('activated'); return null; };\n",
  'launch/product-hunt.md': `# Product Hunt\n\n${'Sproutly plans your garden. '.repeat(10)}`,
  'launch/posts.md': `# Posts\n\n${'A thread about Sproutly. '.repeat(10)}`,
  'launch/press-kit.md': `# Press kit\n\n${'Sproutly is a garden planner. '.repeat(10)}`,
  '.github/workflows/ci.yml': 'name: CI\non:\n  push:\n    branches: [main]\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    env:\n      STRIPE_SECRET_KEY: ${{ secrets.STRIPE_TEST_KEY }}\n    steps:\n      - run: npm test\n',
  '.gitignore': 'node_modules\n.env*\n',
};

test('the code proves account deletion, AI on the server with limits, uploads, moderation, feedback, the launch kit and more', async () => {
  const dir = makeApp('good', GOOD);
  const s = appState(dir, { auth: 'supabaseAuth', source: { type: 'github' } });
  const by = await run(s, ['pay-sdk', 'ana-sdk', 'ci-workflow', 'auth-delete', 'ai-server', 'ai-limits', 'ai-errors', 'sec-rate', 'up-limits', 'up-private', 'ugc-report', 'ugc-filter', 'ugc-remove', 'grow-feedback', 'grow-kit', 'crash-sourcemaps', 'ci-secrets', 'ana-identify', 'grow-activation']);
  for (const [id, r] of Object.entries(by)) assert.equal(r.ok, true, `${id}: ${r.detail}`);
  assert.match(by['pay-sdk'].detail, /Stripe in the code/);
  assert.match(by['ana-sdk'].detail, /PostHog/);
  assert.match(by['auth-delete'].detail, /app\/api\/account\/route\.ts:1/);
  assert.match(by['ai-limits'].detail, /check a limit/);
  assert.match(by['ai-errors'].detail, /handle errors and have a time limit/);
  assert.match(by['grow-kit'].detail, /launch\/press-kit\.md/);
  assert.match(by['crash-sourcemaps'].detail, /next\.config\.mjs/);
  assert.match(by['ci-secrets'].detail, /no keys in the repo; the workflows read 1 secret from GitHub/);

  // With GitHub connected, the secrets the workflows use must be set there, and the workflow must have run.
  const gh = fakeFetch({
    'GET https://api.github.com/repos/me/sproutly/actions/secrets': { secrets: [{ name: 'OTHER' }] },
    'GET https://api.github.com/repos/me/sproutly/actions/runs': { total_count: 0, workflow_runs: [] },
  });
  const r = await run(s, ['ci-secrets', 'ci-workflow'], { env: { GITHUB_TOKEN: 'gho_x' }, repo: 'me/sproutly', fetch: gh });
  assert.equal(r['ci-secrets'].ok, false);
  assert.match(r['ci-secrets'].detail, /use STRIPE_TEST_KEY, but GitHub has no secret by that name/);
  assert.equal(r['ci-workflow'].ok, false);
  assert.match(r['ci-workflow'].detail, /hasn't run on a push yet/);
});

test('the code catches AI keys in the app, public uploads, missing limits and keys in the repo', async () => {
  const dir = makeApp('bad', {
    'package.json': { name: 'oops', dependencies: { next: '15', openai: '5' } },
    'components/Ask.tsx': "'use client';\nimport OpenAI from 'openai';\nconst ai = new OpenAI({ apiKey: process.env.NEXT_PUBLIC_OPENAI_API_KEY, dangerouslyAllowBrowser: true });\n",
    'app/api/ask/route.ts': "import OpenAI from 'openai';\nexport async function POST() { return Response.json(await new OpenAI().responses.create({})); }\n",
    'app/api/upload/route.ts': "import { PutObjectCommand } from '@aws-sdk/client-s3';\nawait s3.send(new PutObjectCommand({ Bucket: 'docs', Key: k, Body: file, ACL: 'public-read' }));\n",
    'components/Login.tsx': "'use client';\nexport const Login = () => supabase.auth.signInWithOAuth({ provider: 'google' });\n",
    '.env': 'STRIPE_SECRET_KEY=sk_test_1234567890abcdefghij\n',
  });
  const s = appState(dir, { source: { type: 'github' } });
  const by = await run(s, ['ai-server', 'ai-limits', 'ai-errors', 'sec-rate', 'up-limits', 'up-private', 'auth-delete', 'ci-secrets', 'ugc-report', 'grow-kit', 'ana-sdk']);
  for (const id of Object.keys(by)) assert.equal(by[id].ok, false, `${id} should fail: ${by[id].detail}`);
  assert.match(by['ai-server'].detail, /components\/Ask\.tsx calls the AI from the app/);
  assert.match(by['ai-server'].detail, /puts an AI key in a public variable/);
  assert.match(by['ai-limits'].detail, /no per-person limit found in app\/api\/ask\/route\.ts/);
  assert.match(by['ai-errors'].detail, /doesn't catch AI errors; .* has no time limit/);
  assert.match(by['up-private'].detail, /app\/api\/upload\/route\.ts:2 makes uploads public/);
  assert.match(by['up-limits'].detail, /no size limit/);
  assert.match(by['ci-secrets'].detail, /^\.env is in the repo/);
  assert.match(by['grow-kit'].detail, /no launch kit in launch\/ yet/);

  // A zip upload's .env counts only when .gitignore wouldn't keep it out.
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env\n');
  const zip = await run({ ...s, source: { type: 'zip' } }, ['ci-secrets']);
  assert.equal(zip['ci-secrets'].ok, true, zip['ci-secrets'].detail);
});

test('an app with no AI or upload code yet waits instead of failing', async () => {
  const dir = makeApp('plain', { 'package.json': { name: 'plain', dependencies: { next: '15' } }, 'app/page.tsx': 'export default () => <h1>Hi</h1>;\n' });
  const by = await run(appState(dir), ['ai-server', 'ai-limits', 'up-limits', 'up-private']);
  for (const r of Object.values(by)) assert.equal(r.ok, null, r.detail);
  assert.match(by['ai-server'].detail, /no AI calls in the code yet/);
});

test('mobile code: restore purchases, Sign in with Apple next to Google, build numbers, the review prompt', async () => {
  const files = {
    'package.json': { name: 'garden', dependencies: { expo: '53', 'react-native-purchases': '8', 'expo-store-review': '8' } },
    'app.json': { expo: { name: 'Garden', ios: { bundleIdentifier: 'app.garden.ios' }, android: { package: 'app.garden' } } },
    'eas.json': { build: { production: { autoIncrement: true } } },
    'app/paywall.tsx': "import Purchases from 'react-native-purchases';\nexport const restore = () => Purchases.restorePurchases();\n",
    'app/done.tsx': "import * as StoreReview from 'expo-store-review';\nStoreReview.requestReview();\n",
    'app/login.tsx': "import { GoogleSignin } from '@react-native-google-signin/google-signin';\nimport * as AppleAuthentication from 'expo-apple-authentication';\n",
  };
  const dir = makeApp('garden', files);
  const s = appState(dir, { platforms: ['ios', 'android'], framework: 'Expo', payments: ['revenuecat'] });
  let by = await run(s, ['pay-restore', 'auth-apple', 'ci-versioning', 'grow-review', 'pay-sdk', 'pay-portal']);
  for (const [id, r] of Object.entries(by)) assert.equal(r.ok, true, `${id}: ${r.detail}`);
  assert.match(by['pay-portal'].detail, /App Store and Google Play/);

  fs.writeFileSync(path.join(dir, 'app/login.tsx'), "import { GoogleSignin } from '@react-native-google-signin/google-signin';\n");
  fs.writeFileSync(path.join(dir, 'eas.json'), '{}');
  by = await run(s, ['auth-apple', 'ci-versioning']);
  assert.equal(by['auth-apple'].ok, false);
  assert.match(by['auth-apple'].detail, /no Sign in with Apple/);
  assert.equal(by['ci-versioning'].ok, false);
});

// ---------- the live site ----------

const HOME = `<!doctype html><html><head><title>Sproutly</title></head><body>
<h1>Plan your garden</h1><p>${'Sproutly helps you plan beds, sow on time and harvest more. '.repeat(5)}</p>
<a href="/signup" class="btn">Get started</a>
<form action="/api/waitlist"><input type="email" name="email"><button>Join</button></form>
<footer><a href="mailto:support@sproutly.app">support@sproutly.app</a> <a href="/terms">Terms</a> <a href="/privacy">Privacy</a></footer>
<p>By signing up you agree to our Terms.</p></body></html>`;
const TERMS = `<html><body><h1>Terms</h1><p>${'You agree to use Sproutly fairly. '.repeat(8)} You may not post abusive or hateful content or harass others.</p></body></html>`;
const DELETE = `<html><body><h1>Delete your account</h1><p>${'To delete your account and its data, email us or use Settings. '.repeat(4)}</p></body></html>`;

test('the live site proves support, the main button, email capture, terms against abuse and the deletion page', async () => {
  const dir = makeApp('site', { 'package.json': { name: 'site', dependencies: { next: '15' } } });
  const s = appState(dir, { liveUrl: 'https://sproutly.app', platforms: ['web', 'android'] });
  const routes = {
    'GET https://sproutly.app/$': HOME,
    'GET https://sproutly.app/signup': '<html><body><h1>Sign up</h1></body></html>',
    'GET https://sproutly.app/terms': TERMS,
    'GET https://sproutly.app/delete-account': DELETE,
  };
  const mx = [];
  const resolveMx = async (d) => (mx.push(d), d === 'sproutly.app' ? [{ exchange: 'mx.sproutly.app', priority: 10 }] : []);
  let by = await run(s, ['land-support', 'land-cta', 'land-capture', 'ugc-terms', 'play-delete'], { fetch: fakeFetch(routes), resolveMx });
  for (const [id, r] of Object.entries(by)) assert.equal(r.ok, true, `${id}: ${r.detail}`);
  assert.match(by['land-support'].detail, /support@sproutly\.app is on the site, and sproutly\.app accepts mail/);
  assert.deepEqual(mx, ['sproutly.app']);
  assert.match(by['land-cta'].detail, /“Get started” leads to \/signup, which loads/);
  assert.match(by['play-delete'].detail, /\/delete-account/);

  // A broken button, an inbox domain with no mail server, no form, terms that don't ban abuse.
  const bare = `<html><body><h1>Sproutly</h1><p>${'Words about gardens. '.repeat(20)}</p><a href="/signup">Sign up</a><a href="mailto:hi@sproutly.dev">Email</a></body></html>`;
  by = await run(s, ['land-support', 'land-cta', 'land-capture', 'ugc-terms', 'play-delete'], {
    fetch: fakeFetch({ 'GET https://sproutly.app/$': bare, 'GET https://sproutly.app/terms': `<html><body>${'Plain terms. '.repeat(30)}</body></html>` }),
    resolveMx,
  });
  for (const r of Object.values(by)) assert.equal(r.ok, false, r.detail);
  assert.match(by['land-support'].detail, /hi@sproutly\.dev is on the site, but sproutly\.dev has no mail server/);
  assert.match(by['land-cta'].detail, /“Sign up” leads to \/signup, which answered 404/);
  assert.match(by['ugc-terms'].detail, /don't ban abuse, and sign-up doesn't ask people to agree/);

  const none = await run({ ...s, liveUrl: null }, ['land-support']);
  assert.equal(none['land-support'].ok, null);
  assert.equal(none['land-support'].detail, 'no live URL recorded yet');
});

test('a page drawn in the browser is read through its scripts', async () => {
  const dir = makeApp('spa', { 'package.json': { name: 'spa', dependencies: { vite: '6', react: '19' } } });
  const s = appState(dir, { framework: 'Vite', liveUrl: 'https://spa.app' });
  const shell = '<!doctype html><html><head><title>Spa</title><script type="module" src="/assets/index-abc.js"></script></head><body><div id="root"></div></body></html>';
  const bundle = 'const a=jsx("a",{href:"mailto:help@spa.app",children:"Help"});const i=jsx("input",{type:"email"});';
  const by = await run(s, ['land-support', 'land-capture'], {
    fetch: fakeFetch({ 'GET https://spa.app/': shell, 'GET https://spa.app/assets/index-abc.js': new Response(bundle, { headers: { 'content-type': 'text/javascript' } }) }),
    resolveMx: async () => [{ exchange: 'mx', priority: 1 }],
  });
  assert.equal(by['land-support'].ok, true, by['land-support'].detail);
  assert.equal(by['land-capture'].ok, true, by['land-capture'].detail);
});

// ---------- services ----------

test('Vercel proves the production env vars, previews for pull requests and deploys from main', async () => {
  const dir = makeApp('hosted', { 'package.json': { name: 'hosted', dependencies: { next: '15' } }, '.env.example': 'STRIPE_SECRET_KEY=\nRESEND_API_KEY=\n# comment\nVERCEL_URL=\n' });
  const s = appState(dir, { liveUrl: 'https://sproutly.app', integrations: { vercel: true } });
  const calls = [];
  const routes = (envs, link = { type: 'github', org: 'me', repo: 'sproutly', productionBranch: 'main' }) => fakeFetch({
    'GET https://api.vercel.com/v9/projects?': { projects: [{ id: 'prj_1', name: 'sproutly', targets: { production: { alias: ['sproutly.app'] } } }] },
    'GET https://api.vercel.com/v9/projects/prj_1': { id: 'prj_1', name: 'sproutly', link },
    'GET https://api.vercel.com/v10/projects/prj_1/env': { envs },
    'GET https://api.vercel.com/v6/deployments': { deployments: [] },
  }, calls);
  const env = { VERCEL_TOKEN: 'vercel_x', VERCEL_TEAM_ID: 'team_1' };
  let by = await run(s, ['host-env', 'host-previews', 'ci-deploy'], { env, fetch: routes([{ key: 'STRIPE_SECRET_KEY', target: ['production', 'preview'] }, { key: 'RESEND_API_KEY', target: ['production'] }]) });
  for (const [id, r] of Object.entries(by)) assert.equal(r.ok, true, `${id}: ${r.detail}`);
  assert.match(by['host-env'].detail, /all 2 variables the app needs are set for production in Vercel/);
  assert.ok(calls.every((c) => c.url.includes('teamId=team_1')), 'every call names the team');

  by = await run(s, ['host-env', 'host-previews', 'ci-deploy'], { env, fetch: routes([{ key: 'STRIPE_SECRET_KEY', target: ['preview'] }], null) });
  assert.match(by['host-env'].detail, /RESEND_API_KEY, STRIPE_SECRET_KEY \(preview only\) aren't set for production in Vercel, or they're a locked production secret Vercel hides from Liftoff/);
  assert.equal(by['host-previews'].ok, false);
  assert.equal(by['ci-deploy'].ok, false);
  assert.match(by['ci-deploy'].detail, /link the repo in Vercel/);

  by = await run(s, ['host-env'], { env: {} });
  assert.equal(by['host-env'].detail, 'Vercel not connected');
});

test('a variable the build fills in (next.config env, Vite define) is not one the host needs', async () => {
  const dir = makeApp('built', {
    'package.json': { name: 'built', dependencies: { next: '15' } },
    'next.config.mjs': "export default {\n  env: { NEXT_PUBLIC_APP_VERSION: (process.env.GITHUB_SHA || 'dev').slice(0, 7), 'BUILD_DAY': String(Date.now()) },\n};\n",
    'vite.config.ts': "export default { define: { 'import.meta.env.VITE_BUILT_AT': JSON.stringify(Date.now()) } };\n",
    'app/form.jsx': 'export const v = process.env.NEXT_PUBLIC_APP_VERSION; export const d = process.env.BUILD_DAY; export const b = import.meta.env.VITE_BUILT_AT;',
    'lib/stripe.js': 'export const key = process.env.STRIPE_SECRET_KEY;',
  });
  const s = appState(dir, { liveUrl: 'https://built.vercel.app' });
  const by = await run(s, ['host-env'], {
    env: { VERCEL_TOKEN: 'vercel_x' },
    fetch: fakeFetch({
      'GET https://api.vercel.com/v9/projects?': { projects: [{ id: 'prj_1', name: 'built' }] },
      'GET https://api.vercel.com/v9/projects/prj_1': { id: 'prj_1', name: 'built' },
      'GET https://api.vercel.com/v10/projects/prj_1/env': { envs: [{ key: 'STRIPE_SECRET_KEY', target: ['production'] }] },
    }),
  });
  assert.equal(by['host-env'].ok, true, by['host-env'].detail);
  assert.match(by['host-env'].detail, /all 1 variable the app needs/);
});

test('Netlify: the site serving the live address, its variables and deploy previews', async () => {
  const dir = makeApp('netlify', { 'package.json': { name: 'n', dependencies: { astro: '5' } }, '.env.example': 'API_KEY=\n' });
  const s = appState(dir, { liveUrl: 'https://n.netlify.app' });
  const site = { id: 'site1', name: 'n', account_slug: 'me', ssl_url: 'https://n.netlify.app', build_settings: { repo_url: 'https://github.com/me/n', repo_branch: 'main' } };
  const by = await run(s, ['host-env', 'host-previews', 'ci-deploy'], {
    env: { NETLIFY_AUTH_TOKEN: 'nfp_x' },
    fetch: fakeFetch({ 'GET https://api.netlify.com/api/v1/sites': [site], 'GET https://api.netlify.com/api/v1/accounts/me/env': [{ key: 'API_KEY', values: [{ context: 'all', value: 'x' }] }] }),
  });
  for (const [id, r] of Object.entries(by)) assert.equal(r.ok, true, `${id}: ${r.detail}`);
});

test('sign-ins come from Liftoff’s purchase test, or from Supabase, Clerk or Firebase', async () => {
  const dir = makeApp('auth', { 'package.json': { name: 'a', dependencies: { next: '15' } } });
  const now = Date.now();
  const tested = appState(dir, { proof: { latest: { status: 'passed', endedAt: new Date(now - 86_400_000).toISOString(), steps: [{ name: 'sign-up', ok: true }, { name: 'pro', ok: true }, { name: 'cancel', ok: true, detail: 'Cancelled' }, { name: 'locked', ok: true }] } } });
  let by = await run(tested, ['auth-signin', 'pay-entitlement']);
  assert.equal(by['auth-signin'].ok, true);
  assert.match(by['auth-signin'].detail, /purchase test signed up a new user/);
  assert.equal(by['pay-entitlement'].ok, true);
  assert.match(by['pay-entitlement'].detail, /saw Pro lock again/);
  // The day the test ran, as a date (the test keeps its time in milliseconds).
  const day = new Date(now - 86_400_000).toISOString().slice(0, 10);
  assert.ok(by['pay-entitlement'].detail.endsWith(`(${day})`), by['pay-entitlement'].detail);
  assert.ok(by['auth-signin'].detail.endsWith(day), by['auth-signin'].detail);

  const stayedOn = structuredClone(tested);
  stayedOn.proof.latest.status = 'failed';
  stayedOn.proof.latest.steps[3] = { name: 'locked', ok: false, detail: 'still Pro' };
  by = await run(stayedOn, ['pay-entitlement']);
  assert.equal(by['pay-entitlement'].ok, false);
  assert.match(by['pay-entitlement'].detail, /Pro stayed on after cancelling/);

  const supa = appState(dir, { auth: 'supabaseAuth', config: { 'supabase.ref': 'abc' } });
  const sql = (row) => fakeFetch({ 'POST https://api.supabase.com/v1/projects/abc/database/query': [row] });
  by = await run(supa, ['auth-signin'], { env: { SUPABASE_ACCESS_TOKEN: 'sbp_x' }, fetch: sql({ total: 4, joined: 2, signed_in: 3 }) });
  assert.equal(by['auth-signin'].ok, true);
  assert.match(by['auth-signin'].detail, /3 people signed in through Supabase in the last 30 days, 2 new sign-ups/);
  by = await run(supa, ['auth-signin'], { env: { SUPABASE_ACCESS_TOKEN: 'sbp_x' }, fetch: sql({ total: 0, joined: 0, signed_in: 0 }) });
  assert.match(by['auth-signin'].detail, /nobody has signed up in Supabase yet/);
  by = await run({ ...supa, config: {} }, ['auth-signin'], { env: { SUPABASE_ACCESS_TOKEN: 'sbp_x' } });
  assert.match(by['auth-signin'].detail, /^set supabase\.ref/);

  const clerk = appState(dir, { auth: 'clerk' });
  by = await run(clerk, ['auth-signin'], { env: { CLERK_SECRET_KEY: 'sk_test_c' }, fetch: fakeFetch({ 'GET https://api.clerk.com/v1/users': [{ created_at: now - 1000, last_sign_in_at: now - 500 }] }) });
  assert.equal(by['auth-signin'].ok, true, by['auth-signin'].detail);
});

test('the Supabase project is found on its own: the app’s Supabase URL, else the only project the key sees', async () => {
  const REF = 'abcdefghijklmnopqrst';
  const ENV_REF = 'zyxwvutsrqponmlkjihg';
  const asked = [];
  const db = (projects) => fakeFetch({
    'GET https://api.supabase.com/v1/projects$': projects,
    'POST https://api.supabase.com/v1/projects/': (url) => { asked.push(String(url).split('/')[5]); return []; },
    'GET https://api.supabase.com/v1/projects/': { pitr_enabled: true },
  });
  const env = { SUPABASE_ACCESS_TOKEN: 'sbp_x' };
  const supa = (dir) => appState(dir, { integrations: { supabase: true }, auth: 'supabaseAuth' });
  const ids = ['sec-rls', 'sec-backup', 'auth-signin'];

  // In the code.
  const inCode = makeApp('supa-code', { 'package.json': { name: 'a', dependencies: { next: '15', '@supabase/supabase-js': '2' } }, 'lib/supabase.ts': `import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient('https://${REF}.supabase.co', 'anon');\n` });
  let by = await run(supa(inCode), ids, { env, fetch: db([]) });
  assert.equal(by['sec-rls'].ok, true, by['sec-rls'].detail);
  assert.equal(by['sec-backup'].ok, true, by['sec-backup'].detail);
  assert.match(by['auth-signin'].detail, /nobody has signed up in Supabase yet/);
  assert.ok(asked.length >= 2 && asked.every((r) => r === REF), asked.join());

  // In a .env file, which isn't code.
  asked.length = 0;
  const inEnv = makeApp('supa-env', { 'package.json': { name: 'a', dependencies: { next: '15' } }, '.env.local': `NEXT_PUBLIC_SUPABASE_URL=https://${ENV_REF}.supabase.co\n` });
  by = await run(supa(inEnv), ['sec-rls'], { env, fetch: db([]) });
  assert.equal(by['sec-rls'].ok, true, by['sec-rls'].detail);
  assert.deepEqual(asked, [ENV_REF]);

  // Not in the code: the only project the key sees that isn't paused.
  asked.length = 0;
  const none = makeApp('supa-none', { 'package.json': { name: 'a', dependencies: { next: '15' } } });
  by = await run(supa(none), ['sec-rls'], { env, fetch: db([{ id: 'onlyoneprojectref000', status: 'ACTIVE_HEALTHY' }, { id: 'oldpausedproject0000', status: 'INACTIVE' }]) });
  assert.equal(by['sec-rls'].ok, true, by['sec-rls'].detail);
  assert.deepEqual(asked, ['onlyoneprojectref000']);

  // Several: it says so, and supabase.ref set by hand still wins.
  by = await run(supa(none), ['sec-rls'], { env, fetch: db([{ id: 'a'.repeat(20), status: 'ACTIVE_HEALTHY' }, { id: 'b'.repeat(20), status: 'ACTIVE_HEALTHY' }]) });
  assert.equal(by['sec-rls'].ok, null);
  assert.equal(by['sec-rls'].detail, 'set supabase.ref to check row-level security: the Supabase token sees 2 projects');
  asked.length = 0;
  by = await run({ ...supa(inCode), config: { 'supabase.ref': 'b'.repeat(20) } }, ['sec-rls'], { env, fetch: db([]) });
  assert.deepEqual(asked, ['b'.repeat(20)]);

  // Not connected: the chip says to connect Supabase.
  by = await run(supa(inCode), ['sec-rls'], { env: {}, fetch: db([]) });
  assert.equal(by['sec-rls'].detail, 'Supabase not connected');
});

test('emails: Resend and Postmark say what was delivered; a quiet month fails', async () => {
  const dir = makeApp('mail', { 'package.json': { name: 'm', dependencies: { next: '15' } } });
  const s = appState(dir, { liveUrl: 'https://sproutly.app' });
  const at = new Date().toISOString();
  // Only mail from the app's own domain counts: the account also sends another app's sign-in codes.
  let by = await run(s, ['email-flows'], { env: { RESEND_API_KEY: 're_x' }, fetch: fakeFetch({ 'GET https://api.resend.com/emails': { data: [{ created_at: at, last_event: 'delivered', subject: 'Welcome to Sproutly', from: 'Sproutly <hello@sproutly.app>' }, { created_at: at, last_event: 'opened', subject: 'Reset your password', from: 'no-reply@mail.sproutly.app' }, { created_at: at, last_event: 'bounced', subject: 'Your receipt', from: 'hello@sproutly.app' }, { created_at: at, last_event: 'delivered', subject: '123 456 is your sign-in code', from: 'Other <signin@other.app>' }] } }) });
  assert.equal(by['email-flows'].ok, true);
  assert.match(by['email-flows'].detail, /Resend delivered 2 emails in the last 30 days \(welcome and password reset\)/);
  // On a host's shared address, the domain has to be named.
  by = await run({ ...s, liveUrl: 'https://sproutly.vercel.app' }, ['email-flows'], { env: { RESEND_API_KEY: 're_x' }, fetch: fakeFetch({ 'GET https://api.resend.com/emails': { data: [] } }) });
  assert.equal(by['email-flows'].ok, null);
  assert.match(by['email-flows'].detail, /^set email\.domain/);
  by = await run(s, ['email-flows'], { env: { RESEND_API_KEY: 're_x' }, fetch: fakeFetch({ 'GET https://api.resend.com/emails': { data: [] } }) });
  assert.equal(by['email-flows'].ok, false);
  by = await run(s, ['email-flows'], { uses: { email: 'postmark' }, env: { POSTMARK_SERVER_TOKEN: 'pm' }, fetch: fakeFetch({ 'GET https://api.postmarkapp.com/messages/outbound': { Messages: [{ ReceivedAt: at, Status: 'Sent', Subject: 'Your order', From: 'orders@sproutly.app' }] } }) });
  assert.equal(by['email-flows'].ok, true, by['email-flows'].detail);
});

test('ana-events says when the code never sends the event it waits for', async () => {
  const files = (upgrade) => ({
    'package.json': { name: 'e', dependencies: { next: '15', stripe: '17', 'posthog-js': '1' } },
    'app/api/checkout/route.ts': "await stripe.checkout.sessions.create({ mode: 'subscription' });\n",
    'app/signup/page.tsx': "track('signed_up');\n",
    ...(upgrade ? { 'app/app/page.tsx': 'posthog.capture("upgraded_to_pro", { plan: "pro" });\n' } : {}),
  });
  const env = { POSTHOG_PERSONAL_API_KEY: 'phx_x' };
  const seen = (names) => fakeFetch({ 'GET https://us.posthog.com/api/projects/1/event_definitions/?limit=200': { results: names.map((name) => ({ name })) } });
  const state = (dir) => appState(dir, { liveUrl: 'https://e.app', auth: 'supabase', config: { 'posthog.project': '1' }, profile: { features: { accounts: true, payments: true } } });
  let by = await run(state(makeApp('events-unsent', files(false))), ['ana-events'], { env, fetch: seen(['signed_up']) });
  assert.equal(by['ana-events'].ok, false);
  assert.match(by['ana-events'].detail, /the code never sends upgraded_to_pro: track upgraded_to_pro when someone's Pro first unlocks/);
  by = await run(state(makeApp('events-sent', files(true))), ['ana-events'], { env, fetch: seen(['signed_up']) });
  assert.match(by['ana-events'].detail, /^PostHog has never seen upgraded_to_pro$/, 'in the code: it just hasn’t happened yet');
  by = await run(state(makeApp('events-both', files(true))), ['ana-events'], { env, fetch: seen(['signed_up', 'upgraded_to_pro']) });
  assert.equal(by['ana-events'].ok, true, by['ana-events'].detail);
});

test('Stripe’s billing portal, alerts, PostHog events and Sentry rules', async () => {
  const dir = makeApp('portal', {
    'package.json': { name: 'p', dependencies: { next: '15', stripe: '17', '@sentry/nextjs': '9' } },
    'app/api/portal/route.ts': "export async function POST() { const s = await stripe.billingPortal.sessions.create({ customer }); }\n",
    'app/api/checkout/route.ts': "await stripe.checkout.sessions.create({ mode: 'subscription' });\n",
    'app/api/stripe/webhook/route.ts': "import * as Sentry from '@sentry/nextjs';\nexport async function POST(req) { const e = stripe.webhooks.constructEvent(body, sig, secret); if (e.type === 'checkout.session.completed') { try { await save(); } catch (err) { Sentry.captureException(err); return new Response('fail', { status: 500 }); } } return Response.json({ received: true }); }\n",
    '.github/workflows/uptime.yml': 'on:\n  schedule:\n    - cron: "*/10 * * * *"\njobs:\n  ping:\n    runs-on: ubuntu-latest\n    steps:\n      - run: curl -f https://sproutly.app/api/health\n',
  });
  const s = appState(dir, { liveUrl: 'https://sproutly.app', config: { 'sentry.org': 'me', 'sentry.project': 'p', 'posthog.project': '1' } });
  const routes = (configs, rules = [{ id: 1 }]) => fakeFetch({
    'GET https://api.stripe.com/v1/billing_portal/configurations': { data: configs },
    'GET https://api.stripe.com/v1/prices': { data: [{ id: 'price_1', type: 'recurring', recurring: { interval: 'month' } }] },
    'GET https://sentry.io/api/0/projects/me/p/rules/': rules,
    'GET https://us.posthog.com/api/projects/1/event_definitions/?search=%24identify': { results: [{ name: '$identify' }] },
    'GET https://us.posthog.com/api/projects/1/event_definitions/?search=activated': { results: [] },
  });
  const env = { STRIPE_SECRET_KEY: 'sk_test_x', SENTRY_AUTH_TOKEN: 'sntrys_x', POSTHOG_PERSONAL_API_KEY: 'phx_x' };
  let by = await run(s, ['pay-portal', 'pay-alerts', 'mon-alerts', 'ana-identify', 'grow-activation'], { env, fetch: routes([{ id: 'bpc_1', features: { subscription_cancel: { enabled: true } } }]) });
  assert.equal(by['pay-portal'].ok, true, by['pay-portal'].detail);
  assert.equal(by['pay-alerts'].ok, true, by['pay-alerts'].detail);
  assert.match(by['pay-alerts'].detail, /webhook failures are reported, and Sentry has 1 alert rule/);
  assert.equal(by['mon-alerts'].ok, true, by['mon-alerts'].detail);
  assert.match(by['mon-alerts'].detail, /uptime\.yml checks the site on a schedule/);
  assert.equal(by['ana-identify'].ok, true);
  assert.equal(by['grow-activation'].ok, false, 'PostHog never saw activated');
  assert.match(by['grow-activation'].detail, /PostHog has never seen activated/);

  by = await run(s, ['pay-portal'], { env, fetch: routes([{ id: 'bpc_1', features: { subscription_cancel: { enabled: false } } }]) });
  assert.match(by['pay-portal'].detail, /doesn't let people cancel/);
  by = await run(s, ['pay-portal'], { env, fetch: routes([]) });
  assert.match(by['pay-portal'].detail, /isn't set up yet/);

  // Liftoff Cloud's watching counts as the alert, when it has a channel to tell.
  by = await run(s, ['pay-alerts', 'mon-alerts'], { env, fetch: routes([], []), watching: { uptime: true, deliveries: true, canDeliveries: true, channel: 'Slack' } });
  assert.equal(by['pay-alerts'].ok, true);
  assert.match(by['pay-alerts'].detail, /alerts you in Slack/);
  assert.equal(by['mon-alerts'].ok, false, 'no Sentry alert rules for crashes');
});

// ---------- the app stores ----------

test('App Store Connect: a signed token, the TestFlight build, testers, listing, screenshots, age rating, privacy URL', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const env = { APP_STORE_CONNECT_KEY_ID: 'ABCDE12345', APP_STORE_CONNECT_ISSUER_ID: '69a6de70-03db-47e3-e053-5b8c7c11a4d1', APP_STORE_CONNECT_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const token = ascToken(env);
  const [h, p, sig] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'ABCDE12345', typ: 'JWT' });
  assert.equal(JSON.parse(Buffer.from(p, 'base64url')).aud, 'appstoreconnect-v1');
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), 'Apple can check the signature');

  const dir = makeApp('ios', { 'package.json': { name: 'g', dependencies: { expo: '53' } }, 'app.json': { expo: { ios: { bundleIdentifier: 'app.garden.ios' } } } });
  const s = appState(dir, { platforms: ['ios'], framework: 'Expo' });
  const A = 'https://api.appstoreconnect.apple.com/v1';
  const calls = [];
  const asc = (over = {}) => fakeFetch({
    [`GET ${A}/apps?filter[bundleId]=app.garden.ios`]: { data: [{ id: 'app1' }] },
    [`GET ${A}/builds?filter[app]=app1`]: { data: [{ attributes: { version: '12', uploadedDate: '2026-11-20T10:00:00Z', processingState: 'VALID', expired: false } }] },
    [`GET ${A}/betaGroups?filter[app]=app1`]: { data: [{ id: 'g1', attributes: { name: 'Team', isInternalGroup: true } }] },
    [`GET ${A}/betaGroups/g1/betaTesters`]: { data: [{ id: 't1' }, { id: 't2' }] },
    [`GET ${A}/apps/app1/appInfos`]: { data: [{ id: 'info1', attributes: { state: 'PREPARE_FOR_SUBMISSION' } }] },
    [`GET ${A}/appInfos/info1/appInfoLocalizations`]: { data: [{ attributes: { locale: 'en-US', name: 'Garden', subtitle: 'Plan your beds', privacyPolicyUrl: 'https://garden.app/privacy' } }] },
    [`GET ${A}/apps/app1/appStoreVersions`]: { data: [{ id: 'v1', attributes: { appStoreState: 'PREPARE_FOR_SUBMISSION' } }] },
    [`GET ${A}/appStoreVersions/v1/appStoreVersionLocalizations`]: { data: [{ id: 'loc1', attributes: { locale: 'en-US', keywords: 'garden,plan', description: 'Plan your garden.' } }] },
    [`GET ${A}/appStoreVersionLocalizations/loc1/appScreenshotSets`]: over.sets || { data: [{ attributes: { screenshotDisplayType: 'APP_IPHONE_67' }, relationships: { appScreenshots: { data: [{ id: 's1' }, { id: 's2' }, { id: 's3' }] } } }] },
    [`GET ${A}/appInfos/info1/ageRatingDeclaration`]: { data: { attributes: Object.fromEntries(['alcoholTobaccoOrDrugUseOrReferences', 'gamblingSimulated', 'horrorOrFearThemes', 'matureOrSuggestiveThemes', 'medicalOrTreatmentInformation', 'profanityOrCrudeHumor', 'sexualContentOrNudity', 'violenceCartoonOrFantasy', 'violenceRealistic'].map((k) => [k, over.age?.[k] === undefined ? 'NONE' : over.age[k]])) } },
    'GET https://garden.app/privacy': '<html><body>Privacy</body></html>',
  }, calls);
  const ids = ['beta-ios', 'beta-ios-testers', 'ios-listing', 'ios-screens', 'ios-age', 'ios-privacy-url'];
  let by = await run(s, ids, { env, fetch: asc() });
  for (const [id, r] of Object.entries(by)) assert.equal(r.ok, true, `${id}: ${r.detail}`);
  assert.match(by['beta-ios'].detail, /build 12 uploaded 2026-11-20/);
  assert.match(by['beta-ios-testers'].detail, /2 internal testers in “Team”/);
  assert.match(by['ios-screens'].detail, /3 iPhone screenshots/);
  assert.equal(calls.filter((c) => c.url.includes('/apps?filter')).length, 1, 'the app is looked up once per verify');
  assert.ok(calls.filter((c) => c.url.startsWith(A)).every((c) => c.headers.authorization?.startsWith('Bearer ey')));

  by = await run(s, ['ios-screens', 'ios-age'], { env, fetch: asc({ sets: { data: [{ attributes: { screenshotDisplayType: 'APP_IPHONE_55' }, relationships: { appScreenshots: { data: [{ id: 's' }] } } }] }, age: { gamblingSimulated: null } }) });
  assert.equal(by['ios-screens'].ok, false);
  assert.equal(by['ios-age'].ok, false);
  assert.match(by['ios-age'].detail, /1 age rating question not answered yet/);

  by = await run(s, ['beta-ios'], { env: {} });
  assert.equal(by['beta-ios'].detail, 'Apple Developer not connected');
});

test('Google Play: the internal track and the listing, read from an edit that is deleted afterwards', async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sa = JSON.stringify({ type: 'service_account', client_email: 'liftoff@garden.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  const dir = makeApp('play', { 'package.json': { name: 'g', dependencies: { expo: '53' } }, 'app.json': { expo: { android: { package: 'app.garden' } } } });
  const s = appState(dir, { platforms: ['android'], framework: 'Expo' });
  const P = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/app.garden/edits';
  const calls = [];
  const play = (shots = 4) => fakeFetch({
    'POST https://oauth2.googleapis.com/token': { access_token: 'ya29.x' },
    [`POST ${P}`]: { id: 'e1' },
    [`GET ${P}/e1/tracks/internal`]: { track: 'internal', releases: [{ name: '1.0 (7)', status: 'completed', versionCodes: ['7'] }] },
    [`GET ${P}/e1/details`]: { defaultLanguage: 'en-US' },
    [`GET ${P}/e1/listings`]: { listings: [{ language: 'en-US', title: 'Garden', shortDescription: 'Plan beds', fullDescription: 'Plan your garden.' }] },
    [`GET ${P}/e1/listings/en-US/icon`]: { images: [{ id: 'i' }] },
    [`GET ${P}/e1/listings/en-US/featureGraphic`]: { images: [{ id: 'f' }] },
    [`GET ${P}/e1/listings/en-US/phoneScreenshots`]: { images: Array.from({ length: shots }, (_, i) => ({ id: `p${i}` })) },
    [`DELETE ${P}/e1`]: {},
  }, calls);
  let by = await run(s, ['beta-android', 'play-listing', 'play-listing-upload'], { env: { GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: sa }, fetch: play() });
  for (const [id, r] of Object.entries(by)) assert.equal(r.ok, true, `${id}: ${r.detail}`);
  assert.equal(calls.filter((c) => c.method === 'POST' && c.url === P).length, 1, 'one edit for all three checks');
  assert.equal(calls.filter((c) => c.method === 'DELETE').length, 1, 'and it is deleted, never committed');
  assert.ok(!calls.some((c) => c.url.includes(':commit')));

  by = await run(s, ['play-listing'], { env: { GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: sa }, fetch: play(1) });
  assert.equal(by['play-listing'].detail, 'the Play listing still needs a second phone screenshot');
});
