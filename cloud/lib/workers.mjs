// Code work on worker threads: unpacking an imported app, reading and
// scanning its code, Verify's checks, zipping a copy for a run, and checking
// a pull request's code (the jobs are in lib/code-worker.mjs). For a big app
// these take seconds of CPU, and on the server's own thread every other
// page and request would wait for them. Here they run beside it.
//
// Verify's requests still go out from the server's own thread (the worker
// asks, the job's `fetch` answers), so the safe fetch and the key-use log
// (lib/keylog.mjs) see every request as before.
//
// LIFTOFF_WORKERS sets how many threads (default 1); 0 does the work on the
// server's own thread, as before. A thread starts with the first job and
// stops after a minute with none. A job that runs past its time, or a thread
// that runs out of memory, fails its jobs, never the server.
import { Worker } from 'node:worker_threads';
import { HttpError } from './http.mjs';
import { JOBS, errorData, errorFrom, owned } from './code-worker.mjs';

const WORKER_FILE = new URL('./code-worker.mjs', import.meta.url);
// The most of an answer a job gets (a page, an API's reply).
const MAX_BODY = 8 * 1048576;
// A request the job didn't time out itself stops after this.
const FETCH_MS = 60_000;

// What a job's fetch answered, as plain data for the worker.
async function responseData(res) {
  const headers = res?.headers && typeof res.headers.entries === 'function' ? [...res.headers.entries()] : Object.entries(res?.headers || {});
  const base = { status: Number(res?.status ?? (res?.ok === false ? 500 : 200)), statusText: res?.statusText || '', url: res?.url || '', redirected: !!res?.redirected, ok: res?.ok, headers };
  if (!(res instanceof Response)) {
    // A stand-in (tests): what its text() and json() give.
    const text = typeof res?.text === 'function' ? await Promise.resolve().then(() => res.text()).catch(() => undefined) : undefined;
    const json = typeof res?.json === 'function' ? await Promise.resolve().then(() => res.json()).catch(() => undefined) : undefined;
    return { ...base, plain: true, ...(text !== undefined ? { text } : {}), ...(json !== undefined ? { json } : {}) };
  }
  if (!res.body) return { ...base, body: null };
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.length;
    if (n >= MAX_BODY) {
      reader.cancel().catch(() => {});
      break;
    }
  }
  return { ...base, body: owned(Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)), Math.min(n, MAX_BODY))) };
}

// The same jobs on this thread (LIFTOFF_WORKERS=0, and for a ctx with no pool).
export const here = {
  size: 0,
  run(name, input, { fetch = null } = {}) {
    return Promise.resolve().then(() => JOBS[name](input, { fetch }));
  },
  close: async () => {},
};
export const workersOf = (ctx) => ctx?.workers || here;

export class CodeWorkers {
  constructor({ size = 1, timeoutMs = 5 * 60_000, idleMs = 60_000, memoryMb = null } = {}) {
    this.size = Math.max(0, Math.min(8, Math.floor(Number(size) || 0)));
    this.timeoutMs = timeoutMs;
    this.idleMs = idleMs;
    this.memoryMb = memoryMb;
    this.threads = new Set();
    this.seq = 0;
    this.closed = false;
  }

  // Run one job and get what it returns. `fetch` makes the job's requests;
  // `transfer` hands big buffers over without copying them.
  run(name, input, { fetch = null, transfer = [] } = {}) {
    if (!this.size) return here.run(name, input, { fetch });
    if (this.closed) return Promise.reject(new Error('The server is stopping.'));
    return new Promise((resolve, reject) => {
      const t = this.pick();
      const id = ++this.seq;
      const job = { id, name, resolve, reject, fetch, requests: new Map() };
      job.timer = setTimeout(() => this.overtime(t, job), this.timeoutMs);
      job.timer.unref?.();
      t.jobs.set(id, job);
      clearTimeout(t.idle);
      t.worker.ref();
      try {
        t.worker.postMessage({ type: 'job', id, name, input }, transfer);
      } catch (e) {
        this.finish(t, job);
        reject(e);
      }
    });
  }

