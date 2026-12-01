// Security checks that go past "no keys in the code": whether a signed-in
// person can open someone else's records by changing an id, whether the
// routes people can hammer (sign-up, AI, email) have a rate limit, and
// whether the packages the app pulled in have known security holes.
//
// The first two read the app's code with patterns, like lib/checks-code.mjs,
// so each result names the file and line it's about and a pass means "found
// nothing wrong where Liftoff looked", not "secure". The packages check asks
// OSV.dev (Google's open database of security advisories) about the exact
// versions in the lockfile, and npm about the packages the app names itself.
// Only package names and versions leave Liftoff, never code.
import fs from 'node:fs';
import path from 'node:path';
import { count, fail, json, listOf, pass, repoOf, skip } from './check-kit.mjs';
import { aiFiles } from './checks-code.mjs';

// Files that list the packages an app installs.
const MANIFEST = /(^|\/)(package\.json|requirements[\w.-]*\.txt|pyproject\.toml|Pipfile|Gemfile|pubspec\.yaml|go\.mod|Cargo\.toml|composer\.json)$/;

const first = (files, n = 3) => `${files.slice(0, n).join(', ')}${files.length > n ? ` (+${files.length - n} more)` : ''}`;
const lineOf = (text, i) => text.slice(0, i).split('\n').length;

// ---------- whose record is it ----------

