// Liftoff Cloud on Cloudflare. This Worker is the front door; the server
// itself (cloud/server.mjs, unchanged) runs in one container, and its test
// browser (proof/) in another that only runs while it's used.
//
//   LiftoffApp     owns the server's container and Liftoff's saved data
//   ProofBrowser   owns the test browser's container
//   *Gateway       answer the containers' own requests to *.liftoff.internal:
//                  saving data, the test browser, and tracing. No public
//                  address, no keys inside the containers.
//
// See cloudflare/README.md.
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { Ledger, SHA } from './ledger.mjs';

const APP_PORT = 8787;
const PROOF_PORT = 10000;
// Half a CPU like Render's Starter, with twice its memory; the disk is a working copy.
const APP_SIZE = { vcpu: 0.5, memoryMib: 1024, diskMb: 5000 };
const PROOF_SIZE = 'standard-2';
const PROOF_IDLE_MS = 5 * 60_000;
const START_MS = 90_000;
const STOP_MS = 30_000;
// Settings that go to the server: the same names as on Render (cloud/README.md).
const PASS = /^(LIFTOFF_|GITHUB_|ANTHROPIC_|PUBLIC_URL$)/;
const KEEP_BACK = new Set(['LIFTOFF_MOVE', 'LIFTOFF_DATA_DIR', 'LIFTOFF_PROOF_URL', 'LIFTOFF_PROOF_SECRET', 'LIFTOFF_TRACE_URL']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (status, body, headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const app = (env) => env.APP.get(env.APP.idFromName('liftoff'), { locationHint: 'enam' });

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
}
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)))));
  return crypto.subtle.timingSafeEqual(x, y);
}
// What the server and its test browser sign requests to each other with.
const proofSecret = (env) => env.LIFTOFF_PROOF_SECRET || hmac(env.LIFTOFF_CLOUD_SECRET, 'liftoff-proof');
const ready = (env) => typeof env.LIFTOFF_CLOUD_SECRET === 'string' && env.LIFTOFF_CLOUD_SECRET.length >= 32;
const bearer = (request) => (request.headers.get('authorization') || '').replace(/^Bearer /, '');

export default {
  async fetch(request, env) {
    if (!ready(env)) {
      console.error('Set LIFTOFF_CLOUD_SECRET (32+ characters) on this Worker.');
      return text(503, 'Liftoff isn’t set up here yet.');
    }
    if (env.LIFTOFF_MOVE === '1') return moving(request, env);
    return app(env).fetch(request);
  },
  // Every minute: keep the server running, so watching never stops.
  async scheduled(event, env) {
    if (ready(env) && env.LIFTOFF_MOVE !== '1') await app(env).tick();
  },
};

// While data moves over from Render (cloudflare/move-data.mjs), with
// LIFTOFF_MOVE=1: nothing runs, and only someone who holds
// LIFTOFF_CLOUD_SECRET can send files.
async function moving(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/_move/')) return text(503, 'Liftoff is moving and will be back soon.', { 'retry-after': '300' });
  if (!(await same(bearer(request), await hmac(env.LIFTOFF_CLOUD_SECRET, 'liftoff-move')))) return text(403, 'No');
  url.pathname = url.pathname.slice('/_move'.length);
  return store(new Request(url, request), env, { move: true });
}

// Saving and reading Liftoff's data (persist.mjs Remote).
async function store(request, env, who) {
  const { pathname, searchParams } = new URL(request.url);
  const stub = app(env);
  if (!(await stub.allows(who))) return text(409, 'A newer server took over');
  const sha = /^\/blob\/([a-f0-9]{64})$/.exec(pathname)?.[1];
  if (request.method === 'GET' && pathname === '/files') return Response.json(await stub.page(searchParams.get('after') || ''));
  if (request.method === 'GET' && pathname === '/totals') return Response.json(await stub.totals());
  if (request.method === 'POST' && pathname === '/commit') {
    const { ops } = await request.json();
    return (await stub.commit(who, ops)) ? Response.json({ ok: true }) : text(409, 'A newer server took over');
  }
  if (request.method === 'PUT' && sha) {
    // R2 checks the bytes against the name.
    await env.DATA.put(`blobs/${sha}`, request.body, { sha256: sha });
    return Response.json({ ok: true });
  }
  if (request.method === 'GET' && sha) {
    const found = await env.DATA.get(`blobs/${sha}`);
    return found ? new Response(found.body, { headers: { 'content-length': String(found.size) } }) : text(404, 'No such blob');
  }
  return text(404, 'Not found');
}

