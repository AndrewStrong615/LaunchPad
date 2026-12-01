// Many people at once: background refreshes that send only what changed
// (ETags, and per-app tags on the apps list), and code work (imports,
// rescans, Verify, zips, pull request checks) on worker threads.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory, ArchiveError } from '../lib/archive.mjs';
import { readApp } from '../lib/importer.mjs';
import { CodeWorkers } from '../lib/workers.mjs';
import { FIXTURES, signIn, startTest, tarGz, treeEntries, tmpDir } from './helpers.mjs';

const zipOf = (name) => zipDirectory(path.join(FIXTURES, name), { prefix: `${name}/` });
const upload = (me, name, file = `${name}.zip`) => me.call('POST', `/api/import/zip?name=${file}`, zipOf(name), { 'content-type': 'application/zip' });

test('the apps list sends only the apps that changed, and 304 when nothing did', async (t) => {
  const srv = await startTest();
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  assert.equal((await upload(me, 'next-saas')).status, 200);
  assert.equal((await upload(me, 'expo-recipes')).status, 200);

  // A caller that doesn't say which apps it has gets the plain list, as before.
  let r = await me.get('/api/apps');
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 2);
  assert.ok(r.body.every((a) => !('rev' in a) && a.checklist));
  const etag = r.headers.get('etag');
  assert.match(etag, /^"[\w-]{20}"$/);

  // The page says what it has (nothing yet): every app in full, with its rev.
  r = await me.call('GET', '/api/apps', undefined, { 'x-liftoff-have': '' });
  assert.equal(r.headers.get('etag'), etag);
  assert.ok(r.body.every((a) => /^[\w-]{20}$/.test(a.rev) && a.checklist && !a.same));
  const revs = Object.fromEntries(r.body.map((a) => [a.slug, a.rev]));
  const have = Object.values(revs).join(',');

  // Nothing changed: 304 and no body, also for a tag a proxy weakened.
  r = await me.call('GET', '/api/apps', undefined, { 'x-liftoff-have': have, 'if-none-match': etag });
  assert.equal(r.status, 304);
  assert.equal(r.text, '');
  r = await me.call('GET', '/api/apps', undefined, { 'x-liftoff-have': have, 'if-none-match': `W/${etag}` });
  assert.equal(r.status, 304);

  // One app changed: only that one comes in full.
  const recipes = Object.keys(revs).find((s) => s !== 'invoicely');
  assert.equal((await me.post('/api/apps/invoicely/tasks', { title: 'Buy the domain' })).status, 200);
  r = await me.call('GET', '/api/apps', undefined, { 'x-liftoff-have': have, 'if-none-match': etag });
  assert.equal(r.status, 200);
  assert.notEqual(r.headers.get('etag'), etag);
  const bySlug = Object.fromEntries(r.body.map((a) => [a.slug, a]));
  assert.ok(bySlug.invoicely.checklist && bySlug.invoicely.rev !== revs.invoicely);
  assert.ok(bySlug.invoicely.tasks.some((x) => x.title === 'Buy the domain'));
  assert.deepEqual(bySlug[recipes], { slug: recipes, rev: revs[recipes], same: true });
  // The answer is small: one app, not two.
  assert.ok(r.text.length < JSON.stringify(bySlug.invoicely).length + 200);

  // Accounts and the person's own details carry tags too.
  for (const p of ['/api/accounts', '/api/me']) {
    r = await me.get(p);
    assert.equal(r.status, 200);
    const tag = r.headers.get('etag');
    assert.ok(tag, `${p} has an ETag`);
    r = await me.call('GET', p, undefined, { 'if-none-match': tag });
    assert.equal(r.status, 304, p);
  }
  // A change answers in full again.
  const before = (await me.get('/api/me')).headers.get('etag');
  assert.equal((await me.post('/api/me/prefs', { theme: 'dark' })).status, 200);
  r = await me.call('GET', '/api/me', undefined, { 'if-none-match': before });
  assert.equal(r.status, 200);
  assert.equal(r.body.prefs.theme, 'dark');
});

