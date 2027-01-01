// Liftoff Cloud's HTTP routes: sign-in, the web app's pages, and the JSON API
// the shared Flight Board front end and the cloud screens call.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { acceptSuggestions, addTask, confirmProfile, removeTask, setAudience, setCheck, setConfig, setFeature, setTaskDone, setWeb, summarize, CONFIG_KEYS } from '../../lib/state.mjs';
import { featuresOf } from '../../lib/profile.mjs';
import { detectProject } from '../../lib/detect.mjs';
import { logoFile, logoHeaders } from '../../lib/identity.mjs';
import { nextAction } from '../../lib/advice.mjs';
import { costReport } from '../../lib/costs.mjs';
import { ACCOUNTS, CHECKLIST, stepsFor } from '../../lib/catalog.mjs';
import { VERIFIABLE } from '../../lib/verify.mjs';
import { CODE_CHECKS } from '../../lib/checks-code.mjs';
import { CODE_READ } from '../../lib/checks-security.mjs';
import { ASSETS, readAsset } from '../../lib/server.mjs';
import { HttpError, SAME_ORIGIN_FRAME, cookie, hasTag, headers as httpHeaders, parseCookies, readJson, readRaw, redirect, send, sendTagged, tagOf } from './http.mjs';
import { sign, unsign } from './crypto.mjs';
import { PLAIN_ENV, cleanAccountValues, connectUserAccount, disconnectUserAccount, listUserAccounts } from './accounts.mjs';
import { cleanCustomService, listCustomServices, removeCustomService, saveCustomService, testCustomKey } from './custom.mjs';
import { checkKey } from './key-check.mjs';
import { applyIdentity, githubToken, importFromGitHub, importFromZip, rescan } from './importer.mjs';
import { githubProblem, isRefusal, noteRefusal, refusalReply, withGitHub } from './github-auth.mjs';
import { perform } from './help-actions.mjs';
import { provableFor, pulseApp, setLiveUrl, validateLiveUrl, validateSetting, verifyApp, withProof } from './tools.mjs';
import { LIVE, publicRun } from './runs.mjs';
import { ENGINES, MODELS, STRONGEST_TIER, TIERS, engineSpec, modelFor, tierOf } from './agent.mjs';
import { aiProblem, toTokens } from './brand.mjs';
import { isRunId, isSlug } from './store.mjs';
import { fixList } from './digest.mjs';
import { LEGAL_PATHS, legalMissing, renderLegal } from './legal.mjs';
import { PROVIDERS } from './connect.mjs';
import { cleanEmail, maskEmail } from './signin.mjs';
import { renderResults } from './outcomes.mjs';
import { SAMPLE_PATH, renderSample } from './sample.mjs';
import { offerOf, renderHome } from './home.mjs';
import { badgeNow, badgeSvg, countClick, createReport, deleteReport, latestReport, loadReport, renderMissing, renderReport, reportLogo, reportShot, reportView } from './report.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PAGES = {
  '/cloud.css': ['cloud.css', 'text/css; charset=utf-8'],
  '/cloud.js': ['cloud.js', 'text/javascript; charset=utf-8'],
  '/login.js': ['login.js', 'text/javascript; charset=utf-8'],
  '/connect.js': ['connect.js', 'text/javascript; charset=utf-8'],
  '/help.js': ['help.js', 'text/javascript; charset=utf-8'],
  '/help.css': ['help.css', 'text/css; charset=utf-8'],
  '/moments.js': ['moments.js', 'text/javascript; charset=utf-8'],
  '/moments.css': ['moments.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/report.css': ['report.css', 'text/css; charset=utf-8'],
  '/home.css': ['home.css', 'text/css; charset=utf-8'],
  '/home.js': ['home.js', 'text/javascript; charset=utf-8'],
};
// Launch reports and badges are public: anyone with the link can open them.
const REPORT_PATH = /^\/r\/(rp_[A-Za-z0-9_-]{20})(?:\/(\d{2}-[a-z-]{1,20}\.jpg|logo\.(?:png|jpg|gif|webp|ico|svg)))?$/;
const BADGE_PATH = /^\/b\/(bd_[A-Za-z0-9_-]{20})(\.svg)?$/;
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|embed|fetch|curl|wget|python|node|go-http/i;
// What a browser gets for an address Liftoff doesn't have: the public pages'
// own look (report.css), since the security policy allows no inline styles.
const NOT_FOUND_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Page not found · Liftoff</title><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/report.css"></head>
<body><main class="gone"><header class="top"><a class="brand" href="/">Liftoff</a></header>
<h1>This page isn't here</h1><p class="meta">The link may be old or mistyped. <a href="/">Go to Liftoff</a></p></main></body></html>`;
// Pilot's to-do for a CI file GitHub refused: the workflow permission, or signing in again for it.
const WORKFLOW_TASK = /\bworkflows?\b.*\b(permission|scope)\b|\bsign in to github again\b/i;
const SID_COOKIE = 'lc_sid';
const STATE_COOKIE = 'lc_oauth';
// Signing in with Google or Apple (lib/signin.mjs): state, nonce and PKCE
// verifier until the provider sends the person back. And which emailed code
// this browser asked for.
const SIGNIN_COOKIE = 'lc_signin';
const EMAIL_COOKIE = 'lc_email';
const SIGNIN_PATH = /^\/auth\/(google|apple)(\/callback|\/finish)?$/;
const PROVIDER_LABEL = { github: 'GitHub', google: 'Google', apple: 'Apple', email: 'Email' };
// One-click account connect (lib/connect.mjs): where the person was, and the
// state and PKCE verifier, until the service sends them back.
const CONNECT_COOKIE = 'lc_connect';
const CONNECT_PATH = /^\/connect\/([a-z]{1,20})(\/callback|\/finish)?$/;
// Where to land after signing in or connecting: a view of this page (#<app>/<tab> too).
const NEXT = /^#[A-Za-z0-9!_.~%/-]{0,120}$/;
const THEMES = ['system', 'light', 'dark'];

// Account settings kept on the user: how the app looks, the model runs
// default to (saved as the model id, shown as its mode: publicPrefs),
// whether the welcome tour is done (finished or skipped), and the date of the
// last What's new update they closed (lib/news.mjs).
// Anything unknown reads as "not set".
function prefsOf(user) {
  const p = user.prefs || {};
  return {
    theme: THEMES.includes(p.theme) ? p.theme : 'system',
    model: MODELS.some((m) => m.id === p.model) ? p.model : null,
    onboarded: p.onboarded === true,
    newsSeen: typeof p.newsSeen === 'string' ? p.newsSeen : null,
  };
}
const publicPrefs = (prefs) => ({ theme: prefs.theme, tier: tierOf(prefs.model), onboarded: prefs.onboarded });

// How an account signs in: GitHub once it's connected, otherwise the way it
// was made (lib/signin.mjs), or the local developer account.
export const viaOf = (user) => (user.githubId ? 'github' : user.googleSub ? 'google' : user.appleSub ? 'apple' : user.email ? 'email' : 'local');
// Every way into this account. An account with an address can also get an emailed code.
export const methodsOf = (user) => [user.githubId && 'github', user.googleSub && 'google', user.appleSub && 'apple', user.email && 'email'].filter(Boolean);
const timingSame = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// What "Found in your code" lists: the scan's findings, and the security
// checks Verify ran on the code (an ownership hole, a package with a known
// hole, no rate limit), the most serious first.
const FOUND_FIRST = ['sec-keys', 'sec-rls', 'sec-deps', 'sec-owner', 'pay-hook-signed', 'sec-rate', 'ai-server', 'ai-lock', 'ai-limits'];
export function scanView(state, s) {
  if (!state.lastScan) return null;
  const listed = new Map(s.checklist.map((c) => [c.id, c]));
  const fromScan = state.lastScan.findings.filter((f) => !f.ok && listed.has(f.id)).map(({ id, ok, detail }) => ({ id, ok, detail }));
  const seen = new Set(fromScan.map((f) => f.id));
  const fromVerify = FOUND_FIRST.map((id) => listed.get(id)).filter((c) => c && !seen.has(c.id) && !c.done && c.verify?.ok === false).map((c) => ({ id: c.id, ok: false, detail: c.verify.detail }));
  const rank = (id) => (FOUND_FIRST.includes(id) ? FOUND_FIRST.indexOf(id) : FOUND_FIRST.length);
  const failing = [...fromScan, ...fromVerify].map((f, i) => [f, i]).sort(([a, i], [b, j]) => rank(a.id) - rank(b.id) || i - j).map(([f]) => f);
  return { at: state.lastScan.at, failing };
}

// A check in the app view: its proof is counted, not sent (the check's own
// route has it).
export function lightProof(c) {
  const proof = c.verify?.proof;
  if (!Array.isArray(proof)) return c;
  const { proof: _, ...verify } = c.verify;
  return { ...c, verify: { ...verify, proofs: proof.length } };
}

// Who is asking: sign-in limits, new accounts per network, badge clicks.
// Render runs behind Cloudflare, which puts the caller's address in
// CF-Connecting-IP (and True-Client-IP) and replaces any a caller sends.
// X-Forwarded-For only gets proxies appended, and the socket's own address
// is the proxy's, the same for everyone: those are the fallback with no
// Cloudflare in front (running locally).
const CLIENT_HEADERS = ['cf-connecting-ip', 'true-client-ip'];
export const clientOf = (req) => {
  for (const h of CLIENT_HEADERS) {
    const v = String(req.headers[h] || '').trim();
    if (v) return v;
  }
  return String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress || 'ip';
};
// Whether clientOf tells callers apart: Cloudflare named the caller, or
// there's no proxy (off production). Otherwise everyone may look alike.
export const knownClient = (req, production) => !production || CLIENT_HEADERS.some((h) => String(req.headers[h] || '').trim());

// A small fixed-window limiter, per process.
function limiter() {
  const hits = new Map();
  return (key, max, windowMs) => {
    const now = Date.now();
    const cur = hits.get(key);
    if (!cur || now - cur.at > windowMs) {
      hits.set(key, { at: now, n: 1 });
      if (hits.size > 10000) for (const [k, v] of hits) if (now - v.at > windowMs) hits.delete(k);
      return;
    }
    if (++cur.n > max) throw new HttpError(429, 'Too many requests. Try again in a minute.');
  };
}

