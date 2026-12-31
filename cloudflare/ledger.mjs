// Where Liftoff's data lives on Cloudflare. A container's disk is gone when
// the container stops, so the disk is only a working copy: every file under
// the data folder is a row here, in the SQLite storage of the Durable Object
// that owns the container, and is put back on the disk when one starts.
//
//   files   one row per file; small files hold their bytes in `data`
//   blobs   larger files, and each app's imported code as one .tar.gz, are
//           objects in R2 named by their SHA-256; the row points at them
//
// Cloudflare can restore this storage to any minute of the last 30 days.
export const INLINE_MAX = 1024 * 1024; // a SQLite row holds 2 MB at most
export const PAGE_BYTES = 4 * 1024 * 1024;
export const SHA = /^[a-f0-9]{64}$/;
const KINDS = new Set(['file', 'bundle']);

// A path inside the data folder: relative, no empty, "." or ".." parts.
export function goodPath(p) {
  return typeof p === 'string' && p.length > 0 && p.length <= 1024 && !p.includes('\0') && !p.includes('\\') && p.split('/').every((s) => s && s !== '.' && s !== '..');
}

const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export class Ledger {
  // storage: a Durable Object's ctx.storage (SQLite). Tests pass a stand-in.
  constructor(storage) {
    this.storage = storage;
    this.sql = storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS files (
      path TEXT PRIMARY KEY, kind TEXT NOT NULL, mode INTEGER NOT NULL, mtime INTEGER NOT NULL,
      size INTEGER NOT NULL, data BLOB, blob TEXT)`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS files_blob ON files (blob) WHERE blob IS NOT NULL');
  }

  // Apply one batch of changes, all or nothing. Answers the blobs nothing
  // points at any more, for the caller to delete from R2.
  commit(ops) {
    if (!Array.isArray(ops)) throw new Error('ops must be a list');
    const clean = ops.map((op) => {
      if (!goodPath(op?.path)) throw new Error('bad path');
      if (op.op === 'del') return { op: 'del', path: op.path };
      if (op.op !== 'put' || !KINDS.has(op.kind)) throw new Error('bad op');
      const row = { op: 'put', path: op.path, kind: op.kind, mode: op.mode | 0, mtime: Math.round(Number(op.mtime) || 0), data: null, blob: null };
      if (op.blob !== undefined) {
        if (!SHA.test(op.blob)) throw new Error('bad blob');
        return { ...row, blob: op.blob, size: Number(op.size) || 0 };
      }
      if (op.kind === 'bundle' || typeof op.data !== 'string') throw new Error('bad op');
      const data = fromBase64(op.data);
      if (data.length > INLINE_MAX) throw new Error('too big to keep in a row');
      return { ...row, data, size: data.length };
    });
    const maybe = new Set();
    this.storage.transactionSync(() => {
      for (const op of clean) {
        // The path itself, and everything under it ("0" is the character after "/").
        const args = op.op === 'del' ? [op.path, `${op.path}/`, `${op.path}0`] : [op.path];
        const where = op.op === 'del' ? 'path = ? OR (path >= ? AND path < ?)' : 'path = ?';
        for (const r of this.sql.exec(`SELECT blob FROM files WHERE (${where}) AND blob IS NOT NULL`, ...args).toArray()) maybe.add(r.blob);
        if (op.op === 'del') this.sql.exec(`DELETE FROM files WHERE ${where}`, ...args);
        else {
          this.sql.exec(`INSERT INTO files (path, kind, mode, mtime, size, data, blob) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (path) DO UPDATE SET kind = excluded.kind, mode = excluded.mode, mtime = excluded.mtime, size = excluded.size, data = excluded.data, blob = excluded.blob`,
          op.path, op.kind, op.mode, op.mtime, op.size, op.data, op.blob);
        }
      }
    });
    return [...maybe].filter((b) => !this.has(b));
  }

  has(blob) {
    return this.sql.exec('SELECT 1 AS x FROM files WHERE blob = ? LIMIT 1', blob).toArray().length > 0;
  }

  // One page of files in path order, for putting the disk back.
  page(after = '') {
    const files = [];
    let bytes = 0;
    for (const r of this.sql.exec('SELECT path, kind, mode, mtime, size, data, blob FROM files WHERE path > ? ORDER BY path LIMIT 2000', after)) {
      files.push({ path: r.path, kind: r.kind, mode: r.mode, mtime: r.mtime, size: r.size, ...(r.blob ? { blob: r.blob } : { data: toBase64(new Uint8Array(r.data)) }) });
      bytes += r.blob ? 200 : r.size;
      if (bytes >= PAGE_BYTES) return { files, next: r.path };
    }
    return { files, next: files.length === 2000 ? files.at(-1).path : null };
  }

  totals() {
    const r = this.sql.exec('SELECT COUNT(*) AS files, COALESCE(SUM(size), 0) AS bytes FROM files').toArray()[0];
    return { files: Number(r.files), bytes: Number(r.bytes) };
  }
}
