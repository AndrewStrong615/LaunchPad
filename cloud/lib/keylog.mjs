// The key-use log (roadmap Phase 2): every time Liftoff uses one of a
// person's keys, a line says which key, what for, on which app, and which
// hosts it went to. Holding someone's keys should never be a black box.
//
// What the server does with a key (verify, Pulse, the check when a key is
// connected, the assistant's calls to the person's own services, copying a
// key into a GitHub Actions secret) is logged with the hosts the key really
// went to: the fetch those use is wrapped, and a request counts when the
// key's value is in its address, its headers (Basic auth decoded) or its
// body. One operation is one line, however many requests it made.
//
// A cloud run gets keys as placeholders in its sandbox (lib/accounts.mjs
// syncVault), and the vault puts the real key only on requests to that
// service's hosts. Liftoff doesn't see those requests, so a run is logged
// once, with the keys it was given and where they can go.
//
// GitHub is logged where Liftoff calls it (lib/github.mjs takes a token per
// call): reading a repository's code, the daily look for new code, pull
// request checks, a run's clone and push, opening a pull request and saving
// an Actions secret. The token is a connected GitHub token or, without one,
// the GitHub sign-in's (lib/importer.mjs githubToken).
//
// The same use again within an hour (a pull request check every 10 minutes,
// verify pressed twice) adds to the last line instead of a new one, for up
// to a day, so the log stays readable.
//
// Each person's log is keylog.json beside their user record: 90 days, at
// most 2,000 lines.
import path from 'node:path';
import { ACCOUNTS } from '../../lib/catalog.mjs';
import { PLAIN_ENV } from './accounts.mjs';
import { customKey, listCustomServices } from './custom.mjs';
import { githubTokens } from './github-auth.mjs';
import { readJson, writeJson } from './store.mjs';

const DAY = 86_400_000;
const KEEP_DAYS = 90;
const KEEP = 2000;
const MIN_SECRET = 8; // shorter values can't be told apart from ordinary text
const MERGE_GAP = 3_600_000;
const USES = new Set(['verify', 'pulse', 'check', 'call', 'run', 'github-secret', 'vercel-env', 'supabase-secret', 'netlify-env', 'github', 'repo', 'cancel', 'signup-test', 'renew']);
export const SIGNIN = { account: 'github-signin', name: 'OAuth token', label: 'GitHub sign-in' };
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// Every key a person has: built-in services' and their own services'. Plain
// values (an account id) aren't secrets and aren't logged.
export function keysOf(store, uid) {
  const secrets = store.getSecrets(uid);
  const out = [];
  for (const [account, rec] of Object.entries(secrets.accounts || {})) {
    for (const [name, box] of Object.entries(rec.values || {})) {
      if (PLAIN_ENV.has(name)) continue;
      try {
        out.push({ account, name, value: store.decrypt(box) });
      } catch {}
    }
  }
  for (const c of listCustomServices(store, uid)) {
    const value = customKey(store, uid, c.id);
    if (value) out.push({ account: c.id, name: c.keyName, value });
  }
  return out;
}

// Which GitHub credential Liftoff uses for this person, as githubToken
// (lib/importer.mjs) picks it: a connected token first, then the sign-in's.
export function githubKey(store, uid) {
  const s = store.getSecrets(uid);
  if (s.accounts?.github?.values?.GITHUB_TOKEN) return { account: 'github', name: 'GITHUB_TOKEN' };
  if (s.github) return { account: SIGNIN.account, name: SIGNIN.name };
  return null;
}