test('imports, rescans and Verify read the code on a worker thread', async (t) => {
  const srv = await startTest();
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  assert.equal(srv.ctx.workers.size, 1);
  assert.equal(srv.ctx.workers.threads.size, 0, 'no thread until there is work');
  let r = await upload(me, 'next-saas');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.slug, 'invoicely');
  assert.equal(r.body.framework, 'Next.js');
  assert.equal(srv.ctx.workers.threads.size, 1);
  // Verify ran after the import, on the thread.
  const state = srv.ctx.store.loadApp(srv.ctx.store.listUsers()[0], 'invoicely');
  assert.ok(state?.lastVerifiedAt, 'Verify ran');
  r = await me.post('/api/apps/invoicely/rescan');
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.log.some((l) => l.msg === 'Rescanned the uploaded code'));
  r = await me.post('/api/apps/invoicely/verify');
  assert.equal(r.status, 200, r.text);
  // A broken zip still says what's wrong.
  r = await me.call('POST', '/api/import/zip?name=x.zip', Buffer.from('not a zip'), { 'content-type': 'application/zip' });
  assert.equal(r.status, 400);
  r = await me.call('POST', '/api/import/zip?name=empty.zip', zipDirectory(tmpDir()), { 'content-type': 'application/zip' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /No files found/);
});

test('a change made while the code is read is kept: the code is read again', async (t) => {
  const srv = await startTest();
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  assert.equal((await upload(me, 'next-saas')).status, 200);
  const pool = srv.ctx.workers;
  const run = pool.run.bind(pool);
  let reads = 0;
  pool.run = async (name, input, opts) => {
    const out = await run(name, input, opts);
    // The first read finishes after someone added a to-do.
    if (name === 'read' && ++reads === 1) assert.equal((await me.post('/api/apps/invoicely/tasks', { title: 'Added meanwhile' })).status, 200);
    return out;
  };
  const r = await me.post('/api/apps/invoicely/rescan');
  assert.equal(r.status, 200, r.text);
  assert.equal(reads, 2, 'read again into the newer state');
  assert.ok(r.body.tasks.some((x) => x.title === 'Added meanwhile'));
  assert.equal(r.body.log.filter((l) => l.msg === 'Rescanned the uploaded code').length, 1);
});

test('imports at the same moment: two uploads get two apps, one repository gets one', async (t) => {
  const tarball = tarGz(treeEntries(path.join(FIXTURES, 'next-saas'), 'acme-shop-abc123'));
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetch = async (url) => {
    const p = new URL(url).pathname;
    if (p === '/repos/acme/shop') return json({ owner: { login: 'acme' }, name: 'shop', full_name: 'acme/shop', html_url: 'https://github.com/acme/shop', default_branch: 'main', private: false });
    if (p === '/repos/acme/shop/tarball/main') return new Response(tarball, { status: 200 });
    if (p === '/repos/acme/shop/commits/main') return json({ sha: 'abc123' });
    return new Response('{}', { status: 404 });
  };
  const srv = await startTest({ fetch });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  const twins = await Promise.all([upload(me, 'next-saas', 'twin.zip'), upload(me, 'next-saas', 'twin.zip')]);
  assert.deepEqual(twins.map((r) => r.status), [200, 200]);
  assert.deepEqual(twins.map((r) => r.body.slug).sort(), ['invoicely', 'invoicely-2']);
  const shop = await Promise.all([1, 2].map(() => me.post('/api/import/github', { url: 'https://github.com/acme/shop' })));
  assert.deepEqual(shop.map((r) => r.status), [200, 200], shop.map((r) => r.text).join('\n'));
  assert.equal(shop[0].body.slug, shop[1].body.slug);
  const apps = (await me.get('/api/apps')).body;
  assert.equal(apps.filter((a) => a.cloud.source.fullName === 'acme/shop').length, 1);
  assert.equal(apps.length, 3);
});