export class StoreGateway extends WorkerEntrypoint {
  fetch(request) {
    return store(request, this.env, { token: bearer(request) });
  }
}

// The test browser. Requests are signed by the server (proof/protocol.mjs).
export class ProofGateway extends WorkerEntrypoint {
  fetch(request) {
    return this.env.PROOF.get(this.env.PROOF.idFromName('proof'), { locationHint: 'enam' }).fetch(request);
  }
}

// Pilot's traces (cloud/lib/trace.mjs), to Cloudflare's Agents view. Tracing
// never gets in a run's way: a refused batch is logged and dropped.
export class TraceGateway extends WorkerEntrypoint {
  async fetch(request) {
    if (request.method !== 'POST' || !(await app(this.env).allows({ token: bearer(request) }))) return text(403, 'No');
    const body = await request.text();
    if (!this.env.OTLP) return new Response(null, { status: 204 });
    try {
      const res = await this.env.OTLP.ingest(body, { contentType: 'application/json' });
      if (res && res.ok === false) throw new Error(`refused with ${res.status}`);
    } catch (e) {
      console.warn(`Tracing: ${e.message}. Is agent tracing turned on for this account (Observability settings)?`);
      return text(502, 'Not recorded');
    }
    return new Response(null, { status: 204 });
  }
}

// One container and its life: started when needed, watched, stopped cleanly.
class Runner extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.box = ctx.container;
    this.exited = null;
    this.starting = null;
    if (this.box.running) this.follow();
  }

  follow() {
    this.exited = this.box.monitor().then(() => 'stopped', (e) => `stopped: ${e?.message || e}`).then((why) => {
      console.log(`${this.name} ${why}`);
      this.exited = null;
    });
  }

  // Running, on this version's image and settings, and answering.
  async ensure() {
    if (this.up && this.box.running) return;
    this.starting ||= this.bring().finally(() => (this.starting = null));
    return this.starting;
  }

  async bring() {
    this.up = false;
    const plan = await this.plan();
    const print = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([plan.image, plan.instance, plan.env]))));
    if (this.box.running && (await this.ctx.storage.get('print')) !== print) await this.stop();
    if (!this.box.running) {
      const extra = await this.beforeStart();
      await this.ctx.storage.put('print', print);
      this.box.start({ image: plan.image, instance: plan.instance, enableInternet: true, env: { ...plan.env, ...extra } });
      this.follow();
    }
    for (const until = Date.now() + START_MS; Date.now() < until; await sleep(250)) {
      if (!this.box.running && !this.exited) throw new Error(`${this.name} stopped while starting`);
      if (await this.healthy()) {
        this.up = true;
        return;
      }
    }
    await this.stop();
    throw new Error(`${this.name} didn’t start in time`);
  }

  async healthy() {
    try {
      const res = await this.box.getTcpPort(this.port).fetch(`http://box${this.health}`, { signal: AbortSignal.timeout(5000) });
      await res.body?.cancel();
      return res.status < 500;
    } catch {
      return false;
    }
  }

  // SIGTERM first: the server saves what's left before it goes.
  async stop() {
    this.up = false;
    if (!this.box.running) return;
    this.box.signal(15);
    await Promise.race([this.exited, sleep(STOP_MS)]);
    if (this.box.running) await this.box.destroy();
  }

  async pass(request) {
    const url = new URL(request.url);
    url.protocol = 'http:';
    return this.box.getTcpPort(this.port).fetch(new Request(url, request));
  }

  async beforeStart() {
    return {};
  }
}

export class LiftoffApp extends Runner {
  name = 'liftoff-cloud';
  port = APP_PORT;
  health = '/healthz';
  misses = 0;

  constructor(ctx, env) {
    super(ctx, env);
    this.ledger = new Ledger(ctx.storage);
  }