  // The thread with the fewest jobs, starting one while there are fewer than `size`.
  pick() {
    let best = null;
    for (const t of this.threads) if (!t.dying && (!best || t.jobs.size < best.jobs.size)) best = t;
    if (best && (best.jobs.size === 0 || this.threads.size >= this.size)) return best;
    return this.spawn();
  }

  spawn() {
    const worker = new Worker(WORKER_FILE, {
      workerData: { liftoff: true },
      ...(this.memoryMb ? { resourceLimits: { maxOldGenerationSizeMb: this.memoryMb } } : {}),
    });
    const t = { worker, jobs: new Map(), idle: null, dying: null };
    this.threads.add(t);
    worker.unref();
    worker.on('message', (m) => this.message(t, m));
    worker.on('error', (err) => this.lost(t, err));
    worker.on('exit', () => this.lost(t, null));
    return t;
  }

  message(t, m) {
    const job = t.jobs.get(m.id);
    if (!job) return;
    if (m.type === 'done') {
      this.finish(t, job);
      job.resolve(m.result);
    } else if (m.type === 'fail') {
      this.finish(t, job);
      job.reject(errorFrom(m.error));
    } else if (m.type === 'fetch') {
      this.answer(t, job, m);
    } else if (m.type === 'abort') {
      job.requests.get(m.req)?.abort();
    }
  }

  // Make a request for a job, on this thread, and send back what came of it.
  async answer(t, job, m) {
    const ctl = new AbortController();
    job.requests.set(m.req, ctl);
    let reply;
    try {
      if (!job.fetch) throw new Error('This job has no network.');
      const res = await job.fetch(m.url, { ...m.opts, signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(FETCH_MS)]) });
      reply = { type: 'fetched', req: m.req, res: await responseData(res) };
    } catch (e) {
      reply = { type: 'fetched', req: m.req, error: errorData(e) };
    } finally {
      job.requests.delete(m.req);
    }
    if (!t.jobs.has(job.id) || ctl.signal.aborted) return;
    const body = reply.res?.body;
    try {
      t.worker.postMessage(reply, body ? [body.buffer] : []);
    } catch {}
  }

  finish(t, job) {
    clearTimeout(job.timer);
    for (const ctl of job.requests.values()) ctl.abort();
    t.jobs.delete(job.id);
    if (t.jobs.size || t.dying) return;
    t.worker.unref();
    // An idle thread goes after a while, and its memory with it.
    t.idle = setTimeout(() => {
      if (t.jobs.size) return;
      t.dying = 'idle';
      t.worker.terminate().catch(() => {});
    }, this.idleMs);
    t.idle.unref?.();
  }

  // A job ran past its time: its thread may be stuck (a pattern that never
  // finishes on some odd file), so the thread goes, and its other jobs fail too.
  overtime(t, job) {
    if (!t.jobs.has(job.id)) return;
    this.finish(t, job);
    job.reject(new HttpError(503, 'Reading the code took too long, so Liftoff stopped. Try again, or leave out big generated files.'));
    t.dying = 'overtime';
    t.worker.terminate().catch(() => {});
  }

  // The thread stopped (out of memory, a crash, stopped above): its jobs fail.
  lost(t, err) {
    if (!this.threads.has(t)) return;
    this.threads.delete(t);
    clearTimeout(t.idle);
    const memory = err?.code === 'ERR_WORKER_OUT_OF_MEMORY';
    if (err && !memory) console.error('[liftoff-cloud] code worker stopped:', err?.stack || err);
    const why = memory
      ? new HttpError(413, "This app's code is too big for Liftoff to read in one go. Leave out big generated files (builds, data, vendored packages) and try again.")
      : t.dying === 'overtime'
        ? new HttpError(503, 'Liftoff stopped reading code for a job that took too long. Try again.')
        : new HttpError(503, 'Reading the code stopped unexpectedly. Try again.');
    for (const job of [...t.jobs.values()]) {
      clearTimeout(job.timer);
      for (const ctl of job.requests.values()) ctl.abort();
      job.reject(why);
    }
    t.jobs.clear();
  }

  async close() {
    this.closed = true;
    await Promise.all([...this.threads].map((t) => {
      t.dying = 'closed';
      clearTimeout(t.idle);
      return t.worker.terminate().catch(() => {});
    }));
  }
}
