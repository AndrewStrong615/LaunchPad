// Reading an app's payment code: whether it sells subscriptions or one-time
// orders, where its payment webhook is, and what happens there when something
// goes wrong. A webhook that answers OK after saving the order failed is the
// classic silent failure: the payment service hears "done" and never tries
// again, and nobody is told. Free and local (no network, no assistant), so it
// runs with the other scans: on import, on rescan, in the daily check and on
// pull requests.
//
// It reads JavaScript and TypeScript, the payment code it finds and the files
// that code imports (one level), with patterns rather than a parser. So each
// finding names the file and line it's about, and none of these checks counts
// toward a launch certificate.
import fs from 'node:fs';
import path from 'node:path';

const SOURCE = /\.(m?[jt]sx?|c[jt]s|vue|svelte|astro)$/i;
const NOT_SHIPPED = /(^|\/)(test|tests|__tests__|e2e|fixtures|__mocks__|mocks?|stories|node_modules)\//;
const NOT_CODE = /(\.d\.ts|\.(test|spec|stories)\.[a-z]+)$/i;
const MAX_FILES = 4000;
const MAX_BYTES = 400_000;

// What a checkout sells.
const SUBSCRIPTION = [
  /\bmode\s*:\s*['"`]subscription['"`]/,
  /\bsubscription_data\s*:/,
  /\.subscriptions\.create\s*\(/,
];
// An inline price that renews (and not, say, a recurring pickup slot).
const RECURRING_PRICE = /\bprice_data\s*:[\s\S]{0,400}?\brecurring\s*:\s*\{/;
// Files worth reading for what a checkout sells.
const PAYMENT_CODE = /stripe|paddle|polar|lemonsqueezy|checkout|paymentIntents/i;
const ONE_TIME = [/\bmode\s*:\s*['"`]payment['"`]/, /\.paymentIntents\.create\s*\(/];
// Checkout opened by the app's own server (or the old client-only Checkout):
// something has to hear about the payment afterwards.
const OPENS_CHECKOUT = /\.checkout\.sessions\.create\s*\(|\.paymentIntents\.create\s*\(|\bredirectToCheckout\s*\(/;
const CHECKOUT = /\.checkout\.sessions\.create\s*\(|\bredirectToCheckout\s*\(|\bbuy\.stripe\.com\b|\bcheckout\.stripe\.com\b/;
const INTENTS = /\.paymentIntents\.create\s*\(/;
const PRICE_DATA = /\bprice_data\s*:/;
const STRIPE_CODE = /\bstripe\b/i;

// A payment webhook: the file that checks the payment service's signature.
const HANDLERS = [
  ['stripe', /\.webhooks\.constructEvent(Async)?\s*\(|['"`]stripe-signature['"`]/i],
  ['paddle', /\.webhooks\.unmarshal\s*\(|['"`]paddle-signature['"`]/i],
  ['polar', /from\s+['"]@polar-sh\/sdk\/webhooks['"]|\bvalidateEvent\s*\(/],
];
// A webhook route that never checks a signature (the live check flags that one).
const UNSIGNED_ROUTE = /webhook/i;
const PAYMENT_EVENTS = /checkout\.session\.completed|payment_intent\.succeeded|transaction\.completed|order\.paid/;
const NAME = { stripe: 'Stripe', paddle: 'Paddle', polar: 'Polar' };

// What a failure path does.
const RAISES = /\bthrow\b|\bnext\s*\(\s*[A-Za-z_$]|\breject\s*\(|\bprocess\.exit\b/;
const ERROR_STATUS = /\b(status|statusCode|sendStatus|writeHead)\s*(\(\s*|[:=]\s*)[45]\d\d\b|\berror\s*\(\s*[45]\d\d\b|\bResponse\.error\s*\(/;
const REPORTS = /\bcapture(Exception|Message|Error)\s*\(|\bSentry\.\w+\s*\(|\b(bugsnag|Bugsnag|rollbar|Rollbar|honeybadger|Honeybadger|newrelic|Highlight|LogRocket)\.\w+\s*\(|\bnoticeError\s*\(|hooks\.slack\.com|discord(app)?\.com\/api\/webhooks|\b(notify|alert|page|report)[A-Z]\w*\s*\(|\bsend(Alert|Slack|Discord)\w*\s*\(/;
const LOGS = /\b(console|logger|log|logging)\.(error|warn|log|info|debug)\s*\(/;
const SUCCESS_REPLY = /\breceived\s*:\s*true|\bok\s*:\s*true|\bsuccess\s*:\s*true|\bstatus\s*(\(\s*|:\s*)2\d\d\b|\bres\.(json|send|end)\s*\(|Response\.json\s*\(|new\s+Response\s*\(/;
const TRACKERS = /^(@sentry\/|@bugsnag\/|rollbar$|@honeybadger-io\/|@highlight-run\/|newrelic$|dd-trace$|@datadog\/)/;
const TRACKER_NAME = (dep) => (/sentry/.test(dep) ? 'Sentry' : /bugsnag/.test(dep) ? 'Bugsnag' : /rollbar/.test(dep) ? 'Rollbar' : /honeybadger/.test(dep) ? 'Honeybadger' : /highlight/.test(dep) ? 'Highlight' : /newrelic/.test(dep) ? 'New Relic' : 'Datadog');

// Hosts that are the payment service itself.
const OWN_HOSTS = /(^|\.)(stripe\.com|paddle\.com|polar\.sh|lemonsqueezy\.com)$/;

const read = (root, rel) => {
  try {
    const abs = path.join(root, rel);
    if (fs.statSync(abs).size > MAX_BYTES) return null;
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
};

// Comments out, positions kept, so line numbers stay right.
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:\\'"`])\/\/[^\n]*/g, (m, pre) => pre + ' '.repeat(m.length - pre.length));
}

const lineAt = (src, i) => src.slice(0, i).split('\n').length;

// Where the bracket that opens at `open` closes, skipping strings.
function closing(src, open, o = src[open], c = o === '{' ? '}' : ')') {
  let depth = 0;
  let q = null;
  const tpl = [];
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '\\') i++;
      else if (q === '`' && ch === '$' && src[i + 1] === '{') {
        tpl.push(depth);
        depth++;
        i++;
        q = null;
      } else if (ch === q) q = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') q = ch;
    else if (ch === o || (o !== '{' && ch === '{')) depth++;
    else if (ch === c || (o !== '{' && ch === '}')) {
      depth--;
      if (tpl.length && depth === tpl[tpl.length - 1]) {
        tpl.pop();
        q = '`';
      } else if (depth === 0) return i;
    }
  }
  return -1;
}

// The places code handles an error: catch blocks, promise .catch callbacks,
// and `if (error)` checks on an answer (Supabase and fetch don't throw).
function failurePaths(src) {
  const out = [];
  for (const m of src.matchAll(/\bcatch\s*(\([^)]*\))?\s*\{/g)) {
    if (src.slice(Math.max(0, m.index - 1), m.index) === '.') continue;
    const open = m.index + m[0].length - 1;
    const end = closing(src, open);
    if (end > 0) out.push({ at: m.index, body: src.slice(open + 1, end), kind: 'catch' });
  }
  for (const m of src.matchAll(/\.catch\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const end = closing(src, open);
    if (end > 0) out.push({ at: m.index, body: src.slice(open + 1, end), kind: 'promise' });
  }
  for (const m of src.matchAll(/\bif\s*\(\s*(!\s*[\w$.]+\.ok|[\w$.]*[eE]rr(or)?[\w$]*)\s*\)\s*/g)) {
    const start = m.index + m[0].length;
    if (src[start] === '{') {
      const end = closing(src, start);
      if (end > 0) out.push({ at: m.index, body: src.slice(start + 1, end), kind: 'if' });
    } else {
      const end = src.indexOf('\n', start);
      out.push({ at: m.index, body: src.slice(start, end < 0 ? undefined : end), kind: 'if' });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// Whether a failure path carries on as if nothing happened: it doesn't throw,
// doesn't answer with an error status, and either falls through or (in the
// webhook itself) answers with a success reply. A path that returns some
// other value is the caller's business, so it counts as handled. A promise's
// .catch that doesn't rethrow always carries on.
function swallows(p, isHandler) {
  const b = p.body;
  if (RAISES.test(b) || ERROR_STATUS.test(b)) return false;
  if (p.kind === 'promise') return true;
  const r = b.search(/\breturn\b/);
  if (r < 0) return true;
  const ret = b.slice(r);
  if (/^return\s*;?\s*$/.test(ret.split('\n')[0].trim())) return true;
  return isHandler && SUCCESS_REPLY.test(ret);
}

// Calls to other services with fetch or axios. Neither gives up on a slow
// service by default, and fetch doesn't fail on an error answer: the code
// has to look at res.ok itself.
function outboundCalls(src) {
  const calls = [];
  for (const m of src.matchAll(/(\bawait\s+)?(\(\s*await\s+)?\b(fetch|axios(?:\.(?:get|post|put|patch|delete|request))?)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const end = closing(src, open, '(', ')');
    if (end < 0) continue;
    const args = src.slice(open + 1, end);
    const first = args.trim();
    let host = null;
    const lit = first.match(/^[`'"](https?:\/\/[^/`'"$\s]+)/);
    if (lit) {
      try {
        host = new URL(lit[1]).hostname;
      } catch {}
    }
    const env = first.match(/process\.env\.(\w+)|import\.meta\.env\.(\w+)|Deno\.env\.get\(\s*['"](\w+)/);
    if (host && OWN_HOSTS.test(host)) continue;
    if (!host && /^[`'"]\//.test(first)) continue; // the app's own routes
    const who = host || (env && (env[1] || env[2] || env[3])) || null;
    const tool = m[3].startsWith('axios') ? 'axios' : 'fetch';
    // What happens to the answer.
    const before = src.slice(Math.max(0, m.index - 120), m.index);
    const assigned = before.match(/(?:const|let|var)\s+(\w+)\s*=\s*$/) || before.match(/(\w+)\s*=\s*$/);
    const after = src.slice(end + 1, end + 40);
    let checked = true;
    if (tool === 'fetch') {
      if (m[2] && /^\s*\)\s*\.\s*(json|text)\s*\(/.test(after)) checked = false;
      else if (assigned) checked = new RegExp(`\\b${assigned[1]}\\s*\\.\\s*(ok|status|statusCode)\\b|\\b${assigned[1]}\\s*\\)`).test(src.slice(end));
      else if (/^\s*\.\s*then\s*\(/.test(after)) checked = /\.\s*(ok|status)\b/.test(src.slice(end, end + 400));
      else if (/\breturn\s*(await\s*)?$/.test(before.trimEnd() + ' ')) checked = true;
      else if (m[1] && /(^|[;{}\n]\s*)$/.test(before)) checked = false;
    }
    const timed = /\bsignal\s*[:,}]|\btimeout\s*:|AbortSignal\.timeout/.test(args);
    calls.push({ at: m.index, tool, who, timed, checked });
  }
  return calls;
}

// Database writes whose answer is dropped: Supabase returns errors instead of
// throwing them, so `await supabase.from('orders').insert(…)` on its own line
// fails quietly.
function droppedWrites(src) {
  const out = [];
  for (const m of src.matchAll(/(^|[;{}]\s*|\n\s*)await\s+[\w$.]+\s*\.\s*from\s*\(\s*['"`]([\w-]+)['"`]\s*\)\s*\.\s*(insert|update|upsert|delete)\s*\(/g)) {
    out.push({ at: m.index + m[1].length, table: m[2] });
  }
  return out;
}

function resolveImport(spec, from, known) {
  let base;
  if (spec.startsWith('.')) base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  else if (spec.startsWith('@/') || spec.startsWith('~/')) base = spec.slice(2);
  else return null;
  const roots = spec.startsWith('.') ? [base] : [base, `src/${base}`];
  for (const b of roots) {
    for (const ext of ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '/index.ts', '/index.js', '/index.tsx', '/index.mjs']) {
      if (known.has(b + ext)) return b + ext;
    }
  }
  return null;
}

function importsOf(src, from, known) {
  const out = new Set();
  for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)) {
    const f = resolveImport(m[1], from, known);
    if (f && f !== from) out.add(f);
  }
  return [...out];
}

function packageDeps(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    return Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
  } catch {
    return [];
  }
}

// What the app's payment code does. `files` are paths relative to `root`
// (lib/scan.mjs's walk). The result is plain data; checksFrom turns it into
// checklist findings.
export function readMoney(root, files = []) {
  const known = new Set(files.map((f) => f.split(path.sep).join('/')));
  const sources = [...known].filter((f) => SOURCE.test(f) && !NOT_SHIPPED.test(f) && !NOT_CODE.test(f)).slice(0, MAX_FILES);
  const text = new Map();
  const get = (f) => {
    if (!text.has(f)) {
      const raw = read(root, f);
      text.set(f, raw === null ? null : stripComments(raw));
    }
    return text.get(f);
  };
  const out = { subscriptions: null, oneTime: false, opensCheckout: null, checkout: false, intents: false, priceData: false, handlers: [], provider: null, tracker: null };
  let subs = false;
  let stripe = false;
  for (const f of sources) {
    const src = get(f);
    if (!src) continue;
    if (PAYMENT_CODE.test(src)) {
      if (SUBSCRIPTION.some((re) => re.test(src)) || RECURRING_PRICE.test(src)) subs = true;
      if (STRIPE_CODE.test(src)) stripe = true;
      if (ONE_TIME.some((re) => re.test(src))) out.oneTime = true;
      if (PRICE_DATA.test(src)) out.priceData = true;
      if (CHECKOUT.test(src)) out.checkout = true;
      if (INTENTS.test(src)) out.intents = true;
      const open = src.match(OPENS_CHECKOUT);
      if (open && !out.opensCheckout) out.opensCheckout = { file: f, line: lineAt(src, open.index) };
    }
    const signed = HANDLERS.find(([, re]) => re.test(src));
    if (signed) out.handlers.push({ file: f, provider: signed[0], signed: true });
    else if (UNSIGNED_ROUTE.test(f) && PAYMENT_EVENTS.test(src)) out.handlers.push({ file: f, provider: STRIPE_CODE.test(src) ? 'stripe' : null, signed: false });
  }
  out.subscriptions = subs ? true : out.oneTime ? false : null;
  out.provider = out.handlers.find((h) => h.provider)?.provider || (stripe ? 'stripe' : null);
  const tracker = packageDeps(root).find((d) => TRACKERS.test(d));
  out.tracker = tracker ? TRACKER_NAME(tracker) : null;

  // The webhook and what it imports, one level down.
  const handlerFiles = new Set(out.handlers.map((h) => h.file));
  const path1 = new Set(handlerFiles);
  for (const f of handlerFiles) for (const i of importsOf(get(f) || '', f, known)) if (SOURCE.test(i)) path1.add(i);
  out.paths = [...path1];
  out.swallowed = []; // failure paths that carry on
  out.logged = []; // …and only write to the log
  out.silent = []; // …and say nothing at all
  out.reported = []; // calls that tell someone (error tracking, Slack, Discord)
  out.calls = [];
  out.dropped = [];
  for (const f of path1) {
    const src = get(f);
    if (!src) continue;
    const isHandler = handlerFiles.has(f);
    for (const p of failurePaths(src)) {
      if (!swallows(p, isHandler)) continue;
      const where = { file: f, line: lineAt(src, p.at), kind: p.kind };
      out.swallowed.push(where);
      if (REPORTS.test(p.body)) continue;
      if (LOGS.test(p.body) || /^\s*console\.\w+\s*$/.test(p.body)) out.logged.push(where);
      else out.silent.push(where);
    }
    const tell = src.match(REPORTS);
    if (tell) out.reported.push({ file: f, line: lineAt(src, tell.index) });
    // A time limit set once for the file (a shared AbortSignal, axios defaults) covers its calls.
    const fileTimed = /AbortSignal\.timeout\s*\(|new\s+AbortController\b|axios\.create\s*\(\s*\{[^}]*\btimeout\b|axios\.defaults\.timeout/.test(src);
    for (const c of outboundCalls(src)) out.calls.push({ ...c, timed: c.timed || fileTimed, file: f, line: lineAt(src, c.at) });
    for (const d of droppedWrites(src)) out.dropped.push({ ...d, file: f, line: lineAt(src, d.at) });
  }
  return out;
}

const at = (w) => `${w.file}:${w.line}`;
const list = (items, fmt, n = 2) => items.slice(0, n).map(fmt).join('; ') + (items.length > n ? ` (+${items.length - n} more)` : '');
// "a and b", or "a, b and 2 more places"
const both = (items, n = 2) => {
  const shown = items.slice(0, n).map(at);
  const more = items.length - shown.length;
  if (more) return `${shown.join(', ')} and ${more} more ${more === 1 ? 'place' : 'places'}`;
  return shown.length === 2 ? `${shown[0]} and ${shown[1]}` : shown[0];
};

// The checklist findings (lib/scan.mjs's shape: { id, ok, detail }). An app
// with no payment code gets none, so those items stay open, not failed.
export function checksFrom(m, { provider: fallback = null } = {}) {
  const findings = [];
  const add = (id, ok, detail) => findings.push({ id, ok, detail });
  const handler = m.handlers.find((h) => h.signed) || m.handlers[0];
  const who = NAME[m.provider || handler?.provider || fallback] || 'the payment service';
  if (!handler) {
    if (m.opensCheckout) add('pay-hook-found', false, `the code opens a checkout (${at(m.opensCheckout)}) but nothing handles ${who}'s webhook, so an order is lost if the buyer closes the tab after paying`);
    return findings;
  }
  add('pay-hook-found', true, `${handler.file} handles ${who}'s events`);

  const CARRIES_ON = { catch: 'catches the error and carries on', if: 'sees the error and carries on', promise: 'drops a failed promise' };
  const reasons = [
    ...m.swallowed.map((w) => `${at(w)} ${CARRIES_ON[w.kind]}`),
    ...m.dropped.map((d) => `${at(d)} saves to "${d.table}" without checking the answer`),
  ];
  if (reasons.length) add('pay-hook-retry', false, `${list(reasons, String)}, so ${who} hears OK and won't try again`);
  else add('pay-hook-retry', true, `errors in ${handler.file} reach ${who} as a failure, so ${who} tries again`);

  if (m.logged.length || m.silent.length) {
    const said = [];
    if (m.logged.length) said.push(`${both(m.logged)} only ${m.logged.length === 1 ? 'writes' : 'write'} the failure to the log`);
    if (m.silent.length) said.push(`${both(m.silent)} ${m.silent.length === 1 ? 'drops' : 'drop'} it without a word`);
    add('pay-hook-alert', false, `${said.join(', and ')}, so nobody is told: report failures with error tracking such as Sentry`);
  } else if (m.reported.length) add('pay-hook-alert', true, `failures are reported (${at(m.reported[0])})`);
  else if (m.tracker) add('pay-hook-alert', true, `${m.tracker} is installed and gets the errors the webhook throws`);
  else add('pay-hook-alert', false, `nothing in the webhook reports a failure: ${who} tries again, but nobody is told. Add error tracking such as Sentry`);

  const name = (c) => (!c.who ? 'another service' : c.who.includes('.') ? c.who : `the service at ${c.who}`);
  const slow = m.calls.filter((c) => !c.timed);
  const blind = m.calls.filter((c) => !c.checked);
  const problems = [
    ...slow.map((c) => `${at(c)} calls ${name(c)} with no time limit`),
    ...blind.map((c) => `${at(c)} doesn't check the answer from ${name(c)} (fetch doesn't fail on an error reply)`),
  ];
  if (problems.length) add('pay-hook-calls', false, `${list(problems, String)}: if that service hangs or fails, the order does too`);
  else if (m.calls.length) add('pay-hook-calls', true, `calls to ${[...new Set(m.calls.map(name))].slice(0, 3).join(', ')} have a time limit and check the answer`);
  else add('pay-hook-calls', true, 'the webhook calls no other services');
  return findings;
}

export function moneyScan(root, files, opts) {
  return checksFrom(readMoney(root, files), opts);
}
