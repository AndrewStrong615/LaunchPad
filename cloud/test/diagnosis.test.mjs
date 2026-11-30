// The first read of an app fits what it's for: a personal AI chat uploaded
// as a zip is read as just for its owner (no Stripe, sign-up or email), gets
// the AI checks on import, and "Who is it for?" reshapes the plan from the
// app page and from Pilot. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { signIn, startTest, tmpDir } from './helpers.mjs';

function jarvis() {
  const dir = path.join(tmpDir('lc-jarvis-'), 'jarvis');
  const files = {
    'package.json': JSON.stringify({ name: 'jarvis', private: true, dependencies: { next: '15', react: '19', ai: '4', '@ai-sdk/openai': '1' } }),
    'README.md': '# Jarvis\n\nMy personal AI assistant. A simple chat I can talk to.\n',
    'app/page.tsx': '"use client";\nimport { useChat } from "ai/react";\nexport default function Page() { const { messages } = useChat(); return <main>{messages.length}</main>; }\n',
    'app/api/chat/route.ts': 'import { openai } from "@ai-sdk/openai";\nimport { streamText } from "ai";\nexport async function POST(req: Request) {\n  const { messages } = await req.json();\n  return streamText({ model: openai("gpt-4o"), messages }).toDataStreamResponse();\n}\n',
  };
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return zipDirectory(dir);
}
const ids = (xs) => xs.map((x) => x.id);

test('a personal AI chat from a zip: read as just for you, AI checks on import, and the choice reshapes the plan', async (t) => {
  const srv = await startTest({});
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  const imported = await me.call('POST', '/api/import/zip?name=jarvis.zip', jarvis(), { 'content-type': 'application/zip' });
  assert.equal(imported.status, 200, imported.text);
  const slug = imported.body.slug;
  let app = (await me.get(`/api/apps/${slug}`)).body;

  assert.deepEqual([app.profile.audience.value, app.profile.audience.source], ['personal', 'scan']);
  assert.equal(app.profile.looksLike, 'an AI chat, just for you');
  assert.deepEqual(app.profile.features.filter((f) => f.on).map((f) => f.id), ['ai']);
  assert.ok(!app.tasks.some((x) => x.key === 'stripe-activate' || x.key === 'domain'), 'no Stripe or domain paperwork');
  assert.ok(app.tasks.some((x) => x.key === 'ai-spend-cap'));
  assert.ok(!ids(app.steps).some((id) => ['payments', 'auth', 'email', 'landing', 'analytics'].includes(id)));
  // The import ran the code checks: the AI ones say what to fix.
  const check = (id) => app.checklist.find((c) => c.id === id);
  assert.equal(check('ai-lock').verify.ok, false);
  assert.equal(check('ai-cap').verify.ok, false);
  assert.equal(check('ai-server').verify.ok, true);

  // The owner says other people will use it: the landing page joins, and
  // sign-in and a database are suggested, not added.
  let r = await me.post(`/api/apps/${slug}/profile`, { audience: 'customers' });
  assert.equal(r.status, 200, r.text);
  app = r.body;
  assert.deepEqual([app.profile.audience.value, app.profile.audience.source], ['customers', 'you']);
  for (const id of ['landing', 'analytics']) assert.ok(ids(app.steps).includes(id), id);
  assert.deepEqual(app.profile.suggested, ['accounts', 'database']);
  assert.ok(!ids(app.steps).includes('auth') && !ids(app.steps).includes('database'), 'they wait for a yes');
  assert.ok(!ids(app.steps).includes('payments'), 'payments still need a sign');
  assert.ok(ids(app.checklist).includes('ai-limits') && !ids(app.checklist).includes('ai-lock'));
  assert.equal((await me.post(`/api/apps/${slug}/profile`, { audience: 'friends' })).status, 400);
  r = await me.post(`/api/apps/${slug}/profile`, { audience: null });
  assert.deepEqual([r.body.profile.audience.value, r.body.profile.audience.source], ['personal', 'scan'], 'back to the guess');

  // Pilot sees who it's for, and changes it only through liftoff_profile.
  const { runTool } = await import('../lib/tools.mjs');
  const run = { uid: JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'dev-user.json'), 'utf8')).uid, slug };
  let plan = JSON.parse((await runTool(srv.ctx, run, 'liftoff_plan', {})).text);
  assert.equal(plan.profile.for, 'personal');
  assert.match(plan.profile.forFrom, /^a guess from the code: Its README says it’s for you/);
  assert.ok(plan.profile.doesNot.some((f) => f.id === 'payments' && /left out until the user says/.test(f.from)));
  const out = await runTool(srv.ctx, run, 'liftoff_profile', { audience: 'personal' });
  assert.equal(out.isError, false, out.text);
  plan = JSON.parse((await runTool(srv.ctx, run, 'liftoff_plan', {})).text);
  assert.deepEqual([plan.profile.for, plan.profile.forFrom], ['personal', 'the user']);
  assert.equal((await runTool(srv.ctx, run, 'liftoff_profile', { audience: 'friends' })).isError, true);
  assert.equal((await runTool(srv.ctx, run, 'liftoff_profile', {})).isError, true, 'a feature or an audience');
});