// A request that says which record it wants: an id in the address, the
// query, the body, or a server action's arguments.
const ID_FROM_REQUEST = [
  /\bparams\??\.(\w*[iI]d|slug|uuid)\b/,
  /\(\s*await\s+params\s*\)\s*\.\s*\w*[iI]d\b/,
  /\{\s*[^}]*\b\w*[iI]d\b[^}]*\}\s*=\s*(await\s+)?(params|props\.params|ctx\.params|context\.params|req\.params|req\.query|req\.body|request\.params|event\.params|args|input)\b/,
  /\{\s*[^}]*\b\w*[iI]d\b[^}]*\}\s*=\s*await\s+(req|request)\.json\(\s*\)/,
  /\breq(uest)?\.(params|query|body)\.\w*[iI]d\b/,
  /searchParams\.get\(\s*['"]\w*[iI]d['"]/,
  /formData\.get\(\s*['"]\w*[iI]d['"]/,
  /getRouterParam\(\s*\w+\s*,\s*['"]\w*[iI]d['"]/,
  /\bc\.req\.param\(\s*['"]\w*[iI]d['"]/,
  /\bargs\.\w*[iI]d\b/,
  /export\s+(async\s+)?function\s+\w+\s*\(\s*\{?\s*\w*[iI]d\b/,
];

// A value that is the signed-in person (their id), not one from the request.
const USER_VALUE = /\b(user|session|currentUser|me|authUser|viewer|identity|claims|decoded|locals|auth|profile)\b[\w?.]*\.(id|uid|sub|subject|userId|user_id|tokenIdentifier)\b|\b(userId|user_id|uid|ownerId|currentUserId)\b|auth\.uid\(\)|identity\.subject/;
// Reading or changing one record by an id: the pattern, and the value it's
// looked up by (a lookup by the person's own id is theirs by definition).
const last = (m) => [...m].slice(1).filter(Boolean).pop() || '';
const BY_ID = [
  [/\.(?:eq|match)\(\s*['"](?:id|uuid|[a-z]+_id)['"]\s*,\s*([^)]+)\)/g, last], // Supabase
  [/\.(?:findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|update|delete|upsert)\(\s*\{\s*where\s*:\s*\{([^}]*)\}/g, (m) => (m[1].match(/\b(?:id|\w+Id)\s*:\s*([^,}\n]+)/) || [])[1] ?? null], // Prisma
  [/\beq\(\s*\w+\.(?:id|\w+Id)\s*,\s*([^)]+)\)/g, last], // Drizzle
  [/\.(?:findById|findByIdAndUpdate|findByIdAndDelete|findByIdAndRemove)\(\s*([^,)]+)/g, last], // Mongoose
  [/\bdoc\(\s*\w+\s*,\s*['"][\w-]+['"]\s*,\s*([^)]+)\)|\.collection\([^)]*\)\s*\.doc\(\s*([^)]+)\)/g, last], // Firestore
  [/\bwhere\s+(?:\w+\.)?id\s*=\s*(\$\d|\?|:\w+|\$\{[^}]+\})/gi, last], // SQL
  [/\bctx\.db\.(?:get|patch|replace|delete)\(\s*([^,)]+)/g, last], // Convex
];
// The record is narrowed to the person's own, or compared with them.
const OWNER_FILTER = /\.(?:eq|match)\(\s*['"](user_id|owner_id|author_id|created_by|profile_id|account_id|member_id|uid)['"]\s*,|\b(userId|ownerId|authorId|createdById|creatorId|accountId|user_id|owner_id|owner|author|creator|createdBy)\s*:\s*[^,}\n]*\b(user|session|auth|me|currentUser|identity|locals|claims)\b|\buser\s*:\s*\{\s*id\s*:|\beq\(\s*\w+\.(userId|ownerId|authorId|user_id|owner_id)\s*,|\band\s+(\w+\.)?(user_id|owner_id|author_id)\s*=/i;
const OWNER_CHECK = /\.(user_?[iI]d|owner_?[iI]d|author_?[iI]d|created_?[bB]y|creatorId|uid)\s*(!==?|===?)|(!==?|===?)\s*[\w?.]*\.(user_?[iI]d|owner_?[iI]d|author_?[iI]d|created_?[bB]y|creatorId)\b|\b(assertOwner|isOwner|checkOwner|ensureOwner|requireOwner|verifyOwner|canAccess|canEdit|canView|canDelete|hasAccess|authorize|checkPermission|requirePermission)\w*\s*\(|\bability\.can\(|\bpolicy\.\w+\(|\bforbidden\s*\(|status\s*[:(]\s*403|\b403\b/;
// Someone is signed in.
const SIGNED_IN = /\bauth\(\s*\)|getServerSession\s*\(|currentUser\s*\(|\.auth\.getUser\s*\(|\.auth\.getSession\s*\(|\bgetUser\s*\(|\bgetSession\s*\(|\b(require|ensure|with)(User|Auth|Session|Login|SignedIn|Authenticated)\w*\b|\breq\.(user|auth|session)\b|\bgetAuth\s*\(|verifyIdToken\s*\(|\.getUserIdentity\s*\(|\blocals\.(user|session|auth)\b|\bensureAuth\w*|\bisAuthenticated\b|\bauthenticate\s*\(|jwt\.verify\s*\(|\bverifyToken\s*\(|getKindeServerSession|validateRequest\s*\(|\bprotectedProcedure\b|\bauthedProcedure\b/;
// Supabase used as the signed-in person: row-level security decides.
// Supabase used as whoever is signed in: from the page, or the server with their cookies.
const SUPABASE_AS_PERSON = /createBrowserClient\s*\(|createClientComponentClient\s*\(|createServerClient\s*\(|createRouteHandlerClient\s*\(|createServerComponentClient\s*\(/;
const USER_CLIENT = /createServerClient\s*\(|createRouteHandlerClient\s*\(|createServerComponentClient\s*\(|createServerActionClient\s*\(|createPagesServerClient\s*\(|createMiddlewareClient\s*\(/;
const ADMIN_CLIENT = /SERVICE_ROLE|service_role|supabaseAdmin|createAdminClient|adminClient|serviceRoleKey/;
// Routes that answer the payment service or a schedule, not a person.
const NOT_A_PERSON = /webhook|(^|\/)cron(\/|\.)/i;
// Code that runs on the server for a request: routes, server actions,
// server-rendered pages and loaders.
const SERVER_PAGE = /(^|\/)app\/(.*\/)?page\.[jt]sx?$|(^|\/)pages\/(?!api\/).*\.[jt]sx?$|(^|\/)routes\/.*\.[jt]sx?$/;
const RUNS_ON_SERVER = /^\s*(['"])use server\1|export\s+(async\s+)?function\s+(loader|action|getServerSideProps)\b|export\s+const\s+(loader|action|getServerSideProps)\b/m;
const serverish = (repo, f, text) => repo.kind(f) === 'server' || RUNS_ON_SERVER.test(text) || (SERVER_PAGE.test(f) && !/^\s*(['"])use client\1/m.test(text) && repo.kind(f) !== 'client');
// Where one file holds several handlers.
const HANDLER_START = /(^|\n)\s*(export\s+(async\s+)?function\s+\w+|export\s+const\s+\w+\s*=\s*(async\s*)?\(|(app|router|server|api|r)\.(get|post|put|patch|delete|all)\s*\(\s*['"`])/g;

function blocksOf(text) {
  const starts = [...text.matchAll(HANDLER_START)].map((m) => m.index + m[1].length);
  if (starts.length < 2) return [{ at: 0, text }];
  // What comes before the first handler (imports, helpers) belongs to every block.
  const head = text.slice(0, starts[0]);
  return starts.map((s, i) => ({ at: s, text: text.slice(s, starts[i + 1] ?? text.length), head }));
}

// One handler's verdict: null when it doesn't open a record by a request id.
function ownership(repo, f, block, around) {
  const t = block.text;
  if (!ID_FROM_REQUEST.some((re) => re.test(t))) return null;
  let read = null;
  for (const [re, valueOf] of BY_ID) {
    for (const m of t.matchAll(re)) {
      const value = valueOf(m);
      if (value === null || USER_VALUE.test(value)) continue;
      read = { line: lineOf(repo.src.get(f), block.at + m.index) };
      break;
    }
    if (read) break;
  }
  if (!read) return null;
  const whole = `${block.head || ''}\n${t}`;
  const signedIn = SIGNED_IN.test(whole) || around.signedIn;
  if (!signedIn) return null;
  const at = (re) => {
    const m = t.match(re);
    return m ? lineOf(repo.src.get(f), block.at + m.index) : null;
  };
  const owner = at(OWNER_FILTER) || at(OWNER_CHECK) || (around.helpers && OWNER_CHECK.test(around.helpers) ? read.line : null);
  if (owner) return { file: f, line: read.line, ok: true, how: 'owner', at: owner };
  const rls = USER_CLIENT.test(whole) || around.userClient;
  if (rls && !ADMIN_CLIENT.test(whole) && !around.admin) return { file: f, line: read.line, ok: true, how: 'rls' };
  return { file: f, line: read.line, ok: false, signedInAt: at(SIGNED_IN) };
}

function sOwner(ctx) {
  const repo = repoOf(ctx);
  // Middleware that signs people in covers the routes behind it.
  const mw = repo.find(SIGNED_IN, { only: /(^|\/)(src\/)?middleware\.[cm]?[jt]s$/ }).length > 0;
  const found = [];
  for (const [f, text] of repo.src) {
    if (NOT_A_PERSON.test(f) || !/\.(m?[jt]sx?|c[jt]s)$/.test(f) || !serverish(repo, f, text)) continue;
    const imported = repo.imports(f).map((g) => repo.src.get(g) || '').join('\n');
    const around = {
      signedIn: mw || SIGNED_IN.test(imported),
      userClient: USER_CLIENT.test(imported),
      admin: ADMIN_CLIENT.test(imported),
      helpers: imported,
    };
    for (const b of blocksOf(text)) {
      const r = ownership(repo, f, b, around);
      if (r) found.push(r);
    }
  }
  return found;
}

// ---------- rate limits ----------

const LIMITER = /rate.?limit|ratelimit|limiter|throttl|\bslowDown\b|max_?requests|requests_?per|\b(arcjet|aj)\.protect\s*\(|checkBotId|turnstile|hcaptcha|recaptcha/i;
const GLOBAL_LIMITER = /\b(app|server|router)\.(use|register)\(\s*[^)]*(rateLimit|limiter|slowDown|throttle|RateLimit)/;
// Routes that check passwords themselves, and routes that pass them on to a
// sign-in service (which has limits of its own).
const OWN_PASSWORDS = /bcrypt\w*\.(hash|compare)\s*\(|argon2\.(hash|verify)\s*\(|\bhashPassword\s*\(|\bverifyPassword\s*\(|\bscrypt(Sync)?\s*\(/;
const SERVICE_SIGN_UP = /\bauth\.signUp\s*\(|\bsignInWithPassword\s*\(|\bcreateUserWithEmailAndPassword\s*\(|\.users\.createUser\s*\(/;
// Routes that cost money each time: sending email or texts.
const SENDS = /resend\.emails\.send\s*\(|\.emails\.send\s*\(|sgMail\.send\s*\(|\bsendMail\s*\(|postmark\w*\.send\w*\s*\(|\.messages\.create\s*\(\s*\{[^}]*\bto\s*:|twilio\b[\s\S]{0,200}\.create\s*\(/;
// An AI request in a route: an SDK call or a fetch to an AI service.
const AI_CALL = /\.(create|generate\w*|stream\w*|complete\w*|invoke|chat|run)\s*\(|\b(generateText|streamText|generateObject|streamObject)\s*\(|api\.(openai|anthropic|groq|mistral|replicate|together|deepseek|x)\.|generativelanguage\.googleapis|openrouter\.ai/;
const MANAGED_AUTH = { clerk: 'Clerk', auth0: 'Auth0', firebaseAuth: 'Firebase Auth', supabaseAuth: 'Supabase Auth', betterAuth: 'Better Auth' };

function rateLimits(ctx) {
  const repo = repoOf(ctx);
  const server = (f) => repo.kind(f) !== 'client' && /\.(m?[jt]sx?|c[jt]s)$/.test(f) && !NOT_A_PERSON.test(f);
  const mw = repo.find(LIMITER, { only: /(^|\/)(src\/)?middleware\.[cm]?[jt]s$/ });
  const global = repo.find(GLOBAL_LIMITER, { side: '!client' });
  const covered = mw[0] || global[0] || null;
  // Where the limit is: the route itself, or a file it imports.
  const limitAt = (f) => (LIMITER.test(repo.src.get(f) || '') ? f : repo.imports(f).find((g) => LIMITER.test(repo.src.get(g) || '')) || null);
  // The line that uses it, not the one that imports it.
  const USES = new RegExp(`^(?!\\s*(import\\b|export\\s+\\*|const\\s+\\w+\\s*=\\s*require\\()).*(${LIMITER.source})`, 'i');
  const managed = MANAGED_AUTH[ctx.state?.auth] || null;
  const routes = [];
  // The line that does the costly thing, shown as proof when it isn't limited.
  const callIn = (f, re) => {
    const lines = (repo.src.get(f) || '').split('\n');
    const i = lines.findIndex((l) => re.test(l) && !/^\s*(import\b|\/\/|\*)/.test(l));
    return i < 0 ? null : { kind: 'code', file: f, line: i + 1, text: lines[i] };
  };
  const add = (kind, files, re, ok = () => false) => {
    for (const f of files) {
      if (!server(f) || routes.some((r) => r.file === f)) continue;
      const at = covered || limitAt(f);
      routes.push({ kind: typeof kind === 'function' ? kind(f) : kind, file: f, ok: !!at || ok(f), at: at ? repo.where(at, at === covered && GLOBAL_LIMITER.test(repo.src.get(at) || '') ? GLOBAL_LIMITER : USES) : null, call: callIn(f, re) });
    }
  };
  // Named by the route: a sign-up route isn't called a sign-in one.
  const signKind = (f) => (/sign-?up|register|join/i.test(f) ? 'sign-up' : 'sign-in');
  add(signKind, repo.find(OWN_PASSWORDS, { side: 'server' }), OWN_PASSWORDS);
  add(signKind, repo.find(SERVICE_SIGN_UP, { side: 'server' }), SERVICE_SIGN_UP, () => !!managed);
  add('AI', aiFiles(repo), AI_CALL);
  add('email', repo.find(SENDS, { side: 'server' }), SENDS);
  return { routes, managed };
}

// ---------- packages ----------

const OSV = 'https://api.osv.dev/v1';
const NPM_DOWNLOADS = 'https://api.npmjs.org/downloads/point/last-week';
const MAX_PACKAGES = 3000;
const MAX_ADVISORIES = 30;
const RARE = 100; // downloads a week
const NPM_REGISTRY = /^https:\/\/registry\.(npmjs\.org|yarnpkg\.com)\//;
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock'];
const MAX_LOCK = 40_000_000;

function readFile(root, rel) {
  try {
    const abs = path.join(root, rel);
    if (fs.statSync(abs).size > MAX_LOCK) return null;
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

const nameOfSpec = (spec) => {
  const s = spec.replace(/^"|"$/g, '').trim();
  const at = s.indexOf('@', 1);
  return at > 0 ? s.slice(0, at) : s;
};

// The exact versions a lockfile installs: [{ name, version, dev }].
export function lockedPackages(file, text) {
  const out = [];
  if (/package-lock\.json$|npm-shrinkwrap\.json$/.test(file)) {
    let lock;
    try {
      lock = JSON.parse(text);
    } catch {
      return out;
    }
    if (lock.packages) {
      for (const [k, v] of Object.entries(lock.packages)) {
        if (!k || v.link || !v.version || !k.includes('node_modules/')) continue;
        if (v.resolved && !NPM_REGISTRY.test(v.resolved)) continue; // a private registry or git: not sent anywhere
        out.push({ name: v.name || k.slice(k.lastIndexOf('node_modules/') + 13), version: v.version, dev: !!(v.dev || v.devOptional), marked: true });
      }
    } else {
      const visit = (deps) => {
        for (const [name, v] of Object.entries(deps || {})) {
          if (v.version && !/^(file|link|git|github|http)/.test(v.version) && (!v.resolved || NPM_REGISTRY.test(v.resolved))) out.push({ name, version: v.version, dev: !!v.dev, marked: true });
          visit(v.dependencies);
        }
      };
      visit(lock.dependencies);
    }
  } else if (/pnpm-lock\.yaml$/.test(file)) {
    const at = text.search(/^packages:\s*$/m);
    const body = at < 0 ? '' : text.slice(at);
    const keys = [...body.matchAll(/^ {2}['"]?\/?((?:@[^/@\s'"]+\/)?[^/@\s('"]+)[@/](\d[^:(\s'"]*)[^\n]*:\s*$/gm)];
    keys.forEach((m, i) => {
      const block = body.slice(m.index, keys[i + 1]?.index ?? body.length);
      out.push({ name: m[1], version: m[2], dev: /^\s{4}dev: true$/m.test(block) });
    });
  } else if (/yarn\.lock$/.test(file)) {
    for (const block of text.split(/\n\s*\n/)) {
      const head = block.split('\n').find((l) => /^\S.*:\s*$/.test(l) && !l.startsWith('#'));
      const ver = block.match(/^\s+version:?\s+"?([^"\s]+)"?\s*$/m);
      if (!head || !ver) continue;
      const spec = head.replace(/:\s*$/, '').split(',')[0].trim();
      if (/@(workspace|patch|file|link|portal|exec|git|github):/.test(spec) || /\.git(#|$)/.test(spec)) continue;
      out.push({ name: nameOfSpec(spec), version: ver[1], dev: false });
    }
  } else if (/bun\.lock$/.test(file)) {
    for (const m of text.matchAll(/"((?:@[^"/]+\/)?[^"@]+)":\s*\[\s*"((?:@[^"/]+\/)?[^"@]+)@(\d[^"]*)"/g)) out.push({ name: m[2], version: m[3], dev: false });
  }
  return out.filter((p) => /^\d+\.\d+/.test(p.version));
}

// Every package the app installs, with where the list came from.
export function packagesOf(ctx) {
  const root = ctx.root;
  const repo = repoOf(ctx);
  const dirs = new Set(['']);
  for (const f of repo.files) if (/(^|\/)package\.json$/.test(f) && !/node_modules\//.test(f)) dirs.add(path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f));
  const all = new Map();
  const sources = [];
  const direct = new Map(); // name -> { spec, dev }
  for (const d of dirs) {
    const pkg = (() => {
      try {
        return JSON.parse(readFile(root, path.posix.join(d, 'package.json')) || 'null');
      } catch {
        return null;
      }
    })();
    for (const [n, spec] of Object.entries(pkg?.dependencies || {})) direct.set(n, { spec: String(spec), dev: false });
    for (const [n, spec] of Object.entries(pkg?.devDependencies || {})) if (!direct.has(n)) direct.set(n, { spec: String(spec), dev: true });
    const lock = LOCKFILES.map((l) => path.posix.join(d, l)).find((l) => readFile(root, l) !== null);
    if (lock) {
      sources.push(lock);
      for (const p of lockedPackages(lock, readFile(root, lock))) {
        const key = `npm ${p.name}@${p.version}`;
        const cur = all.get(key);
        if (!cur || (cur.dev && !p.dev)) all.set(key, { ...p, ecosystem: 'npm' });
      }
    } else if (pkg) {
      // No lockfile: the lowest version package.json allows. A range (^ or ~)
      // installs the newest version it allows, so it's kept to judge whether
      // a fix is in reach of a fresh install.
      let any = false;
      for (const [n, spec] of [...Object.entries(pkg.dependencies || {}), ...Object.entries(pkg.devDependencies || {})]) {
        const v = String(spec).match(/^([~^]?)[=v]*\s*(\d+\.\d+\.\d+[\w.-]*)$/);
        if (!v) continue;
        any = true;
        all.set(`npm ${n}@${v[2]}`, { name: n, version: v[2], dev: !(n in (pkg.dependencies || {})), ecosystem: 'npm', ...(v[1] ? { range: `${v[1]}${v[2]}` } : {}) });
      }
      if (any) sources.push(`${path.posix.join(d, 'package.json')} (no lockfile)`);
    }
  }
  // Python: pinned versions in requirements.txt.
  for (const f of ['requirements.txt', ...repo.files.filter((x) => /(^|\/)requirements[\w-]*\.txt$/.test(x) && x !== 'requirements.txt')]) {
    const text = readFile(root, f);
    if (!text) continue;
    let any = false;
    for (const m of text.matchAll(/^\s*([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*==\s*([\w.!+-]+)/gm)) {
      any = true;
      all.set(`PyPI ${m[1].toLowerCase()}@${m[2]}`, { name: m[1].toLowerCase(), version: m[2], dev: /dev|test/i.test(f), ecosystem: 'PyPI' });
    }
    if (any) sources.push(f);
  }
  // Lockfiles that don't mark what's only for building: the app's own dev
  // packages are left out at least.
  for (const p of all.values()) if (p.ecosystem === 'npm' && !p.marked && direct.get(p.name)?.dev) p.dev = true;
  return { list: [...all.values()].slice(0, MAX_PACKAGES), sources, direct };
}

const SEVERITY = { CRITICAL: 4, HIGH: 3, MODERATE: 2, MEDIUM: 2, LOW: 1 };
const severityOf = (v) => (/^MAL-/.test(v.id) ? 'malicious' : String(v.database_specific?.severity || v.affected?.find((a) => a.database_specific?.severity)?.database_specific?.severity || '').toUpperCase() || 'UNRATED');
const serious = (sev) => sev === 'malicious' || (SEVERITY[sev] || 0) >= 3;
const cmpVer = (a, b) => {
  const pa = String(a).split(/[.+-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = String(b).split(/[.+-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x).localeCompare(String(y));
  }
  return 0;
};
// Whether a fresh install of a range (^1.2.3, ~1.2.3) can get version v.
function inRange(v, range) {
  const m = /^([~^])(\d+)\.(\d+)\.(\d+)/.exec(range || '');
  if (!m || !v) return false;
  const [a, b, c] = [Number(m[2]), Number(m[3]), Number(m[4])];
  const top = m[1] === '~' ? `${a}.${b + 1}.0` : a > 0 ? `${a + 1}.0.0` : b > 0 ? `0.${b + 1}.0` : `0.0.${c + 1}`;
  return cmpVer(v, `${a}.${b}.${c}`) >= 0 && cmpVer(v, top) < 0 && !/-/.test(v);
}

function fixedIn(v, p) {
  const fixes = [];
  for (const a of v.affected || []) {
    if (a.package?.name && a.package.name.toLowerCase() !== p.name.toLowerCase()) continue;
    for (const r of a.ranges || []) for (const e of r.events || []) if (e.fixed && cmpVer(e.fixed, p.version) > 0) fixes.push(e.fixed);
  }
  return fixes.sort(cmpVer)[0] || null;
}

async function inBatches(list, n, fn) {
  const out = [];
  for (let i = 0; i < list.length; i += n) out.push(...(await Promise.all(list.slice(i, i + n).map(fn))));
  return out;
}

// How many people download each of the app's own npm packages a week:
// { name: number | null }, null when npm has no such package.
async function downloads(ctx, names) {
  const out = {};
  const plain = names.filter((n) => !n.startsWith('@'));
  for (let i = 0; i < plain.length; i += 128) {
    const part = plain.slice(i, i + 128);
    const r = await json(ctx, `${NPM_DOWNLOADS}/${part.map(encodeURIComponent).join(',')}`, {}).catch(() => null);
    if (!r) continue;
    if (part.length === 1 && 'downloads' in r) out[part[0]] = r.downloads;
    else for (const n of part) if (n in r) out[n] = r[n] ? r[n].downloads : null;
  }
  for (const n of names.filter((x) => x.startsWith('@')).slice(0, 25)) {
    const res = await ctx.fetch(`${NPM_DOWNLOADS}/${n.replace('/', '%2F')}`, { signal: AbortSignal.timeout(ctx.timeout) }).catch(() => null);
    if (!res) continue;
    if (res.status === 404) out[n] = null;
    else if (res.ok) out[n] = (await res.json().catch(() => ({}))).downloads ?? undefined;
  }
  return out;
}

// ---------- the checks ----------

// The ones that read only the code: fixed with a Rescan, like lib/checks-code.mjs.
export const CODE_READ = new Set(['sec-owner', 'sec-rate']);

export const SECURITY_CHECKS = {
  // Logged in isn't enough: change the id in the address and see someone
  // else's record. Found where a route opens a record by an id from the
  // request, checks someone is signed in, and never checks it's theirs.
  'sec-owner'(ctx) {
    const found = sOwner(ctx);
    if (!found.length) {
      // No route of its own to get wrong: the app reads Supabase straight
      // from the page (or the server) as the signed-in person, so row-level
      // security is what decides, and sec-rls checks that's on.
      const repo = repoOf(ctx);
      const asPerson = [...repo.src.entries()].find(([, text]) => SUPABASE_AS_PERSON.test(text) && !ADMIN_CLIENT.test(text));
      if (asPerson && (repo.deps['@supabase/supabase-js'] || repo.deps['@supabase/ssr'])) {
        return pass('sec-owner', `no server route opens a record by an id; the app reads Supabase as the signed-in person (${asPerson[0]}), so row-level security decides whose records they see`);
      }
      return skip('sec-owner', 'no server route opens a record by an id from the request');
    }
    const open = found.filter((r) => !r.ok);
    if (open.length) {
      const [r] = open;
      const more = open.length > 1 ? ` (+${open.length - 1} more)` : '';
      return {
        ...fail('sec-owner', `${r.file}:${r.line} opens a record by the id in the request${more} and checks sign-in, but not that it's the person's own`),
        proof: open.slice(0, 3).map((x) => ({ kind: 'note', text: `${x.file}:${x.line}: looks up a record by an id from the request${x.signedInAt ? `; sign-in is checked on line ${x.signedInAt}` : ''}; nothing compares it with the person signed in` })),
      };
    }
    const owner = found.find((r) => r.how === 'owner');
    const rls = found.filter((r) => r.how === 'rls').length;
    const one = found.length === 1;
    const n = `${count(found.length, 'route')} that ${one ? 'opens' : 'open'} a record by id`;
    if (owner && !rls) return pass('sec-owner', `${n} also ${one ? 'checks' : 'check'} it's the person's own (${owner.file}:${owner.at})`);
    if (!owner) return pass('sec-owner', `${n} ${one ? 'uses' : 'use'} Supabase as the signed-in person, so row-level security decides (${found[0].file}:${found[0].line})`);
    return pass('sec-owner', `${n} check it's the person's own (${owner.file}:${owner.at}) or leave it to row-level security`);
  },

  // Sign-up, AI and email routes are the ones a script can hammer: fake
  // accounts, a huge AI bill, your domain flagged for spam.
  'sec-rate'(ctx) {
    const { routes, managed } = rateLimits(ctx);
    const open = routes.filter((r) => !r.ok);
    const ai = routes.some((r) => r.kind === 'AI');
    const looked = { kind: 'note', looked: true, text: `Looked for a rate limit in middleware, an app-wide limiter, each route and the files it imports (${count(routes.length, 'route')} to check)` };
    if (open.length) {
      const kinds = listOf([...new Set(open.map((r) => r.kind))]);
      const proof = [looked, ...open.slice(0, 3).map((r) => r.call).filter(Boolean)];
      return { ...fail('sec-rate', `no rate limit on the ${kinds} ${open.length === 1 ? 'route' : 'routes'}: ${first(open.map((r) => r.file), 2)}`), proof };
    }
    if (routes.length) {
      const at = routes.find((r) => r.at)?.at;
      const kinds = listOf([...new Set(routes.filter((r) => r.at).map((r) => r.kind))]);
      if (!at) return { ...pass('sec-rate', `${managed} limits sign-up and sign-in attempts`), proof: [looked] };
      return { ...pass('sec-rate', `${kinds} routes check a rate limit (${at})${managed ? `; ${managed} limits sign-in attempts` : ''}`), proof: [looked] };
    }
    if (managed) return pass('sec-rate', `${managed} limits sign-up and sign-in attempts, and the app has no AI or email routes of its own`);
    if (!ai) return pass('sec-rate', 'no sign-up, AI or email routes of its own to limit');
    return fail('sec-rate', 'no rate limit on sign-in or paid routes');
  },

  // The packages the app installs, against OSV.dev's security advisories,
  // and the ones it names itself, against npm.
  async 'sec-deps'(ctx) {
    const { list, sources, direct } = packagesOf(ctx);
    if (!list.length) {
      // A static site with no package list loads no packages of its own.
      if (ctx.state?.framework === 'Static site' && !repoOf(ctx).files.some((f) => MANIFEST.test(f))) return pass('sec-deps', 'the site installs no packages, so no package can have a known hole');
      return skip('sec-deps', 'no package list in the code (package.json or requirements.txt)');
    }
    const shipped = list.filter((p) => !p.dev);
    const queries = shipped.map((p) => ({ package: { name: p.name, ecosystem: p.ecosystem }, version: p.version }));
    const hits = [];
    for (let i = 0; i < queries.length; i += 1000) {
      const part = queries.slice(i, i + 1000);
      const r = await json(ctx, `${OSV}/querybatch`, { 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ queries: part }) });
      (r.results || []).forEach((res, j) => {
        for (const v of res?.vulns || []) hits.push({ p: shipped[i + j], id: v.id });
      });
    }
    const ids = [...new Set(hits.map((h) => h.id))].slice(0, MAX_ADVISORIES);
    const details = Object.fromEntries((await inBatches(ids, 6, (id) => json(ctx, `${OSV}/vulns/${encodeURIComponent(id)}`, {}).catch(() => ({ id })))).map((v) => [v.id, v]));
    const advisories = hits
      .filter((h) => details[h.id] && !details[h.id].withdrawn)
      .map((h) => ({ ...h, sev: severityOf(details[h.id]), fix: fixedIn(details[h.id], h.p), summary: details[h.id].summary || '' }))
      .sort((a, b) => (b.sev === 'malicious') - (a.sev === 'malicious') || (SEVERITY[b.sev] || 0) - (SEVERITY[a.sev] || 0));
    // No lockfile and a range whose newest version has the fix: a fresh
    // install (the host's build) gets it, so it isn't counted as a hole.
    const covered = advisories.filter((a) => serious(a.sev) && a.p.range && a.sev !== 'malicious' && inRange(a.fix, a.p.range));
    const bad = advisories.filter((a) => serious(a.sev) && !covered.includes(a));
    const minor = new Set(advisories.filter((a) => !serious(a.sev)).map((a) => a.id)).size;

    // The app's own npm packages: one npm doesn't have, or that almost nobody uses.
    const named = [...direct].filter(([n, d]) => !d.dev && /^[~^<>=\d\s.x*|-]+$/.test(d.spec) && /^(@[\w.-]+\/)?[\w.-]+$/.test(n)).map(([n]) => n);
    const dl = named.length ? await downloads(ctx, named) : {};
    const missing = named.filter((n) => dl[n] === null);
    const rare = named.filter((n) => typeof dl[n] === 'number' && dl[n] < RARE);

    const note = (a) => ({ kind: 'note', text: `${a.p.name}@${a.p.version}: ${a.sev === 'malicious' ? 'marked malicious' : a.sev.toLowerCase()} (${a.id})${a.fix ? `, fixed in ${a.fix}` : ''}${a.summary ? `. ${a.summary}` : ''}` });
    const proof = [
      { kind: 'note', looked: true, text: `Asked OSV.dev about ${count(shipped.length, 'package')} from ${listOf(sources)}${list.length > shipped.length ? `; ${list.length - shipped.length} used only while building were left out` : ''}` },
      ...bad.slice(0, 4).map(note),
      ...covered.slice(0, 2).map((a) => ({ kind: 'note', text: `${a.p.name}@${a.p.version}: ${a.sev.toLowerCase()} (${a.id}), fixed in ${a.fix}, which ${a.p.range} allows, so a fresh install gets the fix` })),
      ...missing.slice(0, 2).map((n) => ({ kind: 'note', text: `${n}: npm has no package by this name` })),
      ...rare.slice(0, 2).map((n) => ({ kind: 'note', text: `${n}: ${count(dl[n], 'download')} a week on npm` })),
    ];
    const scanned = `${count(shipped.length, 'package')} checked on OSV.dev`;
    if (bad.length) {
      const [a] = bad;
      // Without a lockfile, the version installed may be newer than the one judged.
      const what = a.sev === 'malicious' ? 'is marked malicious' : `${a.p.range ? 'may have' : 'has'} a ${a.sev.toLowerCase()} security hole`;
      const others = new Set(bad.slice(1).map((b) => `${b.p.name}@${b.p.version}`)).size;
      const lock = a.p.range ? `; there's no lockfile, so this is the lowest version ${a.p.range} allows: commit the lockfile to check the one that installs` : '';
      return { ...fail('sec-deps', `${a.p.name}@${a.p.version} ${what} (${a.id}${a.fix ? `, fixed in ${a.fix}` : ''})${others ? `, and ${count(others, 'more package')} ${others === 1 ? 'has' : 'have'} serious ones` : ''}${lock}`), proof };
    }
    if (missing.length) return { ...fail('sec-deps', `${listOf(missing.slice(0, 3))} ${missing.length === 1 ? "isn't" : "aren't"} on npm: a made-up name, or a package npm removed`), proof };
    const extra = [minor && `${count(minor, 'lower-risk advisory', 'lower-risk advisories')}`, covered.length && `with no lockfile, a fresh install gets the fixed ${listOf([...new Set(covered.map((a) => a.p.name))].slice(0, 2))}: commit the lockfile to be sure`, rare.length && `look at ${listOf(rare.slice(0, 2))}: almost nobody uses ${rare.length === 1 ? 'it' : 'them'}`].filter(Boolean);
    return { ...pass('sec-deps', `no serious known holes (${scanned})${extra.length ? `; ${extra.join('; ')}` : ''}`), proof };
  },
};

