// What the checks in lib/verify.mjs and lib/checks-*.mjs share: the result
// shapes, API calls with a time limit, the app's code read once, and its
// live site fetched once.
//
// A check returns { id, ok: true | false | null, detail }. null means
// "couldn't check": the detail says what it waits on, in words the Flight
// Board turns into a button ("no live URL", "X not connected", "set key").
import fs from 'node:fs';
import path from 'node:path';
import { once } from './evidence.mjs';

export { once };

export const skip = (id, detail) => ({ id, ok: null, detail });
export const pass = (id, detail) => ({ id, ok: true, detail });
export const fail = (id, detail) => ({ id, ok: false, detail });
export const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const bearer = (key) => ({ authorization: `Bearer ${key}` });
export const DAY_MS = 86_400_000;

export const hostOf = (u) => {
  try {
    return new URL(u).hostname;
  } catch {
    return null;
  }
};
export const dayOf = (t) => new Date(typeof t === 'number' && t < 1e12 ? t * 1000 : t).toISOString().slice(0, 10);
export const listOf = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

export async function json(ctx, url, headers, opts = {}) {
  const res = await ctx.fetch(url, { headers, signal: AbortSignal.timeout(ctx.timeout), ...opts });
  if (!res.ok) throw Object.assign(new Error(`${new URL(url).host} answered ${res.status}`), { status: res.status });
  return res.json();
}

// ---------- the app's code ----------

const SOURCE = /\.(m?[jt]sx?|c[jt]s|vue|svelte|astro|swift|kt|java|dart|html?|sql|prisma)$/i;
const NOT_SHIPPED = /(^|\/)(test|tests|__tests__|e2e|fixtures|__mocks__|mocks?|stories|node_modules|\.liftoff)\//;
const NOT_CODE = /(\.d\.ts|\.(test|spec|stories)\.[a-z]+)$/i;
const MAX_FILES = 4000;
const MAX_BYTES = 400_000;
const MAX_TOTAL = 40_000_000;
// What walk() in lib/scan.mjs leaves out but a check needs: SQL migrations,
// Prisma schemas and the native build files.
const EXTRA = /\.(sql|prisma|gradle|kts|pbxproj)$|(^|\/)(Fastfile|Appfile)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', '.liftoff', 'Pods', '.expo', '.gradle', 'DerivedData', '.turbo', '.vercel', '.next', 'dist', 'build', 'out', 'coverage']);

function read(root, rel) {
  try {
    return fs.readFileSync(path.join(root, rel), 'utf8');
  } catch {
    return '';
  }
}

function extraFiles(root, depth = 6) {
  const out = [];
  const visit = (dir, d) => {
    if (d > depth || out.length > 500) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) visit(abs, d + 1);
      else if (EXTRA.test(e.name)) out.push(path.relative(root, abs).split(path.sep).join('/'));
    }
  };
  if (root) visit(root, 0);
  return out;
}