test('LIFTOFF_WORKERS=0 reads code on the server thread, as before', async (t) => {
  const srv = await startTest({ env: { LIFTOFF_WORKERS: '0' } });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  const r = await upload(me, 'expo-recipes');
  assert.equal(r.status, 200, r.text);
  assert.equal(srv.ctx.workers.size, 0);
  assert.equal(srv.ctx.workers.threads.size, 0);
  assert.equal((await me.post(`/api/apps/${r.body.slug}/rescan`)).status, 200);
});

test('a job that runs too long, or a thread that stops, fails only its own jobs', async (t) => {
  const root = tmpDir();
  fs.cpSync(path.join(FIXTURES, 'next-saas'), root, { recursive: true });
  const state = readApp(null, root, 'invoicely');
  state.liveUrl = 'https://invoicely.example';
  const hang = () => new Promise(() => {});

  const pool = new CodeWorkers({ size: 1, timeoutMs: 400 });
  t.after(() => pool.close());
  // A request that never answers: the job stops at its time limit.
  await assert.rejects(pool.run('verify', { state, opts: { env: {} } }, { fetch: hang }), (e) => e.status === 503 && /took too long/.test(e.message));
  // The next job gets a new thread.
  const zip = await pool.run('zip', { root });
  assert.ok(zip instanceof Uint8Array && zip.length > 100);
  assert.equal(Buffer.from(zip).readUInt32LE(0), 0x04034b50);

  // A thread that stops takes its jobs with it, not the server.
  const slow = new CodeWorkers({ size: 1, timeoutMs: 60_000 });
  t.after(() => slow.close());
  const job = slow.run('verify', { state, opts: { env: {} } }, { fetch: hang });
  await new Promise((r) => setTimeout(r, 300));
  await [...slow.threads][0].worker.terminate();
  await assert.rejects(job, (e) => e.status === 503 && /stopped/.test(e.message));
  assert.equal(slow.threads.size, 0);

  // Errors keep their kind across the thread: a bad archive is still an ArchiveError.
  await assert.rejects(pool.run('unpack', { kind: 'zip', bytes: Buffer.from('not a zip'), dest: path.join(tmpDir(), 'src'), limits: {} }), (e) => e instanceof ArchiveError);
});

test("Verify's requests go out from the server thread, answers and errors intact", async (t) => {
  const root = tmpDir();
  fs.cpSync(path.join(FIXTURES, 'next-saas'), root, { recursive: true });
  const state = readApp(null, root, 'invoicely');
  state.liveUrl = 'https://invoicely.example';
  const seen = [];
  const fetch = async (url, opts = {}) => {
    seen.push({ url: String(url), method: opts.method || 'GET', signal: !!opts.signal });
    if (String(url).startsWith('https://invoicely.example')) {
      return new Response('<html><head><title>Invoicely</title></head><body><a href="/support">Support</a><a href="/signup">Start free</a></body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    const err = new TypeError('fetch failed');
    err.cause = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    throw err;
  };
  const pool = new CodeWorkers({ size: 1 });
  t.after(() => pool.close());
  const results = await pool.run('verify', { state, opts: { env: {}, only: ['land-support', 'land-cta'] } }, { fetch });
  assert.ok(seen.length > 0 && seen.every((s) => s.signal), 'requests made here, each with a time limit');
  const support = results.find((r) => r.id === 'land-support');
  assert.equal(support.ok, true, JSON.stringify(support));
  // The proof keeps what the page said, as it does on the server thread.
  assert.ok(support.proof?.some((p) => p.kind === 'request' && /invoicely\.example/.test(p.url)));
  // A request that fails reads the same as on the server thread, down to the cause's code.
  const fail = async () => {
    const err = new TypeError('fetch failed');
    err.cause = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    throw err;
  };
  const input = () => ({ state: structuredClone(state), opts: { env: {}, only: ['land-support'] } });
  const there = await pool.run('verify', input(), { fetch: fail });
  const onThisThread = await new CodeWorkers({ size: 0 }).run('verify', input(), { fetch: fail });
  assert.deepEqual(there, onThisThread);
  assert.equal(there[0].proof[0].error, 'ENOTFOUND');
});