function texts(url, opts = {}) {
  const out = [String(url?.url ?? url ?? '')];
  const h = opts.headers;
  const values = !h ? [] : typeof h.forEach === 'function' && !Array.isArray(h) ? (() => { const v = []; h.forEach((x) => v.push(x)); return v; })() : Array.isArray(h) ? h.map((p) => p[1]) : Object.values(h);
  for (const v of values) {
    const s = String(v ?? '');
    out.push(s);
    const basic = /^basic\s+(\S+)$/i.exec(s);
    if (basic) out.push(Buffer.from(basic[1], 'base64').toString('utf8'));
  }
  const b = opts.body;
  if (typeof b === 'string') out.push(b);
  else if (b instanceof URLSearchParams) out.push(b.toString(), decodeURIComponent(b.toString()));
  return out;
}

// A fetch that notes which keys each request carried, and to which host.
export function tracker(keys, fetch) {
  keys = keys.filter((k) => typeof k.value === 'string' && k.value.length >= MIN_SECRET);
  const used = new Map();
  const wrapped = async (url, opts = {}) => {
    let host = '';
    try {
      host = new URL(String(url?.url ?? url)).hostname;
    } catch {}
    const hay = texts(url, opts);
    for (const k of keys) {
      if (!hay.some((s) => s.includes(k.value) || s.includes(encodeURIComponent(k.value)))) continue;
      const id = `${k.account}\0${k.name}`;
      if (!used.has(id)) used.set(id, { account: k.account, name: k.name, hosts: new Set() });
      if (host) used.get(id).hosts.add(host);
    }
    return fetch(url, opts);
  };
  return { fetch: wrapped, used: () => [...used.values()].map((u) => ({ account: u.account, name: u.name, hosts: [...u.hosts].sort() })) };
}

export class KeyLog {
  constructor(ctx, { now = () => Date.now() } = {}) {
    this.ctx = ctx;
    this.now = now;
  }

  file(uid) {
    return path.join(this.ctx.store.userDir(uid), 'keylog.json');
  }

  load(uid) {
    const r = readJson(this.file(uid), []);
    return Array.isArray(r) ? r : [];
  }

  // Log what one operation used: [{ account, name, hosts }].
  add(uid, used, { use, app = null, run = null, by = null, detail = null }) {
    if (!used?.length || !USES.has(use) || !this.ctx.store.getUser(uid)) return;
    const now = this.now();
    const at = new Date(now).toISOString();
    const from = now - KEEP_DAYS * DAY;
    let all = this.load(uid).filter((e) => Date.parse(e.at) > from);
    detail = detail ? clip(detail, 200) : null;
    for (const u of used) {
      const line = { at, account: String(u.account), key: String(u.name), use, app, run, by, hosts: (u.hosts || []).slice(0, 10), detail };
      // The same use again soon after: one line that counts, moved to the top.
      const same = (e) => e.account === line.account && e.key === line.key && e.use === use && e.app === app && e.run === run && e.by === by && e.detail === detail;
      const i = all.findLastIndex(same);
      const prev = i >= 0 ? all[i] : null;
      if (prev && now - Date.parse(prev.at) < MERGE_GAP && now - Date.parse(prev.first || prev.at) < DAY) {
        all.splice(i, 1);
        line.first = prev.first || prev.at;
        line.count = (prev.count || 1) + 1;
        line.hosts = [...new Set([...prev.hosts, ...line.hosts])].sort().slice(0, 10);
      }
      all.push(line);
    }
    writeJson(this.file(uid), all.slice(-KEEP));
  }

  // Log a use of the person's GitHub token or sign-in, if Liftoff has one.
  github(uid, meta, hosts = ['api.github.com']) {
    const k = githubKey(this.ctx.store, uid);
    if (k) this.add(uid, [{ ...k, hosts }], { use: 'github', ...meta });
  }

  // Wrap a fetch for one operation on the person's saved keys; done() logs it.
  track(uid, fetch = this.ctx.safeFetch) {
    const keys = keysOf(this.ctx.store, uid);
    // The GitHub sign-in's token too: Verify's CI check uses it when no token was added.
    const signin = githubTokens(this.ctx.store, uid).find((k) => k.from === 'signin');
    if (signin) keys.push({ account: SIGNIN.account, name: SIGNIN.name, value: signin.token });
    const t = tracker(keys, fetch);
    return { fetch: t.fetch, done: (meta) => this.add(uid, t.used(), meta) };
  }

