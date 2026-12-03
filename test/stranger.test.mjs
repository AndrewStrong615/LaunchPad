// The stranger test (sec-rls on Supabase): with the public key the live site
// ships, a logged-out visitor asks each table for rows. HEAD requests with a
// count only, so no row ever comes back. No network: fetch is faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-stranger-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';

const { runVerify } = await import('../lib/verify.mjs');
const { walk } = await import('../lib/scan.mjs');
const { LIMITS } = await import('../lib/catalog.mjs');

const REF = 'abcdefghijklmnopqrst';
const LIVE = 'https://notely.app';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims) => `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${b64(claims)}.c2lnbmF0dXJlLXNpZ25hdHVyZS1zaWduYXR1cmU`;
const ANON = jwt({ iss: 'supabase', ref: REF, role: 'anon', iat: 1700000000, exp: 2000000000 });
const SERVICE = jwt({ iss: 'supabase', ref: REF, role: 'service_role', iat: 1700000000, exp: 2000000000 });

function makeApp(name, files) {
  const dir = path.join(tmp, name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  return dir;
}

// Routes match on "METHOD url-prefix" (or "METHOD url$" for that URL only); the longest wins.
function fakeFetch(routes, calls = []) {
  return async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    calls.push({ method, url: String(url), headers: opts.headers || {} });
    const key = Object.keys(routes).filter((k) => {
      const [m, prefix] = k.split(' ');
      return m === method && (prefix.endsWith('$') ? String(url) === prefix.slice(0, -1) : String(url).startsWith(prefix));
    }).sort((a, b) => b.length - a.length)[0];
    if (!key) return new Response('not found', { status: 404 });
    const r = routes[key];
    const v = typeof r === 'function' ? r(url, opts) : r;
    if (v instanceof Response) return v.clone();
    if (typeof v === 'string') return new Response(v, { status: 200, headers: { 'content-type': 'text/html' } });
    return new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

const appState = (dir, extra = {}) => ({
  root: dir,
  name: 'Notely',
  slug: 'notely',
  framework: 'Vite',
  platforms: ['web'],
  integrations: { supabase: true },
  auth: 'supabaseAuth',
  payments: [],
  steps: {},
  checklist: {},
  config: {},
  deploys: [],
  tasks: [],
  log: [],
  liveUrl: LIVE,
  profile: { set: { payments: false, accounts: true, database: true, email: false, ai: false, uploads: false, community: false } },
  ...extra,
});
const run = async (s, opts = {}) => (await runVerify(s, { env: {}, files: walk(s.root), only: ['sec-rls'], fetch: fakeFetch({}), repo: null, ...opts }))[0];

// A Lovable-style app: Vite, the client in src/integrations/supabase.
const lovable = makeApp('lovable', {
  'package.json': { name: 'notely', dependencies: { '@supabase/supabase-js': '2', react: '18' }, devDependencies: { vite: '5' } },
  'src/integrations/supabase/client.ts': `import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient('https://${REF}.supabase.co', import.meta.env.VITE_SUPABASE_KEY);\n`,
  'src/pages/Notes.tsx': "const { data } = await supabase.from('notes').select('*');\nconst p = await supabase.from('profiles').select('username');\nconst { data: pic } = supabase.storage.from('avatars').getPublicUrl('x');\n",
});

// The live site: the home page and its bundle, which holds the address and the key.
const site = (key = ANON) => ({
  [`GET ${LIVE}$`]: '<html><head><script type="module" src="/assets/index-abc.js"></script></head></html>',
  [`GET ${LIVE}/assets/index-abc.js`]: new Response(`const u="https://${REF}.supabase.co",k="${key}";`, { status: 200, headers: { 'content-type': 'text/javascript' } }),
});
// How many rows a visitor gets from each table (missing: not exposed).
const counts = (rows) => Object.fromEntries(Object.entries(rows).map(([t, n]) => [`HEAD https://${REF}.supabase.co/rest/v1/${t}?`, () => new Response(null, { status: 200, headers: { 'content-range': n ? `0-0/${n}` : '*/0' } })]));
const tablesSql = (rows) => ({ 'POST https://api.supabase.com/v1/projects/': rows });

test('without Supabase connected: a private table a stranger can read fails, from the code’s own table names', async () => {
  const calls = [];
  const r = await run(appState(lovable), { fetch: fakeFetch({ ...site(), ...counts({ notes: 12, profiles: 4 }) }, calls) });
  assert.equal(r.ok, false, r.detail);
  assert.match(r.detail, /logged-out stranger with the public key on the live site can read 12 rows of notes/);
  assert.doesNotMatch(r.detail, /profiles/);
  const asked = calls.filter((c) => c.url.includes('/rest/v1/'));
  // Count only: HEAD, the visitor's key, never a storage bucket.
  assert.ok(asked.length === 2 && asked.every((c) => c.method === 'HEAD' && c.headers.apikey === ANON && /count=exact/.test(c.headers.prefer)), JSON.stringify(asked));
  assert.ok(!asked.some((c) => c.url.includes('avatars')));
  // The proof keeps no key: requests with an apikey header keep only a count.
  assert.ok(!JSON.stringify(r.proof || []).includes(ANON));
});

test('without Supabase connected: nothing private read waits for the connection instead of passing', async () => {
  const r = await run(appState(lovable), { fetch: fakeFetch({ ...site(), ...counts({ notes: 0, profiles: 4 }) }) });
  assert.equal(r.ok, null);
  assert.match(r.detail, /read nothing private from 2 tables the code names; anyone can read profiles \(4 rows\), fine if it's meant to be public; connect Supabase/);
  // No live site: as before.
  const quiet = await run(appState(lovable, { liveUrl: null }));
  assert.equal(quiet.detail, 'Supabase not connected');
});

test('connected: every table is asked, a private column fails it, public tables are named in the pass', async () => {
  const env = { SUPABASE_ACCESS_TOKEN: 'sbp_x' };
  const db = [
    { name: 'posts', view: false, rls: true, cols: ['id', 'title', 'user_id'] },
    { name: 'profiles', view: false, rls: true, cols: ['id', 'username', 'email'] },
    { name: 'settings', view: false, rls: true, cols: ['id', 'theme'] },
  ];
  let r = await run(appState(lovable), { env, fetch: fakeFetch({ ...site(), ...tablesSql(db), ...counts({ posts: 40, profiles: 9, settings: 0 }) }) });
  assert.equal(r.ok, false, r.detail);
  assert.match(r.detail, /can read 9 rows of profiles \(it has email\)/);

  // Rules fixed: profiles gives nothing now, posts is public on purpose.
  r = await run(appState(lovable), { env, fetch: fakeFetch({ ...site(), ...tablesSql(db), ...counts({ posts: 40, profiles: 0 }) }) });
  assert.equal(r.ok, true, r.detail);
  assert.match(r.detail, /RLS on for every public table; a logged-out stranger with the site's public key read nothing private from 3 tables; anyone can read posts \(40 rows\), fine if it's meant to be public/);
});

test('connected: RLS off still fails, and Supabase’s security advisor errors fail too', async () => {
  const env = { SUPABASE_ACCESS_TOKEN: 'sbp_x' };
  let r = await run(appState(lovable), { env, fetch: fakeFetch({ ...site(), ...tablesSql([{ name: 'drafts', view: false, rls: false, cols: ['id'] }]) }) });
  assert.equal(r.ok, false);
  assert.equal(r.detail, 'RLS off on: drafts');

  const advisor = {
    [`GET https://api.supabase.com/v1/projects/${REF}/advisors/security`]: { lints: [
      { name: 'security_definer_view', title: 'Security Definer View', level: 'ERROR', categories: ['SECURITY'], metadata: { name: 'user_stats' } },
      { name: 'function_search_path_mutable', title: 'Function Search Path Mutable', level: 'WARN', categories: ['SECURITY'] },
    ] },
  };
  r = await run(appState(lovable), { env, fetch: fakeFetch({ ...site(), ...tablesSql([{ name: 'notes', view: false, rls: true, cols: ['id'] }]), ...advisor }) });
  assert.equal(r.ok, false);
  assert.equal(r.detail, "Supabase's security advisor: Security Definer View (user_stats)");

  // The advisor endpoint is experimental: missing, it adds nothing.
  r = await run(appState(lovable), { env, fetch: fakeFetch({ ...site(), ...tablesSql([{ name: 'notes', view: false, rls: true, cols: ['id'] }]) }) });
  assert.equal(r.ok, true, r.detail);
});

test('only a visitor’s key is used: a service-role key on the site is never sent as the stranger', async () => {
  const calls = [];
  const r = await run(appState(lovable), { fetch: fakeFetch({ ...site(SERVICE), ...counts({ notes: 12 }) }, calls) });
  assert.ok(!calls.some((c) => c.url.includes('/rest/v1/')), 'no table asked');
  assert.equal(r.detail, 'Supabase not connected');
  // A publishable key is a visitor's key.
  const pub = 'sb_publishable_AbCdEfGhIjKlMnOpQrStUv';
  const r2 = await run(appState(lovable), { fetch: fakeFetch({ ...site(pub), ...counts({ notes: 2 }) }) });
  assert.equal(r2.ok, false);
  assert.match(r2.detail, /2 rows of notes/);
});

test('the pass says what the stranger test can’t show', () => {
  assert.match(LIMITS['sec-rls'], /logged-out stranger/);
  assert.match(LIMITS['sec-rls'], /empty table/);
});
