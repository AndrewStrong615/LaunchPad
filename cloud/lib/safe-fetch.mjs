// A fetch for URLs that users control (their live site, a PostHog host, a
// webhook URL Stripe reports). It refuses private, loopback and link-local
// addresses, checks the address actually connected to (so DNS rebinding can't
// slip through), follows redirects itself so every hop is checked, and caps
// response size. Returns a standard Response, so lib/verify.mjs and
// lib/pulse.mjs work unchanged.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dns from 'node:dns';

function v4Blocked(ip) {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && ip.split('.')[2] === '0') ||
    (a === 198 && (b === 18 || b === 19))
  );
}

// An IPv6 address as its eight numbers, however it was written (::1, a
// dotted IPv4 tail, leading zeros). null when it isn't one.
function v6Groups(ip) {
  let host;
  try {
    host = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [head, tail] = host.split('::').map((s) => s.split(':').filter(Boolean));
  const all = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return all.map((g) => parseInt(g, 16));
}

const v4In = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');

export function isBlockedAddress(ip) {
  const kind = net.isIP(ip);
  if (kind === 4) return v4Blocked(ip);
  const g = kind === 6 ? v6Groups(ip) : null;
  if (!g) return true;
  // IPv4 inside IPv6 is judged by its IPv4 address: ::a.b.c.d (:: and ::1
  // too), ::ffff:a.b.c.d, ::ffff:0:a.b.c.d, 64:ff9b::a.b.c.d and 2002:abcd::.
  const zeros = (from, to) => g.slice(from, to).every((x) => x === 0);
  if (zeros(0, 4) && ((g[4] === 0 && (g[5] === 0 || g[5] === 0xffff)) || (g[4] === 0xffff && g[5] === 0))) return v4Blocked(v4In(g[6], g[7]));
  if (g[0] === 0x64 && g[1] === 0xff9b) return zeros(2, 6) ? v4Blocked(v4In(g[6], g[7])) : true;
  if (g[0] === 0x2002) return v4Blocked(v4In(g[1], g[2]));
  // Teredo, unique local, link-local, the old site-local, and multicast.
  return (g[0] === 0x2001 && g[1] === 0) || (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xff80) === 0xfe80 || (g[0] & 0xff00) === 0xff00;
}

// Names that only mean something inside a network, like the host's own
// *.liftoff.internal (cloudflare/worker.mjs). Also used by proof/guard.mjs.
export const PRIVATE_NAME = /(^|\.)(localhost|local|internal|intranet|lan|home\.arpa)\.?$/i;

// A dns lookup that refuses private names and addresses; also used for raw TLS
// connections (lib/watch.mjs reads certificates with it).
export function guardedLookup(hostname, options, callback) {
  if (PRIVATE_NAME.test(hostname)) return process.nextTick(callback, Object.assign(new Error(`${hostname} is a private address`), { code: 'EBLOCKED' }));
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const bad = addresses.find((a) => isBlockedAddress(a.address));
    if (bad) return callback(Object.assign(new Error(`${hostname} resolves to a private address`), { code: 'EBLOCKED' }));
    if (options && options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

const NULL_BODY = new Set([101, 204, 205, 304]);

function headersOf(init) {
  const out = {};
  if (!init) return out;
  const h = init instanceof Headers ? init : new Headers(init);
  h.forEach((v, k) => {
    out[k] = v;
  });
  return out;
}

export function createSafeFetch({ allowPrivate = false, maxBytes = 5 * 1048576, maxRedirects = 5 } = {}) {
  function once(url, { method = 'GET', headers = {}, body, signal }) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error(`Only http and https URLs can be checked (${u.protocol})`));
      const host = u.hostname.replace(/^\[|\]$/g, '');
      if (!allowPrivate && net.isIP(host) && isBlockedAddress(host)) return reject(new Error(`${host} is a private address`));
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.request(
        u,
        { method, headers: { 'user-agent': 'LiftoffCloud/1.0 (+verify)', ...headers }, lookup: allowPrivate ? undefined : guardedLookup, signal, timeout: 15000 },
        (res) => {
          const chunks = [];
          let size = 0;
          let over = false;
          res.on('data', (c) => {
            if (over) return;
            size += c.length;
            if (size > maxBytes) {
              // Stop reading and fail this request only; never throw on the socket.
              over = true;
              reject(new Error('Response too large'));
              res.destroy();
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => {
            if (over) return;
            const status = res.statusCode;
            const hdrs = new Headers();
            for (const [k, v] of Object.entries(res.headers)) for (const x of [v].flat()) if (x !== undefined) hdrs.append(k, String(x));
            const payload = NULL_BODY.has(status) || method === 'HEAD' ? null : Buffer.concat(chunks);
            resolve(new Response(payload, { status: status < 200 ? 502 : status, statusText: res.statusMessage, headers: hdrs }));
          });
          res.on('error', (e) => reject(e));
          res.on('close', () => {
            if (!res.complete) reject(new Error('Connection closed early'));
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('Timed out')));
      req.on('error', reject);
      if (body !== undefined && body !== null) req.write(typeof body === 'string' || Buffer.isBuffer(body) ? body : String(body));
      req.end();
    });
  }

  return async function safeFetch(input, opts = {}) {
    let url = String(input instanceof URL ? input.href : input);
    let method = (opts.method || 'GET').toUpperCase();
    let body = opts.body;
    let headers = headersOf(opts.headers);
    const mode = opts.redirect || 'follow';
    for (let hop = 0; ; hop++) {
      const res = await once(url, { method, headers, body, signal: opts.signal });
      if (![301, 302, 303, 307, 308].includes(res.status) || mode === 'manual') return res;
      if (mode === 'error') throw new Error('Redirect not allowed');
      if (hop >= maxRedirects) throw new Error('Too many redirects');
      const next = new URL(res.headers.get('location') || '', url);
      if (new URL(url).origin !== next.origin) {
        // Never carry credentials to another host.
        headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !['authorization', 'cookie'].includes(k.toLowerCase())));
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      url = next.href;
    }
  };
}
