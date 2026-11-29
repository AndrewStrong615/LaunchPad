// Each app's own name and logo in Liftoff Cloud: read when the code comes in,
// served to its owner only, filled in once for apps scanned before, and kept
// with each launch report.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { FIXTURES, signIn, startTest, tmpDir } from './helpers.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script><rect width="10" height="10"/></svg>';

// The next-saas fixture, plus files.
function appZip(files = {}) {
  const dir = tmpDir('lc-identity-');
  fs.cpSync(path.join(FIXTURES, 'next-saas'), dir, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return zipDirectory(dir);
}

test("an app's own name and logo, served to its owner only", async () => {
  const t = await startTest();
  try {
    const me = await signIn(t.base);
    const zip = appZip({ 'public/manifest.json': JSON.stringify({ name: 'Invoicely Pro', icons: [{ src: '/icon-512.png', sizes: '512x512' }] }), 'public/icon-512.png': PNG });
    let r = await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.name, 'Invoicely Pro');
    assert.equal(r.body.logo.type, 'image/png');
    assert.match(r.body.logo.hash, /^[0-9a-f]{16}$/);
    assert.equal(r.body.logo.path, undefined, 'where it sits in the code stays on the server');
    const slug = r.body.slug;

    r = await me.get(`/api/apps/${slug}/logo`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/png');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.match(r.headers.get('cache-control'), /^private/);
    assert.match(r.headers.get('content-security-policy'), /sandbox/);
    // Signed out: nothing.
    assert.equal((await fetch(`${t.base}/api/apps/${slug}/logo`)).status, 401);

    // Another picture is another address, so the page never shows a stale one.
    const before = r.headers.get('content-length');
    const firstHash = (await me.get(`/api/apps/${slug}`)).body.logo.hash;
    const svgZip = appZip({ 'app/icon.svg': SVG });
    r = await me.call('POST', `/api/import/zip?name=invoicely.zip`, svgZip, { 'content-type': 'application/zip' });
    const second = r.body;
    assert.notEqual(second.slug, slug, 'a second upload is a second app');
    assert.equal(second.name, 'Invoicely', 'no name of its own: the package name');
    assert.equal(second.logo.type, 'image/svg+xml');
    r = await me.get(`/api/apps/${second.slug}/logo`);
    assert.equal(r.headers.get('content-type'), 'image/svg+xml');
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'.*sandbox/, "the SVG's script can't run, even opened on its own");
    assert.notEqual(r.headers.get('content-length'), before);
    assert.notEqual(second.logo.hash, firstHash);

    // No logo in the code: the letter tile, and a 404 for the picture.
    r = await me.call('POST', '/api/import/zip?name=plain.zip', zipDirectory(path.join(FIXTURES, 'next-saas')), { 'content-type': 'application/zip' });
    assert.equal(r.body.logo, null);
    assert.equal((await me.get(`/api/apps/${r.body.slug}/logo`)).status, 404);
  } finally {
    await t.stop();
  }
});

test('apps scanned before get their name and logo once, without a rescan', async () => {
  const t = await startTest();
  try {
    const me = await signIn(t.base);
    const zip = appZip({ 'index.html': '<title>Invoicely | Get paid</title><link rel="apple-touch-icon" href="/touch.png">', 'public/touch.png': PNG });
    const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
    const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
    // As an app was kept before Liftoff read names and logos.
    const file = path.join(t.ctx.store.appDir(uid, slug), 'state.json');
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete old.logo;
    old.name = 'Next Saas';
    old.updatedAt = '2026-11-01T00:00:00.000Z';
    fs.writeFileSync(file, JSON.stringify(old));

    const apps = (await me.get('/api/apps')).body;
    const app = apps.find((a) => a.slug === slug);
    assert.equal(app.name, 'Invoicely');
    assert.equal(app.logo.type, 'image/png');
    assert.equal(app.updatedAt, '2026-11-01T00:00:00.000Z', "filling it in doesn't count as the app changing");
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.logo.path, 'public/touch.png');
    assert.equal(saved.name, 'Invoicely');
  } finally {
    await t.stop();
  }
});

test("a starter's name gives way to the repository's", async () => {
  const t = await startTest();
  try {
    const me = await signIn(t.base);
    const zip = appZip({ 'package.json': JSON.stringify({ name: 'vite-project', dependencies: { vite: '5', react: '18' } }) });
    const r = await me.call('POST', '/api/import/zip?name=larder.zip', zip, { 'content-type': 'application/zip' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.slug, 'larder');
    assert.equal(r.body.name, 'Larder');
  } finally {
    await t.stop();
  }
});

test('a launch report keeps the logo it was made with', async () => {
  const t = await startTest();
  try {
    const me = await signIn(t.base);
    const zip = appZip({ 'public/favicon.svg': SVG });
    const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
    const res = await me.post(`/api/apps/${slug}/report`);
    assert.equal(res.status, 200, res.text);
    const at = new URL(res.body.cloud.report.latest.url).pathname;
    const html = await (await fetch(`${t.base}${at}`)).text();
    assert.match(html, new RegExp(`<h1><img class="app-logo" src="${at}/logo\\.svg" alt="">Invoicely</h1>`));
    const pic = await fetch(`${t.base}${at}/logo.svg`);
    assert.equal(pic.status, 200);
    assert.equal(pic.headers.get('content-type'), 'image/svg+xml');
    assert.match(pic.headers.get('content-security-policy'), /sandbox/);
    assert.equal(pic.headers.get('x-robots-tag'), 'noindex');
    assert.equal(await pic.text(), SVG);
    assert.equal((await fetch(`${t.base}${at}/logo.png`)).status, 404);
    assert.equal((await fetch(`${t.base}${at}/logo.html`)).status, 404);
  } finally {
    await t.stop();
  }
});
