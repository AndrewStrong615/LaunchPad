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
import { serverSettings } from './settings.mjs';

const APP_PORT = 8787;
const PROOF_PORT = 10000;
// Half a CPU like Render's Starter, with twice its memory; the disk is a working copy.
const APP_SIZE = { vcpu: 0.5, memoryMib: 1024, diskMb: 5000 };
const PROOF_SIZE = 'standard-2';
const PROOF_IDLE_MS = 5 * 60_000;
const START_MS = 90_000;
const STOP_MS = 30_000;
// Where the move from Render is (move-data.mjs says so when it's done):
//   move   nothing runs; the data can be copied in. A new Worker starts here.
//   test   a private copy of what's live on Render: see TEST_OFF
//   live   the real thing. Nothing can be copied over it, unless LIFTOFF_MOVE
//          is set to 1 on the Worker.
const STAGES = ['move', 'test', 'live'];
// A test copy holds the same accounts, runs and keys as the live server, so it
// must not act on them: no AI (it would answer live runs' tools twice), no
// watching or alerts, no payments, and no renewing of one-click connections
// (each renewal ends the live server's own).
const TEST_OFF = /^(ANTHROPIC_|LIFTOFF_STRIPE_|LIFTOFF_CONNECT_)/;
const TEST_SET = { LIFTOFF_WATCH: '0', LIFTOFF_CHECKUPS: '0', LIFTOFF_AI: '0' };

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
    if (new URL(request.url).pathname.startsWith('/_move/')) return moving(request, env);
    return app(env).fetch(request);
  },
  // Every minute: keep the server running, so watching never stops.
  async scheduled(event, env) {
    if (ready(env)) await app(env).tick();
  },
};

// Data moving over from Render (cloudflare/move-data.mjs), from someone who
// holds LIFTOFF_CLOUD_SECRET.
async function moving(request, env) {
  const url = new URL(request.url);
  if (!(await same(bearer(request), await hmac(env.LIFTOFF_CLOUD_SECRET, 'liftoff-move')))) return text(403, 'No');
  url.pathname = url.pathname.slice('/_move'.length);
  return store(new Request(url, request), env, { move: true });
}

// Saving and reading Liftoff's data (persist.mjs Remote).
async function store(request, env, who) {
  const { origin, pathname, searchParams } = new URL(request.url);
  const stub = app(env);
  if (who.move && request.method === 'POST' && pathname === '/stage') {
    return (await stub.setStage((await request.json()).stage)) ? Response.json({ ok: true }) : text(409, 'Liftoff is already live here');
  }
  if (!(await stub.allows(who))) return text(409, 'A newer server took over');
  const sha = /^\/blob\/([a-f0-9]{64})$/.exec(pathname)?.[1];
  if (request.method === 'GET' && pathname === '/files') return Response.json(await stub.page(searchParams.get('after') || ''));
  if (request.method === 'GET' && pathname === '/totals') return Response.json(await stub.totals());
  if (request.method === 'POST' && pathname === '/commit') {
    const { ops } = await request.json();
    return (await stub.commit(who, ops)) ? Response.json({ ok: true }) : text(409, 'A newer server took over');
  }
  if (request.method === 'POST' && pathname === '/settings' && who.move) {
    await stub.saveSettings(await request.json(), origin);
    return Response.json({ ok: true });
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
    // What came over from Render, then what's set on the Worker itself.
    const { settings = {}, origin } = await this.savedSettings();
    let env = serverSettings({ ...settings, ...this.env });
    if ((await this.stage()) === 'test') env = { ...Object.fromEntries(Object.entries(env).filter(([k]) => !TEST_OFF.test(k))), ...TEST_SET, PUBLIC_URL: origin };
    return {
      image: this.box.images?.app,
      instance: APP_SIZE,
      env: { ...env, LIFTOFF_PROOF_URL: 'http://proof.liftoff.internal', LIFTOFF_PROOF_SECRET: await proofSecret(this.env), ...(this.env.OTLP ? { LIFTOFF_TRACE_URL: 'http://traces.liftoff.internal/v1/traces' } : {}) },
    };
  }

  // Each start gets its own token, and only the latest can save: a container
  // that was replaced but hasn't noticed can't overwrite newer data.
  async beforeStart() {
    if ((await this.stage()) === 'move') throw new Error('Liftoff is moving');
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    await this.ctx.storage.put('token', token);
    const { exports } = this.ctx;
    await this.box.interceptOutboundHttp('store.liftoff.internal', exports.StoreGateway({ props: {} }));
    await this.box.interceptOutboundHttp('proof.liftoff.internal', exports.ProofGateway({ props: {} }));
    await this.box.interceptOutboundHttp('traces.liftoff.internal', exports.TraceGateway({ props: {} }));
    return { LIFTOFF_STORE_URL: 'http://store.liftoff.internal', LIFTOFF_STORE_TOKEN: token };
  }

  async fetch(request) {
    if ((await this.stage()) === 'move') return text(503, 'Liftoff is moving and will be back soon.', { 'retry-after': '300' });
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
    if ((await this.stage()) === 'move') return;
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

  // ---------- moving in ----------

  async stage() {
    return (await this.ctx.storage.get('stage')) || 'move';
  }

  // False when Liftoff is live here: its data isn't to be written over.
  async setStage(next) {
    if (!STAGES.includes(next) || ((await this.stage()) === 'live' && this.env.LIFTOFF_MOVE !== '1')) return false;
    await this.ctx.storage.put('stage', next);
    if (next === 'move') {
      // A test copy that's running, or about to, saves and stops first.
      await this.starting?.catch(() => {});
      await this.stop();
    }
    return true;
  }

  // The server's settings as they were on Render, kept encrypted with
  // LIFTOFF_CLOUD_SECRET, which itself is only ever set on the Worker. Who
  // hosts Liftoff changes with this copy, so the legal pages get its date.
  async saveSettings(settings, origin) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const moved = { origin, settings: { ...serverSettings(settings), LIFTOFF_LEGAL_UPDATED: new Date().toISOString().slice(0, 10) } };
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.settingsKey(), new TextEncoder().encode(JSON.stringify(moved)));
    await this.ctx.storage.put('settings', { iv, data });
  }

  async savedSettings() {
    const box = await this.ctx.storage.get('settings');
    if (!box) return {};
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: box.iv }, await this.settingsKey(), box.data)));
  }

  async settingsKey() {
    const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(await hmac(this.env.LIFTOFF_CLOUD_SECRET, 'liftoff-settings')));
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }

  // ---------- the data (called by `store`) ----------

  async allows(who) {
    if (who.move) return (await this.stage()) === 'move';
    const token = await this.ctx.storage.get('token');
    return !!token && same(who.token, token);
  }

  async commit(who, ops) {
    if (!(await this.allows(who))) return false;
    const loose = this.ledger.commit(ops);
    // An app's old code goes as soon as nothing points at it. Waited for, so
    // the same code saved again next can't lose to this; `sweep` gets the rest.
    if (loose.length) await this.env.DATA.delete(loose.map((b) => `blobs/${b}`)).catch((e) => console.warn(`Old code not removed yet: ${e.message}`));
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