  // The same, for keys that aren't saved yet (the check when one is connected).
  trackValues(uid, keys, fetch = this.ctx.safeFetch) {
    const t = tracker(keys, fetch);
    return { fetch: t.fetch, done: (meta) => this.add(uid, t.used(), meta) };
  }

  // What the Accounts page shows, newest first, in words.
  view(uid, { account = null, limit = 50 } = {}) {
    const labels = Object.fromEntries([...Object.entries(ACCOUNTS).map(([id, a]) => [id, a.label]), [SIGNIN.account, SIGNIN.label], ...listCustomServices(this.ctx.store, uid).map((c) => [c.id, c.name])]);
    const names = new Map();
    const appName = (slug) => {
      if (!slug) return null;
      if (!names.has(slug)) names.set(slug, this.ctx.store.loadApp(uid, slug)?.name || slug);
      return names.get(slug);
    };
    const all = this.load(uid).filter((e) => !account || e.account === account);
    const entries = all.slice(-limit).reverse().map((e) => ({ ...e, label: labels[e.account] || e.account, appName: appName(e.app), said: useText(e, appName(e.app), this.ctx.config.assistant) }));
    return { entries, total: all.length };
  }

  // The newest use of each account, in words, for its row on the Accounts page.
  last(uid) {
    const newest = {};
    for (const e of this.load(uid)) newest[e.account] = e;
    const out = {};
    for (const [account, e] of Object.entries(newest)) {
      const app = e.app ? this.ctx.store.loadApp(uid, e.app)?.name || e.app : null;
      out[account] = { at: e.at, use: e.use, said: useText(e, app, this.ctx.config.assistant) };
    }
    return out;
  }
}

const BY = { 'daily check': 'the daily check', 'delivery check': 'the payment delivery check', report: 'a launch report', 'purchase test': 'the purchase test', 'sign-up test': 'the sign-up test' };

// One line of the log in words, without the key's name or the time.
export function useText(e, app, assistant = 'Pilot') {
  const on = app ? ` on ${app}` : '';
  const by = e.by === 'run' ? `, in ${assistant}’s run` : BY[e.by] ? `, for ${BY[e.by]}` : '';
  switch (e.use) {
    case 'verify': return `Verify${on}${by}`;
    case 'pulse': return `Pulse${on}${by}`;
    case 'check': return 'Checked when it was connected';
    case 'call': return `${assistant} called ${e.detail || 'the service'}${on}`;
    case 'run': return `Given to ${assistant}’s run${on} as a placeholder. Only calls to these hosts get the real key`;
    case 'github-secret': return `Copied into ${e.detail || 'a GitHub Actions secret'}${by}`;
    case 'vercel-env': return `Copied into ${e.detail || 'a Vercel environment variable'}${by}`;
    case 'supabase-secret': return `Copied into ${e.detail || 'a Supabase Edge Function secret'}${by}`;
    case 'netlify-env': return `Copied into ${e.detail || 'a Netlify environment variable'}${by}`;
    case 'github': return `${e.detail || 'Used GitHub'}${on}${by}`;
    case 'repo': return `Let ${assistant}’s run clone ${e.detail || 'the repository'} and push its branch`;
    case 'renew': return e.detail === 'refused' ? 'Tried to renew Liftoff’s access, and the service refused' : 'Renewed Liftoff’s access, which this service gives for a short time';
    case 'signup-test': return e.detail === 'removed' ? `Read and removed the sign-up test’s user${on}` : `Read the sign-up test’s user${on}`;
    case 'cancel': return e.detail === 'cancelled' ? `Cancelled the purchase test’s subscription${on}` : `Read the purchase test’s checkout${on}`;
    default: return e.use;
  }
}
