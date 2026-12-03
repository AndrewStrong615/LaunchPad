// Checks Liftoff proves by asking the services the app runs on: its host
// (Vercel, Netlify), its sign-in service (Supabase, Clerk, Firebase), its
// email service (Resend, Postmark, SendGrid), PostHog and Sentry, and
// Liftoff's own purchase test and watching (Liftoff Cloud). Each one reads
// only: nothing here changes a setting or sends anything.
import { DAY_MS, bearer, count, dayOf, fail, hostOf, json, listOf, once, pass, repoOf, skip, supabaseRef, supabaseRefMissing } from './check-kit.mjs';
import { googleToken, serviceAccount } from './google.mjs';
import { supabaseSql } from './checks-code.mjs';
import { readMoney } from './money.mjs';

const RECENT = 30 * DAY_MS;

// The newest purchase test Liftoff's browser finished (Liftoff Cloud,
// lib/proof.mjs there), when it was in the last 30 days: { rec, at, step(name) }.
export function lastPurchaseTest(state, now = Date.now()) {
  const rec = state?.proof?.latest;
  if (!rec || !['passed', 'failed'].includes(rec.status)) return null;
  const at = Date.parse(rec.endedAt || '');
  if (!at || now - at > RECENT) return null;
  return { rec, at, step: (name) => (rec.steps || []).find((s) => s.name === name) || null };
}

// The newest sign-up test Liftoff's browser finished (Liftoff Cloud,
// lib/signup-proof.mjs there), when it was in the last 30 days.
export function lastSignupTest(state, now = Date.now()) {
  const rec = state?.signupProof?.latest;
  if (!rec || !['passed', 'failed'].includes(rec.status)) return null;
  const at = Date.parse(rec.endedAt || '');
  if (!at || now - at > RECENT) return null;
  return { rec, at };
}

// Where the app is hosted: what a step recorded or the code uses (usesOf),
// else what its live address says.
export function hostingOf(state, uses = {}) {
  if (uses?.hosting) return uses.hosting;
  for (const u of [state?.liveUrl, ...(state?.deploys || []).map((d) => d.url)]) {
    const h = hostOf(u) || '';
    if (/\.vercel\.app$/.test(h)) return 'vercel';
    if (/\.netlify\.app$/.test(h)) return 'netlify';
  }
  return null;
}

// Which service signs people in: Supabase Auth, Clerk or Firebase Auth.
export function authOf(state, uses = {}) {
  const fromCode = { supabaseAuth: 'supabase', clerk: 'clerk', firebaseAuth: 'firebase' }[state?.auth];
  return fromCode || (['clerk', 'firebase'].includes(uses?.auth) ? uses.auth : null);
}

