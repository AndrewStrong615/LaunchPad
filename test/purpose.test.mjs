// Who an app is for, and a first read that fits it: a personal AI chat
// isn't asked for Stripe, sign-up or email; an AI app gets AI checks; apps
// one folder down are found. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-purpose-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';
for (const k of ['STRIPE_SECRET_KEY', 'VERCEL_TOKEN']) delete process.env[k];

const state = await import('../lib/state.mjs');
const { profileView, featuresOf } = await import('../lib/profile.mjs');
const { detectProject } = await import('../lib/detect.mjs');
const { runVerify } = await import('../lib/verify.mjs');
const { walk } = await import('../lib/scan.mjs');
const { startServer } = await import('../lib/server.mjs');
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'liftoff.mjs');

function makeApp(name, files) {
  const dir = path.join(tmp, name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return dir;
}
const ids = (xs) => xs.map((x) => x.id);
const keys = (s) => s.tasks.filter((t) => t.key && !t.done).map((t) => t.key);
async function verify(dir, s, only, extra = {}) {
  const out = await runVerify(s, { env: {}, files: walk(dir), only, ...extra });
  return Object.fromEntries(out.map((r) => [r.id, r]));
}

// A chat with an AI, for its owner: what "Jarvis" looks like in Next.js.
const JARVIS = {
  'package.json': { name: 'jarvis', private: true, dependencies: { next: '15', react: '19', ai: '4', '@ai-sdk/openai': '1' } },
  'README.md': '# Jarvis\n\nMy personal AI assistant. A simple chat I can talk to about anything.\n',
  '.env.example': 'OPENAI_API_KEY=\n',
  'app/page.tsx': '"use client";\nimport { useChat } from "ai/react";\nexport default function Page() { const { messages } = useChat(); return <main>{messages.length}</main>; }\n',
  'app/api/chat/route.ts': 'import { openai } from "@ai-sdk/openai";\nimport { streamText } from "ai";\nexport async function POST(req: Request) {\n  const { messages } = await req.json();\n  return streamText({ model: openai("gpt-4o"), messages }).toDataStreamResponse();\n}\n',
  'components/chat.tsx': 'export default function Chat() { return null; }\n',
};

test('a personal AI chat is read as just for its owner: no Stripe, sign-up, email, landing page or analytics', () => {
  const s = state.initProject(makeApp('jarvis', JARVIS));
  const sum = state.summarize(s);
  const p = sum.profile;
  assert.equal(p.audience.value, 'personal');
  assert.equal(p.audience.source, 'scan');
  assert.match(p.audience.why, /README says it’s for you/);
  assert.match(p.audience.why, /AI chat with no sign-in or payments/);
  assert.equal(p.looksLike, 'an AI chat, just for you');
  const on = Object.fromEntries(p.features.map((f) => [f.id, `${f.on}:${f.source}`]));
  assert.deepEqual(on, { payments: 'false:maybe', accounts: 'false:maybe', database: 'false:maybe', email: 'false:maybe', ai: 'true:code', uploads: 'false:scan', community: 'false:scan' });
  assert.equal(featuresOf(s).personal, true);

  // Only what a personal AI app needs.
  assert.deepEqual(ids(sum.steps), ['hosting', 'safety', 'crashes', 'cicd', 'monitoring']);
  assert.deepEqual(keys(s), ['ai-spend-cap'], 'no Stripe, no domain: just the AI spend cap');
  for (const id of ['sec-keys', 'ai-server', 'ai-cap', 'ai-errors', 'ai-lock', 'sec-spend']) assert.ok(ids(sum.checklist).includes(id), id);
  for (const id of ['ai-limits', 'sec-rate', 'land-page', 'land-legal', 'ana-sdk', 'grow-kit', 'host-domain', 'pay-e2e', 'email-flows', 'ugc-report']) assert.ok(!ids(sum.checklist).includes(id), id);

  // Left out, and why: what's only for apps other people use comes back with "Who is it for?".
  const analytics = sum.leftOut.find((x) => x.id === 'analytics');
  assert.equal(analytics.for, 'is for other people');
  assert.equal(analytics.byAudience, true);
  assert.equal(sum.leftOut.find((x) => x.id === 'payments').for, 'takes payments');
  assert.throws(() => state.setStep(s, 'landing', 'done'), /just for its owner/);
});

test('a chat page in an app that calls an AI model is not "people post for others"', () => {
  const s = state.initProject(makeApp('support-bot', {
    'package.json': { name: 'support-bot', dependencies: { next: '15', openai: '4' } },
    'app/chat/page.tsx': 'export default () => null',
  }));
  assert.equal(featuresOf(s).community, false);
  // Without AI, a chat page is still people talking to people.
  const t = state.initProject(makeApp('group-chat', { 'package.json': { name: 'group-chat', dependencies: { next: '15' } }, 'app/chat/page.tsx': '' }));
  assert.equal(featuresOf(t).community, true);
});

test('Python, browser-only and voice assistants are read as personal too', () => {
  const py = state.initProject(makeApp('jarvis-py', {
    'requirements.txt': 'flask==3.0.0\nanthropic==0.40.0\n',
    'README.md': '# JARVIS\nJust a chat assistant I built for myself. Runs locally.\n',
    'app.py': 'import anthropic\nclient = anthropic.Anthropic()\ndef chat(history):\n    return client.messages.create(model="m", max_tokens=1024, messages=history)\n',
  }));
  assert.equal(profileView(py).audience.value, 'personal');
  assert.equal(featuresOf(py).payments, false);

  const vite = state.initProject(makeApp('my-ai-chat', {
    'package.json': { name: 'my-ai-chat', dependencies: { react: '18', openai: '4' }, devDependencies: { vite: '5' } },
    'src/Chat.jsx': 'export default () => null',
  }));
  assert.equal(profileView(vite).audience.value, 'personal', 'an AI chat named "my …"');

  const voice = state.initProject(makeApp('assistant', {
    'requirements.txt': 'SpeechRecognition==3.10\npyttsx3==2.90\nopenai==1.50\n',
    'main.py': 'from openai import OpenAI\nhistory = []\nwhile True:\n    history.append({"role": "user", "content": listen()})\n    OpenAI().chat.completions.create(model="m", messages=history)\n',
  }));
  assert.equal(profileView(voice).audience.value, 'personal');
  assert.match(profileView(voice).audience.why, /runs on your own computer/);
});

test('an app for customers is read that way and keeps its full launch', () => {
  const s = state.initProject(makeApp('helpdesk', {
    'package.json': { name: 'helpdesk', dependencies: { next: '15', openai: '4', stripe: '17', '@clerk/nextjs': '6' } },
    'app/page.tsx': 'export default () => <a href="/pricing">Start free</a>',
    'app/pricing/page.tsx': '',
    'app/privacy/page.tsx': '',
    'app/api/chat/route.ts': 'import OpenAI from "openai";\nexport async function POST() { return Response.json(await new OpenAI().chat.completions.create({ model: "m", messages: [] })); }\n',
  }));
  const sum = state.summarize(s);
  assert.equal(sum.profile.audience.value, 'customers');
  assert.match(sum.profile.audience.why, /takes payments/);
  assert.equal(sum.profile.looksLike, 'an AI chat, for other people');
  const notes = state.initProject(makeApp('notes-pro', {
    'package.json': { name: 'notes-pro', dependencies: { next: '15', openai: '4', stripe: '17' } },
    'lib/summary.ts': 'import OpenAI from "openai";\nexport const sum = (t: string) => new OpenAI().chat.completions.create({ model: "m", messages: [{ role: "user", content: t }] });\n',
  }));
  assert.equal(state.summarize(notes).profile.looksLike, 'a paid app, for other people', 'one AI call isn’t an AI chat');
  for (const id of ['landing', 'analytics', 'growth', 'payments']) assert.ok(ids(sum.steps).includes(id), id);
  for (const id of ['ai-limits', 'sec-rate', 'land-legal', 'ai-cap']) assert.ok(ids(sum.checklist).includes(id), id);
  assert.ok(!ids(sum.checklist).includes('ai-lock'), 'only for apps just for their owner');
  assert.ok(keys(s).includes('domain'));
});

test('the owner says who it is for: the plan follows, and their word survives a rescan', () => {
  const dir = makeApp('jarvis-2', JARVIS);
  let s = state.initProject(dir);
  const personal = state.summarize(s);

  state.setAudience(s, 'customers');
  let sum = state.summarize(s);
  assert.deepEqual([sum.profile.audience.value, sum.profile.audience.source], ['customers', 'you']);
  assert.equal(sum.profile.looksLike, 'an AI chat, for other people');
  // Sign-in and a database are suggested for an app other people use, not added; payments and email still need a sign.
  assert.deepEqual(sum.profile.suggested, ['accounts', 'database']);
  assert.deepEqual(sum.profile.maybe, ['payments', 'email']);
  for (const id of ['landing', 'analytics', 'growth']) assert.ok(ids(sum.steps).includes(id), id);
  for (const id of ['auth', 'database']) assert.ok(!ids(sum.steps).includes(id), `${id} waits for the owner's yes`);
  assert.ok(sum.stepsTotal > personal.stepsTotal);
  assert.ok(ids(sum.checklist).includes('ai-limits') && !ids(sum.checklist).includes('ai-lock'));
  assert.ok(keys(s).includes('domain'));
  assert.match(s.log.at(-1).msg, /Who it's for: other people \(set by you\)/);
  state.saveState(s);

  s = state.initProject(dir);
  assert.equal(profileView(s).audience.value, 'customers', 'a rescan keeps the owner’s word');
  state.setAudience(s, null);
  assert.deepEqual([profileView(s).audience.value, profileView(s).audience.source], ['personal', 'scan'], 'back to the guess');
  assert.ok(!keys(s).includes('domain'), 'open paperwork that stopped applying comes off');
  assert.throws(() => state.setAudience(s, 'friends'), /audience is customers or personal/);

  // Confirming says the guess is right, so it stays even if the code changes.
  state.confirmProfile(s);
  assert.equal(s.profile.audience, 'personal');
});

test('a static site gets no payments, sign-in, database or email it doesn’t have', () => {
  const s = state.initProject(makeApp('sat-streak', {
    'index.html': '<!doctype html><title>SAT Streak</title><h1>Practice SAT questions every day</h1><script src="game.js"></script>',
    'game.js': 'let streak = Number(localStorage.getItem("streak") || 0);',
  }));
  const sum = state.summarize(s);
  assert.equal(sum.framework, 'Static site');
  assert.deepEqual(sum.profile.suggested, [], 'no sign-in or database suggested for a static site');
  assert.deepEqual(Object.values(sum.features).slice(0, 4), [false, false, false, false]);
  assert.ok(!keys(s).includes('stripe-activate'));
  assert.equal(sum.blockingTasks, 0);
  assert.equal(sum.profile.looksLike, 'a website');
  for (const id of ['payments', 'auth', 'database', 'email']) assert.ok(!ids(sum.steps).includes(id), id);
});

test('an app in folders one level down (Source/backend, Source/mobile) is found', () => {
  const flat = detectProject(makeApp('medhelp', {
    'README.md': '# MEDHELP V2',
    'backend/requirements.txt': 'fastapi\nanthropic\n',
    'mobile/package.json': { name: 'medhelp-mobile', dependencies: { expo: '52', 'react-native': '0.76' } },
  }));
  assert.equal(flat.framework, 'FastAPI + Expo');
  const nested = detectProject(makeApp('medhelp-nested', {
    'README.md': '# MEDHELP V2',
    'Source/backend/requirements.txt': 'fastapi\nanthropic\n',
    'Source/mobile/package.json': { name: 'medhelp-mobile', dependencies: { expo: '52', 'react-native': '0.76' } },
    'Source/mobile/app.json': { expo: { name: 'MedHelp' } },
  }));
  assert.equal(nested.framework, 'FastAPI + Expo');
  assert.deepEqual(nested.platforms, ['android', 'ios', 'web']);
  assert.deepEqual(nested.apps.map((a) => a.path), [path.join('Source', 'backend'), path.join('Source', 'mobile')]);
  assert.equal(nested.name, 'MedHelp');
});

test('AI checks: each call caps its reply, and an app just for you is locked', async () => {
  const dir = makeApp('jarvis-checks', JARVIS);
  const s = state.initProject(dir);
  let r = await verify(dir, s, ['ai-cap', 'ai-lock', 'ai-server']);
  assert.equal(r['ai-server'].ok, true);
  assert.equal(r['ai-cap'].ok, false);
  assert.match(r['ai-cap'].detail, /no reply length cap .* in app\/api\/chat\/route\.ts/);
  assert.equal(r['ai-lock'].ok, false);
  assert.match(r['ai-lock'].detail, /anyone with the link could use it/);

  // The live site asks for a password: locked, whatever the code shows.
  s.liveUrl = 'https://jarvis.example.com';
  const answer = (status, location) => async () => new Response('', { status, headers: location ? { location } : {} });
  r = await verify(dir, s, ['ai-lock'], { fetch: answer(401) });
  assert.equal(r['ai-lock'].ok, true);
  assert.match(r['ai-lock'].detail, /asks for a password \(it answered 401\)/);
  r = await verify(dir, s, ['ai-lock'], { fetch: answer(307, 'https://vercel.com/sso-api?url=x') });
  assert.equal(r['ai-lock'].ok, true);
  r = await verify(dir, s, ['ai-lock'], { fetch: answer(200) });
  assert.equal(r['ai-lock'].ok, false);
  assert.match(r['ai-lock'].detail, /opens for anyone/);
  s.liveUrl = null;

  // A cap on the reply, and a password checked in middleware.
  fs.writeFileSync(path.join(dir, 'app/api/chat/route.ts'), 'import { openai } from "@ai-sdk/openai";\nimport { streamText } from "ai";\nexport async function POST(req: Request) {\n  const { messages } = await req.json();\n  return streamText({ model: openai("gpt-4o"), maxTokens: 800, messages }).toDataStreamResponse();\n}\n');
  fs.writeFileSync(path.join(dir, 'middleware.ts'), 'export function middleware(req) {\n  if (req.headers.get("authorization") !== `Bearer ${process.env.APP_PASSWORD}`) return new Response("Locked", { status: 401 });\n}\n');
  r = await verify(dir, s, ['ai-cap', 'ai-lock']);
  assert.equal(r['ai-cap'].ok, true);
  assert.match(r['ai-cap'].detail, /route\.ts:5/);
  assert.equal(r['ai-lock'].ok, true);
  assert.match(r['ai-lock'].detail, /middleware\.ts:2 checks who's asking/);

  // A password in a public variable is no lock: anyone can read it in the browser.
  fs.writeFileSync(path.join(dir, 'app/gate.tsx'), '"use client";\nexport const ok = (p) => p === process.env.NEXT_PUBLIC_APP_PASSWORD;\n');
  r = await verify(dir, s, ['ai-lock']);
  assert.equal(r['ai-lock'].ok, false);
  assert.match(r['ai-lock'].detail, /public variable \(app\/gate\.tsx:2\)/);
});

test('CLI and Flight Board: who it is for', async () => {
  const dir = makeApp('jarvis-cli', JARVIS);
  state.initProject(dir);
  const run = (...args) => execFileSync(process.execPath, [CLI, ...args, '--dir', dir], { env: process.env, stdio: 'pipe' }).toString();
  let out = run('profile');
  assert.match(out, /Looks like an AI chat, just for you\. For: just you \(guess: Its README says/);
  out = run('profile', 'audience', 'customers');
  assert.match(out, /For: other people \(set by you\)/);
  assert.throws(() => execFileSync(process.execPath, [CLI, 'profile', 'audience', 'friends', '--dir', dir], { stdio: 'pipe' }), /Say who it's for/);

  const { server, url: u } = await startServer({ port: 0 });
  const url = u.replace('localhost', '127.0.0.1');
  const post = (body) => fetch(`${url}/api/apps/${state.loadState(dir).slug}/profile`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const res = await post({ audience: 'personal' });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual([body.profile.audience.value, body.profile.audience.source], ['personal', 'you']);
    assert.ok(!body.steps.some((x) => x.id === 'landing'));
    assert.equal((await post({ audience: 'friends' })).status, 400);
  } finally {
    server.close();
  }
});