// Paths whose code runs on a server, and markers inside a file that say so.
const SERVER_PATH = /(^|\/)(api|server|servers|backend|functions|lambdas?|workers?|edge|convex|trpc|actions|supabase\/functions|netlify\/functions|netlify\/edge-functions)\/|\.server\.[a-z]+$|(^|\/)(route|middleware|server|worker|\+server|\+page\.server|\+layout\.server|hooks\.server|_worker)\.[cm]?[jt]s$/;
const SERVER_ONLY = /^\s*(['"])use server\1/m;
const CLIENT_ONLY = /^\s*(['"])use client\1/m;
const NATIVE = /from\s+['"](react-native|expo|expo-[\w-]+)['"]/;
// Frameworks where every file outside the server folders ends up on the device or in the browser.
const CLIENT_FRAMEWORKS = /^(Vite|Create React App|React|Vue|Expo|React Native|Capacitor|Flutter)$/;

export function isServerFile(f, text = '') {
  return SERVER_PATH.test(f) || SERVER_ONLY.test(text);
}

export function isClientFile(f, text = '', framework = null) {
  if (isServerFile(f, text) || /\.(sql|prisma|html?)$/i.test(f)) return false;
  if (CLIENT_ONLY.test(text) || /\.(vue|svelte|swift|kt|java|dart)$/i.test(f) || NATIVE.test(text)) return true;
  if (/(^|\/)(public|static)\/.*\.m?js$/.test(f)) return true;
  return CLIENT_FRAMEWORKS.test(framework || '') && /\.(m?[jt]sx?|c[jt]s)$/i.test(f) && !/(^|\/)(scripts|config)\/|\.config\.[cm]?[jt]s$/.test(f);
}

// The app's code, read once per verify: source files by path (tests and
// stories left out), every package.json's dependencies, and helpers to look
// for a pattern on the server, in the browser or anywhere.
export function repoOf(ctx) {
  if (ctx.memo.repo) return ctx.memo.repo;
  const root = ctx.root;
  const files = [...new Set([...(ctx.files || []), ...extraFiles(root)])];
  const src = new Map();
  let total = 0;
  for (const f of files) {
    if (src.size >= MAX_FILES || total > MAX_TOTAL) break;
    if (!(SOURCE.test(f) || EXTRA.test(f)) || NOT_SHIPPED.test(f) || NOT_CODE.test(f)) continue;
    const text = read(root, f);
    if (!text || text.length > MAX_BYTES) continue;
    total += text.length;
    src.set(f, text);
  }
  const deps = {};
  const scripts = [];
  for (const f of files.filter((x) => /(^|\/)package\.json$/.test(x) && !NOT_SHIPPED.test(x))) {
    try {
      const pkg = JSON.parse(read(root, f));
      Object.assign(deps, pkg.dependencies || {}, pkg.devDependencies || {});
      scripts.push(...Object.values(pkg.scripts || {}).map(String));
    } catch {}
  }
  const framework = ctx.state?.framework || null;
  const kind = new Map([...src.keys()].map((f) => [f, isServerFile(f, src.get(f)) ? 'server' : isClientFile(f, src.get(f), framework) ? 'client' : 'other']));
  const repo = {
    root,
    files,
    src,
    deps,
    scripts,
    has: (re) => Object.keys(deps).some((d) => (typeof re === 'string' ? d === re : re.test(d))),
    depsMatching: (re) => Object.keys(deps).filter((d) => re.test(d)),
    read: (rel) => src.get(rel) ?? read(root, rel),
    exists: (rel) => !!root && fs.existsSync(path.join(root, rel)),
    kind: (f) => kind.get(f) || 'other',
    // Files (path order) whose text matches `re`, optionally only on one
    // side: 'server', 'client', or '!client' (anything that isn't shipped to
    // the browser or the device).
    find(re, { side = null, only = null } = {}) {
      const out = [];
      for (const [f, text] of src) {
        if (side === '!client' ? kind.get(f) === 'client' : side && kind.get(f) !== side) continue;
        if (only && !only.test(f)) continue;
        if (re.test(text)) out.push(f);
      }
      return out;
    },
    // The first line in a file matching `re`, as "file:line".
    where(f, re) {
      const lines = (src.get(f) || '').split('\n');
      const i = lines.findIndex((l) => re.test(l));
      return i < 0 ? f : `${f}:${i + 1}`;
    },
    // Workflow files (GitHub Actions and other CI) with their text.
    workflows() {
      return files.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f) || /^(\.gitlab-ci\.ya?ml|\.circleci\/config\.ya?ml|bitbucket-pipelines\.ya?ml|azure-pipelines\.ya?ml|codemagic\.ya?ml)$/.test(f)).map((f) => [f, read(root, f)]);
    },
  };
  // The files a file imports, one level, by relative or @/ and ~/ paths.
  repo.imports = (f) => {
    const text = src.get(f) || '';
    const out = new Set();
    for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)) {
      const spec = m[1];
      let base = null;
      if (spec.startsWith('.')) base = path.posix.join(path.posix.dirname(f), spec);
      else if (/^[@~]\//.test(spec)) base = spec.slice(2);
      if (!base) continue;
      for (const cand of [base, ...['.ts', '.tsx', '.js', '.jsx', '.mjs'].flatMap((x) => [`${base}${x}`, `${base}/index${x}`, `src/${base}${x}`, `src/${base}/index${x}`])]) {
        if (src.has(cand)) {
          out.add(cand);
          break;
        }
      }
    }
    return [...out];
  };
  return (ctx.memo.repo = repo);
}

// ---------- Supabase ----------

// The app's Supabase project ref: supabase.ref when it was set, else the one
// in the app's Supabase URL (https://<ref>.supabase.co, in a .env file or the
// code), else the only project the access token can see that isn't paused.
// Read once per verify. null when it isn't clear which project is the app's;
// supabaseRefMissing(ctx, what) then says what to do.
const SUPABASE_URL = /https:\/\/([a-z0-9]{20})\.supabase\.co\b/;
const ENV_FILES = ['.env', '.env.local', '.env.production', '.env.production.local'];
export function supabaseRef(ctx) {
  if (ctx.config['supabase.ref']) return Promise.resolve(ctx.config['supabase.ref']);
  return once(ctx.memo, 'supabaseRef', async () => {
    const repo = repoOf(ctx);
    for (const f of [...ENV_FILES, ...repo.find(SUPABASE_URL)]) {
      const m = (repo.read(f) || '').match(SUPABASE_URL);
      if (m) return m[1];
    }
    const token = ctx.env.SUPABASE_ACCESS_TOKEN;
    if (!token) return null;
    // The account's only project is this app's only when the app uses
    // Supabase: otherwise it's some other app's, and proves nothing here.
    const s = ctx.state;
    if (s && !s.integrations?.supabase && !s.integrations?.supabaseAuth && !/supabase/i.test(String(s.auth || ''))) {
      ctx.memo.supabaseUnused = true;
      return null;
    }
    const list = await json(ctx, 'https://api.supabase.com/v1/projects', bearer(token)).catch(() => null);
    const open = (Array.isArray(list) ? list : []).filter((p) => !/INACTIVE|PAUS|REMOVED|GOING_DOWN/i.test(p.status || ''));
    ctx.memo.supabaseProjects = open.length;
    return open.length === 1 ? open[0].ref || open[0].id || null : null;
  });
}
export const supabaseRefMissing = (ctx, what) => (ctx.memo.supabaseUnused
  ? `no Supabase in the app's code yet, so there's no project to check ${what} on`
  : `set supabase.ref to check ${what}${ctx.memo.supabaseProjects > 1 ? `: the Supabase token sees ${ctx.memo.supabaseProjects} projects` : ''}`);

// ---------- the live site ----------

const MAX_PAGE = 2_000_000;
const MAX_SCRIPT = 3_000_000;
const MAX_SCRIPTS = 4;

async function textOf(res, max) {
  const t = await res.text();
  return t.length > max ? t.slice(0, max) : t;
}

export const stripTags = (html) =>
  String(html || '')
    .replace(/<(script|style|noscript|template)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&rsquo;|&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

// A page drawn by JavaScript in the browser: almost no text in the HTML,
// and a script that fills it in.
export const isShell = (html) => stripTags(html).length < 200 && /<script[^>]+src=/i.test(html);

// A page of the live site: { url, ok, status, html, text, bundles, shell }.
// When the HTML is only a shell, the page's own scripts (same site, a few,
// size-limited) are read too: what a person sees is in there.
export async function pageOf(ctx, url) {
  try {
    url = new URL(url).href;
  } catch {}
  return once(ctx.memo, `page ${url}`, async () => {
    const res = await ctx.fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(ctx.timeout) });
    const html = res.ok ? await textOf(res, MAX_PAGE) : '';
    const shell = res.ok && isShell(html);
    let bundles = '';
    if (shell) {
      const origin = new URL(res.url || url).origin;
      const srcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => {
        try {
          return new URL(m[1], res.url || url).href;
        } catch {
          return null;
        }
      }).filter((s) => s && new URL(s).origin === origin).slice(0, MAX_SCRIPTS);
      for (const s of srcs) {
        try {
          const r = await ctx.fetch(s, { redirect: 'follow', signal: AbortSignal.timeout(ctx.timeout) });
          if (r.ok) bundles += `\n${await textOf(r, MAX_SCRIPT)}`;
        } catch {}
      }
    }
    return { url: res.url || url, ok: res.ok, status: res.status, html, text: stripTags(html), bundles, shell };
  });
}