  async plan() {
    const env = Object.fromEntries(Object.entries(this.env).filter(([k, v]) => typeof v === 'string' && v !== '' && PASS.test(k) && !KEEP_BACK.has(k)));
    return {
      image: this.box.images?.app,
      instance: APP_SIZE,
      env: { ...env, LIFTOFF_PROOF_URL: 'http://proof.liftoff.internal', LIFTOFF_PROOF_SECRET: await proofSecret(this.env), ...(this.env.OTLP ? { LIFTOFF_TRACE_URL: 'http://traces.liftoff.internal/v1/traces' } : {}) },
    };
  }

  // Each start gets its own token, and only the latest can save: a container
  // that was replaced but hasn't noticed can't overwrite newer data.
  async beforeStart() {
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    await this.ctx.storage.put('token', token);
    const { exports } = this.ctx;
    await this.box.interceptOutboundHttp('store.liftoff.internal', exports.StoreGateway({ props: {} }));
    await this.box.interceptOutboundHttp('proof.liftoff.internal', exports.ProofGateway({ props: {} }));
    await this.box.interceptOutboundHttp('traces.liftoff.internal', exports.TraceGateway({ props: {} }));
    return { LIFTOFF_STORE_URL: 'http://store.liftoff.internal', LIFTOFF_STORE_TOKEN: token };
  }

  async fetch(request) {
    try {
      await this.ensure();
      return await this.pass(request);
    } catch (e) {
      console.error(`liftoff-cloud didn’t answer: ${e?.message || e}`);
      return text(503, 'Liftoff is restarting. Try again in a minute.', { 'retry-after': '30' });
    }
  }

  // Every minute. Starts the server if it's down, swaps it after a deploy or
  // a settings change (ensure), and replaces one that stopped answering.
  async tick() {
    await this.ensure();
    this.misses = (await this.healthy()) ? 0 : this.misses + 1;
    if (this.misses >= 3) {
      console.error('liftoff-cloud stopped answering; restarting it');
      this.misses = 0;
      await this.stop();
      await this.ensure();
    }
    const day = new Date().toISOString().slice(0, 10);
    if ((await this.ctx.storage.get('swept')) !== day) {
      await this.ctx.storage.put('swept', day);
      this.ctx.waitUntil(this.sweep());
    }
  }

  // ---------- the data (called by `store`) ----------

  async allows(who) {
    if (who.move) return this.env.LIFTOFF_MOVE === '1' && !this.box.running;
    const token = await this.ctx.storage.get('token');
    return !!token && same(who.token, token);
  }

  async commit(who, ops) {
    if (!(await this.allows(who))) return false;
    const loose = this.ledger.commit(ops);
    // An app's old code goes as soon as nothing points at it.
    if (loose.length) this.ctx.waitUntil(this.env.DATA.delete(loose.map((b) => `blobs/${b}`)));
    return true;
  }

  page(after) {
    return this.ledger.page(after);
  }

  totals() {
    return this.ledger.totals();
  }

  // Once a day: objects left behind by a batch that never finished.
  async sweep() {
    const old = Date.now() - 86400_000;
    let cursor;
    do {
      const list = await this.env.DATA.list({ prefix: 'blobs/', cursor });
      const loose = list.objects.filter((o) => +o.uploaded < old && SHA.test(o.key.slice(6)) && !this.ledger.has(o.key.slice(6))).map((o) => o.key);
      if (loose.length) await this.env.DATA.delete(loose);
      cursor = list.truncated ? list.cursor : null;
    } while (cursor);
  }
}

export class ProofBrowser extends Runner {
  name = 'liftoff-proof';
  port = PROOF_PORT;
  health = '/healthz';

  async plan() {
    return { image: this.box.images?.proof, instance: PROOF_SIZE, env: { PORT: String(PROOF_PORT), LIFTOFF_PROOF_SECRET: await proofSecret(this.env) } };
  }

  async fetch(request) {
    try {
      await this.ensure();
      await this.box.setInactivityTimeout(PROOF_IDLE_MS);
      return await this.pass(request);
    } catch (e) {
      console.error(`liftoff-proof didn’t answer: ${e?.message || e}`);
      return text(503, 'The test browser is starting. Try again in a minute.');
    }
  }
}
