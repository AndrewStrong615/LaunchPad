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
import { readEnv, serverSettings } from './settings.mjs';

const APP_PORT = 8787;
const PROOF_PORT = 10000;
// Half a CPU like Render's Starter, with twice its memory; the disk is a working copy.
const APP_SIZE = { vcpu: 0.5, memoryMib: 1024, diskMb: 5000 };
const PROOF_SIZE = 'standard-2';
const PROOF_IDLE_MS = 5 * 60_000;
const START_MS = 90_000;
const STOP_MS = 30_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (status, body, headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const app = (env) => env.APP.get(env.APP.idFromName('liftoff'), { locationHint: 'enam' });

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
}
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)))));
  return crypto.subtle.timingSafeEqual(x, y);
}
// What the server and its test browser sign requests to each other with.
const proofSecret = (env) => env.LIFTOFF_PROOF_SECRET || hmac(env.LIFTOFF_CLOUD_SECRET, 'liftoff-proof');
const ready = (env) => typeof env.LIFTOFF_CLOUD_SECRET === 'string' && env.LIFTOFF_CLOUD_SECRET.length >= 32;
const NOT_YET = 'Liftoff isn’t set up here yet.';
const bearer = (request) => (request.headers.get('authorization') || '').replace(/^Bearer /, '');

export default {
  async fetch(request, env) {
    if (!ready(env)) {
      console.error('Set LIFTOFF_CLOUD_SECRET (32+ characters) on this Worker.');
      return text(503, NOT_YET);
    }
    // One address: www goes to the domain itself, where sign-ins live, and
    // http to https.
    const { protocol, host, pathname, search } = new URL(request.url);
    const home = new URL(env.PUBLIC_URL || request.url);
    if (host !== home.host || protocol !== home.protocol) return Response.redirect(Object.assign(home, { pathname, search }).href, 308);
    return app(env).fetch(request);
  },
  // Every minute: keep the server running, so watching never stops.
  async scheduled(event, env) {
    if (ready(env)) await app(env).tick();
  },
};

// Saving and reading Liftoff's data (persist.mjs Remote).
async function store(request, env, who) {
  const { pathname, searchParams } = new URL(request.url);
  const stub = app(env);
  if (!(await stub.allows(who))) return text(409, 'A newer server took over');
  const sha = /^\/blob\/([a-f0-9]{64})$/.exec(pathname)?.[1];
  if (request.method === 'GET' && pathname === '/files') return Response.json(await stub.page(searchParams.get('after') || ''));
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
    return {
      image: this.box.images?.app,
      instance: APP_SIZE,
      env: { ...(await this.settings()), LIFTOFF_PROOF_URL: 'http://proof.liftoff.internal', LIFTOFF_PROOF_SECRET: await proofSecret(this.env), ...(this.env.OTLP ? { LIFTOFF_TRACE_URL: 'http://traces.liftoff.internal/v1/traces' } : {}) },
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
    if (request.method === 'POST' && new URL(request.url).pathname === '/_settings') return this.takeSettings(request);
    if (!(await this.settings()).PUBLIC_URL) return text(503, NOT_YET);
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
    if (!(await this.settings()).PUBLIC_URL) return;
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

  // ---------- settings ----------

  // What the server gets: the settings sent over from its old home, and over
  // those what's set on the Worker itself.
  async settings() {
    this.sent ??= await this.readSent();
    return { ...this.sent, ...serverSettings(this.env) };
  }

  // The old server's settings, sent once with a one-time code (README.md,
  // "Set it up"). The Worker only knows the code's SHA-256.
  async takeSettings(request) {
    const code = this.env.LIFTOFF_SETTINGS_CODE;
    if (!code || !(await same(await sha256(bearer(request)), code)) || (await this.ctx.storage.get('settingsCode')) === code) return text(403, 'That code is wrong, or was used already.\n');
    const { LIFTOFF_CLOUD_SECRET, ...settings } = serverSettings(readEnv(await request.text()));
    const names = Object.keys(settings).sort();
    if (!names.length) return text(400, 'No Liftoff settings in there. Run this in the liftoff-cloud service’s own shell.\n');
    settings.PUBLIC_URL = new URL(request.url).origin;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.settingsKey(), new TextEncoder().encode(JSON.stringify(settings)));
    await this.ctx.storage.put({ settings: { iv, data }, settingsCode: code });
    this.sent = settings;
    this.up = false; // the next request starts the server with these
    return text(200, `Done. Cloudflare has ${names.length} settings: ${names.join(', ')}\n`);
  }

  // Kept encrypted with LIFTOFF_CLOUD_SECRET, which is only ever on the Worker.
  async readSent() {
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
