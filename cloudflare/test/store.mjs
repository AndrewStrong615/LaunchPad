// A stand-in for the Worker's side of saving: the real Ledger on Node's own
// SQLite, blobs in a Map, over HTTP like worker.mjs `store` answers it.
import http from 'node:http';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Ledger } from '../ledger.mjs';

export function fakeStorage() {
  const db = new DatabaseSync(':memory:');
  const sql = {
    exec(query, ...params) {
      const st = db.prepare(query);
      const rows = /^\s*SELECT/i.test(query) ? st.all(...params) : (st.run(...params), []);
      return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]() };
    },
  };
  return {
    sql,
    transactionSync(fn) {
      db.exec('BEGIN');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

export async function startStore() {
  const ledger = new Ledger(fakeStorage());
  const blobs = new Map();
  const state = { ledger, blobs, token: 'one', down: false, slowMs: 0, commits: [], stage: 'move', stages: [], settings: null };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url.replace(/^\/_move\//, '/'), 'http://x');
    const send = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
    if (state.slowMs) await new Promise((r) => setTimeout(r, state.slowMs));
    if (state.down) return send(500, { error: 'down' });
    if (url.pathname === '/healthz') return state.stage === 'move' ? send(503, {}) : send(200, { ok: true });
    if (req.headers.authorization !== `Bearer ${state.token}`) return send(409, { error: 'newer' });
    const sha = url.pathname.match(/^\/blob\/(.+)$/)?.[1];
    if (url.pathname === '/stage') {
      if (state.stage === 'live') return send(409, {});
      state.stages.push((state.stage = JSON.parse(body).stage));
      return send(200, { ok: true });
    }
    if (url.pathname === '/settings') return (state.settings = JSON.parse(body)), send(200, { ok: true });
    if (url.pathname === '/totals') return send(200, ledger.totals());
    if (url.pathname === '/files') return send(200, ledger.page(url.searchParams.get('after') || ''));
    if (url.pathname === '/commit') {
      const { ops } = JSON.parse(body);
      state.commits.push(ops);
      for (const b of ledger.commit(ops)) blobs.delete(b);
      return send(200, { ok: true });
    }
    if (sha && req.method === 'PUT') {
      if (crypto.createHash('sha256').update(body).digest('hex') !== sha) return send(400, { error: 'checksum' });
      blobs.set(sha, body);
      return send(200, { ok: true });
    }
    if (sha && blobs.has(sha)) return send(200, blobs.get(sha));
    return send(404, { error: 'no' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  state.url = `http://127.0.0.1:${server.address().port}`;
  state.close = () => new Promise((r) => (server.closeAllConnections(), server.close(r)));
  return state;
}
