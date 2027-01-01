// The front door: one address, over https (worker.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve: (spec, ctx, next) => (spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject {} export class WorkerEntrypoint {}', shortCircuit: true } : next(spec, ctx)),
});
const { default: worker } = await import('../worker.mjs');

const env = (more = {}) => ({
  LIFTOFF_CLOUD_SECRET: 'x'.repeat(32),
  PUBLIC_URL: 'https://app.example',
  APP: { idFromName: (n) => n, get: () => ({ fetch: async () => new Response('the app') }) },
  ...more,
});
const ask = (url, e = env()) => worker.fetch(new Request(url), e);

test('http and www go to the https address, path and all', async () => {
  for (const url of ['http://app.example/r/abc?x=1', 'http://www.app.example/r/abc?x=1', 'https://www.app.example/r/abc?x=1']) {
    const res = await ask(url);
    assert.equal(res.status, 308, url);
    assert.equal(res.headers.get('location'), 'https://app.example/r/abc?x=1', url);
  }
  assert.equal(await (await ask('https://app.example/')).text(), 'the app');
});

test('with no address set, or a local one, nothing is sent away', async () => {
  assert.equal(await (await ask('http://localhost:8787/', env({ PUBLIC_URL: undefined }))).text(), 'the app');
  assert.equal(await (await ask('http://localhost:8787/', env({ PUBLIC_URL: 'http://localhost:8787' }))).text(), 'the app');
});
