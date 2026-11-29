// Fixes from the full test of 29 Nov 2026, which imported 11 kinds of apps:
// AI keys in the code, open data rules in the repo, payment paperwork for
// apps that may never take payments, Python and Ruby apps, a shop's one-time
// orders, and build-number advice that fits the framework. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-live-test-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';
for (const k of ['STRIPE_SECRET_KEY', 'VERCEL_TOKEN', 'SUPABASE_ACCESS_TOKEN', 'FIREBASE_SERVICE_ACCOUNT']) delete process.env[k];

const state = await import('../lib/state.mjs');
const { secretScan, walk } = await import('../lib/scan.mjs');
const { runVerify } = await import('../lib/verify.mjs');
const { readMoney, checksFrom } = await import('../lib/money.mjs');
const { detectProject } = await import('../lib/detect.mjs');
const { placeholderName } = await import('../lib/identity.mjs');

function makeApp(name, files) {
  const dir = path.join(tmp, name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  return dir;
}
const ids = (xs) => xs.map((x) => x.id);
const task = (s, key) => s.tasks.find((t) => t.key === key);
const noFetch = async () => new Response('not found', { status: 404 });
const verify = async (s, only) => Object.fromEntries((await runVerify(s, { env: {}, files: walk(s.root), only, fetch: noFetch, repo: null })).map((r) => [r.id, r]));

// ---------- AI keys ----------

test('a leaked OpenAI, Anthropic or Gemini key is caught; a Firebase web key is not', () => {
  const dir = makeApp('captioner', {
    'package.json': { name: 'captioner', dependencies: { next: '15', openai: '4' } },
    'lib/openai.ts': `export const client = new OpenAI({ apiKey: 'sk-proj-${'a1B2'.repeat(12)}' });\n`,
    'lib/claude.ts': `const key = 'sk-ant-api03-${'x9Y8'.repeat(10)}';\n`,
    'lib/gemini.ts': `import { GoogleGenerativeAI } from '@google/generative-ai';\nnew GoogleGenerativeAI('AIza${'Q'.repeat(35)}');\n`,
    'lib/firebase.ts': `export const config = { apiKey: 'AIza${'Z'.repeat(35)}', projectId: 'plants' };\n`,
  });
  const { hits, kinds } = secretScan(dir);
  assert.deepEqual(hits.map((h) => `${h.kind} in ${h.file}`).sort(), [
    'Anthropic API key in lib/claude.ts',
    'Google AI (Gemini) API key in lib/gemini.ts',
    'OpenAI API key in lib/openai.ts',
  ]);
  assert.equal(kinds, 15);
});

// ---------- data rules in the repo ----------

test('open Firebase rules and Supabase tables without row-level security fail from the repo alone', async () => {
  const fb = makeApp('plant-swap', {
    'package.json': { name: 'plant-swap', dependencies: { vite: '5', firebase: '11' } },
    'firebase.json': { firestore: { rules: 'firestore.rules' } },
    'firestore.rules': "rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    match /{document=**} {\n      allow read, write: if true;\n    }\n  }\n}\n",
  });
  let s = state.initProject(fb);
  let r = (await verify(s, ['sec-rls']))['sec-rls'];
  assert.equal(r.ok, false, r.detail);
  assert.match(r.detail, /firestore\.rules in the code: anyone can read, write/);

  const sb = makeApp('daybook', {
    'package.json': { name: 'daybook', dependencies: { next: '15', '@supabase/supabase-js': '2' } },
    'supabase/migrations/001_init.sql': 'create table public.entries (id uuid primary key, body text);\n-- alter table public.entries enable row level security;\ncreate table notes (id int);\nalter table notes enable row level security;\n',
  });
  s = state.initProject(sb);
  r = (await verify(s, ['sec-rls']))['sec-rls'];
  assert.equal(r.ok, false, r.detail);
  assert.match(r.detail, /makes the table entries without turning on row-level security/);

  // Turned on for every table: nothing to say from the code, so it waits for Supabase.
  fs.writeFileSync(path.join(sb, 'supabase/migrations/002_rls.sql'), 'alter table public.entries enable row level security;\n');
  r = (await verify(s, ['sec-rls']))['sec-rls'];
  assert.notEqual(r.ok, false, r.detail);
});

// ---------- payment paperwork ----------

test('payment paperwork is a heads-up until Liftoff knows the app takes payments', () => {
  const site = state.initProject(makeApp('portfolio', { 'package.json': { name: 'portfolio', dependencies: { next: '15', react: '19' } } }));
  let t = task(site, 'stripe-activate');
  assert.equal(t.blocksRelease, false);
  assert.equal(t.startNow, false);
  assert.match(t.title, /^If the app will take payments, activate your Stripe account/);
  assert.equal(state.summarize(site).blockingTasks, 0);

  // The owner says it does: now it blocks release, in its own words.
  state.setFeature(site, 'payments', true);
  t = task(site, 'stripe-activate');
  assert.equal(t.blocksRelease, true);
  assert.match(t.title, /^Activate your Stripe account/);
  // …and it says no: open paperwork comes off.
  state.setFeature(site, 'payments', false);
  assert.equal(task(site, 'stripe-activate'), undefined);

  // A Flutter app with no payments code: the store paperwork waits too.
  const notes = state.initProject(makeApp('quillnotes', { 'pubspec.yaml': 'name: quillnotes\ndependencies:\n  flutter:\n    sdk: flutter\n', 'ios/Runner.xcodeproj/project.pbxproj': '', 'android/build.gradle': '' }));
  for (const key of ['apple-paid-apps', 'play-merchant']) assert.equal(task(notes, key).blocksRelease, false, key);
  assert.equal(task(notes, 'apple-enroll').blocksRelease, true, 'enrolling is needed either way');

  // Stripe in the code: it blocks from day one, and a payments step under way does too.
  const shop = state.initProject(makeApp('shop', { 'package.json': { name: 'shop', dependencies: { next: '15', stripe: '17' } } }));
  assert.equal(task(shop, 'stripe-activate').blocksRelease, true);
  const plan = state.initProject(makeApp('plan', { 'package.json': { name: 'plan', dependencies: { next: '15' } } }));
  assert.equal(task(plan, 'stripe-activate').blocksRelease, false);
  state.setStep(plan, 'payments', 'running', { force: true });
  assert.equal(task(plan, 'stripe-activate').blocksRelease, true);
});

// ---------- Python and Ruby ----------

test('a Flask shop and a Rails blog are named, detected and tailored from their libraries', async () => {
  const flask = makeApp('source', {
    'pyproject.toml': '[project]\nname = "corner-shop"\ndependencies = [\n  "flask>=3",\n  "stripe",\n  "SQLAlchemy[asyncio]",\n  "anthropic",\n]\n',
  });
  const f = state.summarize(state.initProject(flask));
  assert.equal(f.name, 'Corner Shop');
  assert.equal(f.framework, 'Flask');
  assert.deepEqual(f.platforms, ['web']);
  assert.deepEqual(f.payments, ['stripe']);
  assert.equal(f.codeRead, 'Python');
  const why = Object.fromEntries(f.profile.features.map((x) => [x.id, x.on && x.source === 'code' ? x.why : null]));
  assert.equal(why.payments, 'Stripe is in the code');
  assert.equal(why.database, 'SQLAlchemy is in the code');
  assert.equal(why.ai, 'Anthropic is in the code');

  const rails = makeApp('rails-blog', {
    Gemfile: "source 'https://rubygems.org'\ngem 'rails', '~> 8.0'\ngem 'devise'\ngem \"pg\"\n",
    'config/application.rb': 'module TownCrier\n  class Application < Rails::Application\n  end\nend\n',
  });
  const r = state.summarize(state.initProject(rails));
  assert.equal(r.name, 'Town Crier');
  assert.equal(r.framework, 'Rails');
  assert.equal(r.codeRead, 'Ruby');
  assert.equal(r.packageManager, 'bundler');
  const on = Object.fromEntries(r.profile.features.map((x) => [x.id, `${x.on}:${x.source}`]));
  assert.equal(on.accounts, 'true:code');
  assert.equal(on.database, 'true:code');
  assert.equal(on.payments, 'true:unsure');
  // Checks that read JavaScript can't see Ruby code: they wait instead of failing.
  const del = (await verify(state.initProject(rails), ['auth-delete', 'ci-workflow']));
  assert.equal(del['auth-delete'].ok, null);
  assert.match(del['auth-delete'].detail, /can't read this in Ruby code yet/);
  assert.equal(del['ci-workflow'].ok, false, 'a missing CI workflow is missing in any language');

  assert.equal(detectProject(makeApp('plain-py', { 'requirements.txt': 'requests\n' })).framework, 'Python');
  // A folder called "source" (where Liftoff Cloud keeps the code) says nothing
  // about the app, so the zip or repository names it.
  assert.equal(placeholderName('Source'), true);
});

test('a Python or Ruby Stripe webhook is checked for its signature, and nothing else is guessed', () => {
  const open = makeApp('flask-open', {
    'requirements.txt': 'flask==3.0.3\nstripe==11.1.0\n',
    'app.py': 'import stripe\nfrom flask import Flask, request\napp = Flask(__name__)\n@app.post("/webhook")\ndef webhook():\n    event = request.get_json()  # no signature check\n    return "ok"\n',
  });
  let found = checksFrom(readMoney(open, walk(open)));
  assert.deepEqual(ids(found), ['pay-hook-found', 'pay-hook-signed'], 'the retry, alert and calls checks stay open');
  assert.equal(found[1].ok, false);
  assert.match(found[1].detail, /^app\.py:4 handles payment events but never checks Stripe's signature/);

  const signed = makeApp('rails-signed', {
    Gemfile: "gem 'rails'\ngem 'stripe'\n",
    'app/controllers/webhooks_controller.rb': 'class WebhooksController < ApplicationController\n  def stripe\n    # Stripe::Webhook.construct_event below\n    event = Stripe::Webhook.construct_event(request.body.read, request.headers["Stripe-Signature"], ENV["WHSEC"])\n    head :ok if event.type == "checkout.session.completed"\n  end\nend\n',
  });
  found = checksFrom(readMoney(signed, walk(signed)));
  assert.equal(found.find((x) => x.id === 'pay-hook-signed').ok, true);
  assert.match(found.find((x) => x.id === 'pay-hook-signed').detail, /webhooks_controller\.rb:4 checks Stripe's signature/);
});

// ---------- one-time orders ----------

test('a shop that sells one-time orders gets guest checkout, not sign-in, a paywall or a subscription test', () => {
  const dir = makeApp('crumb', {
    'package.json': { name: 'crumb', scripts: { start: 'node server.js' }, dependencies: { express: '4', stripe: '17' } },
    'server.js': "const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);\napp.post('/checkout', async (req, res) => {\n  const s = await stripe.checkout.sessions.create({ mode: 'payment', line_items: [] });\n  res.json({ url: s.url });\n});\n",
  });
  const s = state.initProject(dir);
  const sum = state.summarize(s);
  assert.equal(s.profile.sells, 'orders');
  const acc = sum.profile.features.find((f) => f.id === 'accounts');
  assert.equal(acc.on, false);
  assert.equal(acc.why, 'Sells one-time orders, and nothing in the code signs people in');
  for (const id of ['auth', 'paywall', 'money-test']) assert.ok(!ids(sum.steps).includes(id), id);
  assert.ok(ids(sum.steps).includes('payments'));
  assert.deepEqual(sum.leftOut.filter((x) => ['paywall', 'money-test'].includes(x.id)).map((x) => `${x.for}:${x.byCode}`), ['sells subscriptions:true', 'sells subscriptions:true'], 'no switch brings these back: the code decides');
  for (const id of ['pay-portal', 'pay-entitlement', 'auth-delete']) assert.ok(!ids(sum.checklist).includes(id), id);
  for (const id of ['pay-products', 'pay-webhook', 'pay-e2e', 'pay-hook-signed']) assert.ok(ids(sum.checklist).includes(id), id);
  assert.throws(() => state.setStep(s, 'paywall', 'done'), /sells one-time orders, not subscriptions/);

  // The owner says people do sign in: that wins.
  state.setFeature(s, 'accounts', true);
  assert.ok(ids(state.summarize(s).steps).includes('auth'));

  // Subscriptions keep the whole launch.
  const saas = makeApp('saas', {
    'package.json': { name: 'saas', dependencies: { next: '15', stripe: '17' } },
    'app/api/checkout/route.ts': "const s = await stripe.checkout.sessions.create({ mode: 'subscription' });\n",
  });
  const sub = state.summarize(state.initProject(saas));
  for (const id of ['auth', 'paywall', 'money-test']) assert.ok(ids(sub.steps).includes(id), id);
  assert.match(sub.profile.features.find((f) => f.id === 'accounts').why, /Paying customers need an account/);
});

// ---------- build numbers ----------

test('build-number advice fits the framework', async () => {
  const base = { slug: 'x', platforms: ['ios', 'android'], integrations: {}, steps: {}, checklist: {}, config: {}, tasks: [], log: [], profile: {} };
  const flutter = makeApp('flutter-ver', { 'pubspec.yaml': 'name: notes\nversion: 1.0.0+1\n' });
  let r = (await verify({ ...base, root: flutter, framework: 'Flutter' }, ['ci-versioning']))['ci-versioning'];
  assert.equal(r.ok, false);
  assert.match(r.detail, /pass --build-number to flutter build/);
  assert.doesNotMatch(r.detail, /eas\.json/);
  const expo = makeApp('expo-ver', { 'package.json': { name: 'e', dependencies: { expo: '53' } } });
  r = (await verify({ ...base, root: expo, framework: 'Expo' }, ['ci-versioning']))['ci-versioning'];
  assert.match(r.detail, /autoIncrement in eas\.json/);
  r = (await verify({ ...base, root: flutter, framework: 'Swift' }, ['ci-versioning']))['ci-versioning'];
  assert.match(r.detail, /increment_build_number/);
});
