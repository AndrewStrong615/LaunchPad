// Keeps the data folder safe on Cloudflare, where the disk doesn't outlive
// the container. Liftoff writes plain files (cloud/lib/store.mjs), so this
// notes every write under the data folder as it happens and sends the files
// that changed to the ledger (ledger.mjs) a moment later, in order, one batch
// at a time. `guard` holds a page's answer until what it changed is saved:
// once someone sees "saved", it is.
//
// Only cloudflare/start.mjs loads this; on Render, Liftoff runs without it.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { INLINE_MAX } from './ledger.mjs';

const BATCH_BYTES = 6 * 1024 * 1024;
const SOURCE = /^(users\/[^/]+\/apps\/[^/]+\/source)(\/|$)/;
const SKIP = /^tmp(\/|$)|\.tmp$|^users\/[^/]+\/apps\/[^/]+\/source\.old-\d+(\/|$)/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The unit a path is saved as: an app's code as a whole, anything else as
// itself, and null for scratch files.
export function unitOf(rel) {
  if (!rel || rel.startsWith('..') || SKIP.test(rel)) return null;
  return SOURCE.exec(rel)?.[1] || rel;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err = (err + d).slice(-500)));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} stopped with ${code}: ${err.trim()}`))));
  });
}

async function shaOf(file) {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

// The ledger over HTTP, as the Worker answers it (worker.mjs `store`).
export class Remote {
  constructor({ url, token, fetch = globalThis.fetch }) {
    this.url = url.replace(/\/+$/, '');
    this.token = token;
    this.fetch = fetch;
  }

  async call(method, at, { body, headers } = {}) {
    const res = await this.fetch(`${this.url}${at}`, { method, body, headers: { authorization: `Bearer ${this.token}`, ...headers }, ...(body && typeof body !== 'string' ? { duplex: 'half' } : {}) });
    if (res.ok) return res;
    const e = new Error(`${method} ${at.split('?')[0]} answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    e.status = res.status;
    throw e;
  }

  async page(after) {
    return (await this.call('GET', `/files?after=${encodeURIComponent(after)}`)).json();
  }

  async commit(ops) {
    await (await this.call('POST', '/commit', { body: JSON.stringify({ ops }), headers: { 'content-type': 'application/json' } })).arrayBuffer();
  }

  async putBlob(sha, file, size) {
    await (await this.call('PUT', `/blob/${sha}`, { body: Readable.toWeb(fs.createReadStream(file)), headers: { 'content-length': String(size) } })).arrayBuffer();
  }

  async getBlob(sha, file) {
    const res = await this.call('GET', `/blob/${sha}`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file, { mode: 0o600 }));
    if ((await shaOf(file)) !== sha) throw new Error(`Blob ${sha.slice(0, 12)} came back damaged`);
  }
}

export class Persister {
  // onLost: called when this container may no longer save (a newer one took over).
  constructor({ dir, remote, delayMs = 200, retryMs = 500, againMs = 5000, onLost = () => {}, log = console }) {
    Object.assign(this, { dir: path.resolve(dir), remote, delayMs, retryMs, againMs, onLost, log });
    this.scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-save-'));
    this.dirty = new Set();
    this.seen = new Map(); // file → "mtime:size" as last saved, for sweep()
    this.flushing = null;
    this.timer = null;
    this.lost = false;
    this.request = new AsyncLocalStorage(); // the page being answered, for guard()
  }

  // ---------- putting the disk back ----------

  async restore({ parallel = 6 } = {}) {
    const started = Date.now();
    let files = 0;
    const blobs = [];
    for (let after = ''; after !== null; ) {
      const page = await this.remote.page(after);
      for (const f of page.files) {
        files++;
        if (f.blob) blobs.push(f);
        else {
          const abs = this.place(f);
          fs.writeFileSync(abs, Buffer.from(f.data, 'base64'), { mode: f.mode });
          this.settle(f, abs);
        }
      }
      after = page.next;
    }
    await Promise.all(Array.from({ length: Math.min(parallel, blobs.length) }, async () => {
      for (let f = blobs.pop(); f; f = blobs.pop()) await this.fetchBlob(f);
    }));
    return { files, ms: Date.now() - started };
  }