// Links on a page: [{ href, text }], from the HTML and, for a shell, the
// href strings in its scripts.
export function linksOf(page) {
  const out = [];
  for (const m of page.html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = (m[1].match(/\bhref\s*=\s*["']([^"']*)["']/i) || [])[1];
    if (!href) continue;
    const label = (m[1].match(/\baria-label\s*=\s*["']([^"']*)["']/i) || [])[1];
    out.push({ href: abs(href, page.url), text: stripTags(`${m[2]} ${label || ''}`).slice(0, 120) });
  }
  for (const m of page.bundles.matchAll(/\bhref\s*[:=]\s*["'`]((?:https?:|mailto:|\/)[^"'`\s]{0,300})["'`]/g)) out.push({ href: abs(m[1], page.url), text: '' });
  return out.filter((l) => l.href);
}

function abs(href, base) {
  try {
    return new URL(href.replace(/&amp;/g, '&'), base).href;
  } catch {
    return null;
  }
}

// Whether a URL loads (2xx after redirects).
export async function loads(ctx, url) {
  try {
    const res = await ctx.fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(ctx.timeout) });
    return { ok: res.ok, status: res.status };
  } catch (e) {
    return { ok: false, status: e.cause?.code || e.name || 'error' };
  }
}

export const sameSite = (a, b) => {
  const ha = hostOf(a);
  const hb = hostOf(b);
  return !!ha && !!hb && ha.replace(/^www\./, '') === hb.replace(/^www\./, '');
};