export function createApp(ctx) {
  const { config, store, github, runs } = ctx;
  const originOf = () => new URL(config.publicUrl).origin;
  const limit = limiter();
  const secure = config.secureCookies;

  // Each account with when Liftoff last used its key (lib/keylog.mjs), and
  // the safer-key advice in the assistant's name.
  const accountsOf = (uid) => {
    const last = ctx.keylog.last(uid);
    // GitHub, for someone who signed in with Google, Apple or email: one click joins it to their account.
    const user = store.getUser(uid);
    const joinGitHub = github.oauthEnabled && user && !user.githubId && methodsOf(user).length > 0 ? { start: '/auth/github' } : null;
    return listUserAccounts(store, uid).map((a) => ({
      ...a,
      note: a.note?.replaceAll('{assistant}', config.assistant) ?? null,
      safer: a.safer?.replaceAll('{assistant}', config.assistant) ?? null,
      // One click instead of a key, where Liftoff has an OAuth app with the service (lib/connect.mjs).
      connect: a.custom ? null : a.id === 'github' ? joinGitHub : ctx.connect.view(a.id),
      ...(last[a.id] ? { lastUse: last[a.id] } : {}),
    }));
  };
  // Runs as the web app sees them: tokens, not dollars (lib/brand.mjs).
  const tokens = (usd) => toTokens(usd, config.tokensPerUsd);
  const pub = (run, after = 0) => publicRun(run, after, config.tokensPerUsd);

  // Apps scanned before Liftoff read each app's own name and logo get them
  // once, from the code already stored, without waiting for a rescan.
  function ownIdentity(uid, state) {
    if ('logo' in state || !isSlug(state.slug)) return;
    let detected = {};
    try {
      if (fs.existsSync(state.root)) detected = detectProject(state.root);
    } catch {}
    applyIdentity(state, detected);
    store.updateApp(uid, state.slug, (s) => applyIdentity(s, detected), { touch: false });
  }

  // Everything the Flight Board shows for one app, plus what the cloud adds.
  function view(uid, state, accounts = accountsOf(uid)) {
    ownIdentity(uid, state);
    const s = summarize(state, { accounts, custom: listCustomServices(store, uid) });
    // The next action reads every check, before readiness narrows to the proven ones.
    const next = nextAction(s, s.pulse, { web: true, assistant: config.assistant });
    // Which checks Liftoff proves itself: the page shows those without a box
    // to tick, and only those count toward readiness.
    withProof(ctx, uid, state, s);
    // The proof behind each check is fetched when someone opens it (GET
    // /api/apps/:slug/checks/:id), so the app list stays small.
    s.checklist = s.checklist.map(lightProof);
    const all = runs.list(uid, state.slug);
    const latest = all[0] || null;
    const src = state.source || {};
    return {
      ...s,
      root: src.type === 'github' ? `github.com/${src.fullName}@${src.ref}` : src.filename || 'uploaded code',
      nextAction: next,
      costs: costReport(s),
      cloud: {
        source: { type: src.type, fullName: src.fullName, url: src.url, ref: src.ref, private: src.private, filename: src.filename, importedAt: src.importedAt, commit: src.commit },
        scan: scanView(state, s),
        run: latest ? { id: latest.id, status: latest.status, pending: latest.pending.length, tokens: tokens(latest.cost), pr: latest.pr || null, createdAt: latest.createdAt } : null,
        runs: all.length,
        proof: ctx.proof.view(uid, state),
        signupTest: ctx.signupTest.view(uid, state),
        report: reportView(ctx, uid, state),
        pass: ctx.billing.view(uid, state),
        // How apps like this one did, once their stack is published (lib/outcomes.mjs).
        results: ctx.outcomes.forApp(state),
        watch: ctx.watch.view(uid, state),
        // Copies of Lemon Squeezy's or PayPal's events (lib/copies.mjs).
        copies: ctx.copies.view(uid, state),
        prs: ctx.prs.view(uid, state),
        // Pro's weekly check-up by the assistant (lib/checkups.mjs).
        checkups: ctx.checkups.view(uid, state),
        // Done for you and its guarantee, once bought (lib/done.mjs).
        done: ctx.done.view(uid, state),
      },
    };
  }

  // The apps list. Each app's answer has its own tag (`rev`), and the whole
  // list a tag made of those. A page that says which apps it has
  // (x-liftoff-have: their revs) gets those as just { slug, rev, same: true }
  // and only the apps that changed in full; with nothing changed, 304. A
  // caller that doesn't say gets the plain list, as before.
  function sendApps(req, res, views) {
    const texts = views.map((v) => JSON.stringify(v));
    const revs = texts.map(tagOf);
    const etag = `"${tagOf(revs.join(','))}"`;
    const have = req.headers['x-liftoff-have'];
    if (have === undefined || hasTag(req, etag)) return sendTagged(req, res, `[${texts.join(',')}]`, etag);
    const known = new Set(String(have).split(',').map((s) => s.trim()).filter(Boolean));
    // Each view is a JSON object, so its rev goes in before the closing brace.
    const body = views.map((v, i) => (known.has(revs[i]) ? JSON.stringify({ slug: v.slug, rev: revs[i], same: true }) : `${texts[i].slice(0, -1)},"rev":${JSON.stringify(revs[i])}}`));
    res.writeHead(200, httpHeaders('application/json; charset=utf-8', { etag }));
    res.end(`[${body.join(',')}]`);
  }

  // Verify runs at import, as it does on Rescan, so the first screen shows
  // what the free security checks found in the code too. The import stands
  // if Verify can't finish.
  async function verifyImported(uid, state) {
    try {
      return (await verifyApp(ctx, uid, state.slug)).state;
    } catch (err) {
      console.error(`[liftoff-cloud] verify after import of ${state.slug}:`, err?.message || err);
      return store.loadApp(uid, state.slug) || state;
    }
  }

  function appOf(uid, slug) {
    if (!isSlug(slug)) throw new HttpError(404, 'No such app');
    const state = store.loadApp(uid, slug);
    if (!state) throw new HttpError(404, 'No such app');
    return state;
  }

  // The to-do Pilot leaves when GitHub refuses a CI file for want of the
  // workflow permission (lib/agent.mjs): a sign-in that has it settles it,
  // on every app, so it doesn't linger after the fix.
  function closeWorkflowTasks(uid, scope) {
    if (!String(scope || '').split(/[ ,]+/).includes('workflow')) return 0;
    const at = new Date().toISOString();
    let closed = 0;
    for (const slug of store.listApps(uid)) {
      const state = store.loadApp(uid, slug);
      const open = (state?.tasks || []).filter((t) => !t.done && WORKFLOW_TASK.test(t.title || ''));
      if (!open.length) continue;
      for (const t of open) Object.assign(t, { done: true, doneAt: at });
      (state.log ||= []).push({ at, msg: `GitHub sign-in has the workflow permission now: ${open.length === 1 ? 'that to-do is' : `${open.length} to-dos are`} done` });
      store.saveApp(uid, state, { touch: false });
      closed += open.length;
    }
    return closed;
  }

  function signedIn(req) {
    const sid = parseCookies(req)[SID_COOKIE];
    const session = sid && store.getSession(sid);
    const user = session && store.getUser(session.uid);
    return user ? { user, sid } : null;
  }

  function startSession(res, uid, location = '/') {
    const sid = store.createSession(uid);
    redirect(res, location, {
      'set-cookie': [cookie(SID_COOKIE, sid, { maxAge: 30 * 86400, secure }), cookie(STATE_COOKIE, '', { maxAge: 0, secure })],
    });
  }

  // ---------- Google, Apple and email (lib/signin.mjs) ----------

  // The account Google, Apple or an emailed code says this is: the one that
  // way in already belongs to, else the account with the same checked email
  // address (the same person, another way in), else a new one. Null when a
  // new account would go over the network's sign-ups for today (lib/guard.mjs).
  function accountFor(req, kind, profile) {
    const field = { google: 'googleSub', apple: 'appleSub', email: 'email' }[kind];
    const value = kind === 'email' ? profile.email : profile.sub;
    const email = profile.emailVerified ? profile.email : null;
    let user = store.findUserBy(kind, value) || (kind !== 'email' && email ? store.findUserBy('email', email) : null);
    if (!user) {
      if (knownClient(req, config.production) && !ctx.guard.signup(clientOf(req))) return null;
      // An address can't be a GitHub username, so it never matches the admin or free lists by accident.
      const login = email || `${kind}:${crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 10)}`;
      return store.createUser({ login, name: profile.name || null, avatar: profile.avatar || null, githubId: null, email, [field]: value, via: kind });
    }
    const next = { ...user, [field]: value };
    if (!user.email && email) next.email = email;
    // Google's name and picture update on each sign-in, unless GitHub gives them.
    if (!user.githubId) {
      if (profile.name) next.name = profile.name;
      if (profile.avatar) next.avatar = profile.avatar;
    }
    return store.saveUser(next);
  }

  // Signed in: a new session in place of whatever this browser had. `clear`
  // takes the sign-in's own cookie away. Email sign-in answers in JSON.
  function signInAs(req, res, kind, profile, { next = '', clear = null, json = false } = {}) {
    const user = accountFor(req, kind, profile);
    if (!user) {
      if (json) throw new HttpError(429, 'Too many new accounts from this network today. Try again tomorrow.');
      return redirect(res, '/login?error=signups', clear ? { 'set-cookie': clear } : {});
    }
    const before = signedIn(req);
    if (before) store.deleteSession(before.sid);
    const sid = store.createSession(user.id);
    const cookies = [cookie(SID_COOKIE, sid, { maxAge: 30 * 86400, secure }), clear].filter(Boolean);
    const to = NEXT.test(next || '') ? `/${next}` : '/';
    if (json) return send(res, 200, { next: to }, undefined, { 'set-cookie': cookies });
    return redirect(res, to, { 'set-cookie': cookies });
  }

  // What this browser kept when it left for Google or Apple.
  function savedSignin(req, id) {
    const raw = unsign(store.keys, parseCookies(req)[SIGNIN_COOKIE] || '');
    try {
      const v = raw ? JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) : null;
      return v && v.p === id && typeof v.s === 'string' && typeof v.n === 'string' ? v : null;
    } catch {
      return null;
    }
  }

  async function signinRoute(req, res, url, m) {
    const id = m[1];
    if (!ctx.signin.on(id)) throw new HttpError(404, `${PROVIDER_LABEL[id]} sign-in is not set up on this server.`);
    limit(`auth:${clientOf(req)}`, 30, 60000);
    const clear = cookie(SIGNIN_COOKIE, '', { maxAge: 0, secure, path: '/auth' });
    if (!m[2] && req.method === 'GET') {
      const { location, state, nonce, verifier } = ctx.signin.start(id);
      const next = NEXT.test(url.searchParams.get('next') || '') ? url.searchParams.get('next') : '';
      const value = Buffer.from(JSON.stringify({ p: id, s: state, n: nonce, v: verifier || null, x: next })).toString('base64url');
      return redirect(res, location, { 'set-cookie': cookie(SIGNIN_COOKIE, sign(store.keys, value), { maxAge: 600, secure, path: '/auth' }) });
    }
    const saved = savedSignin(req, id);
    const fail = (error) => redirect(res, `/login?error=${error}&with=${id}`, { 'set-cookie': clear });
    let back = null;
    if (id === 'google' && m[2] === '/callback' && req.method === 'GET') {
      back = { state: url.searchParams.get('state') || '', error: url.searchParams.get('error'), code: url.searchParams.get('code') };
    } else if (id === 'apple' && m[2] === '/finish' && req.method === 'GET') {
      // Apple's answer, posted to /auth/apple/callback a moment ago (lib/signin.mjs appleHandoff).
      back = ctx.signin.takeHandoff(url.searchParams.get('k'));
      if (!back) return fail('state');
    } else throw new HttpError(404, 'Not found');
    // The answer must be for the sign-in this browser started.
    if (!saved || !timingSame(back.state, saved.s)) return fail('state');
    if (back.error || !(back.code || back.idToken)) return fail('denied');
    let profile;
    try {
      profile = id === 'google' ? await ctx.signin.googleProfile(back.code, saved.v, saved.n) : await ctx.signin.appleProfile(back.idToken, saved.n, back.user);
    } catch (e) {
      console.error(`[liftoff-cloud] ${id} sign-in:`, e?.message || e);
      return fail('failed');
    }
    // Liftoff finds people by a checked address; Google always has one.
    if (id === 'google' && !(profile.email && profile.emailVerified)) return fail('unverified');
    return signInAs(req, res, id, profile, { next: saved.x, clear });
  }

  async function emailRoute(req, res, url) {
    if (!ctx.signin.email) throw new HttpError(404, 'Email sign-in is not set up on this server.');
    const ip = clientOf(req);
    const clear = cookie(EMAIL_COOKIE, '', { maxAge: 0, secure, path: '/auth/email' });
    if (url.pathname === '/auth/email' && req.method === 'POST') {
      limit(`email:${ip}`, 10, 3600000);
      const email = cleanEmail((await readJson(req)).email);
      if (!email) throw new HttpError(400, 'Enter an email address, like you@example.com.');
      // A new account would be turned away anyway: say so before sending anything.
      if (!store.findUserBy('email', email) && knownClient(req, config.production) && !ctx.guard.signupOpen(ip)) {
        throw new HttpError(429, 'Too many new accounts from this network today. Try again tomorrow.');
      }
      const { id, again } = await ctx.signin.sendCode(email);
      return send(res, 200, { sent: true, to: maskEmail(email), again }, undefined, { 'set-cookie': cookie(EMAIL_COOKIE, sign(store.keys, id), { maxAge: 900, secure, path: '/auth/email' }) });
    }
    if (url.pathname === '/auth/email/code' && req.method === 'POST') {
      limit(`email-code:${ip}`, 30, 600000);
      const typed = (await readJson(req)).code;
      const id = unsign(store.keys, parseCookies(req)[EMAIL_COOKIE] || '');
      if (!id) throw new HttpError(400, 'That code expired. Send a new code.');
      return signInAs(req, res, 'email', { email: ctx.signin.useCode(id, typed), emailVerified: true }, { clear, json: true });
    }
    // The link in the email opens the sign-in page, which posts its token here
    // when the person presses Sign in, so a mail scanner opening it uses nothing up.
    if (url.pathname === '/auth/email/link' && req.method === 'POST') {
      limit(`email-code:${ip}`, 30, 600000);
      const token = (await readJson(req)).token;
      return signInAs(req, res, 'email', { email: ctx.signin.useLink(token), emailVerified: true }, { clear, json: true });
    }
    throw new HttpError(404, 'Not found');
  }

  function page(res, file) {
    send(res, 200, fs.readFileSync(path.join(PUBLIC, file), 'utf8'), 'text/html; charset=utf-8');
  }

  function devUser() {
    const file = path.join(config.dataDir, 'dev-user.json');
    let uid = null;
    try {
      uid = JSON.parse(fs.readFileSync(file, 'utf8')).uid;
    } catch {}
    let user = uid && store.getUser(uid);
    if (!user) {
      user = store.createUser({ login: 'you', name: 'Local developer', avatar: null, githubId: null });
      fs.writeFileSync(file, JSON.stringify({ uid: user.id }), { mode: 0o600 });
    }
    return user;
  }

  // ---------- sign-in ----------

  async function auth(req, res, url) {
    const ip = clientOf(req);
    if (url.pathname === '/auth/github' && req.method === 'GET') {
      if (!github.oauthEnabled) throw new HttpError(404, 'GitHub sign-in is not set up on this server.');
      limit(`auth:${ip}`, 30, 60000);
      const state = crypto.randomBytes(16).toString('base64url');
      // Signing in again from inside the app comes back to the same view.
      const next = NEXT.test(url.searchParams.get('next') || '') ? url.searchParams.get('next') : '';
      res.writeHead(302, { location: github.authorizeUrl(state), 'cache-control': 'no-store', 'set-cookie': cookie(STATE_COOKIE, sign(store.keys, next ? `${state}${next}` : state), { maxAge: 600, secure }) });
      return res.end();
    }
    if (url.pathname === '/auth/github/callback' && req.method === 'GET') {
      limit(`auth:${ip}`, 30, 60000);
      const saved = unsign(store.keys, parseCookies(req)[STATE_COOKIE] || '') || '';
      const at = saved.indexOf('#');
      const want = at < 0 ? saved : saved.slice(0, at);
      const next = at < 0 ? '' : saved.slice(at);
      const got = url.searchParams.get('state') || '';
      if (!want || want.length !== got.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got))) return redirect(res, '/login?error=state');
      if (url.searchParams.get('error')) return redirect(res, '/login?error=denied');
      const { token, scope } = await github.exchangeCode(url.searchParams.get('code') || '');
      const gh = await github.getUser(token);
      let user = store.findUserByGithubId(gh.id);
      const before = signedIn(req);
      // Connecting GitHub to an account made with Google, Apple or email
      // (lib/signin.mjs): it joins that account instead of signing in to another.
      const joining = before && !before.user.githubId && methodsOf(before.user).length > 0;
      if (joining) {
        const back = NEXT.test(next) ? next : '#!settings';
        const clearState = cookie(STATE_COOKIE, '', { maxAge: 0, secure });
        if (user && user.id !== before.user.id) return redirect(res, `/?github=taken${back}`, { 'set-cookie': clearState });
        // The GitHub username becomes the account's, as for anyone who signs in with GitHub.
        user = store.saveUser({ ...before.user, githubId: gh.id, login: gh.login, name: before.user.name || gh.name || gh.login, avatar: before.user.avatar || gh.avatar_url || null });
        const secrets = store.getSecrets(user.id);
        secrets.github = store.encrypt(token);
        secrets.githubScope = scope;
        delete secrets.githubRefused;
        store.saveSecrets(user.id, secrets);
        closeWorkflowTasks(user.id, scope);
        return redirect(res, `/?github=connected${back}`, { 'set-cookie': clearState });
      }
      // New accounts from one network each day are capped, so nobody farms
      // free accounts from one machine (lib/guard.mjs). Signing in again is
      // never capped, and nobody is when callers can't be told apart.
      if (!user && knownClient(req, config.production) && !ctx.guard.signup(ip)) return redirect(res, '/login?error=signups');
      const profile = { login: gh.login, name: gh.name || gh.login, avatar: gh.avatar_url || null, githubId: gh.id };
      user = user ? store.saveUser({ ...user, ...profile }) : store.createUser(profile);
      const secrets = store.getSecrets(user.id);
      secrets.github = store.encrypt(token);
      secrets.githubScope = scope;
      // A new token: whatever GitHub said about the old one is over (lib/github-auth.mjs).
      delete secrets.githubRefused;
      store.saveSecrets(user.id, secrets);
      closeWorkflowTasks(user.id, scope);
      // Signing in again from inside the app replaces this browser's session.
      if (before?.user.id === user.id) store.deleteSession(before.sid);
      return startSession(res, user.id, NEXT.test(next) ? `/${next}` : '/');
    }
    const oidc = SIGNIN_PATH.exec(url.pathname);
    if (oidc) return signinRoute(req, res, url, oidc);
    if (url.pathname === '/auth/email' || url.pathname.startsWith('/auth/email/')) return emailRoute(req, res, url);
    if (url.pathname === '/auth/dev' && req.method === 'POST') {
      if (!config.devLogin) throw new HttpError(404, 'Not found');
      return startSession(res, devUser().id);
    }
    if (url.pathname === '/auth/logout' && req.method === 'POST') {
      const me = signedIn(req);
      if (me) store.deleteSession(me.sid);
      return redirect(res, '/login', { 'set-cookie': cookie(SID_COOKIE, '', { maxAge: 0, secure }) });
    }
    throw new HttpError(404, 'Not found');
  }

  // ---------- one-click account connect ----------

  async function connectRoute(req, res, url) {
    const m = CONNECT_PATH.exec(url.pathname);
    const id = m?.[1];
    if (!m || !ctx.connect.on(id)) throw new HttpError(404, 'Not found');
    const me = signedIn(req);
    if (!me) {
      if (req.method === 'GET') return redirect(res, '/login');
      throw new HttpError(401, 'Sign in first');
    }
    const uid = me.user.id;
    const clear = cookie(CONNECT_COOKIE, '', { maxAge: 0, secure, path: '/connect' });
    const home = (query, next) => `/?${query}${NEXT.test(next || '') ? next : '#accounts'}`;

    // Off to the service.
    if (!m[2] && req.method === 'GET') {
      limit(`connect:${uid}`, 30, 600000);
      const next = NEXT.test(url.searchParams.get('next') || '') ? url.searchParams.get('next') : '#accounts';
      const { location, state, verifier } = ctx.connect.start(id);
      const value = Buffer.from(JSON.stringify({ s: state, v: verifier, i: id, u: uid, n: next })).toString('base64url');
      return redirect(res, location, { 'set-cookie': cookie(CONNECT_COOKIE, sign(store.keys, value), { maxAge: 900, secure, path: '/connect' }) });
    }

    // Back from it: the state must be the one this browser left with, for this person.
    const raw = unsign(store.keys, parseCookies(req)[CONNECT_COOKIE] || '');
    let saved = null;
    try {
      saved = raw ? JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) : null;
    } catch {}
    const same = (given) => !!saved && saved.i === id && saved.u === uid && typeof given === 'string' && given.length === saved.s.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(saved.s));

    if (m[2] === '/callback' && req.method === 'GET') {
      // Netlify sends the token in the address's #fragment, which only the browser sees.
      if (PROVIDERS[id].fragment) return page(res, 'connect.html');
      if (!same(url.searchParams.get('state') || '')) return redirect(res, home(`connect=expired&service=${id}`), { 'set-cookie': clear });
      if (url.searchParams.get('error') || !url.searchParams.get('code')) return redirect(res, home(`connect=denied&service=${id}`, saved.n), { 'set-cookie': clear });
      limit(`connect-back:${uid}`, 30, 600000);
      try {
        const data = await ctx.connect.exchange(id, url.searchParams.get('code'), saved.v);
        await ctx.connect.save(uid, id, data, { installationId: url.searchParams.get('configurationId'), teamId: url.searchParams.get('teamId') });
      } catch (e) {
        console.error(`[liftoff-cloud] connect ${id}:`, e?.message || e);
        return redirect(res, home(`connect=failed&service=${id}`, saved.n), { 'set-cookie': clear });
      }
      return redirect(res, home(`connected=${id}`, saved.n), { 'set-cookie': clear });
    }

    if (m[2] === '/finish' && req.method === 'POST' && PROVIDERS[id].fragment) {
      limit(`connect-back:${uid}`, 30, 600000);
      const body = await readJson(req);
      if (!same(String(body.state || ''))) throw new HttpError(400, 'This sign-in expired. Start it again from the Accounts page.');
      if (body.error) return send(res, 200, { next: home(`connect=denied&service=${id}`, saved.n) }, undefined, { 'set-cookie': clear });
      const token = String(body.access_token || '');
      if (!/^[\w.~+/=-]{8,2000}$/.test(token)) throw new HttpError(400, 'The service sent no token.');
      await ctx.connect.save(uid, id, { access_token: token, token_type: 'bearer' });
      return send(res, 200, { next: home(`connected=${id}`, saved.n) }, undefined, { 'set-cookie': clear });
    }
    throw new HttpError(404, 'Not found');
  }

  // ---------- deleting an account ----------

  // Keys mirrored into the Anthropic vault runs use go first: if that fails nothing is
  // deleted, so no key is left behind without a record of it. Taking back the
  // GitHub grant is best effort (the person can also do it on GitHub).
  async function deleteAccount(uid) {
    // Pro plans end first, so nothing renews for an account that's gone.
    await ctx.billing.accountDeleted(uid);
    const secrets = store.getSecrets(uid);
    if (secrets.vault?.id) {
      if (runs.client) {
        try {
          await runs.client.beta.vaults.delete(secrets.vault.id);
        } catch (err) {
          if (err?.status !== 404) {
            console.error(`[liftoff-cloud] deleting vault ${secrets.vault.id} for ${uid}:`, err?.message || err);
            throw new HttpError(502, "Couldn't remove your keys from the vault cloud runs use just now, so nothing was deleted. Try again in a minute.");
          }
        }
      } else console.warn(`[liftoff-cloud] ${uid} deleted their account; vault ${secrets.vault.id} is still in the Anthropic account (no API key on this server to delete it).`);
    }
    let token = null;
    try {
      token = secrets.github ? store.decrypt(secrets.github) : null;
    } catch {}
    const githubRevoked = token ? await github.revokeGrant(token).catch(() => false) : null;
    ctx.feedback.forget(uid);
    store.deleteUser(uid);
    return { githubRevoked };
  }

  // The modes a run can use (lib/agent.mjs), without the models behind them.
  function meTiers(uid) {
    return { choices: TIERS, default: tierOf(runs.defaultModel(uid)), server: tierOf(runs.defaultModel()), strongest: STRONGEST_TIER };
  }

  // ---------- API ----------

  async function api(req, res, url, user, sid) {
    const uid = user.id;
    let parts;
    try {
      parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent).slice(1);
    } catch {
      throw new HttpError(400, 'That address isn’t valid.');
    }
    const M = req.method;
    // A GET answer carries its tag, so a background refresh that finds
    // nothing new gets 304 (lib/http.mjs sendTagged).
    const ok = (body) => (M === 'GET' ? sendTagged(req, res, body) : send(res, 200, body));

    if (parts[0] === 'me' && parts.length === 1 && M === 'GET') {
      // Whether this person can start runs: the server, then Liftoff's AI limits (lib/guard.mjs).
      const ready = ctx.guard.readyFor(uid, runs.readiness());
      const secrets = store.getSecrets(uid);
      return ok({
        user: { login: user.login, name: user.name, avatar: user.avatar, createdAt: user.createdAt || null, via: viaOf(user), email: user.email || null, methods: methodsOf(user) },
        prefs: publicPrefs(prefsOf(user)),
        assistant: { name: config.assistant },
        // problem: GitHub turned down every token Liftoff has ('signin' or 'token', lib/github-auth.mjs).
        github: { signedIn: !!secrets.github, token: !!githubToken(store, uid), oauth: github.oauthEnabled, scope: secrets.github ? secrets.githubScope || '' : null, problem: githubProblem(store, uid) },
        ai: ready,
        // Whether runs are open to this person, and to everyone else: paid, beta, closed or open (lib/guard.mjs).
        pilot: { you: ctx.guard.pilotFor(uid), all: ctx.guard.pilot },
        // The ways in besides GitHub this server has (lib/signin.mjs).
        signin: ctx.signin.options(),
        tiers: meTiers(uid),
        limits: { uploadMb: Math.round(config.maxUploadBytes / 1048576), runBudgetTokens: tokens(config.runBudgetUsd), topUpTokens: tokens(10), maxRuns: config.maxRunsPerUser },
        settings: CONFIG_KEYS,
        admin: ctx.records.isAdmin(user),
        // Payments on: Account settings has a Purchases tab.
        payments: ctx.billing.enabled,
        // Admins see which details Liftoff's own legal pages still need.
        legal: ctx.records.isAdmin(user) ? { missing: legalMissing(config), payments: ctx.billing.enabled } : null,
        // Admins see which services have one-click connect, and what to register for the rest.
        connectSetup: ctx.records.isAdmin(user) ? ctx.connect.setup() : null,
        // Admins see which ways in besides GitHub are on, and what to register for the rest (lib/signin.mjs).
        signinSetup: ctx.records.isAdmin(user) ? ctx.signin.setup() : null,
        // Admins can start a run on a chosen engine, to compare them (lib/engine.mjs).
        engines: ctx.records.isAdmin(user) ? { lite: !!config.engines?.lite?.on, choices: ENGINES.map((e) => { const x = engineSpec(e.id, config.engines); return { id: x.id, label: x.label, effort: x.effort }; }) } : null,
        // Admins see how much feedback is waiting (lib/feedback.mjs).
        feedback: ctx.records.isAdmin(user) ? { unread: ctx.feedback.unread } : null,
        // Updates they haven't seen yet, for the What's new pop-up (lib/news.mjs).
        news: ctx.news.view(user, prefsOf(user).newsSeen),
        alerts: ctx.alerts.view(uid),
        digest: ctx.digest.view(uid),
        // The helper (lib/help.mjs): on or not, and today's messages left.
        help: ctx.help.view(uid),
      });
    }

    // ----- The helper (lib/help.mjs): a message from the foot of the page -----
    // The browser says where the person is; what that page shows comes from
    // this server's own records.
    if (parts[0] === 'help' && parts.length === 1 && M === 'POST') {
      limit(`help:${uid}`, 8, 60000);
      const body = await readJson(req, 96 * 1024);
      const slug = isSlug(body.where?.slug) ? body.where.slug : null;
      const accounts = accountsOf(uid);
      const state = slug ? store.loadApp(uid, slug) : null;
      const apps = store.listApps(uid).map((s) => store.loadApp(uid, s)).filter(Boolean)
        .map((s) => withProof(ctx, uid, s, summarize(s, { accounts }))).map(({ name, slug: sl, checksDone, checksTotal, tasks, checklist }) => ({ name, slug: sl, checksDone, checksTotal, tasks, own: checklist.filter((c) => !c.proves) }));
      const gh = githubProblem(store, uid);
      return ok(await ctx.help.ask(uid, body, {
        app: state ? view(uid, state, accounts) : null,
        apps,
        account: {
          github: gh === 'signin' ? 'GitHub turned down the sign-in, so they need to sign in to GitHub again' : gh === 'token' ? 'GitHub turned down their token, so they need a new one on Accounts' : store.getSecrets(uid).github ? 'signed in' : 'not signed in with GitHub',
          payments: ctx.billing.enabled,
          pilot: ctx.guard.pilotFor(uid),
          alerts: !!ctx.alerts.view(uid).channel,
        },
      }));
    }

    // Undo, or the yes to a card the chat put up: the same short list of
    // actions (lib/help-actions.mjs), pressed by the person. No AI in it.
    if (parts[0] === 'help' && parts[1] === 'do' && parts.length === 2 && M === 'POST') {
      limit(`help-do:${uid}`, 40, 60000);
      const body = await readJson(req);
      // Starting a run here counts with the run page's own limit.
      if (body.tool === 'start_run') limit(`run:${uid}`, 10, 3600000);
      return ok({ card: await perform(ctx, uid, String(body.tool || ''), body.input) });
    }

    // ----- Feedback (lib/feedback.mjs): a message to whoever runs Liftoff -----
    if (parts[0] === 'feedback' && parts.length === 1 && M === 'POST') {
      limit(`feedback:${uid}`, 6, 60000);
      const body = await readJson(req);
      const slug = isSlug(body.where?.slug) ? body.where.slug : null;
      ctx.feedback.add(user, body, { app: slug ? store.loadApp(uid, slug)?.name : null, browser: req.headers['user-agent'] });
      return ok({ sent: true });
    }
    if (parts[0] === 'feedback' && ctx.records.isAdmin(user)) {
      limit(`feedback-read:${uid}`, 120, 60000);
      if (parts.length === 1 && M === 'GET') return ok(ctx.feedback.review());
      if (parts.length === 2 && M === 'POST') {
        const { done } = await readJson(req);
        if (typeof done !== 'boolean') throw new HttpError(400, 'done is true or false.');
        ctx.feedback.setDone(parts[1], done);
        return ok(ctx.feedback.review());
      }
      if (parts.length === 2 && M === 'DELETE') {
        ctx.feedback.remove(parts[1]);
        return ok(ctx.feedback.review());
      }
    }

    // ----- What's new (lib/news.mjs): updates for everyone, written by admins -----
    if (parts[0] === 'news') {
      limit(`news:${uid}`, 60, 60000);
      if (parts.length === 1 && M === 'GET') return ok(ctx.news.list());
      if (parts[1] === 'seen' && parts.length === 2 && M === 'POST') {
        const { id } = await readJson(req);
        const now = store.getUser(uid);
        const prefs = prefsOf(now);
        const newsSeen = ctx.news.seenAfter(id, prefs.newsSeen);
        if (newsSeen !== prefs.newsSeen) store.saveUser({ ...now, prefs: { ...prefs, newsSeen } });
        return ok({ seen: true });
      }
      if (ctx.records.isAdmin(user)) {
        if (parts[1] === 'all' && parts.length === 2 && M === 'GET') return ok(ctx.news.review());
        if (parts.length === 1 && M === 'POST') {
          ctx.news.publish(await readJson(req));
          return ok(ctx.news.review());
        }
        if (parts.length === 2 && M === 'POST') {
          ctx.news.edit(parts[1], await readJson(req));
          return ok(ctx.news.review());
        }
        if (parts.length === 2 && M === 'DELETE') {
          ctx.news.remove(parts[1]);
          return ok(ctx.news.review());
        }
      }
    }

    // ----- Alerts (lib/alerts.mjs): where watching tells you something broke -----
    if (parts[0] === 'me' && parts[1] === 'alerts') {
      limit(`alerts:${uid}`, 20, 60000);
      if (parts.length === 2 && M === 'POST') return ok(await ctx.alerts.set(uid, (await readJson(req)).url));
      if (parts.length === 2 && M === 'DELETE') return ok(ctx.alerts.remove(uid));
      if (parts[2] === 'test' && parts.length === 3 && M === 'POST') return ok(await ctx.alerts.test(uid));
    }

    // ----- What the person bought (lib/billing.mjs), and Stripe's receipts -----
    if (parts[0] === 'me' && parts[1] === 'purchases') {
      if (parts.length === 2 && M === 'GET') return ok(ctx.billing.purchases(uid));
      if (parts[2] === 'receipt' && parts.length === 3 && M === 'POST') {
        limit(`receipt:${uid}`, 30, 3600000);
        return ok(await ctx.billing.receipt(uid, String((await readJson(req)).payment || '')));
      }
    }

    // ----- The key-use log (lib/keylog.mjs): every use of the person's keys -----
    if (parts[0] === 'me' && parts[1] === 'keylog' && parts.length === 2 && M === 'GET') {
      const account = url.searchParams.get('account');
      return ok(ctx.keylog.view(uid, { account: account && /^[a-z0-9-]{1,80}$/.test(account) ? account : null, limit: 200 }));
    }

    // ----- The weekly digest (lib/digest.mjs): on or off, or one now -----
    if (parts[0] === 'me' && parts[1] === 'digest') {
      limit(`alerts:${uid}`, 20, 60000);
      if (parts.length === 2 && M === 'POST') {
        const { on } = await readJson(req);
        if (typeof on !== 'boolean') throw new HttpError(400, 'Say on: true or on: false.');
        return ok(ctx.digest.setOn(uid, on));
      }
      if (parts[2] === 'send' && parts.length === 3 && M === 'POST') {
        await ctx.digest.send(uid, { now: true });
        return ok(ctx.digest.view(uid));
      }
    }

    // ----- Account settings -----
    if (parts[0] === 'me' && parts[1] === 'prefs' && parts.length === 2 && M === 'POST') {
      limit(`prefs:${uid}`, 60, 60000);
      const body = await readJson(req);
      const prefs = prefsOf(user);
      if ('theme' in body) {
        if (!THEMES.includes(body.theme)) throw new HttpError(400, 'Theme is one of: system, light, dark.');
        prefs.theme = body.theme;
      }
      if ('tier' in body) {
        const model = body.tier === null ? null : modelFor(String(body.tier));
        if (body.tier !== null && !model) throw new HttpError(400, `Pick one of these modes: ${TIERS.map((t) => t.label).join(', ')}.`);
        prefs.model = model;
      }
      if ('onboarded' in body) {
        if (typeof body.onboarded !== 'boolean') throw new HttpError(400, 'onboarded is true or false.');
        prefs.onboarded = body.onboarded;
      }
      const saved = store.saveUser({ ...store.getUser(uid), prefs });
      return ok({ prefs: publicPrefs(prefsOf(saved)), tiers: meTiers(uid) });
    }
    if (parts[0] === 'me' && parts[1] === 'sign-out-others' && parts.length === 2 && M === 'POST') {
      limit(`sessions:${uid}`, 10, 60000);
      return ok({ ended: store.endSessions(uid, sid) });
    }
    if (parts[0] === 'me' && parts.length === 1 && M === 'DELETE') {
      limit(`delete:${uid}`, 5, 60000);
      const body = await readJson(req);
      if (String(body.confirm || '').trim().toLowerCase() !== String(user.login).toLowerCase()) throw new HttpError(400, `Type ${user.login} to confirm.`);
      if (runs.hasOpenRuns(uid)) throw new HttpError(409, 'Stop your runs first, then delete your account.');
      const done = await deleteAccount(uid);
      return send(res, 200, { deleted: true, ...done }, 'application/json; charset=utf-8', { 'set-cookie': cookie(SID_COOKIE, '', { maxAge: 0, secure }) });
    }

    // ----- Run records (lib/records.mjs): only for the logins in LIFTOFF_ADMIN_LOGINS -----
    if (parts[0] === 'records' && M === 'GET' && ctx.records.isAdmin(user)) {
      limit(`records:${uid}`, 60, 60000);
      // The numbers, and every note Pilot left for later launches (lib/playbook.mjs).
      if (parts.length === 1) return ok({ ...ctx.records.summary(), guard: ctx.guard.review(), playbook: ctx.playbook.review(), results: ctx.outcomes.review(), checkups: ctx.checkups.review(), done: ctx.done.review(), help: ctx.help.review() });
      if (parts[1] === 'export' && parts.length === 2) {
        const body = ctx.records.all().map((r) => `${JSON.stringify(r)}\n`).join('');
        res.writeHead(200, {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'content-disposition': `attachment; filename="liftoff-run-records-${new Date().toISOString().slice(0, 10)}.jsonl"`,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        return res.end(body);
      }
    }

    // Liftoff's AI spend today (lib/guard.mjs): an admin pauses it, changes
    // the daily limits, stops every run, or pauses it for one person.
    if (parts[0] === 'records' && parts[1] === 'guard' && M === 'POST' && ctx.records.isAdmin(user)) {
      limit(`records:${uid}`, 60, 60000);
      const body = await readJson(req);
      if (parts.length === 2) {
        if ('paused' in body) {
          if (typeof body.paused !== 'boolean') throw new HttpError(400, 'paused is true or false.');
          ctx.guard.setPaused(body.paused, user.login);
        }
        if ('dailyUsd' in body || 'personUsd' in body) ctx.guard.setLimits({ dailyUsd: body.dailyUsd, personUsd: body.personUsd });
        return ok({ guard: ctx.guard.review() });
      }
      if (parts[2] === 'stop' && parts.length === 3) {
        const stopped = await ctx.guard.stopAll();
        return ok({ stopped, guard: ctx.guard.review() });
      }
      if (parts[2] === 'people' && parts.length === 4 && /^u_[a-z0-9]{6,32}$/.test(parts[3])) {
        if (typeof body.paused !== 'boolean') throw new HttpError(400, 'paused is true or false.');
        ctx.guard.setBlocked(parts[3], body.paused, user.login);
        return ok({ guard: ctx.guard.review() });
      }
    }

    // An admin shares a note with apps like it, hides it, or puts it back to new.
    if (parts[0] === 'records' && parts[1] === 'lessons' && parts.length === 3 && M === 'POST' && ctx.records.isAdmin(user)) {
      limit(`records:${uid}`, 60, 60000);
      const body = await readJson(req);
      const lesson = ctx.playbook.decide(parts[2], String(body.state || ''));
      if (!lesson) throw new HttpError(400, 'No such note, or state is not new, shared or hidden.');
      return ok({ lesson: { id: lesson.id, state: lesson.state }, playbook: ctx.playbook.review() });
    }

    if (parts[0] === 'accounts') {
      if (M === 'GET' && parts.length === 1) return ok(accountsOf(uid));
      // A service Liftoff doesn't list (custom.mjs): saved only once its
      // details make sense and, when a test address is given, the key works.
      if (parts[1] === 'custom' && parts.length === 2 && M === 'POST') {
        limit(`acct:${uid}`, 30, 60000);
        const svc = cleanCustomService(await readJson(req));
        const keys = ctx.keylog.trackValues(uid, [{ account: svc.id, name: svc.keyName, value: svc.value }]);
        const check = config.checkKeys ? await testCustomKey({ ...ctx, safeFetch: keys.fetch }, svc) : { ok: null, detail: 'Not checked yet.' };
        if (check.ok === false) throw new HttpError(400, check.detail);
        saveCustomService(store, uid, svc, check);
        keys.done({ use: 'check', by: 'you' });
        return ok(accountsOf(uid));
      }
      if (/^custom-/.test(parts[1] || '') && parts.length === 2 && M === 'DELETE') {
        removeCustomService(store, uid, parts[1]);
        return ok(accountsOf(uid));
      }
      if (parts[1] && !ACCOUNTS[parts[1]]) throw new HttpError(404, 'No such account');
      if (M === 'POST' && parts.length === 2) {
        limit(`acct:${uid}`, 30, 60000);
        const body = await readJson(req);
        const values = cleanAccountValues(parts[1], body.values || {});
        // One read-only request to the service. Only a clear "wrong key"
        // turns it away; trouble reaching the service never does.
        const keys = ctx.keylog.trackValues(uid, Object.entries(values).filter(([k]) => !PLAIN_ENV.has(k)).map(([name, value]) => ({ account: parts[1], name, value })));
        const check = config.checkKeys ? await checkKey(parts[1], values, keys.fetch) : null;
        if (check?.ok === false) throw new HttpError(400, check.detail);
        connectUserAccount(store, uid, parts[1], values, 'you', check);
        keys.done({ use: 'check', by: 'you' });
        return ok(accountsOf(uid));
      }
      if (M === 'DELETE' && parts.length === 2) {
        disconnectUserAccount(store, uid, parts[1]);
        return ok(accountsOf(uid));
      }
    }

    if (parts[0] === 'github' && parts[1] === 'repos' && M === 'GET') {
      if (!githubToken(store, uid)) return ok([]);
      limit(`repos:${uid}`, 20, 60000);
      return ok(await withGitHub(ctx, uid, async (token) => {
        try {
          return await github.listRepos(token);
        } finally {
          ctx.keylog?.github(uid, { detail: 'Listed your repositories', by: 'you' });
        }
      }));
    }

    if (parts[0] === 'import') {
      limit(`import:${uid}`, 20, 3600000);
      if (store.listApps(uid).length >= 50 && !url.searchParams.get('slug')) throw new HttpError(400, 'You have 50 apps. Delete one first.');
      if (parts[1] === 'github' && M === 'POST') {
        const body = await readJson(req);
        const state = await importFromGitHub(ctx, uid, { url: String(body.url || ''), ref: body.ref ? String(body.ref) : null });
        return ok(view(uid, await verifyImported(uid, state)));
      }
      if (parts[1] === 'zip' && M === 'POST') {
        const type = String(req.headers['content-type'] || '');
        if (!/^application\/(zip|x-zip-compressed|octet-stream)/.test(type)) throw new HttpError(415, 'Upload a .zip file');
        const buffer = await readRaw(req, config.maxUploadBytes);
        const state = await importFromZip(ctx, uid, buffer, url.searchParams.get('name') || 'app.zip');
        return ok(view(uid, await verifyImported(uid, state)));
      }
    }

    if (parts[0] === 'apps') {
      if (parts.length === 1 && M === 'GET') {
        const accounts = accountsOf(uid);
        return sendApps(req, res, store.listApps(uid).map((slug) => store.loadApp(uid, slug)).filter(Boolean).map((s) => view(uid, s, accounts)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))));
      }
      const slug = parts[1];
      const state = appOf(uid, slug);
      const rest = parts.slice(2);
      const save = (fn) => ok(view(uid, store.updateApp(uid, slug, fn)));

      if (rest.length === 0 && M === 'GET') return ok(view(uid, state));
      if (rest.length === 0 && M === 'DELETE') {
        if (runs.list(uid, slug).some((r) => LIVE.has(r.status) || r.status === 'budget')) throw new HttpError(409, 'Stop the run first.');
        if (ctx.proof.running(uid, slug)) throw new HttpError(409, 'Wait for the purchase test to finish.');
        if (ctx.signupTest.running(uid, slug)) throw new HttpError(409, 'Wait for the sign-up test to finish.');
        await ctx.billing.appRemoved(uid, slug);
        // Liftoff's own webhook in Lemon Squeezy or PayPal goes too.
        if (state.deliveryCopy) await ctx.copies.turnOff(uid, slug).catch(() => {});
        store.deleteApp(uid, slug);
        return ok({ deleted: slug });
      }
      if (rest[0] === 'logo' && rest.length === 1 && M === 'GET') {
        // The app's own logo from its code (lib/identity.mjs).
        const logo = logoFile(state.root, state.logo);
        if (!logo) throw new HttpError(404, 'No logo');
        res.writeHead(200, logoHeaders(logo.type, logo.body.length));
        return res.end(logo.body);
      }
      if (rest[0] === 'checks' && rest[1] && rest.length === 2 && M === 'GET') {
        // One check with its proof: the requests Liftoff made and what came
        // back, the code it read, and what a pass doesn't prove.
        const item = CHECKLIST.find((c) => c.id === rest[1]);
        const cur = state.checklist?.[rest[1]];
        if (!item || !cur) throw new HttpError(404, 'No such check for this app');
        return ok({ id: item.id, title: item.title, limits: item.limits || null, done: !!cur.done, by: cur.by || null, at: cur.at || null, verify: cur.verify || null });
      }
      if (rest[0] === 'rescan' && M === 'POST') {
        limit(`import:${uid}`, 20, 3600000);
        await rescan(ctx, uid, slug);
        // Verify runs too: the checks that read the code (lib/checks-code.mjs)
        // read this new copy, so a fix shows as soon as it's rescanned.
        const { state: next } = await verifyApp(ctx, uid, slug);
        return ok(view(uid, next));
      }
      if (rest[0] === 'verify' && M === 'POST') {
        limit(`verify:${uid}`, 20, 60000);
        const { state: next } = await verifyApp(ctx, uid, slug);
        return ok(view(uid, next));
      }
      if (rest[0] === 'pulse' && M === 'POST') {
        limit(`verify:${uid}`, 20, 60000);
        return ok(view(uid, await pulseApp(ctx, uid, slug)));
      }
      if (rest[0] === 'proof') {
        // Liftoff's own purchase test (lib/proof.mjs): start it, or fetch a screenshot.
        if (rest.length === 1 && M === 'POST') {
          ctx.billing.require(uid, slug, 'Liftoff’s purchase test');
          limit(`proof:${uid}`, 6, 3600000);
          ctx.proof.start(uid, slug);
          return ok(view(uid, store.loadApp(uid, slug)));
        }
        if (rest.length === 3 && M === 'GET') {
          const body = ctx.proof.shot(uid, slug, rest[1], rest[2]);
          res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': body.length, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
          return res.end(body);
        }
      }
      if (rest[0] === 'signup-test') {
        // Liftoff's sign-up test (lib/signup-proof.mjs): start it, or fetch a screenshot.
        if (rest.length === 1 && M === 'POST') {
          ctx.billing.require(uid, slug, 'Liftoff’s sign-up test');
          limit(`signup-test:${uid}`, 6, 3600000);
          ctx.signupTest.start(uid, slug);
          return ok(view(uid, store.loadApp(uid, slug)));
        }
        if (rest.length === 3 && M === 'GET') {
          const body = ctx.signupTest.shot(uid, slug, rest[1], rest[2]);
          res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': body.length, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
          return res.end(body);
        }
      }
      if (rest[0] === 'pass' && rest.length === 1 && M === 'POST') {
        // Stripe Checkout for this app's Launch Pass, or Done for you (lib/billing.mjs).
        limit(`pass:${uid}`, 20, 3600000);
        const body = await readJson(req);
        return ok(await ctx.billing.checkout(uid, slug, { plan: body.plan === 'done' ? 'done' : 'pass' }));
      }
      if (rest[0] === 'pro' && M === 'POST') {
        // The monthly plans for watching this app, Watch and Pro: Checkout to
        // start one, switch to move between them, renew to stop it renewing
        // or keep it, billing for Stripe's own page.
        limit(`pass:${uid}`, 20, 3600000);
        if (rest.length === 1) {
          const body = await readJson(req);
          return ok(await ctx.billing.proCheckout(uid, slug, Date.now(), { plan: body.plan === 'watch' ? 'watch' : 'pro' }));
        }
        if (rest[1] === 'switch' && rest.length === 2) {
          const body = await readJson(req);
          if (!['watch', 'pro'].includes(body.plan)) throw new HttpError(400, 'plan is watch or pro.');
          await ctx.billing.switchPlan(uid, slug, body.plan);
          return ok(view(uid, store.loadApp(uid, slug)));
        }
        if (rest[1] === 'renew' && rest.length === 2) {
          const body = await readJson(req);
          if (typeof body.renew !== 'boolean') throw new HttpError(400, 'renew is true or false.');
          await ctx.billing.setRenewal(uid, slug, body.renew);
          return ok(view(uid, store.loadApp(uid, slug)));
        }
        if (rest[1] === 'billing' && rest.length === 2) return ok(await ctx.billing.billingPage(uid, slug));
      }
      if (rest[0] === 'report') {
        // A launch report (lib/report.mjs): make one after a fresh verify, or take one down.
        if (rest.length === 1 && M === 'POST') {
          ctx.billing.require(uid, slug, 'A launch report');
          limit(`report:${uid}`, 10, 3600000);
          limit(`verify:${uid}`, 20, 60000);
          await createReport(ctx, uid, slug);
          return ok(view(uid, store.loadApp(uid, slug)));
        }
        if (rest.length === 2 && M === 'DELETE') return ok(view(uid, deleteReport(ctx, uid, slug, rest[1])));
      }
      if (rest[0] === 'tasks') {
        if (M === 'POST' && rest.length === 1) {
          const body = await readJson(req);
          const title = String(body.title || '').trim();
          if (!title) throw new HttpError(400, 'Title required');
          if (title.length > 500) throw new HttpError(400, 'Keep a task under 500 characters.');
          return save((s) => addTask(s, title, { blocksRelease: !!body.blocksRelease }));
        }
        if (M === 'POST' && rest[1]) {
          const body = await readJson(req);
          return save((s) => setTaskDone(s, rest[1], body.done !== false));
        }
        if (M === 'DELETE' && rest[1]) return save((s) => removeTask(s, rest[1]));
      }
      if (rest[0] === 'checklist' && rest[1] && M === 'POST') {
        const body = await readJson(req);
        const done = body.done !== false;
        // What Liftoff proves itself only Verify ticks (lib/verify.mjs canProve).
        const item = CHECKLIST.find((c) => c.id === rest[1]);
        if (done && item && provableFor(ctx, uid, state)(item.id)) {
          const inCode = item.id in CODE_CHECKS || CODE_READ.has(item.id) || ((state.lastScan?.findings || []).some((f) => f.id === item.id) && !VERIFIABLE.includes(item.id));
          throw new HttpError(400, inCode ? 'Liftoff checks this in your code. Fix it, then Rescan.' : 'Liftoff checks this itself. Press Verify.');
        }
        return save((s) => setCheck(s, rest[1], done, 'you'));
      }
      if (rest[0] === 'profile' && rest.length === 1 && M === 'POST') {
        // What the app does (lib/profile.mjs): { feature, on: true | false | null }
        // corrects one; { audience: 'personal' | 'customers' | null } says who
        // it's for; { web: true | false | null } says whether a phone app that
        // can also build for the web launches there too; { confirm: true } says it's right; { accept: true } takes
        // Liftoff's suggestions for the rest and confirms. Steps, paperwork
        // and checks follow at once.
        limit(`profile:${uid}`, 60, 60000);
        const body = await readJson(req);
        if (body.feature === undefined && body.audience === undefined && body.web === undefined && body.confirm !== true && body.accept !== true) throw new HttpError(400, 'Send { feature, on }, { audience }, { web }, { confirm: true } or { accept: true }.');
        if (body.web !== undefined && body.web !== null && typeof body.web !== 'boolean') throw new HttpError(400, 'web is true, false or null.');
        if (body.web !== undefined && !state.web) throw new HttpError(400, 'This app isn’t one that can also build for the web.');
        if (body.feature !== undefined && body.on !== undefined && body.on !== null && typeof body.on !== 'boolean') throw new HttpError(400, 'on is true, false or null.');
        if (body.audience !== undefined && body.audience !== null && !['personal', 'customers'].includes(body.audience)) throw new HttpError(400, 'audience is personal, customers or null.');
        return save((s) => {
          if (body.audience !== undefined) setAudience(s, body.audience);
          if (body.web !== undefined) setWeb(s, body.web);
          if (body.feature !== undefined) setFeature(s, String(body.feature), body.on ?? null);
          if (body.accept === true) acceptSuggestions(s);
          if (body.confirm === true) confirmProfile(s);
        });
      }
      if (rest[0] === 'settings' && M === 'POST') {
        const body = await readJson(req);
        const value = validateSetting(String(body.key || ''), body.value);
        return save((s) => setConfig(s, String(body.key), value || null));
      }
      if (rest[0] === 'watch' && M === 'POST') {
        // Watching (lib/watch.mjs): pause or resume it, or check the site now.
        if (rest.length === 1) {
          const body = await readJson(req);
          if (typeof body.paused !== 'boolean') throw new HttpError(400, 'paused is true or false.');
          ctx.watch.setPaused(uid, slug, body.paused);
          return ok(view(uid, store.loadApp(uid, slug)));
        }
        if (rest[1] === 'check' && rest.length === 2) {
          limit(`watch:${uid}`, 10, 60000);
          await ctx.watch.checkNow(uid, slug);
          return ok(view(uid, store.loadApp(uid, slug)));
        }
        if (rest[1] === 'checkups' && rest.length === 2) {
          // Pro's weekly check-ups (lib/checkups.mjs): on or off.
          const body = await readJson(req);
          if (typeof body.on !== 'boolean') throw new HttpError(400, 'on is true or false.');
          limit(`watch:${uid}`, 10, 60000);
          ctx.checkups.setOn(uid, slug, body.on);
          return ok(view(uid, store.loadApp(uid, slug)));
        }
        if (rest[1] === 'copies' && rest.length === 2) {
          // Event copies for Lemon Squeezy and PayPal (lib/copies.mjs): on or off.
          const body = await readJson(req);
          if (typeof body.on !== 'boolean') throw new HttpError(400, 'on is true or false.');
          limit(`watch:${uid}`, 10, 60000);
          await ctx.copies.setOn(uid, slug, body.on);
          // Verify the delivery check and the purchase test now, from the new record.
          const { state: next } = await verifyApp(ctx, uid, slug, ['pay-delivery', 'pay-e2e', 'pay-alerts']);
          return ok(view(uid, next));
        }
        if (rest[1] === 'prs' && rest.length === 2) {
          // Checking pull requests on GitHub (lib/prs.mjs): on or off.
          const body = await readJson(req);
          if (typeof body.on !== 'boolean') throw new HttpError(400, 'on is true or false.');
          limit(`watch:${uid}`, 10, 60000);
          ctx.prs.setOn(uid, slug, body.on);
          return ok(view(uid, store.loadApp(uid, slug)));
        }
      }
      if (rest[0] === 'live' && rest.length === 1 && M === 'POST') {
        // Where an app that's already live runs, so the free Verify can check it.
        const body = await readJson(req);
        const url = validateLiveUrl(body.url);
        return save((s) => setLiveUrl(s, url));
      }

      if (rest[0] === 'runs') {
        if (rest.length === 1 && M === 'GET') return ok(runs.list(uid, slug).map((r) => ({ ...pub(r), events: undefined })));
        if (rest.length === 1 && M === 'POST') {
          limit(`run:${uid}`, 10, 3600000);
          const body = await readJson(req);
          // Done for you (lib/done.mjs): Pilot does every step in one run, in
          // Cruise (the tokens go about twice as far as in Boost), with all
          // the tokens the pass has left.
          const every = body.every === true;
          if (every) {
            const d = ctx.done.record(uid, slug);
            if (!d || d.outcome === 'refunded') throw new HttpError(409, `Letting ${config.assistant} do every step comes with Done for you.`);
          }
          const budgetUsd = ctx.billing.runBudget(uid, slug, { whole: every });
          // "Fix it": a run for what watching found broken, read here, never from the request.
          let fix = null;
          if (body.fix === true && !every) {
            fix = fixList(ctx.watch.load(uid, slug));
            if (!fix.length) throw new HttpError(400, 'Nothing Liftoff watches on this app is broken right now.');
          }
          const steps = every ? stepsFor(state.platforms, featuresOf(state)).map((x) => x.id) : fix ? [] : body.steps || [];
          const tier = every ? 'cruise' : body.tier ? String(body.tier) : null;
          // Admins can pick what does the work, to compare engines on a test app (lib/engine.mjs).
          let engine = null;
          if (body.engine != null && body.engine !== '') {
            if (!ctx.records.isAdmin(user)) throw new HttpError(403, 'Only admins can pick the engine.');
            engine = String(body.engine);
            if (!ENGINES.some((e) => e.id === engine)) throw new HttpError(400, `Pick one of these engines: ${ENGINES.map((e) => e.id).join(', ')}.`);
          }
          const run = await runs.start(uid, slug, { steps, note: body.note || '', tier, budgetUsd, fix, done: every, engine });
          return ok(pub(run));
        }
        const id = rest[1];
        if (!isRunId(id)) throw new HttpError(404, 'No such run');
        const run = runs.must(uid, slug, id);
        if (rest.length === 2 && M === 'GET') {
          runs.ensureFollowing(run);
          runs.costNow(run);
          return ok(pub(run, Number(url.searchParams.get('after') || 0)));
        }
        if (M === 'POST' && rest.length === 3) {
          limit(`act:${uid}`, 60, 60000);
          const body = await readJson(req);
          if (rest[2] === 'message') return ok(pub(await runs.message(uid, slug, id, body.text)));
          if (rest[2] === 'answer') return ok(pub(await runs.answer(uid, slug, id, { eventId: body.eventId, text: body.text })));
          if (rest[2] === 'approve') return ok(pub(await runs.approve(uid, slug, id, { eventId: body.eventId, allow: body.allow === true, reason: body.reason })));
          if (rest[2] === 'stop') return ok(pub(await runs.stop(uid, slug, id)));
          if (rest[2] === 'budget') return ok(pub(await runs.raiseBudget(uid, slug, id, body.addTokens, (n) => ctx.billing.raiseLimit(uid, slug, n))));
        }
        if (M === 'GET' && rest[2] === 'outputs' && rest[3]) {
          const { file, body } = await runs.download(uid, slug, id, rest[3]);
          const name = String(file.filename || 'file').replace(/[^\w.-]/g, '_');
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
          return res.end(body);
        }
      }
      if (rest[0] === 'steps' && M === 'GET') return ok(stepsFor(state.platforms, featuresOf(state)).map((s) => ({ id: s.id, label: s.label, does: s.does })));
    }
    throw new HttpError(404, 'Not found');
  }

  // ---------- shared reports and badges ----------

  const PUBLIC_CACHE = { 'cache-control': 'public, max-age=300', 'x-robots-tag': 'noindex' };

  function shared(req, res, url) {
    let m;
    if ((m = REPORT_PATH.exec(url.pathname))) {
      const ref = store.published(m[1]);
      const gone = () => send(res, 404, renderMissing(), 'text/html; charset=utf-8', { 'x-robots-tag': 'noindex' });
      if (!ref) return gone();
      if (m[2]?.startsWith('logo.')) {
        // The app's own logo, kept with the report.
        const logo = reportLogo(ctx, ref.uid, ref.slug, m[1], m[2]);
        if (!logo) throw new HttpError(404, 'Not found');
        res.writeHead(200, { ...logoHeaders(logo.type, logo.body.length, PUBLIC_CACHE['cache-control']), 'x-robots-tag': 'noindex' });
        return res.end(logo.body);
      }
      if (m[2]) {
        const body = reportShot(ctx, ref.uid, ref.slug, m[1], m[2]);
        if (!body) throw new HttpError(404, 'Not found');
        res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': body.length, 'x-content-type-options': 'nosniff', ...PUBLIC_CACHE });
        return res.end(body);
      }
      const report = loadReport(ctx, ref.uid, ref.slug, m[1]);
      if (!report) return gone();
      // The newest report says where things stand now; an earlier one points to it.
      const state = store.loadApp(ref.uid, ref.slug);
      const latest = state && latestReport(state);
      const newest = latest?.id === report.id;
      // A refunded or disputed Launch Pass withdraws the certificate on every report of the app.
      const withdrawn = state ? ctx.billing.revoked(ref.uid, ref.slug)?.at || null : null;
      // ?embed=1: the same page for the owner's Report tab, framed by Liftoff Cloud itself.
      const embed = url.searchParams.get('embed') === '1';
      const opts = { assistant: config.assistant, now: newest ? badgeNow(ctx, ref.uid, state) : null, newer: !newest && latest ? latest.id : null, withdrawn, embed };
      return send(res, 200, renderReport(report, opts), 'text/html; charset=utf-8', embed ? { ...PUBLIC_CACHE, ...SAME_ORIGIN_FRAME } : PUBLIC_CACHE);
    }
    if ((m = BADGE_PATH.exec(url.pathname))) {
      const ref = store.published(m[1]);
      const state = ref && store.loadApp(ref.uid, ref.slug);
      if (!state || state.report?.badgeId !== m[1]) throw new HttpError(404, 'Not found');
      const latest = latestReport(state);
      if (m[2]) return send(res, 200, badgeSvg(badgeNow(ctx, ref.uid, state)), 'image/svg+xml; charset=utf-8', { ...PUBLIC_CACHE, 'cross-origin-resource-policy': 'cross-origin' });
      // A click from the app's site: count each visitor once every 10 minutes, not crawlers.
      try {
        if (req.wasHead || BOT.test(String(req.headers['user-agent'] || ''))) throw new Error('not a visit');
        limit(`click:${m[1]}:${clientOf(req)}`, 1, 600000);
        limit(`clicks:${m[1]}`, 500, 3600000);
        countClick(ctx, ref.uid, ref.slug);
      } catch {}
      return redirect(res, latest ? `/r/${latest.id}` : '/');
    }
    return null;
  }

  // ---------- the handler ----------

  return async function handle(req, res) {
    // HEAD is GET without the body (uptime monitors and link checkers use
    // it). Node already leaves the body out of this response, decided when
    // it was made, so the request is routed as a GET.
    if (req.method === 'HEAD') {
      req.method = 'GET';
      req.wasHead = true;
    }
    const origin = originOf();
    // "//" would read as an address with no host and throw outside the try
    // below, leaving the request open: extra slashes at the start are one.
    let url;
    try {
      url = new URL(String(req.url || '/').replace(/^\/{2,}/, '/'), origin);
    } catch {
      return send(res, 400, { error: 'Bad address' });
    }
    let me = null;
    try {
      // Stripe's webhook for the Launch Pass and Pro: signed by Stripe, not sent from our pages.
      if (url.pathname === '/billing/stripe-webhook' && req.method === 'POST') {
        limit('stripe-webhook', 600, 60000);
        const raw = await readRaw(req, 512 * 1024);
        return send(res, 200, await ctx.billing.webhook(raw.toString('utf8'), req.headers['stripe-signature']));
      }
      // Event copies from Lemon Squeezy or PayPal, and the app's webhook
      // checking in (lib/copies.mjs): sent by those servers, not our pages.
      const hook = /^\/hooks\/(copy|handled)\/(dw_[A-Za-z0-9_-]{20})$/.exec(url.pathname);
      if (hook && req.method === 'POST') {
        limit(`hook:${hook[2]}`, 600, 60000);
        const raw = await readRaw(req, 256 * 1024);
        return send(res, 200, hook[1] === 'copy' ? await ctx.copies.receiveCopy(hook[2], req.headers, raw) : ctx.copies.checkIn(hook[2], raw));
      }
      // Apple posts its sign-in answer from appleid.apple.com, so it can't
      // pass the origin check. It's only kept for the browser to collect
      // (lib/signin.mjs appleHandoff); nothing is signed in from here.
      if (url.pathname === '/auth/apple/callback' && req.method === 'POST') {
        if (!ctx.signin.apple) throw new HttpError(404, 'Not found');
        limit(`auth:${clientOf(req)}`, 30, 60000);
        const form = new URLSearchParams((await readRaw(req, 16 * 1024)).toString('utf8'));
        res.writeHead(303, { location: `/auth/apple/finish?k=${ctx.signin.appleHandoff(form)}`, 'cache-control': 'no-store' });
        return res.end();
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        // Writes only from this site's own pages.
        if (req.headers.origin !== origin) throw new HttpError(403, 'Bad origin');
      }
      if (url.pathname === '/healthz') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/auth/')) return await auth(req, res, url);
      if (url.pathname.startsWith('/connect/')) return await connectRoute(req, res, url);

      if (req.method === 'GET') {
        if (ASSETS[url.pathname]) {
          const [file, type] = ASSETS[url.pathname];
          return send(res, 200, readAsset(file, type), type, type.startsWith('font/') ? { 'cache-control': 'public, max-age=604800' } : undefined);
        }
        if (PAGES[url.pathname]) {
          const [file, type] = PAGES[url.pathname];
          return send(res, 200, fs.readFileSync(path.join(PUBLIC, file), 'utf8'), type);
        }
        // The logo in sign-in emails (lib/signin-email.mjs): email apps load it from anywhere.
        if (url.pathname === '/email/logo.png') {
          return send(res, 200, fs.readFileSync(path.join(PUBLIC, 'email-logo.png')), 'image/png', { 'cache-control': 'public, max-age=86400', 'cross-origin-resource-policy': 'cross-origin' });
        }
        // The picture a shared link to the launch page shows: other sites load it.
        if (url.pathname === '/og.png') {
          return send(res, 200, fs.readFileSync(path.join(PUBLIC, 'og.png')), 'image/png', { 'cache-control': 'public, max-age=86400', 'cross-origin-resource-policy': 'cross-origin' });
        }
        if (LEGAL_PATHS[url.pathname]) {
          // Liftoff's own privacy, terms and refund pages (lib/legal.mjs): public, no sign-in.
          return send(res, 200, renderLegal(LEGAL_PATHS[url.pathname], config), 'text/html; charset=utf-8', { 'cache-control': 'public, max-age=300' });
        }
        if (url.pathname === '/results') {
          // The success rates per stack (lib/outcomes.mjs): public, no sign-in.
          return send(res, 200, renderResults(ctx.outcomes.published()), 'text/html; charset=utf-8', { 'cache-control': 'public, max-age=300' });
        }
        if (url.pathname === SAMPLE_PATH) {
          // A launch report for a made-up app (lib/sample.mjs): public, no sign-in.
          return send(res, 200, renderSample({ assistant: config.assistant, passOnly: ctx.billing.enabled }), 'text/html; charset=utf-8', { 'cache-control': 'public, max-age=300' });
        }
        if (url.pathname === '/login') {
          // The link in a sign-in email opens this page even for someone signed in.
          if (signedIn(req) && !url.searchParams.has('signin')) return redirect(res, '/');
          return page(res, 'login.html');
        }
        if (url.pathname === '/login/options') return send(res, 200, { github: github.oauthEnabled, ...ctx.signin.options(), dev: config.devLogin, assistant: config.assistant });
        if (url.pathname === '/billing/done') {
          // Back from Stripe Checkout: the pass or Pro is granted from Stripe's own record of it.
          const me = signedIn(req);
          if (!me) return redirect(res, '/login');
          try {
            limit(`pass:${me.user.id}`, 20, 3600000);
            const { slug, paid, kind, plan } = await ctx.billing.confirm(me.user.id, url.searchParams.get('session_id'));
            // ?pro=… for a monthly plan (watch=1 when it's Watch), ?pass=… for a pass.
            return redirect(res, `/?${kind === 'pro' ? 'pro' : 'pass'}=${paid ? (plan === 'done' ? 'done' : 'ok') : 'pending'}${kind === 'pro' && plan === 'watch' ? '&watch=1' : ''}#${encodeURIComponent(slug)}`);
          } catch (e) {
            if (!(e instanceof HttpError)) console.error('[liftoff-cloud] /billing/done:', e?.stack || e);
            return redirect(res, '/?pass=error');
          }
        }
        if (url.pathname.startsWith('/r/') || url.pathname.startsWith('/b/')) {
          if (shared(req, res, url) !== null) return;
        }
        if (url.pathname === '/' || url.pathname === '/index.html') {
          if (signedIn(req)) return page(res, 'index.html');
          // Not signed in: the launch page (lib/home.mjs). Never cached, since the same address is the app once signed in.
          return send(res, 200, renderHome({ config, offer: offerOf(ctx), signin: ctx.signin.options() }), 'text/html; charset=utf-8');
        }
      }

      if (url.pathname.startsWith('/api/')) {
        me = signedIn(req);
        if (!me) throw new HttpError(401, 'Sign in first');
        const zip = url.pathname === '/api/import/zip';
        if (req.method !== 'GET' && !zip && req.headers['content-length'] !== '0' && !String(req.headers['content-type'] || '').startsWith('application/json')) {
          throw new HttpError(415, 'Send JSON');
        }
        return await api(req, res, url, me.user, me.sid);
      }
      throw new HttpError(404, 'Not found');
    } catch (caught) {
      let err = caught;
      // GitHub turned a token down ("Bad credentials"): set it aside and say
      // what fixes it, instead of GitHub's words (lib/github-auth.mjs).
      if (isRefusal(err) && me) {
        noteRefusal(store, me.user.id, err);
        err = refusalReply(ctx, me.user.id);
      }
      let status = 500;
      let message = 'Something went wrong on the server.';
      if (err instanceof HttpError) [status, message] = [err.status, err.message];
      else if (typeof err?.status === 'number' && err.headers !== undefined) {
        // An error from the AI service: never pass its status through (a 401
        // would sign the user out), and say it in Liftoff's words (lib/brand.mjs).
        [status, message] = [502, aiProblem(err, config.assistant).slice(0, 300)];
      } else if (typeof err?.status === 'number' && err.status >= 400 && err.status < 500) [status, message] = [err.status, err.message];
      else if (err?.constructor === Error && url.pathname.startsWith('/api/apps/')) [status, message] = [400, err.message]; // a rule in lib/state.mjs (unknown step, task…)
      if (status >= 500) console.error(`[liftoff-cloud] ${req.method} ${url.pathname}:`, err?.stack || err);
      // A page someone opened in a browser gets a page, not the API's JSON.
      if (status === 404 && req.method === 'GET' && !url.pathname.startsWith('/api/') && /text\/html/.test(req.headers.accept || '')) {
        return send(res, 404, NOT_FOUND_PAGE, 'text/html; charset=utf-8');
      }
      // action: a button the page can offer ('github-signin', 'github-token').
      return send(res, status, { error: message, ...(err?.action ? { action: err.action } : {}) });
    }
  };
}
