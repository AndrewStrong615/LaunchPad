// Saving Liftoff's data folder and putting it back (ledger.mjs, persist.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import realFs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Ledger, INLINE_MAX, goodPath } from '../ledger.mjs';
import { Persister, Remote, unitOf } from '../persist.mjs';
import { fakeStorage, startStore } from './store.mjs';

const quiet = { error() {}, warn() {} };
const tempDir = () => realFs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-persist-'));
// A copy of fs to wrap, so one test's tracking doesn't reach the others.
const ownFs = () => ({ ...realFs, promises: { ...realFs.promises } });

async function setup(t, opts = {}) {
  const store = await startStore();
  const dir = tempDir();
  const fs = ownFs();
  const saver = new Persister({ dir, remote: new Remote({ url: store.url, token: 'one' }), delayMs: 5, retryMs: 5, log: quiet, ...opts }).track(fs);
  t.after(async () => {
    saver.close();
    await store.close();
    realFs.rmSync(dir, { recursive: true, force: true });
  });
  const writeJson = (rel, data) => { // as cloud/lib/store.mjs does
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.1.abcd.tmp`, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(`${file}.1.abcd.tmp`, file);
  };
  const again = async () => { // a new container on an empty disk
    const dir2 = tempDir();
    const next = new Persister({ dir: dir2, remote: new Remote({ url: store.url, token: store.token }), log: quiet });
    t.after(() => (next.close(), realFs.rmSync(dir2, { recursive: true, force: true })));
    const out = await next.restore();
    return { dir: dir2, out, read: (rel) => realFs.readFileSync(path.join(dir2, rel), 'utf8'), has: (rel) => realFs.existsSync(path.join(dir2, rel)) };
  };
  return { store, dir, fs, saver, writeJson, again };
}

test('what is saved as what', () => {
  assert.equal(unitOf('users/u_abc/billing.json'), 'users/u_abc/billing.json');
  assert.equal(unitOf('users/u_abc/apps/shop/source/src/index.js'), 'users/u_abc/apps/shop/source');
  assert.equal(unitOf('users/u_abc/apps/source/state.json'), 'users/u_abc/apps/source/state.json', 'an app called "source"');
  assert.equal(unitOf('users/u_abc/apps/shop/source.old-1700000000000'), null);
  assert.equal(unitOf('tmp/x/y'), null);
  assert.equal(unitOf('users/u_abc/user.json.12.ab.tmp'), null);
  for (const p of ['', '/etc/passwd', '../x', 'a/../b', 'a//b', 'a\\b', './a']) assert.equal(goodPath(p), false, p);
});

test('a new container gets every file back: writes, appends, code, big files and deletes', async (t) => {
  const { dir, fs, saver, writeJson, store, again } = await setup(t);
  writeJson('users/u_abcdef/billing.json', { passes: ['shop'] });
  writeJson('sessions/gone.json', { uid: 'u_abcdef' });
  fs.mkdirSync(path.join(dir, 'billing'));
  fs.appendFileSync(path.join(dir, 'billing/log.jsonl'), 'one\n', { mode: 0o600 });
  const src = path.join(dir, 'users/u_abcdef/apps/shop/source');
  realFs.mkdirSync(path.join(dir, 'tmp/new/src'), { recursive: true });
  realFs.writeFileSync(path.join(dir, 'tmp/new/src/index.js'), 'let a = 1');
  fs.mkdirSync(path.dirname(src), { recursive: true });
  fs.renameSync(path.join(dir, 'tmp/new'), src); // how an import lands (cloud/lib/importer.mjs)
  const big = Buffer.alloc(INLINE_MAX + 5, 7);
  fs.writeFileSync(path.join(dir, 'big.bin'), big);
  await saver.flush();
  fs.appendFileSync(path.join(dir, 'billing/log.jsonl'), 'two\n');
  fs.rmSync(path.join(dir, 'sessions/gone.json'));
  await saver.flush();

  const c = await again();
  assert.deepEqual(JSON.parse(c.read('users/u_abcdef/billing.json')), { passes: ['shop'] });
  assert.equal(c.read('billing/log.jsonl'), 'one\ntwo\n');
  assert.equal(c.read('users/u_abcdef/apps/shop/source/src/index.js'), 'let a = 1');
  assert.ok(realFs.readFileSync(path.join(c.dir, 'big.bin')).equals(big));
  assert.equal(c.has('sessions/gone.json'), false);
  assert.equal(c.has('tmp'), false, 'scratch files stay behind');
  assert.equal(realFs.statSync(path.join(c.dir, 'users/u_abcdef/billing.json')).mode & 0o777, 0o600);
  assert.equal(store.blobs.size, 2);

  // Deleting the account takes everything, the code's object too.
  fs.rmSync(path.join(dir, 'users/u_abcdef'), { recursive: true, force: true });
  await saver.flush();
  assert.equal(store.blobs.size, 1);
  assert.deepEqual(store.ledger.page().files.map((f) => f.path), ['big.bin', 'billing/log.jsonl']);
});

test('new code replaces the old, and the old object goes', async (t) => {
  const { dir, fs, saver, store, again } = await setup(t);
  const src = path.join(dir, 'users/u_abcdef/apps/shop/source');
  const land = async (name) => {
    realFs.mkdirSync(path.join(dir, 'tmp/n'), { recursive: true });
    realFs.writeFileSync(path.join(dir, 'tmp/n', name), name);
    fs.mkdirSync(path.dirname(src), { recursive: true });
    const old = fs.existsSync(src) ? `${src}.old-${Date.now()}` : null;
    if (old) fs.renameSync(src, old);
    fs.renameSync(path.join(dir, 'tmp/n'), src);
    if (old) await fs.promises.rm(old, { recursive: true, force: true });
    await saver.flush();
  };
  await land('a.js');
  await land('b.js');
  assert.equal(store.blobs.size, 1);
  const c = await again();
  assert.deepEqual(realFs.readdirSync(path.join(c.dir, 'users/u_abcdef/apps/shop/source')), ['b.js']);
});

test('changes are saved by themselves, and an outage only delays them', async (t) => {
  const { saver, writeJson, store } = await setup(t, { againMs: 20 });
  store.down = true;
  writeJson('a.json', { v: 1 });
  await assert.rejects(saver.flush({ tries: 2 }));
  assert.equal(saver.pending, true);
  store.down = false;
  writeJson('b.json', { v: 1 });
  for (let i = 0; i < 100 && saver.pending; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(store.ledger.page().files.map((f) => f.path), ['a.json', 'b.json']);
});

test('a server that was replaced can no longer save', async (t) => {
  let lost = 0;
  const { saver, writeJson, store } = await setup(t, { onLost: () => lost++ });
  store.token = 'two';
  writeJson('a.json', { v: 'stale' });
  await assert.rejects(saver.flush());
  assert.equal(lost, 1);
  assert.equal(store.ledger.totals().files, 0);
});

test('a page that changes something answers once it is saved; one that only reads does not wait', async (t) => {
  const { saver, writeJson, store } = await setup(t, { delayMs: 60_000 });
  const server = http.createServer(saver.guard(async (req, res) => {
    await null;
    if (req.url === '/save') writeJson('a.json', { v: 1 });
    res.writeHead(200).end(req.url);
  }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => (server.closeAllConnections(), server.close()));
  const at = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await (await fetch(`${at}/save`)).text(), '/save');
  assert.equal(store.ledger.totals().files, 1);

  store.token = 'two'; // saving fails for good
  assert.equal(await (await fetch(`${at}/read`)).text(), '/read');
  await assert.rejects(fetch(`${at}/save`), 'nobody is told it worked');
});

test('the sweep finds files written around the wrapper, and ones that vanished', async (t) => {
  const { dir, saver, writeJson, store } = await setup(t);
  writeJson('a.json', { v: 1 });
  writeJson('b.json', { v: 1 });
  await saver.flush();
  assert.deepEqual(saver.sweep(), []);
  realFs.writeFileSync(path.join(dir, 'c.json'), 'x');
  realFs.rmSync(path.join(dir, 'b.json'));
  assert.deepEqual(saver.sweep().sort(), ['b.json', 'c.json']);
  await saver.flush();
  assert.deepEqual(store.ledger.page().files.map((f) => f.path), ['a.json', 'c.json']);
  assert.deepEqual(saver.sweep(), []);
});

test('moving a whole folder over sends everything', async (t) => {
  const { dir, saver, store, again } = await setup(t, { delayMs: 60_000 });
  for (const [f, v] of [['agent.json', '{}'], ['users/u_aaaaaa/user.json', '1'], ['users/u_bbbbbb/apps/x/state.json', '2'], ['users/u_bbbbbb/apps/x/source/a.js', '3'], ['tmp/junk', 'x']]) {
    realFs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    realFs.writeFileSync(path.join(dir, f), v);
  }
  saver.markAll();
  await saver.flush();
  assert.equal(store.ledger.totals().files, 4);
  assert.equal(saver.list().length, 4, 'what move-data.mjs counts');
  const c = await again();
  assert.equal(c.read('users/u_bbbbbb/apps/x/source/a.js'), '3');
  assert.equal(c.read('agent.json'), '{}');
});

test('a batch lands whole or not at all, and paths stay inside the folder', () => {
  const l = new Ledger(fakeStorage());
  const put = (p) => ({ op: 'put', kind: 'file', path: p, mode: 0o600, mtime: 1, data: btoa('hi') });
  assert.throws(() => l.commit([put('ok.json'), put('../../etc/passwd')]), /bad path/);
  assert.equal(l.totals().files, 0);
  l.commit([put('a/b'), put('a/c'), put('a0'), put('a.b'), put('ab')]);
  l.commit([{ op: 'del', path: 'a' }]);
  assert.deepEqual(l.page().files.map((f) => f.path), ['a.b', 'a0', 'ab'], 'only the folder goes, not its neighbours');
});
