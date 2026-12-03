// Keys where the app runs: Pilot copies a connected key into Supabase Edge
// Function secrets (Lovable apps) or a Netlify site (Bolt apps), after a yes.
// The real value goes from the server; the sandbox only ever has a placeholder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NEEDS_APPROVAL, describeTool, runTool, supabaseProjectOf } from '../lib/tools.mjs';
import { CUSTOM_TOOLS, kickoff, systemPrompt } from '../lib/agent.mjs';
import { zipDirectory } from '../lib/archive.mjs';
import { FIXTURES, signIn, startTest } from './helpers.mjs';

const KEY = 'creem_test_6f1d2a9b8c7e4f30';
const CREEM = {
  name: 'Creem',
  category: 'payments',
  docs: 'https://docs.creem.io/api-reference',
  hosts: 'test-api.creem.io, api.creem.io',
  keyName: 'CREEM_API_KEY',
  scheme: 'header',
  header: 'x-api-key',
  value: KEY,
  test: 'https://test-api.creem.io/v1/products/search',
};
const REF = 'abcdefghijklmnopqrst';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fakeNet(calls) {
  return async (url, opts = {}) => {
    const u = new URL(url);
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ host: u.host, method: opts.method || 'GET', path: u.pathname, query: u.search, auth: opts.headers?.authorization, body });
    if (u.host === 'test-api.creem.io') return json(200, { items: [] });
    if (u.host === 'api.supabase.com') {
      if (u.pathname === `/v1/projects/${REF}/secrets` && opts.method === 'POST') return new Response(null, { status: 201 });
      return json(404, { message: 'Project not found' });
    }
    if (u.host === 'api.netlify.com') {
      if (u.pathname === '/api/v1/sites') return json(200, [{ id: 'site_other', name: 'other', url: 'https://other.netlify.app', account_id: 'acc_1' }, { id: 'site_shop', name: 'shop-acme', ssl_url: 'https://shop-acme.netlify.app', account_id: 'acc_1' }]);
      if (u.pathname === '/api/v1/accounts/acc_1/env/CREEM_API_KEY') return json(404, { message: 'not found' });
      if (u.pathname === '/api/v1/accounts/acc_1/env/OLD_KEY' && (opts.method || 'GET') === 'GET') return json(200, { key: 'OLD_KEY' });
      if (u.pathname === '/api/v1/accounts/acc_1/env/OLD_KEY' && opts.method === 'PUT') return json(200, body);
      if (u.pathname === '/api/v1/accounts/acc_1/env' && opts.method === 'POST') return json(201, body);
    }
    return json(404, {});
  };
}

async function withApp(t, { accounts = {}, live = 'https://shop-acme.netlify.app', files = {} } = {}) {
  const me = await signIn(t.base);
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
  await me.post('/api/accounts/custom', CREEM);
  const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
  t.ctx.store.updateApp(uid, slug, (s) => {
    s.source = { type: 'github', owner: 'acme', repo: 'shop', fullName: 'acme/shop', ref: 'main' };
    s.liveUrl = live;
  });
  const state = t.ctx.store.loadApp(uid, slug);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(state.root, rel)), { recursive: true });
    fs.writeFileSync(path.join(state.root, rel), body);
  }
  const secrets = t.ctx.store.getSecrets(uid);
  for (const [id, { values, source = 'key' }] of Object.entries(accounts)) {
    secrets.accounts[id] = {
      connectedAt: new Date().toISOString(),
      source,
      values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, t.ctx.store.encrypt(v)])),
      ...(source === 'oauth' ? { oauth: { refresh: 'r', expiresAt: Date.now() + 3600_000, scope: null } } : {}),
    };
  }
  t.ctx.store.saveSecrets(uid, secrets);
  return { uid, slug, run: { uid, slug, id: 'r_test' } };
}