// How many alert rules the app's Sentry project has, or null when Sentry isn't set up.
export function sentryRules(ctx) {
  const token = ctx.env.SENTRY_AUTH_TOKEN;
  const org = ctx.config['sentry.org'];
  const proj = ctx.config['sentry.project'];
  if (!token || !org || !proj) return Promise.resolve(null);
  const api = 'https://sentry.io/api/0';
  return once(ctx.memo, 'sentryRules', async () => {
    try {
      const r = await json(ctx, `${api}/projects/${org}/${proj}/rules/`, bearer(token));
      return Array.isArray(r) ? r.length : 0;
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    // Organizations on Sentry's newer alerts have no project rules: an alert
    // is a workflow on the project's detectors (its issue stream, its errors).
    const project = await json(ctx, `${api}/projects/${org}/${proj}/`, bearer(token));
    const detectors = await json(ctx, `${api}/organizations/${org}/detectors/?project=${encodeURIComponent(project.id)}`, bearer(token));
    const ids = new Set((Array.isArray(detectors) ? detectors : []).flatMap((d) => d.workflowIds || []).map(String));
    if (!ids.size) return 0;
    const workflows = await json(ctx, `${api}/organizations/${org}/workflows/`, bearer(token));
    return (Array.isArray(workflows) ? workflows : []).filter((w) => ids.has(String(w.id)) && w.enabled !== false).length;
  });
}

// The domain the app's email comes from: email.domain, else the live site's
// own domain (not a host's shared one like vercel.app).
const SHARED_HOSTS = /\.(vercel\.app|netlify\.app|github\.io|pages\.dev|onrender\.com|fly\.dev|railway\.app|web\.app|firebaseapp\.com|herokuapp\.com|gitlab\.io)$/i;
export function sendingDomain(ctx) {
  const set = String(ctx.config?.['email.domain'] || '').trim().toLowerCase().replace(/^@/, '');
  if (set) return set;
  const live = ctx.liveUrl ? hostOf(ctx.liveUrl) : null;
  return live && !SHARED_HOSTS.test(live) ? live.replace(/^www\./, '') : null;
}

// Whether PostHog has ever seen an event, or null when PostHog isn't set up.
async function posthogSaw(ctx, name) {
  const key = ctx.env.POSTHOG_PERSONAL_API_KEY;
  const proj = ctx.config['posthog.project'];
  if (!key || !proj) return null;
  const host = ctx.config['posthog.host'] || 'https://us.posthog.com';
  const r = await json(ctx, `${host}/api/projects/${proj}/event_definitions/?search=${encodeURIComponent(name)}&limit=50`, bearer(key));
  return (r.results || []).some((e) => e.name === name);
}

// ---------- hosting ----------

const VERCEL = 'https://api.vercel.com';
const NETLIFY = 'https://api.netlify.com/api/v1';
const PLATFORM_ENV = /^(VERCEL|NEXT_PUBLIC_VERCEL|NETLIFY|NODE_ENV|NODE_VERSION|PORT|HOST|HOSTNAME|CI|URL|DEPLOY_URL|DEPLOY_PRIME_URL|CONTEXT|BRANCH|HEAD|COMMIT_REF|TZ|PWD|HOME|PATH|NEXT_RUNTIME|NEXT_PHASE|npm_)/;

function vercelQuery(ctx, extra = '') {
  const parts = [extra, ctx.env.VERCEL_TEAM_ID ? `teamId=${encodeURIComponent(ctx.env.VERCEL_TEAM_ID)}` : ''].filter(Boolean);
  return parts.length ? `?${parts.join('&')}` : '';
}

const appHostNames = (ctx) => new Set([ctx.liveUrl, ...(ctx.state?.deploys || []).map((d) => d.url)].map(hostOf).filter(Boolean));
const repoName = (ctx) => (ctx.repo || ctx.state?.source?.fullName || '').split('/').pop() || null;

// The app's project on its host: { kind, project } or { skip } saying what's missing.
function hostProject(ctx) {
  return once(ctx.memo, 'host', async () => {
    const kind = hostingOf(ctx.state, ctx.uses);
    const hosts = appHostNames(ctx);
    const names = [ctx.state?.slug, repoName(ctx)].filter(Boolean);
    if (kind === 'vercel') {
      const key = ctx.env.VERCEL_TOKEN;
      if (!key) return { skip: 'Vercel not connected' };
      const named = ctx.config['vercel.project'];
      let id = named;
      if (!id) {
        const list = (await json(ctx, `${VERCEL}/v9/projects${vercelQuery(ctx, 'limit=100')}`, bearer(key))).projects || [];
        const domains = (p) => [...(p.targets?.production?.alias || []), ...(p.alias || []).map((a) => a?.domain || a), `${p.name}.vercel.app`];
        const match = list.find((p) => domains(p).some((d) => hosts.has(d))) || list.find((p) => names.includes(p.name)) || (list.length === 1 ? list[0] : null);
        if (!match) return { skip: "set vercel.project: Liftoff can't tell which Vercel project this app is" };
        id = match.id;
      }
      return { kind, project: await json(ctx, `${VERCEL}/v9/projects/${encodeURIComponent(id)}${vercelQuery(ctx)}`, bearer(key)) };
    }
    if (kind === 'netlify') {
      const key = ctx.env.NETLIFY_AUTH_TOKEN;
      if (!key) return { skip: 'Netlify not connected' };
      const named = ctx.config['netlify.site'];
      const sites = await json(ctx, `${NETLIFY}/sites?filter=all&per_page=100`, bearer(key));
      const domains = (s) => [hostOf(s.ssl_url), hostOf(s.url), s.custom_domain, ...(s.domain_aliases || [])].filter(Boolean);
      const site = (sites || []).find((s) => (named ? s.id === named || s.name === named || domains(s).includes(named) : domains(s).some((d) => hosts.has(d)))) || (!named && sites.length === 1 ? sites[0] : null);
      if (!site) return { skip: "set netlify.site: Liftoff can't tell which Netlify site this app is" };
      return { kind, project: site };
    }
    return { skip: null };
  });
}

// The environment variables the app needs in production, each with why:
// named in .env.example (or .env.sample, .env.template); read by the code
// without a fallback (the browser's NEXT_PUBLIC_ ones too, which are baked
// in when the host builds); set in a local .env the code reads; or holding
// the payment webhook's signing secret. Names only: values are never read.
const ENV_READ = /\b(?:process\.env|import\.meta\.env)\.([A-Z][A-Z0-9_]*)\b(\s*(\|\||\?\?|\?|!==?\s*undefined))?|\bDeno\.env\.get\(\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\)/g;
const NOT_RUNTIME = /(^|\/)(scripts?|seed|seeds|migrations?|prisma\/seed|e2e|playwright|cypress|tools)\/|\.config\.[cm]?[jt]s$|(^|\/)(seed|migrate)\.[cm]?[jt]s$/;
const EXAMPLES = ['.env.example', '.env.sample', '.env.template', '.env.local.example', '.env.production.example'];
const LOCAL_ENV = ['.env', '.env.local', '.env.production', '.env.production.local'];
// Values the build fills in itself: next.config's `env: { NAME: … }`, and
// Vite's `define: { 'process.env.NAME': … }` or `'import.meta.env.NAME'`.
// The host never needs those set.
const BUILD_CONFIGS = ['next.config.js', 'next.config.mjs', 'next.config.ts', 'next.config.cjs', 'vite.config.js', 'vite.config.mjs', 'vite.config.ts'];
function buildEnv(repo) {
  const names = new Set();
  for (const f of BUILD_CONFIGS) {
    const text = repo.read(f);
    if (!text) continue;
    for (const block of text.matchAll(/\benv\s*:\s*\{([^{}]*)\}/g)) for (const m of block[1].matchAll(/(?:^|[,{\s])['"]?([A-Z][A-Z0-9_]*)['"]?\s*:/g)) names.add(m[1]);
    for (const m of text.matchAll(/['"](?:process\.env|import\.meta\.env)\.([A-Z][A-Z0-9_]*)['"]\s*:/g)) names.add(m[1]);
  }
  return names;
}
const envNames = (text) => [...String(text || '').matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]);
export function neededEnv(ctx, { why = false } = {}) {
  const repo = repoOf(ctx);
  const reasons = new Map();
  const add = (n, r) => {
    if (!PLATFORM_ENV.test(n) && !reasons.has(n)) reasons.set(n, r);
  };
  ctx.memo.money ||= readMoney(ctx.root, ctx.files || []);
  const signer = ctx.memo.money.handlers?.find((h) => h.check?.secretEnv);
  const secret = signer?.check.secretEnv || null;
  if (secret) add(secret, signer.provider === 'paypal' ? 'the PayPal webhook id its signature check needs' : 'the payment webhook’s signing secret');
  const example = EXAMPLES.find((f) => repo.read(f));
  for (const n of envNames(example && repo.read(example))) add(n, `in ${example}`);
  const read = new Map();
  for (const [f, text] of repo.src) {
    if (!/\.(m?[jt]sx?|c[jt]s|vue|svelte|astro)$/.test(f) || NOT_RUNTIME.test(f)) continue;
    for (const m of text.matchAll(ENV_READ)) {
      const n = m[1] || m[3];
      const cur = read.get(n);
      read.set(n, { f: cur?.f || f, fallback: (cur ? cur.fallback : true) && !!m[2] });
    }
  }
  const built = buildEnv(repo);
  for (const [n, r] of read) if (!r.fallback && !built.has(n)) add(n, `read in ${r.f}`);
  for (const f of LOCAL_ENV) for (const n of envNames(repo.exists(f) ? repo.read(f) : '')) if (read.has(n)) add(n, `set in your ${f}`);
  // The signing secret first: it's the one that fails silently.
  const names = [...reasons.keys()].sort((a, b) => (b === secret) - (a === secret) || a.localeCompare(b));
  return why ? names.map((n) => ({ name: n, why: reasons.get(n) })) : names;
}

// The CLIs as run with npx too (`npx vercel@latest deploy --prod`, `npx netlify-cli deploy --prod`).
const DEPLOYS_ON_PUSH = /vercel(@[\w.-]+)?\s+(deploy\s+)?[^\n]*--prod|amondnet\/vercel-action|netlify(-cli)?(@[\w.-]+)?\s+deploy[^\n]*--prod|nwtgck\/actions-netlify|wrangler(@[\w.-]+)?\s+(pages\s+)?deploy|cloudflare\/wrangler-action|flyctl\s+deploy|superfly\/flyctl-actions|firebase(-tools)?(@[\w.-]+)?\s+deploy|FirebaseExtended\/action-hosting-deploy|render\.com\/deploy|railway\s+up/;
// On the main branch: a push trigger for it, or a job that runs only there.
const ON_MAIN = /\bbranches\s*:\s*(\[[^\]]*\b(main|master)\b|\n\s*-\s*['"]?(main|master)\b)|github\.ref\s*==\s*['"]refs\/heads\/(main|master)['"]|github\.ref_name\s*==\s*['"](main|master)['"]/;

// ---------- email ----------

const KINDS = [['welcome', /welcome|confirm|verify/i], ['receipt', /receipt|order|payment|invoice|thank/i], ['password reset', /reset|password|magic link|sign[- ]?in link|log ?in link/i]];
const kindsOf = (subjects) => KINDS.filter(([, re]) => subjects.some((s) => re.test(s || ''))).map(([k]) => k);

// ---------- analytics ----------

const IDENTIFY = /(posthog|analytics|mixpanel|amplitude|segment|heap|umami|openpanel|aptabase|\bph|client)\??\.identify\s*\(|\bidentify\s*\(\s*\{?\s*(distinctId|userId|user|session|profile|uid|id)\b|\.setUserId\s*\(/i;
const ACTIVATED = /(capture|track|logEvent|trackEvent|event)\s*\(\s*\{?\s*(event\s*:\s*)?['"]activated['"]/;

export const SERVICE_CHECKS = {
  // Liftoff's own purchase test signs up a new user; without one, the
  // sign-in service's records show people signing up and signing in.
  async 'auth-signin'(ctx) {
    // Liftoff's sign-up test signs up on the app's own form, confirms the
    // email without an inbox, signs in, and reads the service's records.
    const s = lastSignupTest(ctx.state, ctx.now);
    const t = lastPurchaseTest(ctx.state, ctx.now);
    if (s && !(t?.step('sign-up') && t.at > s.at)) {
      const name = { supabase: 'Supabase', clerk: 'Clerk' }[s.rec.service] || 'the sign-in service';
      if (s.rec.status === 'passed') return pass('auth-signin', `Liftoff's sign-up test signed up a new user on the live site${s.rec.confirmed ? ', confirmed the email without an inbox,' : ''} and ${name} shows it signed in (${dayOf(s.at)})`);
      return fail('auth-signin', `Liftoff's sign-up test failed (${dayOf(s.at)}): ${String(s.rec.detail || '').slice(0, 300)}`);
    }
    const step = t?.step('sign-up');
    if (step?.ok) return pass('auth-signin', `Liftoff's purchase test signed up a new user on ${dayOf(t.at)}`);
    if (step && !step.ok) return fail('auth-signin', `Liftoff's purchase test couldn't sign up (${dayOf(t.at)}): ${String(step.detail || '').slice(0, 200)}`);
    const who = authOf(ctx.state, ctx.uses);
    let users = null;
    let service = null;
    if (who === 'supabase') {
      service = 'Supabase';
      if (!ctx.env.SUPABASE_ACCESS_TOKEN) return skip('auth-signin', 'Supabase not connected');
      if (!(await supabaseRef(ctx))) return skip('auth-signin', supabaseRefMissing(ctx, 'sign-ins'));
      const [r] = await supabaseSql(ctx, "select count(*)::int as total, count(*) filter (where created_at > now() - interval '30 days')::int as joined, count(*) filter (where last_sign_in_at > now() - interval '30 days')::int as signed_in from auth.users");
      users = { total: r?.total || 0, joined: r?.joined || 0, signedIn: r?.signed_in || 0 };
    } else if (who === 'clerk') {
      service = 'Clerk';
      const key = ctx.env.CLERK_SECRET_KEY;
      if (!key) return skip('auth-signin', 'Clerk not connected');
      const list = await json(ctx, 'https://api.clerk.com/v1/users?limit=100&order_by=-last_sign_in_at', bearer(key));
      const arr = Array.isArray(list) ? list : list.data || [];
      users = { total: arr.length, joined: arr.filter((u) => ctx.now - u.created_at < RECENT).length, signedIn: arr.filter((u) => u.last_sign_in_at && ctx.now - u.last_sign_in_at < RECENT).length };
    } else if (who === 'firebase') {
      service = 'Firebase';
      const sa = serviceAccount(ctx.env.FIREBASE_SERVICE_ACCOUNT_JSON);
      if (!sa) return skip('auth-signin', 'Firebase not connected');
      const project = ctx.config['firebase.project'] || sa.project_id;
      if (!project) return skip('auth-signin', 'set firebase.project');
      const token = await googleToken(ctx, sa, 'https://www.googleapis.com/auth/identitytoolkit');
      const r = await json(ctx, `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(project)}/accounts:query`, { ...bearer(token), 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ returnUserInfo: true, limit: '100', sortBy: 'LAST_LOGIN_AT', order: 'DESC' }) });
      const arr = r.userInfo || [];
      users = { total: Number(r.recordsCount || arr.length), joined: arr.filter((u) => ctx.now - Number(u.createdAt) < RECENT).length, signedIn: arr.filter((u) => u.lastLoginAt && ctx.now - Number(u.lastLoginAt) < RECENT).length };
    } else {
      return skip('auth-signin', 'run the purchase test: it signs up a new user');
    }
    if (!users.total) return fail('auth-signin', `nobody has signed up in ${service} yet: sign up once on the live site`);
    if (!users.signedIn) return fail('auth-signin', `no one signed in through ${service} in the last 30 days: sign in once to check it works`);
    return pass('auth-signin', `${count(users.signedIn, 'person', 'people')} signed in through ${service} in the last 30 days${users.joined ? `, ${count(users.joined, 'new sign-up')}` : ''}`);
  },

  // Emails the app's email service delivered in the last 30 days.
  async 'email-flows'(ctx) {
    const p = ctx.uses?.email || 'resend';
    const since = ctx.now - RECENT;
    // An email account can send for several apps (Liftoff's own sign-in
    // emails, say): only mail from this app's domain counts.
    const domain = sendingDomain(ctx);
    const ours = (from) => !domain || new RegExp(`@([\\w-]+\\.)*${domain.replace(/\./g, '\\.')}>?\\s*$`, 'i').test(String(from || ''));
    let sent = 0;
    let delivered = 0;
    let subjects = [];
    let last = null;
    if (p === 'resend') {
      const key = ctx.env.RESEND_API_KEY;
      if (!key) return skip('email-flows', 'Resend not connected');
      if (!domain) return skip('email-flows', 'set email.domain (the domain the app sends from), so Liftoff counts only this app’s emails');
      const r = await json(ctx, 'https://api.resend.com/emails?limit=100', bearer(key));
      const list = (r.data || []).filter((e) => Date.parse(e.created_at) > since && ours(e.from));
      sent = list.length;
      const ok = list.filter((e) => /^(delivered|opened|clicked)$/.test(e.last_event || ''));
      delivered = ok.length;
      subjects = ok.map((e) => e.subject);
      last = list[0]?.last_event || null;
    } else if (p === 'postmark') {
      const key = ctx.env.POSTMARK_SERVER_TOKEN;
      if (!key) return skip('email-flows', 'Postmark not connected');
      const r = await json(ctx, 'https://api.postmarkapp.com/messages/outbound?count=100&offset=0', { 'X-Postmark-Server-Token': key, accept: 'application/json' });
      const list = (r.Messages || []).filter((m) => Date.parse(m.ReceivedAt) > since && ours(m.From));
      sent = list.length;
      const ok = list.filter((m) => m.Status === 'Sent');
      delivered = ok.length;
      subjects = ok.map((m) => m.Subject);
      last = list[0]?.Status || null;
    } else if (p === 'sendgrid') {
      const key = ctx.env.SENDGRID_API_KEY;
      if (!key) return skip('email-flows', 'SendGrid not connected');
      const r = await json(ctx, `https://api.sendgrid.com/v3/stats?start_date=${dayOf(since)}`, bearer(key));
      for (const d of Array.isArray(r) ? r : []) for (const s of d.stats || []) {
        sent += Number(s.metrics?.requests || 0);
        delivered += Number(s.metrics?.delivered || 0);
      }
    } else {
      return skip('email-flows', `Liftoff can't check ${p} for this yet`);
    }
    const name = { resend: 'Resend', postmark: 'Postmark', sendgrid: 'SendGrid' }[p];
    if (!sent) return fail('email-flows', `no email sent through ${name}${domain ? ` from ${domain}` : ''} in the last 30 days: sign up once to send the welcome email`);
    if (!delivered) return fail('email-flows', `${name} sent ${count(sent, 'email')} in the last 30 days, but none was delivered${last ? ` (last: ${last})` : ''}`);
    const kinds = kindsOf(subjects);
    return pass('email-flows', `${name} delivered ${count(delivered, 'email')} in the last 30 days${kinds.length ? ` (${listOf(kinds)})` : ''}`);
  },

  // Every environment variable the code needs is set for production on the host.
  async 'host-env'(ctx) {
    const h = await hostProject(ctx);
    if (!h.project) return skip('host-env', h.skip || "Liftoff can't check this host yet");
    const needed = neededEnv(ctx, { why: true });
    let set;
    const elsewhere = new Map(); // name -> the other environments it's set for
    if (h.kind === 'vercel') {
      const r = await json(ctx, `${VERCEL}/v10/projects/${encodeURIComponent(h.project.id)}/env${vercelQuery(ctx)}`, bearer(ctx.env.VERCEL_TOKEN));
      const envs = r.envs || [];
      set = new Set(envs.filter((e) => [].concat(e.target || []).includes('production')).map((e) => e.key));
      for (const e of envs) for (const t of [].concat(e.target || [])) if (t !== 'production') elsewhere.set(e.key, [...new Set([...(elsewhere.get(e.key) || []), t])]);
    } else {
      const s = h.project;
      const r = await json(ctx, `${NETLIFY}/accounts/${encodeURIComponent(s.account_slug || s.account_id)}/env?site_id=${encodeURIComponent(s.id)}`, bearer(ctx.env.NETLIFY_AUTH_TOKEN)).catch(() => []);
      const list = Array.isArray(r) ? r : [];
      set = new Set([...list.filter((e) => (e.values || []).some((v) => ['all', 'production'].includes(v.context))).map((e) => e.key), ...Object.keys(s.build_settings?.env || {})]);
      for (const e of list) for (const v of e.values || []) if (!['all', 'production'].includes(v.context)) elsewhere.set(e.key, [...new Set([...(elsewhere.get(e.key) || []), v.context])]);
    }
    const host = h.kind === 'vercel' ? 'Vercel' : 'Netlify';
    if (!needed.length) return pass('host-env', `the code reads no environment variables, and ${host} has ${count(set.size, 'production variable')}`);
    const missing = needed.filter((n) => !set.has(n.name));
    const only = (n) => (elsewhere.has(n.name) ? ` (${elsewhere.get(n.name).join(' and ')} only)` : '');
    const proof = missing.slice(0, 5).map((n) => ({ kind: 'note', text: `${n.name}: ${n.why}; not set for production in ${host}${only(n)}` }));
    // Vercel locks a production-only secret added in its dashboard and hides
    // it from connected apps, Liftoff included: say so rather than just "not set".
    const locked = h.kind === 'vercel' ? `, or ${missing.length === 1 ? "it's" : "they're"} a locked production secret Vercel hides from Liftoff: copy ${missing.length === 1 ? 'it' : 'them'} from Liftoff instead` : '';
    if (locked) proof.push({ kind: 'note', text: 'Vercel hides production secrets added in its dashboard (the lock icon) from connected apps. Pilot can copy a key you connected to Liftoff into Vercel itself, which Liftoff can see.' });
    if (missing.length) return { ...fail('host-env', `${missing.slice(0, 4).map((n) => `${n.name}${only(n)}`).join(', ')}${missing.length > 4 ? ` (+${missing.length - 4} more)` : ''} ${missing.length === 1 ? "isn't" : "aren't"} set for production in ${host}${locked}`), proof };
    return { ...pass('host-env', `all ${count(needed.length, 'variable')} the app needs are set for production in ${host}`), proof: [{ kind: 'note', looked: true, text: `Compared ${count(needed.length, 'name')} the app needs with ${count(set.size, 'production variable')} in ${host}: ${needed.slice(0, 6).map((n) => n.name).join(', ')}${needed.length > 6 ? '…' : ''}` }] };
  },

  async 'host-previews'(ctx) {
    const h = await hostProject(ctx);
    if (!h.project) return skip('host-previews', h.skip || "Liftoff can't check this host yet");
    if (h.kind === 'vercel') {
      const link = h.project.link;
      if (link?.type) return pass('host-previews', `Vercel builds a preview for every pull request (linked to ${link.org ? `${link.org}/${link.repo}` : link.type})`);
      const r = await json(ctx, `${VERCEL}/v6/deployments${vercelQuery(ctx, `projectId=${encodeURIComponent(h.project.id)}&target=preview&limit=1`)}`, bearer(ctx.env.VERCEL_TOKEN));
      const d = (r.deployments || [])[0];
      return d ? pass('host-previews', `Vercel has preview deploys (latest ${dayOf(d.created || d.createdAt)})`) : fail('host-previews', "the Vercel project isn't linked to the repo, so pull requests get no preview");
    }
    const b = h.project.build_settings || {};
    if (!b.repo_url) return fail('host-previews', "the Netlify site isn't linked to a repo, so pull requests get no preview");
    if (b.skip_prs) return fail('host-previews', 'deploy previews are turned off in Netlify');
    return pass('host-previews', 'Netlify builds a deploy preview for every pull request');
  },

  async 'ci-deploy'(ctx) {
    const h = await hostProject(ctx);
    const flow = repoOf(ctx).workflows().find(([, t]) => DEPLOYS_ON_PUSH.test(t) && ON_MAIN.test(t));
    if (h.project?.link?.type) return pass('ci-deploy', `Vercel deploys ${h.project.link.productionBranch || 'main'} to production on every push`);
    if (h.project?.build_settings?.repo_url) return pass('ci-deploy', `Netlify deploys ${h.project.build_settings.repo_branch || 'main'} to production on every push`);
    if (flow) return pass('ci-deploy', `${flow[0]} deploys main to production`);
    if (!h.project) return skip('ci-deploy', h.skip || "Liftoff can't check this host yet");
    return fail('ci-deploy', `pushing to main doesn't deploy: link the repo in ${h.kind === 'vercel' ? 'Vercel' : 'Netlify'}`);
  },

  async 'ana-identify'(ctx) {
    const seen = await posthogSaw(ctx, '$identify');
    if (seen) return pass('ana-identify', 'PostHog sees people identified after they sign in');
    const code = repoOf(ctx).find(IDENTIFY);
    if (seen === false) return fail('ana-identify', code.length ? `identify is in ${code[0]}, but PostHog has never seen it` : 'PostHog has never seen anyone identified: call posthog.identify after sign-in');
    return code.length ? pass('ana-identify', `people are identified after sign-in (${repoOf(ctx).where(code[0], IDENTIFY)})`) : fail('ana-identify', 'nothing identifies people after they sign in');
  },

  async 'grow-activation'(ctx) {
    const seen = await posthogSaw(ctx, 'activated');
    if (seen) return pass('grow-activation', 'PostHog sees the activated event');
    const code = repoOf(ctx).find(ACTIVATED);
    if (seen === false) return fail('grow-activation', code.length ? `activated is tracked in ${code[0]}, but PostHog has never seen it` : 'PostHog has never seen activated: track it when someone first gets value');
    return code.length ? pass('grow-activation', `activated is tracked in ${repoOf(ctx).where(code[0], ACTIVATED)}`) : fail('grow-activation', 'no activated event in the code');
  },

  // Someone hears about downtime (Liftoff's watching with a channel, or a
  // scheduled uptime workflow GitHub emails about) and about crash spikes (Sentry alert rules).
  async 'mon-alerts'(ctx) {
    const w = ctx.watching;
    let downtime = null;
    if (w?.uptime && w.channel) downtime = `Liftoff alerts you in ${w.channel} when the site is down`;
    else {
      const flow = repoOf(ctx).workflows().find(([f, t]) => /\bschedule\s*:/.test(t) && /uptime|health|monitor|ping|status/i.test(`${f}\n${t}`));
      if (flow) downtime = `${flow[0]} checks the site on a schedule, and GitHub emails you when it fails`;
    }
    // A phone app with no website or server address of its own: nothing of
    // the owner's to go down, so only the crash alerts count.
    const phoneOnly = !(ctx.state?.platforms || []).includes('web') && !ctx.liveUrl;
    if (!downtime && phoneOnly) {
      const rules = await sentryRules(ctx);
      if (rules === null) return skip('mon-alerts', 'set sentry.org and sentry.project to check crash alerts');
      return rules ? pass('mon-alerts', `Sentry has ${count(rules, 'alert rule')} for crashes`) : fail('mon-alerts', 'Sentry has no alert rules for crashes');
    }
    if (!downtime) return fail('mon-alerts', w ? 'nothing alerts you when the site goes down: turn on watching with a Slack or Discord channel' : 'nothing alerts you when the site goes down');
    const rules = await sentryRules(ctx);
    if (rules === null) return skip('mon-alerts', 'set sentry.org and sentry.project to check crash alerts');
    return rules ? pass('mon-alerts', `${downtime}; Sentry has ${count(rules, 'alert rule')}`) : fail('mon-alerts', 'downtime alerts are on, but Sentry has no alert rules for crashes');
  },
};
