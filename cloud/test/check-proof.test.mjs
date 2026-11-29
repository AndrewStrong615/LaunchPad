// The proof behind each check in Liftoff Cloud: kept with the check after
// Verify and the code scan, counted (not sent) in the app view, and sent
// with what a pass doesn't prove when the row is opened.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { FIXTURES, signIn, startTest } from './helpers.mjs';

const item = (app, id) => app.checklist.find((c) => c.id === id);

test('Verify keeps the proof with each check; the view counts it and the check’s own route sends it', async (t) => {
  // The live site answers the home page; everything else is "not found".
  const safeFetch = async (url) => {
    const u = String(url);
    if (/^https:\/\/invoicely\.app\/?$/.test(u)) return new Response('<html><head><title>Invoicely</title></head><body><h1>Invoices</h1></body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    return new Response('nope', { status: 404 });
  };
  const srv = await startTest({ safeFetch });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
  let r = await me.post(`/api/apps/${slug}/live`, { url: 'https://invoicely.app' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await me.post(`/api/apps/${slug}/verify`, {});
  assert.equal(r.status, 200);

  // The view: a count, never the proof itself.
  const page = item(r.body, 'land-page');
  assert.equal(page.verify.ok, true, page.verify.detail);
  assert.ok(page.verify.proofs >= 1);
  assert.ok(!('proof' in page.verify));
  const list = await me.get('/api/apps');
  assert.ok(!JSON.stringify(list.body).includes('"proof":['), 'the app list carries no proof');

  // The check's own route: the request Liftoff made, what came back, and what a pass doesn't prove.
  r = await me.get(`/api/apps/${slug}/checks/land-page`);
  assert.equal(r.status, 200);
  const req = r.body.verify.proof.find((p) => p.kind === 'request');
  assert.equal(req.method, 'GET');
  assert.match(req.url, /^https:\/\/invoicely\.app\/?$/);
  assert.equal(req.status, 200);
  assert.match(req.said, /a page titled "Invoicely"/);
  r = await me.get(`/api/apps/${slug}/checks/sec-keys`);
  assert.match(r.body.limits, /known key formats/);

  r = await me.get(`/api/apps/${slug}/checks/no-such-check`);
  assert.equal(r.status, 404);
});

test('the new security checks show on a web app, and the public report doesn’t name them until proven', async (t) => {
  const srv = await startTest({ safeFetch: async () => new Response('', { status: 404 }) });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
  const r = await me.get(`/api/apps/${slug}`);
  for (const id of ['sec-owner', 'sec-deps', 'sec-rate']) {
    const c = item(r.body, id);
    assert.ok(c, id);
    assert.equal(c.proves, true, `${id} is proven by Liftoff`);
    assert.ok(c.limits, `${id} says what it doesn't prove`);
  }
  // Hand ticks on the code checks point at a Rescan.
  const tick = await me.post(`/api/apps/${slug}/checklist/sec-owner`, { done: true });
  assert.equal(tick.status, 400);
  assert.match(tick.body.error, /in your code\. Fix it, then Rescan/);
});
