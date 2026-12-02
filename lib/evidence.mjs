// The proof behind each check: the requests Liftoff made and what came
// back, and the lines of code it read. A green tick on its own asks to be
// trusted; this shows the work, so the owner can see what was checked and
// what wasn't.
//
// Verify (lib/verify.mjs) runs each check inside `asCheck`, with a fetch
// wrapped by `recorder`. Every request is kept once (method, address, status,
// time and a short line on the answer), and each check remembers the ones it
// made or reused through `once` (lib/check-kit.mjs), so a page fetched once
// for five checks shows on all five. Keys never go in: headers and bodies
// aren't kept, query values that look secret are cut, and keys in an answer
// or a line of code are masked.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';

const als = new AsyncLocalStorage();
export const MAX_PROOF = 8;
const SNIPPET = 160;
const PEEK_BYTES = 4096;
const clip = (s, n = SNIPPET) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// ---------- masking ----------

const MASKS = [
  [/\b((?:sk|rk|pk)_(?:live|test)_)[A-Za-z0-9]{4,}/g, '$1••••'],
  [/\b(whsec_)[A-Za-z0-9]{4,}/g, '$1••••'],
  [/\b(ghp_|gho_|ghu_|ghs_|github_pat_)[A-Za-z0-9_]{8,}/g, '$1••••'],
  [/\b(re_)[A-Za-z0-9]{6,}_[A-Za-z0-9_]{8,}/g, '$1••••'],
  [/\b(AKIA)[0-9A-Z]{16}\b/g, '$1••••'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g, 'eyJ••••'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key]'],
  [/\b(sk-(?:ant-|proj-)?)[A-Za-z0-9_-]{8,}/g, '$1••••'],
  // key = "value" in code or config
  [/((?:api[_-]?key|secret|token|password|passwd|private[_-]?key|auth)[\w-]*["']?\s*[:=]\s*["'`])[^"'`\s]{8,}(["'`])/gi, '$1••••$2'],
];

export function mask(text) {
  let t = String(text ?? '');
  for (const [re, to] of MASKS) t = t.replace(re, to);
  return t;
}

const SECRET_PARAM = /^(token|access_token|refresh_token|key|api_key|apikey|secret|client_secret|signature|sig|password|code|auth)$/i;
export function cleanUrl(href) {
  try {
    const u = new URL(href);
    u.username = '';
    u.password = '';
    for (const k of [...u.searchParams.keys()]) if (SECRET_PARAM.test(k)) u.searchParams.set(k, '…');
    return mask(u.href);
  } catch {
    return clip(mask(href), 300);
  }
}

// ---------- requests ----------

// A fetch that keeps a record of every request. `own(url, opts)` says which
// requests are public, like a page of the app's live site: for those, a
// short piece of the answer is kept too, since anyone can see it. For a
// service's API (Stripe, Vercel, GitHub) only the count of what came back is
// kept, never its contents.
export function recorder(fetch, { own = () => false } = {}) {
  const log = new Map();
  const live = [];
  const wrapped = async (url, opts = {}) => {
    const method = String(opts.method || 'GET').toUpperCase();
    const href = String(url?.url ?? url);
    const key = `${method} ${href}`;
    const entry = { kind: 'request', method, url: cleanUrl(href) };
    log.set(key, entry);
    als.getStore()?.add(key);
    const t0 = Date.now();
    let res;
    try {
      res = await fetch(url, opts);
    } catch (e) {
      entry.error = clip(e?.name === 'TimeoutError' || e?.cause?.name === 'TimeoutError' ? 'no answer in time' : e?.cause?.code || e?.message || 'failed', 120);
      throw e;
    }
    entry.status = res.status;
    entry.ms = Date.now() - t0;
    const loc = res.headers?.get?.('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      try {
        entry.said = `redirects to ${cleanUrl(new URL(loc, href).href)}`;
      } catch {}
    }
    const mine = !!own(url, opts);
    watch(res, entry, mine);
    live.push({ res, entry, own: mine });
    return res;
  };
  // Answers no check read: a piece of the app's own answers is kept (a
  // webhook's "No signatures found" is the proof), the rest are let go.
  async function settle() {
    await Promise.all(live.splice(0).map(async ({ res, entry, own: mine }) => {
      if (res.bodyUsed) return;
      // Not awaited: a cancelled copy of a response waits on the original.
      if (!mine || entry.said) {
        res.body?.cancel?.().catch(() => {});
        return;
      }
      const text = await peek(res).catch(() => '');
      if (text) entry.said = describeText(text, res, mine);
    }));
  }
  return { fetch: wrapped, log, settle };
}