test('supabase_set_secret copies a key into the Edge Function secrets, after a yes', async () => {
  const calls = [];
  const t = await startTest({ safeFetch: fakeNet(calls) });
  try {
    const { uid, slug, run } = await withApp(t, { accounts: { supabase: { values: { SUPABASE_ACCESS_TOKEN: 'sbp_manual' } } }, files: { 'supabase/config.toml': `project_id = "${REF}"\n` } });
    const ctx = t.ctx;
    assert.equal(supabaseProjectOf(ctx.store.loadApp(uid, slug)), REF, 'found in supabase/config.toml');
    assert.match(NEEDS_APPROVAL.supabase_set_secret(ctx, run, { name: 'CREEM_API_KEY', from: 'CREEM_API_KEY' }), new RegExp(`Copy your CREEM_API_KEY into the Edge Function secret CREEM_API_KEY on the Supabase project ${REF}`));
    const out = await runTool(ctx, run, 'supabase_set_secret', { name: 'CREEM_API_KEY', from: 'CREEM_API_KEY' });
    assert.equal(out.isError, false, out.text);
    assert.match(out.text, /Functions read it at once/);
    assert.doesNotMatch(out.text, new RegExp(KEY));
    const post = calls.find((c) => c.host === 'api.supabase.com' && c.method === 'POST');
    assert.equal(post.path, `/v1/projects/${REF}/secrets`);
    assert.equal(post.auth, 'Bearer sbp_manual');
    assert.deepEqual(post.body, [{ name: 'CREEM_API_KEY', value: KEY }], 'the real value, never a placeholder');
    // Names Supabase keeps, keys that aren't connected, a project that isn't there.
    assert.match((await runTool(ctx, run, 'supabase_set_secret', { name: 'SUPABASE_URL', from: 'CREEM_API_KEY' })).text, /cannot start with SUPABASE_/);
    assert.match((await runTool(ctx, run, 'supabase_set_secret', { name: 'X', from: 'NOPE_KEY' })).text, /NOPE_KEY is not connected/);
    assert.match((await runTool(ctx, run, 'supabase_set_secret', { name: 'X', from: 'CREEM_API_KEY', project: 'zzzzzzzzzzzzzzzzzzzz' })).text, /Supabase answered 404: Project not found/);
    assert.match((await runTool(ctx, run, 'supabase_set_secret', { name: 'X', from: 'CREEM_API_KEY', project: 'not a ref' })).text, /can't tell which Supabase project/);
    // The key-use log says where the key went.
    const uses = ctx.keylog.view(run.uid).entries.map((e) => e.said);
    assert.ok(uses.some((s) => new RegExp(`Copied into the Supabase Edge Function secret CREEM_API_KEY on ${REF}`).test(s)), uses.join(' | '));
    assert.equal(describeTool('supabase_set_secret', { name: 'CREEM_API_KEY' }), 'Set CREEM_API_KEY in Supabase Edge Function secrets');
  } finally {
    await t.stop();
  }
});

test('supabase_set_secret without Supabase connected points Lovable Cloud apps to Lovable', async () => {
  const t = await startTest({ safeFetch: fakeNet([]) });
  try {
    const { run } = await withApp(t);
    const out = await runTool(t.ctx, run, 'supabase_set_secret', { name: 'CREEM_API_KEY', from: 'CREEM_API_KEY' });
    assert.equal(out.isError, true);
    assert.match(out.text, /Lovable Cloud/);
  } finally {
    await t.stop();
  }
});

test('a one-click Supabase token is never copied: it renews, so the copy would expire', async () => {
  const t = await startTest({ safeFetch: fakeNet([]) });
  try {
    const { run } = await withApp(t, { accounts: { supabase: { source: 'oauth', values: { SUPABASE_ACCESS_TOKEN: 'sbp_oauth' } } } });
    assert.equal(NEEDS_APPROVAL.supabase_set_secret(t.ctx, run, { name: 'TOKEN', from: 'SUPABASE_ACCESS_TOKEN', project: REF }), null, 'refused without asking');
    assert.match((await runTool(t.ctx, run, 'supabase_set_secret', { name: 'TOKEN', from: 'SUPABASE_ACCESS_TOKEN', project: REF })).text, /Liftoff renews/);
  } finally {
    await t.stop();
  }
});

test('netlify_set_env makes a secret variable on the site serving the live address, or updates it', async () => {
  const calls = [];
  const t = await startTest({ safeFetch: fakeNet(calls) });
  try {
    const { run } = await withApp(t, { accounts: { netlify: { values: { NETLIFY_AUTH_TOKEN: 'nfp_token' } } } });
    const ctx = t.ctx;
    assert.match(NEEDS_APPROVAL.netlify_set_env(ctx, run, { name: 'CREEM_API_KEY', from: 'CREEM_API_KEY' }), /secret environment variable CREEM_API_KEY on the app’s Netlify site \(production, deploy previews and branch deploys\)/);
    const out = await runTool(ctx, run, 'netlify_set_env', { name: 'CREEM_API_KEY', from: 'CREEM_API_KEY' });
    assert.equal(out.isError, false, out.text);
    assert.match(out.text, /Set CREEM_API_KEY as a secret on the Netlify site shop-acme/);
    const post = calls.find((c) => c.host === 'api.netlify.com' && c.method === 'POST');
    assert.equal(post.path, '/api/v1/accounts/acc_1/env', 'found by the live address');
    assert.match(post.query, /site_id=site_shop/);
    assert.equal(post.auth, 'Bearer nfp_token');
    assert.deepEqual(post.body, [{
      key: 'CREEM_API_KEY',
      scopes: ['builds', 'functions', 'runtime'],
      values: [{ context: 'production', value: KEY }, { context: 'deploy-preview', value: KEY }, { context: 'branch-deploy', value: KEY }],
      is_secret: true,
    }], 'a secret with its contexts spelled out, and the real value');
    // A variable that's already there is updated in place.
    calls.length = 0;
    const again = await runTool(ctx, run, 'netlify_set_env', { name: 'OLD_KEY', from: 'CREEM_API_KEY' });
    assert.equal(again.isError, false, again.text);
    assert.ok(calls.some((c) => c.method === 'PUT' && c.path === '/api/v1/accounts/acc_1/env/OLD_KEY'));
    // Names Netlify sets itself, and a site that isn't on the account.
    assert.match((await runTool(ctx, run, 'netlify_set_env', { name: 'NETLIFY_SITE', from: 'CREEM_API_KEY' })).text, /one Netlify sets itself/);
    assert.match((await runTool(ctx, run, 'netlify_set_env', { name: 'X', from: 'CREEM_API_KEY', site: 'nope' })).text, /No Netlify site "nope"/);
    const uses = ctx.keylog.view(run.uid).entries.map((e) => e.said);
    assert.ok(uses.some((s) => /Copied into the Netlify variable CREEM_API_KEY on shop-acme/.test(s)), uses.join(' | '));
  } finally {
    await t.stop();
  }
});

test('Pilot knows the tools and the builder the app came from', () => {
  const names = CUSTOM_TOOLS.map((x) => x.name);
  assert.ok(names.includes('supabase_set_secret') && names.includes('netlify_set_env'));
  const prompt = systemPrompt('Pilot');
  assert.match(prompt, /## Apps made with AI builders/);
  assert.match(prompt, /supabase_set_secret for Supabase Edge Functions/);
  const state = { name: 'Notely', framework: 'Vite', platforms: ['web'], builder: 'lovable', source: { type: 'zip' } };
  const envPlan = { vaulted: [], plain: {}, signing: [] };
  assert.match(kickoff({ state, steps: [], mode: 'zip', branch: 'b', envPlan }), /Made with Lovable: see "Apps made with AI builders"/);
  assert.doesNotMatch(kickoff({ state: { ...state, builder: null }, steps: [], mode: 'zip', branch: 'b', envPlan }), /Made with/);
});
