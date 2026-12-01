// Small HTTP helpers: responses with security headers, bodies with size limits, cookies.
import crypto from 'node:crypto';

const CSP_PARTS = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  // Profile pictures: GitHub's, and Google's for people who sign in with Google.
  "img-src 'self' data: https://avatars.githubusercontent.com https://*.googleusercontent.com",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
];
const CSP = CSP_PARTS.join('; ');

// A page Liftoff Cloud shows inside its own app (a launch report on the app's
// Report tab): only this site may frame it.
export const SAME_ORIGIN_FRAME = {
  'x-frame-options': 'SAMEORIGIN',
  'content-security-policy': CSP_PARTS.map((p) => (p.startsWith('frame-ancestors') ? "frame-ancestors 'self'" : p)).join('; '),
};

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function headers(type, extra = {}) {
  return {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'same-origin',
    'content-security-policy': CSP,
    ...extra,
  };
}

export function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  if (res.headersSent) return;
  res.writeHead(status, headers(type, extra));
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

// An answer's tag (its ETag, without the quotes): the same answer, the same tag.
export const tagOf = (text) => crypto.createHash('sha1').update(text).digest('base64url').slice(0, 20);

// Whether the page already has the answer tagged `etag` (If-None-Match, which
// a proxy that compresses the answer may have turned into a weak W/"…" tag).
export const hasTag = (req, etag) => String(req.headers['if-none-match'] || '').split(',').some((t) => t.trim().replace(/^W\//, '') === etag);

// A GET answer with its tag. The pages' background refreshes send back the
// tag they have, and get 304 and no body when nothing changed, so a refresh
// that finds nothing new costs a few bytes instead of the whole answer.
export function sendTagged(req, res, body, etag = null) {
  if (res.headersSent) return;
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const tag = etag || `"${tagOf(text)}"`;
  if (hasTag(req, tag)) {
    res.writeHead(304, { etag: tag, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    return res.end();
  }
  res.writeHead(200, headers('application/json; charset=utf-8', { etag: tag }));
  res.end(text);
}

export function redirect(res, location, extra = {}) {
  res.writeHead(302, { location, 'cache-control': 'no-store', ...extra });
  res.end();
}

export function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > limit) {
      req.resume();
      return reject(new HttpError(413, `That's over the ${Math.round(limit / 1048576)} MB limit.`));
    }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, `That's over the ${Math.round(limit / 1048576)} MB limit.`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function readJson(req, limit = 64 * 1024) {
  const raw = await readRaw(req, limit);
  if (!raw.length) return {};
  try {
    const body = JSON.parse(raw.toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function cookie(name, value, { maxAge, secure, httpOnly = true, sameSite = 'Lax', path = '/' } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  return parts.join('; ');
}