  place(f) {
    const abs = path.join(this.dir, f.path);
    if (!abs.startsWith(this.dir + path.sep)) throw new Error('A saved path points outside the data folder');
    fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o700 });
    return abs;
  }

  settle(f, abs) {
    fs.chmodSync(abs, f.mode);
    fs.utimesSync(abs, f.mtime / 1000, f.mtime / 1000);
    this.note(f.path, abs);
  }

  async fetchBlob(f) {
    const abs = this.place(f);
    const tmp = path.join(this.scratch, `in-${crypto.randomBytes(6).toString('hex')}`);
    try {
      await this.remote.getBlob(f.blob, tmp);
      if (f.kind === 'bundle') {
        fs.mkdirSync(abs, { recursive: true, mode: 0o700 });
        await run('tar', ['-xzf', tmp, '-C', abs]);
      } else {
        fs.copyFileSync(tmp, abs);
        this.settle(f, abs);
      }
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  // ---------- noticing writes ----------

  mark(target) {
    if (typeof target !== 'string' && !(target instanceof URL) && !Buffer.isBuffer(target)) return;
    const abs = path.resolve(target instanceof URL ? target.pathname : String(target));
    const unit = abs.startsWith(this.dir + path.sep) ? unitOf(path.relative(this.dir, abs)) : null;
    if (!unit) return;
    this.dirty.add(unit);
    const page = this.request.getStore();
    if (page) page.wrote = true;
    this.timer ||= setTimeout(() => {
      this.timer = null;
      this.flush().catch(() => {});
    }, this.delayMs);
  }

  // Wrap the fs calls that change files. Liftoff's modules all use
  // `import fs from 'node:fs'`, which is this same object. Worker threads
  // only write under tmp/, so they need none of this.
  track(target = fs) {
    const after = (obj, name, args) => {
      const real = obj[name];
      if (!real) return;
      obj[name] = Object.assign((...a) => {
        const touched = () => args.forEach((i) => this.mark(a[i]));
        let out;
        try {
          out = real.apply(obj, a);
        } catch (e) {
          touched(); // it may have got part of the way
          throw e;
        }
        if (typeof out?.then === 'function') return out.finally(touched);
        touched();
        return out;
      }, real);
    };
    const one = [0];
    const calls = [['writeFile', one], ['appendFile', one], ['rm', one], ['unlink', one], ['rmdir', one], ['truncate', one], ['chmod', one], ['rename', [0, 1]], ['copyFile', [1]], ['cp', [1]]];
    for (const [name, args] of calls) {
      after(target, `${name}Sync`, args);
      after(target.promises, name, args);
    }
    if (target === fs) syncBuiltinESMExports();
    return this;
  }

  // ---------- saving ----------

  // Resolves once everything written before this call is saved. Rejects if
  // it couldn't be; what's unsaved stays queued and is tried again.
  async flush({ tries = 4 } = {}) {
    while (this.flushing) await this.flushing.catch(() => {});
    if (this.lost) throw new Error('A newer server took over');
    if (!this.dirty.size) return;
    this.flushing = this.save(tries).finally(() => (this.flushing = null));
    return this.flushing;
  }

  get pending() {
    return this.dirty.size > 0 || !!this.flushing;
  }

  async save(tries) {
    const units = [...this.dirty];
    this.dirty.clear();
    clearTimeout(this.timer);
    this.timer = null;
    for (let attempt = 1; ; attempt++) {
      try {
        let batch = [];
        let bytes = 0;
        for (const unit of units) {
          for await (const op of this.opsFor(unit)) {
            batch.push(op);
            bytes += op.data?.length || 200;
            if (bytes >= BATCH_BYTES) {
              await this.remote.commit(batch);
              batch = [];
              bytes = 0;
            }
          }
        }
        if (batch.length) await this.remote.commit(batch);
        return;
      } catch (e) {
        if (e.status === 409) {
          this.lost = true;
          this.log.error('[liftoff-cloud] A newer server took over; this one stops saving.');
          this.onLost();
          throw e;
        }
        if (attempt >= tries) {
          for (const u of units) this.dirty.add(u);
          this.timer ||= setTimeout(() => {
            this.timer = null;
            this.flush().catch(() => {});
          }, this.againMs);
          this.log.error(`[liftoff-cloud] Couldn't save ${units.length} change(s), trying again: ${e.message}`);
          throw e;
        }
        await sleep(this.retryMs * 2 ** (attempt - 1));
      }
    }
  }

  // What the disk says about one unit now: it changed, or it's gone.
  async *opsFor(unit) {
    const abs = path.join(this.dir, unit);
    const st = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!st) {
      this.forget(unit);
      yield { op: 'del', path: unit };
    } else if (SOURCE.test(unit)) yield await this.bundle(unit, abs);
    else if (st.isDirectory()) {
      this.forget(unit);
      yield { op: 'del', path: unit };
      for (const name of fs.readdirSync(abs)) {
        const child = unitOf(`${unit}/${name}`);
        if (child) yield* this.opsFor(child);
      }
    } else if (st.isFile()) yield await this.file(unit, abs, st);
  }

  async file(unit, abs, st) {
    const base = { op: 'put', kind: 'file', path: unit, mode: st.mode & 0o777, mtime: Math.round(st.mtimeMs) };
    this.note(unit, abs);
    if (st.size <= INLINE_MAX) {
      const data = fs.readFileSync(abs);
      if (data.length <= INLINE_MAX) return { ...base, data: data.toString('base64') };
    }
    const tmp = path.join(this.scratch, `out-${crypto.randomBytes(6).toString('hex')}`);
    fs.copyFileSync(abs, tmp);
    return { ...base, ...(await this.upload(tmp)) };
  }

  async bundle(unit, abs) {
    const tmp = path.join(this.scratch, `out-${crypto.randomBytes(6).toString('hex')}`);
    await run('tar', ['-czf', tmp, '-C', abs, '.']);
    return { op: 'put', kind: 'bundle', path: unit, mode: 0o700, mtime: Date.now(), ...(await this.upload(tmp)) };
  }

  async upload(tmp) {
    try {
      const size = fs.statSync(tmp).size;
      const blob = await shaOf(tmp);
      await this.remote.putBlob(blob, tmp, size);
      return { blob, size };
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  // ---------- the safety net ----------

  note(unit, abs) {
    const st = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (st) this.seen.set(unit, `${Math.round(st.mtimeMs)}:${st.size}`);
  }

  forget(unit) {
    for (const k of this.seen.keys()) if (k === unit || k.startsWith(`${unit}/`)) this.seen.delete(k);
  }

  // Compare the disk with what was saved, and queue anything track() missed
  // (a write through a call it doesn't wrap). Every file but the apps' code.
  sweep() {
    const found = [];
    const here = new Set();
    for (const unit of this.list()) {
      if (SOURCE.test(unit)) continue;
      here.add(unit);
      const st = fs.lstatSync(path.join(this.dir, unit), { throwIfNoEntry: false });
      if (st && this.seen.get(unit) !== `${Math.round(st.mtimeMs)}:${st.size}` && !this.dirty.has(unit)) found.push(unit);
    }
    for (const k of this.seen.keys()) if (!here.has(k) && !this.dirty.has(k)) found.push(k);
    for (const unit of found) this.mark(path.join(this.dir, unit));
    return found;
  }

  // Everything on the disk that's saved: each file, and each app's code as one.
  list(rel = '') {
    return fs.readdirSync(path.join(this.dir, rel), { withFileTypes: true }).flatMap((e) => {
      const unit = unitOf(rel ? `${rel}/${e.name}` : e.name);
      if (!unit) return [];
      if (e.isDirectory() && !SOURCE.test(unit)) return this.list(unit);
      return e.isFile() || e.isDirectory() ? [unit] : [];
    });
  }

  // Queue everything on the disk (cloudflare/move-data.mjs), one person at a time.
  markAll() {
    for (const name of fs.readdirSync(this.dir)) {
      const abs = path.join(this.dir, name);
      if (name !== 'users') this.mark(abs);
      else for (const uid of fs.readdirSync(abs)) this.mark(path.join(abs, uid));
    }
  }

  // A request handler that, when a page changed something, answers only once
  // that's saved. If it can't be, the connection drops, so nobody is told it
  // worked. Pages that only read don't wait.
  guard(handler) {
    return (req, res) => {
      const page = { wrote: false };
      const end = res.end.bind(res);
      res.end = (...args) => {
        if (!page.wrote) return end(...args);
        this.flush().then(() => end(...args), () => res.destroy());
        return res;
      };
      return this.request.run(page, handler, req, res);
    };
  }

  close() {
    clearTimeout(this.timer);
    fs.rmSync(this.scratch, { recursive: true, force: true });
  }
}
