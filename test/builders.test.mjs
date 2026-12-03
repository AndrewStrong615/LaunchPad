// Apps made with AI builders: which builder the code came from, sign-in
// through supabase-js alone (the Lovable and Bolt way), and the builders'
// own addresses counting as the host's domain, not the app's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-builders-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';

const { detectProject, BUILDERS } = await import('../lib/detect.mjs');
const { runVerify } = await import('../lib/verify.mjs');
const { walk } = await import('../lib/scan.mjs');

function makeApp(name, files) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  return dir;
}

const vite = { name: 'app', dependencies: { react: '18', '@supabase/supabase-js': '2' }, devDependencies: { vite: '5' } };

test('the builder the code came from', () => {
  const lovable = makeApp('lovable', { 'package.json': { ...vite, devDependencies: { ...vite.devDependencies, 'lovable-tagger': '1' } } });
  assert.equal(detectProject(lovable).builder, 'lovable');
  const linked = makeApp('lovable-readme', { 'package.json': vite, 'README.md': '# My app\n\n**URL**: https://lovable.dev/projects/0b1c2d3e\n' });
  assert.equal(detectProject(linked).builder, 'lovable');
  assert.equal(detectProject(makeApp('bolt', { 'package.json': vite, '.bolt/config.json': '{"template":"bolt-vite-react-ts"}' })).builder, 'bolt');
  assert.equal(detectProject(makeApp('v0', { 'package.json': { dependencies: { next: '15' } }, 'README.md': 'Continue building your app on: https://v0.app/chat/abc' })).builder, 'v0');
  assert.equal(detectProject(makeApp('replit', { 'package.json': vite, '.replit': 'run = "npm run dev"' })).builder, 'replit');
  assert.equal(detectProject(makeApp('cursor', { 'package.json': vite, '.cursor/rules/style.mdc': 'Use tabs' })).builder, 'cursor');
  assert.equal(detectProject(makeApp('windsurf', { 'package.json': vite, '.windsurfrules': 'x' })).builder, 'windsurf');
  // A Lovable app later edited in Cursor still lives in Lovable.
  assert.equal(detectProject(makeApp('both', { 'package.json': { ...vite, devDependencies: { 'lovable-tagger': '1' } }, '.cursorrules': 'x' })).builder, 'lovable');
  assert.equal(detectProject(makeApp('plain', { 'package.json': vite })).builder, null);
  assert.equal(BUILDERS.lovable, 'Lovable');
});

test('sign-in through supabase-js alone counts as Supabase Auth', () => {
  const signs = makeApp('signs-in', {
    'package.json': vite,
    'src/pages/Auth.tsx': "const { error } = await supabase.auth.signInWithPassword({ email, password });\n",
  });
  assert.equal(detectProject(signs).auth, 'supabaseAuth');
  const reads = makeApp('only-reads', { 'package.json': vite, 'src/App.tsx': "const { data } = await supabase.from('posts').select('*');\n" });
  assert.equal(detectProject(reads).auth, null, 'a database with no sign-in is not sign-in');
  // Code outside the app's own folders doesn't count.
  const vendored = makeApp('vendored', { 'package.json': vite, 'node_modules/x/index.js': 'supabase.auth.signUp()', 'src/App.tsx': '' });
  assert.equal(detectProject(vendored).auth, null);
});

test('a lovable.app or bolt.host address is the builder’s domain, not the app’s own', async () => {
  const dir = makeApp('hosted', { 'package.json': vite });
  for (const live of ['https://notely.lovable.app', 'https://notely-x1.bolt.host']) {
    const state = { root: dir, name: 'Notely', slug: 'notely', framework: 'Vite', platforms: ['web'], integrations: {}, auth: null, payments: [], steps: {}, checklist: {}, config: {}, deploys: [], tasks: [], log: [], liveUrl: live, profile: { set: { payments: false, accounts: false, database: false, email: false, ai: false, uploads: false, community: false, audience: 'customers' } } };
    const fetch = async (url) => (String(url).startsWith(live) ? new Response('<html><title>Notely</title></html>', { status: 200, headers: { 'content-type': 'text/html' } }) : new Response('', { status: 404 }));
    const [r] = await runVerify(state, { env: {}, files: walk(dir), only: ['host-domain'], fetch, repo: null, resolve: async () => ['76.76.21.21'] });
    assert.ok(r, 'host-domain applies');
    assert.equal(r.ok, false, `${live}: ${r.detail}`);
    assert.match(r.detail, /the host's default domain, not your own/);
  }
});
