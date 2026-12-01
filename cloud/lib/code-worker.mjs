// The jobs that read an app's code, and the worker thread that runs them
// (lib/workers.mjs hands them out). Each job is a plain function of plain
// data, so it runs the same on a worker thread or, with LIFTOFF_WORKERS=0,
// on the server's own thread.
import fs from 'node:fs';
import path from 'node:path';
import { parentPort, isMainThread, workerData } from 'node:worker_threads';
import { detectProject } from '../../lib/detect.mjs';
import { walk } from '../../lib/scan.mjs';
import { runVerify } from '../../lib/verify.mjs';
import { ArchiveError, extractTarGz, extractZip, zipDirectory } from './archive.mjs';
import { HttpError } from './http.mjs';
import { readApp } from './importer.mjs';
import { problemsIn } from './prs.mjs';

function countFiles(dir) {
  let n = 0;
  const visit = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) visit(path.join(d, e.name));
      else n++;
    }
  };
  if (fs.existsSync(dir)) visit(dir);
  return n;
}

const asBuffer = (bytes) => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));

export const JOBS = {
  // Unpack an upload (zip) or a GitHub download (tar.gz) into `dest`: how
  // many files landed, and the name detection gives the app.
  unpack({ kind, bytes, dest, limits }) {
    const out = (kind === 'zip' ? extractZip : extractTarGz)(asBuffer(bytes), dest, limits);
    const files = countFiles(dest);
    return { bytes: out?.bytes ?? null, files, slug: files ? detectProject(dest).slug : null };
  },

  // Read the code at `root` into the app's state (lib/importer.mjs readApp).
  read({ state, root, slug, source }) {
    return readApp(state, root, slug, source);
  },

  // Verify's checks (lib/verify.mjs). Their requests go through `fetch`,
  // which the server's own thread answers.
  verify({ state, opts }, { fetch }) {
    return runVerify(state, { ...opts, files: walk(state.root), fetch });
  },

  // A copy of the code for a run's sandbox.
  zip({ root }) {
    return zipDirectory(root, { prefix: '' });
  },

  // A pull request's code: unpacked, then what it would break (lib/prs.mjs).
  pr({ tarball, dir, limits, state, changed }) {
    extractTarGz(asBuffer(tarball), dir, limits);
    return problemsIn(state, dir, new Set(changed));
  },
};

// An error as plain data, to cross between threads.
export function errorData(e) {
  return {
    name: e?.name || 'Error',
    message: String(e?.message ?? e),
    code: e?.code ?? null,
    status: typeof e?.status === 'number' ? e.status : null,
    kind: e instanceof ArchiveError ? 'archive' : e instanceof HttpError ? 'http' : null,
    cause: e?.cause ? { name: e.cause.name || 'Error', message: String(e.cause.message ?? ''), code: e.cause.code ?? null } : null,
    stack: e?.stack || null,
  };
}

// And back: ArchiveError and HttpError stay what they were, so the callers'
// `instanceof` checks still work.
export function errorFrom(d) {
  const e = d.kind === 'archive' ? new ArchiveError(d.message) : d.kind === 'http' ? new HttpError(d.status, d.message) : new Error(d.message);
  if (d.name && d.name !== e.name) Object.defineProperty(e, 'name', { value: d.name, configurable: true, writable: true });
  if (d.code) e.code = d.code;
  if (d.status && !e.status) e.status = d.status;
  if (d.cause) e.cause = Object.assign(new Error(d.cause.message), { name: d.cause.name, ...(d.cause.code ? { code: d.cause.code } : {}) });
  if (d.stack) e.stack = d.stack;
  return e;
}

// ---------- on the worker thread ----------

// What a check passed to fetch, as plain data.
function requestData(opts = {}) {
  const h = opts.headers;
  const headers = !h ? {} : typeof h.entries === 'function' && !Array.isArray(h) ? Object.fromEntries(h.entries()) : Array.isArray(h) ? Object.fromEntries(h) : { ...h };
  let body = opts.body ?? null;
  if (body instanceof URLSearchParams) {
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
    body = body.toString();
  } else if (body instanceof ArrayBuffer) body = new Uint8Array(body);
  else if (body !== null && typeof body !== 'string' && !(body instanceof Uint8Array)) body = String(body);
  return { method: opts.method || 'GET', headers, body, redirect: opts.redirect || 'follow' };
}

// The answer the server's thread sent, as a Response again.
function responseFrom(r) {
  const headers = new Headers(r.headers);
  if (r.plain || r.status < 200 || r.status > 599) {
    // A stand-in from a test, or a status a Response can't carry.
    let used = false;
    const take = () => {
      if (used) throw new TypeError('Body has already been used');
      used = true;
    };
    return {
      ok: r.ok ?? (r.status >= 200 && r.status < 300),
      status: r.status,
      statusText: r.statusText,
      url: r.url,
      redirected: r.redirected,
      headers,
      body: null,
      get bodyUsed() { return used; },
      text: async () => (take(), r.text ?? (r.json !== undefined ? JSON.stringify(r.json) : r.body ? Buffer.from(r.body).toString('utf8') : '')),
      json: async () => (take(), r.json !== undefined ? r.json : JSON.parse(r.text ?? (r.body ? Buffer.from(r.body).toString('utf8') : ''))),
    };
  }
  const empty = [204, 205, 304].includes(r.status);
  const res = new Response(empty ? null : r.body, { status: r.status, statusText: r.statusText, headers });
  Object.defineProperty(res, 'url', { value: r.url || '' });
  Object.defineProperty(res, 'redirected', { value: !!r.redirected });
  return res;
}

// A Uint8Array that owns its whole buffer, so it can be handed over without a copy.
export function owned(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8 : new Uint8Array(u8);
}

if (!isMainThread && workerData?.liftoff && parentPort) {
  const waiting = new Map();
  let seq = 0;
  // fetch for one job: the server's thread makes the request.
  const fetchFor = (id) => (url, opts = {}) => new Promise((resolve, reject) => {
    const req = ++seq;
    const signal = opts.signal;
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      if (!waiting.delete(req)) return;
      parentPort.postMessage({ type: 'abort', id, req });
      reject(signal.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const settle = (fn) => (v) => {
      signal?.removeEventListener('abort', onAbort);
      fn(v);
    };
    waiting.set(req, { resolve: settle((r) => resolve(responseFrom(r))), reject: settle((e) => reject(errorFrom(e))) });
    let data;
    try {
      data = requestData(opts);
    } catch (e) {
      waiting.delete(req);
      return reject(e);
    }
    parentPort.postMessage({ type: 'fetch', id, req, url: String(url?.url ?? url), opts: data });
  });
  parentPort.on('message', async (m) => {
    if (m.type === 'fetched') {
      const w = waiting.get(m.req);
      if (!w) return;
      waiting.delete(m.req);
      return m.error ? w.reject(m.error) : w.resolve(m.res);
    }
    if (m.type !== 'job') return;
    try {
      if (!JOBS[m.name]) throw new Error(`No such job: ${m.name}`);
      let result = await JOBS[m.name](m.input, { fetch: fetchFor(m.id) });
      const transfer = [];
      if (result instanceof Uint8Array) {
        result = owned(result);
        transfer.push(result.buffer);
      }
      parentPort.postMessage({ type: 'done', id: m.id, result }, transfer);
    } catch (e) {
      parentPort.postMessage({ type: 'fail', id: m.id, error: errorData(e) });
    }
  });
}
