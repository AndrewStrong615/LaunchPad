// A look at a page for Pilot: what a visitor sees, the console's errors and
// the requests that failed, through the same guard and signed API as the
// purchase test.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { runLook } from '../look.mjs';
import { createWorker } from '../server.mjs';
import { signRequest, HEADER } from '../protocol.mjs';

const SECRET = 'test-secret-test-secret-test-secret-42';

// A broken app: it draws itself after load, its config call 404s, and it
// throws because an environment variable never made it into the build.
async function startPage() {
  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<!doctype html><title>Notely</title><body><div id="root"></div><script>
        setTimeout(() => { document.getElementById('root').innerHTML = '<h1>Welcome to Notely</h1><p>Your notes, everywhere.</p>'; }, 300);
        fetch('/api/config').then((r) => r.json()).catch(() => {});
        console.error('Missing VITE_SUPABASE_URL');
        setTimeout(() => { throw new Error('supabaseUrl is required.'); }, 50);
      </script></body>`);
    }
    if (req.url === '/blank') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<!doctype html><title>Blank</title><body></body>');
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('nope');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(() => r())) };
}

test('a look sees the page, the console errors and the failed requests', async () => {
  const page = await startPage();
  try {
    const out = await runLook({ chromium, url: `${page.url}/`, allowPrivate: true });
    assert.equal(out.ok, true, out.detail);
    assert.equal(out.status, 200);
    assert.equal(out.title, 'Notely');
    assert.match(out.text, /Welcome to Notely/, 'waits for an app that draws itself after load');
    assert.ok(out.console.some((l) => /error: Missing VITE_SUPABASE_URL/.test(l)), out.console.join('\n'));
    assert.ok(out.console.some((l) => /uncaught: supabaseUrl is required/.test(l)), out.console.join('\n'));
    assert.ok(out.failed.some((l) => /GET http:\/\/127\.0\.0\.1:\d+\/api\/config: 404/.test(l)), out.failed.join('\n'));
    assert.equal(out.shot.subarray(0, 3).toString('hex'), 'ffd8ff', 'a JPEG');

    // A phone is narrower (and its picture smaller).
    const phone = await runLook({ chromium, url: `${page.url}/blank`, device: 'phone', allowPrivate: true });
    assert.equal(phone.ok, true);
    assert.equal(phone.text, '');
    assert.ok(phone.shot.length < out.shot.length * 2);

    // Without allowPrivate, the guard keeps the browser off local addresses.
    const blocked = await runLook({ chromium, url: `${page.url}/`, allowPrivate: false });
    assert.equal(blocked.ok, false);
    assert.match(blocked.detail, /Liftoff blocked it .*127\.0\.0\.1/);
  } finally {
    await page.close();
  }
});

test('the worker answers a signed look, one at a time with purchase tests', async () => {
  const page = await startPage();
  const worker = createWorker({ secret: SECRET, chromium, allowPrivate: true });
  await new Promise((r) => worker.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${worker.server.address().port}`;
  const call = async (method, path, body, sign = true) => {
    const text = JSON.stringify(body);
    const headers = { 'content-type': 'application/json' };
    if (sign) headers[HEADER] = signRequest(SECRET, method, path, text);
    const r = await fetch(`${base}${path}`, { method, headers, body: text });
    return { status: r.status, body: await r.json() };
  };
  try {
    assert.equal((await call('POST', '/looks', { url: `${page.url}/` }, false)).status, 401);
    assert.equal((await call('POST', '/looks', { url: 'file:///etc/passwd' })).status, 400);
    const [a, b] = await Promise.all([call('POST', '/looks', { url: `${page.url}/`, device: 'phone' }), new Promise((r) => setTimeout(r, 100)).then(() => call('POST', '/looks', { url: `${page.url}/` }))]);
    assert.equal(a.status, 200);
    assert.equal(a.body.ok, true, a.body.detail);
    assert.equal(a.body.device, 'phone');
    assert.match(a.body.shot, /^\/9j\//, 'the screenshot comes back as base64 JPEG');
    assert.ok(a.body.console.length >= 2);
    assert.equal(b.status, 409, 'one look at a time');
    assert.equal(worker.busy, false);
  } finally {
    await worker.close();
    await page.close();
  }
});
