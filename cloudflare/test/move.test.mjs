// Moving Liftoff over from Render (move-data.mjs, settings.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serverSettings } from '../settings.mjs';
import { startStore } from './store.mjs';

const SCRIPT = fileURLToPath(new URL('../move-data.mjs', import.meta.url));
const SECRET = 'a-test-secret-that-is-long-enough-0123456789';

async function setup(t) {
  const store = await startStore();
  store.token = crypto.createHmac('sha256', SECRET).update('liftoff-move').digest('hex');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-move-'));
  t.after(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  write('users/u_aaaaaa/user.json', '{"login":"ann"}');
  write('users/u_aaaaaa/apps/shop/source/index.js', 'one');
  const move = (args = [], env = {}) => new Promise((resolve) => {
    const settings = { LIFTOFF_CLOUD_SECRET: SECRET, LIFTOFF_DATA_DIR: dir, ANTHROPIC_API_KEY: 'sk-not-shown', LIFTOFF_WATCH: '1', OFF_LIFTOFF_STRIPE_SECRET_KEY: 'sk_off', RENDER_SERVICE_ID: 'srv', ...env };
    execFile(process.execPath, [SCRIPT, store.url.replace('127.0.0.1', 'localhost'), ...args], { env: { PATH: process.env.PATH, ...settings }, timeout: 20_000 }, (e, out, err) => resolve({ code: e ? e.code : 0, out, err }));
  });
  return { store, dir, write, move };
}

test('a test copy, then the real move, which nothing can write over', async (t) => {
  const { store, dir, write, move } = await setup(t);
  const paths = () => store.ledger.page().files.map((f) => f.path);
  const first = await move();
  assert.equal(first.code, 0, first.err);
  assert.deepEqual(paths(), ['users/u_aaaaaa/apps/shop/source', 'users/u_aaaaaa/user.json']);
  assert.deepEqual(store.stages, ['move', 'test']);
  assert.deepEqual(store.settings, { ANTHROPIC_API_KEY: 'sk-not-shown', LIFTOFF_WATCH: '1' }, 'its own settings only, and not the secret');
  assert.ok(!`${first.out}${first.err}`.includes('sk-not-shown'), 'a key is named, never shown');

  write('users/u_bbbbbb/user.json', '{}');
  fs.rmSync(path.join(dir, 'users/u_aaaaaa/apps'), { recursive: true });
  const second = await move(['--live']);
  assert.equal(second.code, 0, second.err);
  assert.deepEqual(paths(), ['users/u_aaaaaa/user.json', 'users/u_bbbbbb/user.json'], 'what the test copy had is gone');
  assert.equal(store.stage, 'live');

  write('users/u_cccccc/user.json', '{}');
  const third = await move();
  assert.equal(third.code, 1);
  assert.match(third.err, /already live/);
  assert.equal(paths().length, 2);
});

test('the real move waits until the site here is closed', async (t) => {
  const { store, move } = await setup(t);
  const site = http.createServer((req, res) => res.end('{"ok":true}'));
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  t.after(() => (site.closeAllConnections(), site.close()));
  const out = await move(['--live'], { PUBLIC_URL: `http://127.0.0.1:${site.address().port}` });
  assert.equal(out.code, 1);
  assert.match(out.err, /maintenance mode/);
  assert.deepEqual(store.stages, [], 'nothing was touched');
});

test('only the server’s settings go to the server', () => {
  assert.deepEqual(serverSettings({ PUBLIC_URL: 'https://x', LIFTOFF_WATCH: '', LIFTOFF_MOVE: '1', LIFTOFF_DATA_DIR: '/x', LIFTOFF_PROOF_URL: 'x:1', GITHUB_CLIENT_ID: 'id', PATH: '/bin', DATA: {} }), { PUBLIC_URL: 'https://x', GITHUB_CLIENT_ID: 'id' });
});