// What came back, from whatever the check read.
function watch(res, entry, mine) {
  const text = res.text?.bind(res);
  const json = res.json?.bind(res);
  if (text) {
    res.text = async () => {
      const t = await text();
      if (!entry.said) entry.said = describeText(t, res, mine);
      return t;
    };
  }
  if (json) {
    res.json = async () => {
      const j = await json();
      if (!entry.said) entry.said = mine ? clip(mask(JSON.stringify(j))) : describeJson(j, res.status);
      return j;
    };
  }
}

async function peek(res) {
  const reader = res.body?.getReader?.();
  if (!reader) return '';
  const chunks = [];
  let n = 0;
  const stop = new Promise((resolve) => setTimeout(() => resolve({ done: true }), 3000).unref?.());
  while (n < PEEK_BYTES) {
    const { done, value } = await Promise.race([reader.read(), stop]);
    if (done) break;
    chunks.push(value);
    n += value.length;
  }
  reader.cancel().catch(() => {});
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8').slice(0, PEEK_BYTES);
}

function describeText(t, res, mine) {
  const type = res.headers?.get?.('content-type') || '';
  if (/json/.test(type) || /^\s*[[{]/.test(t)) {
    if (!mine) {
      try {
        return describeJson(JSON.parse(t), res.status);
      } catch {}
    }
    return clip(mask(t));
  }
  if (/<html|<!doctype/i.test(t.slice(0, 500))) {
    const title = (t.match(/<title[^>]*>([^<]*)</i) || [])[1];
    return title ? `a page titled "${clip(title, 80)}"` : 'a web page';
  }
  return mine ? clip(mask(t)) : null;
}

function describeJson(j, status) {
  if (status >= 400) {
    const msg = j?.error?.message || j?.message || j?.error_description || (typeof j?.error === 'string' ? j.error : null);
    return msg ? clip(mask(msg), 120) : null;
  }
  if (Array.isArray(j)) return items(j.length);
  if (j && typeof j === 'object') {
    if (typeof j.total_count === 'number') return items(j.total_count);
    // A list with paging around it ({ data: [...], has_more }), not one
    // record that happens to hold a list.
    const lists = Object.entries(j).filter(([, v]) => Array.isArray(v));
    if (lists.length === 1 && Object.keys(j).every((k) => k === lists[0][0] || PAGING.test(k))) return items(lists[0][1].length);
  }
  return null;
}
const PAGING = /^(object|url|has_more|next|next_page|next_cursor|cursor|page|pages|per_page|total|count|pagination|meta|links)$/;
const items = (n) => `${n} ${n === 1 ? 'item' : 'items'}`;

// Runs one check, collecting the requests it makes (and the ones it reuses).
export async function asCheck(fn) {
  const seen = new Set();
  const result = await als.run(seen, fn);
  return { result, seen };
}

// A value worked out once per verify and shared by the checks: the requests
// made for it count for every check that uses it.
export function once(memo, key, fn) {
  let m = memo[key];
  if (!m || !m.__once) {
    const seen = new Set();
    m = memo[key] = { __once: true, seen, value: als.run(seen, fn) };
  }
  const mine = als.getStore();
  const share = () => {
    if (mine) for (const k of m.seen) mine.add(k);
  };
  if (m.value && typeof m.value.then === 'function') {
    return m.value.then(
      (v) => {
        share();
        return v;
      },
      (e) => {
        share();
        throw e;
      },
    );
  }
  share();
  return m.value;
}

// ---------- code ----------

const REF = /(?:^|[\s(,;'"`])((?:[\w@~$.+[\]()-]+\/)*[\w@~$.+[\]()-]+\.(?:m?[jt]sx?|c[jt]s|vue|svelte|astro|sql|prisma|py|rb|go|swift|mm?|kt|dart|json|ya?ml|toml)):(\d{1,6})\b/g;

// The lines of code a check's detail points at ("app/api/chat/route.ts:12"),
// read from `read(file)` and masked.
export function codeLines(detail, read) {
  const out = [];
  const seen = new Set();
  for (const m of String(detail || '').matchAll(REF)) {
    const [file, n] = [m[1], Number(m[2])];
    const key = `${file}:${n}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const text = String(read(file) || '').split('\n')[n - 1];
    if (text === undefined) continue;
    out.push({ kind: 'code', file, line: n, text: clip(mask(text), 200) });
    if (out.length >= 4) break;
  }
  return out;
}

export const fileReader = (root) => (rel) => {
  try {
    if (!root || rel.includes('..')) return '';
    return fs.readFileSync(path.join(root, rel), 'utf8');
  } catch {
    return '';
  }
};

// What a check looked at, for one that made no request and points at no
// line of code (a search that found nothing, a setting): said in its proof,
// so every result shows how it was reached.
export const HOW = {
  'pay-sdk': 'Looked in package.json and the code for a payments SDK',
  'ana-sdk': 'Looked in package.json and the code for analytics',
  'auth-delete': 'Looked in the server code for a route that deletes the account and its data',
  'ai-server': 'Looked for AI calls and AI keys in the code that ships to browsers and phones',
  'ai-limits': 'Looked in each route that calls the AI for a per-person limit',
  'ai-errors': 'Looked at each AI call for error handling and a time limit',
  'ai-cap': 'Looked at each AI call for a cap on the reply length',
  'ai-lock': 'Looked in the code for a sign-in or a password check, and asked the live site without one',
  'crash-sourcemaps': 'Looked in the build settings, scripts and workflows for source maps sent to Sentry',
  'ci-secrets': 'Looked in the workflows for keys written in instead of kept as GitHub secrets',
  'grow-kit': 'Looked in launch/, marketing/ and press/ for the launch kit',
  'pay-hook-found': 'Read the server code for a handler of the payment service’s webhook',
  'pay-hook-retry': 'Read the webhook handler for errors it hides from the payment service',
  'pay-hook-alert': 'Read the webhook handler for where its failures are reported',
  'pay-hook-calls': 'Read the webhook handler’s calls to other services for a time limit and a check of the answer',
  'pay-portal': 'Looked in the code for the billing portal, and at its settings in Stripe',
  'pay-alerts': 'Looked at Liftoff’s alerts for this app, and where the webhook reports failures',
  'mon-alerts': 'Looked at Liftoff’s alerts for this app, uptime workflows in the code, and Sentry’s alert rules',
  'ana-identify': 'Looked in the code for people being identified after sign-in, and in PostHog when it’s connected',
  'grow-activation': 'Looked in the code for an activated event, and in PostHog when it’s connected',
  'host-domain': 'Looked at the live address’s domain',
  'ios-manifest': 'Looked in the app’s own Swift and Objective-C code for APIs Apple asks a reason for, and in its privacy manifests',
};
// files: how many files of the code it read, when that's what it did.
export function howChecked(id, files = 0, fallback = 'Worked out from the app’s code and settings') {
  const read = files ? ` (${files} ${files === 1 ? 'file' : 'files'} read)` : '';
  return { kind: 'note', looked: true, text: `${HOW[id] || fallback}${read}` };
}

// The proof kept with a result: what the check said itself, the requests it
// made, then the code it pointed at.
export function proofFor(result, seen, log, read) {
  const own = Array.isArray(result?.proof) ? result.proof : [];
  const requests = [...(seen || [])].map((k) => log?.get(k)).filter(Boolean).map((e) => ({ ...e }));
  const code = codeLines(result?.detail, read).filter((c) => !own.some((o) => o.kind === 'code' && o.file === c.file && o.line === c.line));
  return [...own.map(tidy), ...requests, ...code].slice(0, MAX_PROOF);
}

function tidy(p) {
  if (p.kind === 'code') return { kind: 'code', file: p.file, line: p.line, text: clip(mask(p.text), 200) };
  if (p.kind === 'note') return { kind: 'note', text: clip(mask(p.text), 240), ...(p.looked ? { looked: true } : {}) };
  return p;
}
