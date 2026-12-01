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
const PAYMENT_CODE = /stripe|paddle|polar|lemonsqueezy|lemon_squeezy|paypal|checkout|paymentIntents/i;
const ONE_TIME = [/\bmode\s*:\s*['"`]payment['"`]/, /\.paymentIntents\.create\s*\(/];
// Checkout opened by the app's own server (or the old client-only Checkout):
// something has to hear about the payment afterwards. Paddle, Polar and Lemon
// Squeezy checkouts count when the server makes them for a buyer; a plain buy
// link can be fulfilled by the payment service itself (a download, a licence key).
const OPENS_CHECKOUT = /\.checkout\.sessions\.create\s*\(|\.paymentIntents\.create\s*\(|\bredirectToCheckout\s*\(/;
const OPENS_OTHER = [
  ['paddle', /\.transactions\.create\s*\(/, /paddle/i],
  ['polar', /\.checkouts\.create\s*\(|\bCheckout\s*\(\s*\{/, /@polar-sh\//],
  ['lemonsqueezy', /\bcreateCheckout\s*\(|api\.lemonsqueezy\.com\/v1\/checkouts/, /lemon/i],
];
const CHECKOUT = /\.checkout\.sessions\.create\s*\(|\bredirectToCheckout\s*\(|\bbuy\.stripe\.com\b|\bcheckout\.stripe\.com\b/;
const INTENTS = /\.paymentIntents\.create\s*\(/;
const PRICE_DATA = /\bprice_data\s*:/;
const STRIPE_CODE = /\bstripe\b/i;
// Which payment service a file of payment code talks to, in the order a
// default is picked.
const CODE_OF = [
  ['stripe', STRIPE_CODE],
  ['paddle', /@paddle\/|\bpaddle\b/i],
  ['polar', /@polar-sh\/|\bpolar\.sh\b|\bnew\s+Polar\s*\(/],
  ['lemonsqueezy', /lemonsqueezy|lemon_squeezy|lemon squeezy/i],
  ['paypal', /paypal/i],
];
const codeProvider = (src) => CODE_OF.find(([, re]) => re.test(src))?.[0] || null;

// A payment webhook: the file that checks the payment service's signature.
// Lemon Squeezy signs with an HMAC in X-Signature, and PayPal is asked to
// check its own signature (or the code checks it against PayPal's certificate).
const LEMON_HINT = /lemon|order_created|subscription_(created|updated|payment_success)|x-event-name/i;
const HANDLERS = [
  ['stripe', (s) => /\.webhooks\.constructEvent(Async)?\s*\(|['"`]stripe-signature['"`]/i.test(s)],
  ['paddle', (s) => /\.webhooks\.(unmarshal|isSignatureValid)\s*\(|['"`]paddle-signature['"`]/i.test(s)],
  ['polar', (s) => /from\s+['"]@polar-sh\/sdk\/webhooks['"]|\bvalidateEvent\s*\(/.test(s) || (/from\s+['"]@polar-sh\/[\w-]+['"]/.test(s) && /\bWebhooks\s*\(\s*\{/.test(s)) || (/['"]standardwebhooks['"]/.test(s) && /polar/i.test(s))],
  ['lemonsqueezy', (s) => /['"`]x-signature['"`]/i.test(s) && LEMON_HINT.test(s)],
  ['paypal', (s) => /['"`]paypal-transmission-(sig|id|time)['"`]|verify-webhook-signature|\bverifyWebhookSignature\s*\(/i.test(s)],
];
// A webhook route that never checks a signature: anyone can send it a
// "payment succeeded" event. Fetching the event back from Stripe (or PayPal)
// by its id proves it just as well.
const UNSIGNED_ROUTE = /webhook/i;
const FETCHES_EVENT = /\.events\.retrieve\s*\(|\/v1\/notifications\/webhooks-events\/|\bgetEvent\s*\(/;
// The call that checks the signature, per provider.
const SIGNATURE_CALL = {
  stripe: /\.webhooks\.constructEvent(Async)?\s*\(/,
  paddle: /\.webhooks\.(unmarshal|isSignatureValid)\s*\(/,
  polar: /\bvalidateEvent\s*\(|\bWebhooks\s*\(\s*\{|\bnew\s+Webhook\s*\(/,
  lemonsqueezy: /\bcreateHmac\s*\(|\bcrypto\.subtle\.importKey\s*\(/,
  paypal: /verify-webhook-signature|\bverifyWebhookSignature\s*\(|\bcreateVerify\s*\(|\bcrypto\.verify\s*\(/,
};
// Where the body and the signing secret go in that call.
const ARGS = { stripe: { body: 0, secret: 2 }, paddle: { body: 0, secret: 1 }, polar: { body: 0, secret: 2 }, lemonsqueezy: { secret: 1 } };
// PayPal answers SUCCESS or FAILURE; the code has to look.
const PAYPAL_READS = /verification_status[\s\S]{0,120}['"`]SUCCESS['"`]|['"`]SUCCESS['"`][\s\S]{0,120}verification_status|verificationStatus[\s\S]{0,120}['"`]SUCCESS['"`]/;
// An HMAC that's worked out has to be compared with the one that came.
const COMPARES = /\btimingSafeEqual\s*\(|\bcrypto\.subtle\.verify\s*\(|(sig|signature|digest|hash|hmac)\w*\s*[!=]==?|[!=]==?\s*\w*(sig|signature|digest|hash|hmac)/i;
// Ways the raw body is lost before the check, so every real event fails it.
const PARSED_ARG = /^\s*(JSON\.stringify\s*\(|(await\s+)?(req|request)\.json\s*\(\s*\))/;
const RAW_BODY = /express\.raw\s*\(|bodyParser\.raw\s*\(|\braw\s*\(\s*\{\s*type|bodyParser\s*:\s*false|rawBody|\.text\s*\(\s*\)|\.arrayBuffer\s*\(\s*\)|\bbuffer\s*\(\s*req\b|getRawBody|raw-body/;
// The events that mean money came in, per provider.
const EVENT_OF = [
  ['stripe', /checkout\.session\.completed|payment_intent\.succeeded/],
  ['paddle', /transaction\.completed/],
  ['polar', /order\.paid/],
  ['lemonsqueezy', /order_created|subscription_payment_success/],
  ['paypal', /PAYMENT\.CAPTURE\.COMPLETED|CHECKOUT\.ORDER\.(APPROVED|COMPLETED)|BILLING\.SUBSCRIPTION\.ACTIVATED|PAYMENT\.SALE\.COMPLETED/],
];
const PAYMENT_EVENTS = new RegExp(EVENT_OF.map(([, re]) => re.source).join('|'));
const eventProvider = (event) => EVENT_OF.find(([, re]) => re.test(event))?.[0] || null;
export const PAY_NAME = { stripe: 'Stripe', paddle: 'Paddle', polar: 'Polar', lemonsqueezy: 'Lemon Squeezy', paypal: 'PayPal' };
const NAME = PAY_NAME;

// Python and Ruby payment code is read lightly: what a checkout sells, where
// the webhook is and whether it checks Stripe's signature. What it does when
// something fails isn't read, so those checks stay open rather than pass.
const LIGHT_SOURCE = /\.(py|rb)$/i;
const LIGHT_ROUTES = /(^|\/)(urls\.py|routes\.rb)$/;
const LIGHT_HOOK = /@\w+\.(route|post|api_route)\s*\(\s*['"][^'"]*webhook|\bdef\s+\w*webhook\w*\b/i;
const LIGHT_SIGNED = /\bWebhook\.construct_event\s*\(|\bWebhookSignature\.verify_header\b|Webhook::Signature\.verify_header\b/;
const LIGHT_FETCHES = /\bEvent\.retrieve\s*\(/;
const LIGHT_CHECKOUT = /\bcheckout\.Session\.create\b|Checkout::Session\.create\b|\bPaymentIntent\.create\b/;
const LIGHT_SUBSCRIPTION = /\bmode\s*[=:]\s*['"]subscription['"]|\bSubscription\.create\b/;
const LIGHT_ONE_TIME = /\bmode\s*[=:]\s*['"]payment['"]|\bPaymentIntent\.create\b/;
const hashComments = (src) => src.replace(/^\s*#.*$/gm, '');

// What a failure path does.
const RAISES = /\bthrow\b|\bnext\s*\(\s*[A-Za-z_$]|\breject\s*\(|\bprocess\.exit\b/;
const ERROR_STATUS = /\b(status|statusCode|sendStatus|writeHead)\s*(\(\s*|[:=]\s*)[45]\d\d\b|\berror\s*\(\s*[45]\d\d\b|\bResponse\.error\s*\(/;
const REPORTS = /\bcapture(Exception|Message|Error)\s*\(|\bSentry\.\w+\s*\(|\b(bugsnag|Bugsnag|rollbar|Rollbar|honeybadger|Honeybadger|newrelic|Highlight|LogRocket)\.\w+\s*\(|\bnoticeError\s*\(|hooks\.slack\.com|discord(app)?\.com\/api\/webhooks|\b(notify|alert|page|report)[A-Z]\w*\s*\(|\bsend(Alert|Slack|Discord)\w*\s*\(/;
const LOGS = /\b(console|logger|log|logging)\.(error|warn|log|info|debug)\s*\(/;
const SUCCESS_REPLY = /\breceived\s*:\s*true|\bok\s*:\s*true|\bsuccess\s*:\s*true|\bstatus\s*(\(\s*|:\s*)2\d\d\b|\bres\.(json|send|end)\s*\(|Response\.json\s*\(|new\s+Response\s*\(/;
const TRACKERS = /^(@sentry\/|@bugsnag\/|rollbar$|@honeybadger-io\/|@highlight-run\/|newrelic$|dd-trace$|@datadog\/)/;
const TRACKER_NAME = (dep) => (/sentry/.test(dep) ? 'Sentry' : /bugsnag/.test(dep) ? 'Bugsnag' : /rollbar/.test(dep) ? 'Rollbar' : /honeybadger/.test(dep) ? 'Honeybadger' : /highlight/.test(dep) ? 'Highlight' : /newrelic/.test(dep) ? 'New Relic' : 'Datadog');

// Hosts that are the payment service itself.
const OWN_HOSTS = /(^|\.)(stripe\.com|paddle\.com|polar\.sh|lemonsqueezy\.com|paypal\.com)$/;
// …and the same, reached through a setting (PAYPAL_API_URL) or by its path.
// LIFTOFF_CHECKIN_URL is the webhook telling Liftoff it handled an event.
const OWN_SETTING = /stripe|paddle|polar|lemon|paypal|^LIFTOFF_CHECKIN_URL$/i;
const CHECKS_IN = /\bLIFTOFF_CHECKIN_URL\b/;
const OWN_PATH = /verify-webhook-signature|\/v1\/oauth2\/token/;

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
    if (end > 0) out.push({ at: m.index, body: src.slice(open + 1, end), kind: 'catch', tried: triedBefore(src, m.index) });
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

// The body of the try block a catch belongs to, or null.
function triedBefore(src, at) {
  const t = src.lastIndexOf('try', at);
  const open = t < 0 ? -1 : src.indexOf('{', t);
  if (open < 0 || !/^try\s*$/.test(src.slice(t, open))) return null;
  const end = closing(src, open);
  return end > 0 && !src.slice(end + 1, at).trim() ? src.slice(open + 1, end) : null;
}

// A try that only sends an analytics event, whose catch tells the error
// tracker: best effort on purpose. Failing the webhook for it would make
// Stripe redo work that already succeeded.
const TELEMETRY = /\b(posthog|mixpanel|amplitude|segment|analytics|track\w*|capture)\s*[.(]|\.(capture|track|identify)\s*\(/i;
const CORE_WORK = /\.(from|upsert|insert|update|delete|create|save|send)\s*\(|\bprisma\.|\bdb\.|\bsql`|\bstripe\.|\bfetch\s*\(|\baxios\b/;
const bestEffort = (p) => p.kind === 'catch' && p.tried && TELEMETRY.test(p.tried) && !CORE_WORK.test(p.tried) && REPORTS.test(p.body);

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
    if ((!host && who && OWN_SETTING.test(who)) || OWN_PATH.test(first)) continue;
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

// How a webhook checks the payment service's signature: the line it does it
// on, whether a failed check is caught and ignored, whether the body was
// parsed first (the check then fails every real event), the variable that
// holds the signing secret, and a secret written into the code. For PayPal,
// whether the code reads PayPal's answer; for Lemon Squeezy's HMAC, whether
// it's compared with the one that came.
function signatureCheck(src, provider) {
  const re = SIGNATURE_CALL[provider];
  const m = re && src.match(re);
  if (!m) return { line: null };
  const paren = m[0].lastIndexOf('(');
  const open = paren >= 0 ? m.index + paren : -1;
  const end = open >= 0 ? closing(src, open, '(', ')') : -1;
  const args = end > 0 ? splitArgs(src.slice(open + 1, end)) : [];
  const out = { line: lineAt(src, m.index) };
  // Caught and ignored: the check sits in a try whose catch neither stops
  // (return, throw) nor answers an error, so the event is handled anyway.
  for (const t of src.matchAll(/\btry\s*\{/g)) {
    const tryOpen = t.index + t[0].length - 1;
    const tryEnd = closing(src, tryOpen);
    if (tryEnd < 0 || t.index > m.index || tryEnd < m.index) continue;
    const c = src.slice(tryEnd + 1).match(/^\s*catch\s*(\([^)]*\))?\s*\{/);
    if (!c) continue;
    const cOpen = tryEnd + 1 + c[0].length - 1;
    const cEnd = closing(src, cOpen);
    const body = cEnd > 0 ? src.slice(cOpen + 1, cEnd) : '';
    if (!RAISES.test(body) && !ERROR_STATUS.test(body) && !/\breturn\b/.test(body)) out.ignored = lineAt(src, tryEnd + 1);
  }
  const at = ARGS[provider] || {};
  // The body the signature is worked out from: an argument of the call, or
  // what Lemon Squeezy's HMAC is fed with (.update(…)).
  let body = Number.isInteger(at.body) && !/^new\s|Webhooks/.test(m[0]) ? args[at.body] : null;
  if (provider === 'lemonsqueezy') {
    const u = src.slice(m.index).match(/\.update\s*\(/);
    if (u) {
      const uOpen = m.index + u.index + u[0].length - 1;
      const uEnd = closing(src, uOpen, '(', ')');
      if (uEnd > 0) body = splitArgs(src.slice(uOpen + 1, uEnd))[0] || null;
    }
    if (!COMPARES.test(src)) out.uncompared = out.line;
  }
  if (body) {
    const name = (body.match(/^\s*([A-Za-z_$][\w$]*)\s*$/) || [])[1];
    const parsedVar = name && new RegExp(`\\b${name}\\s*=\\s*(await\\s+)?(req|request)\\.json\\s*\\(`).test(src);
    const bodyArg = /^\s*(req|request)\.body\s*$/.test(body) && !RAW_BODY.test(src);
    if (PARSED_ARG.test(body) || parsedVar || bodyArg) out.parsed = out.line;
  }
  // The secret: an argument, Polar's Webhooks({ webhookSecret }), or the
  // webhook id PayPal checks the signature against.
  let secret = (Number.isInteger(at.secret) ? args[at.secret] : '') || '';
  if (/^new\s/.test(m[0])) secret = args[0] || '';
  if (/Webhooks/.test(m[0])) secret = (src.slice(m.index, m.index + 600).match(/\bwebhookSecret\s*:\s*([^,}\n]+)/) || [])[1] || '';
  if (provider === 'paypal') {
    secret = (src.match(/\bwebhook_?[iI]d\s*:\s*([^,}\n]+)/) || [])[1] || '';
    if (/verify-webhook-signature|verifyWebhookSignature/.test(m[0]) && !PAYPAL_READS.test(src)) out.unread = out.line;
  }
  const env = secret.match(/(?:process\.env|import\.meta\.env)\.([A-Z][A-Z0-9_]*)|Deno\.env\.get\(\s*['"]([A-Z][A-Z0-9_]*)/);
  if (env) out.secretEnv = env[1] || env[2];
  const literal = provider !== 'paypal' && /^\s*['"`][^'"`$\s]{8,}['"`]\s*!?\s*$/.test(secret);
  if (literal || /['"`]whsec_[A-Za-z0-9]{8,}/.test(secret) || /['"`](pdl_ntfset_|whsec_|polar_whs_)[A-Za-z0-9_]{8,}/.test(src)) out.inCode = true;
  return out;
}

// A call's arguments, split on the commas at the top level.
function splitArgs(text) {
  const out = [];
  let depth = 0;
  let q = null;
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      cur += ch;
      if (ch === '\\') cur += text[++i] ?? '';
      else if (ch === q) q = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') q = ch;
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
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
  const out = { subscriptions: null, oneTime: false, opensCheckout: null, checkout: false, intents: false, priceData: false, handlers: [], provider: null, providers: [], tracker: null };
  let subs = false;
  let stripe = false;
  const seen = new Set();
  for (const f of sources) {
    const src = get(f);
    if (!src) continue;
    if (PAYMENT_CODE.test(src)) {
      if (SUBSCRIPTION.some((re) => re.test(src)) || RECURRING_PRICE.test(src)) subs = true;
      if (STRIPE_CODE.test(src)) stripe = true;
      for (const [p, re] of CODE_OF) if (re.test(src)) seen.add(p);
      if (ONE_TIME.some((re) => re.test(src))) out.oneTime = true;
      if (PRICE_DATA.test(src)) out.priceData = true;
      if (CHECKOUT.test(src)) out.checkout = true;
      if (INTENTS.test(src)) out.intents = true;
      let open = src.match(OPENS_CHECKOUT);
      for (const [p, re, hint] of OPENS_OTHER) {
        if (open) break;
        const o = hint.test(src) && src.match(re);
        if (o) open = Object.assign(o, { provider: p });
      }
      if (open && !out.opensCheckout) out.opensCheckout = { file: f, line: lineAt(src, open.index), provider: open.provider || 'stripe' };
    }
    const signed = HANDLERS.find(([, is]) => is(src));
    if (signed) {
      const provider = signed[0];
      // The check can sit in a helper the webhook imports.
      let check = { ...signatureCheck(src, provider), file: f };
      if (!check.line) {
        for (const i of importsOf(src, f, known)) {
          const c = SOURCE.test(i) && get(i) ? signatureCheck(get(i), provider) : null;
          if (c?.line) {
            check = { ...c, file: i };
            break;
          }
        }
      }
      out.handlers.push({ file: f, provider, signed: true, check, hmac: /createHmac\s*\(|timingSafeEqual\s*\(|crypto\.subtle\.verify\s*\(/.test(src) });
    } else if (UNSIGNED_ROUTE.test(f) && PAYMENT_EVENTS.test(src)) {
      const event = src.match(PAYMENT_EVENTS);
      const fetched = FETCHES_EVENT.test(src);
      out.handlers.push({ file: f, provider: eventProvider(event[0]) || codeProvider(src), signed: fetched, fetched, line: lineAt(src, event.index), event: event[0] });
    }
  }
  for (const f of [...known].filter((x) => LIGHT_SOURCE.test(x) && !NOT_SHIPPED.test(x)).slice(0, MAX_FILES)) {
    const raw = read(root, f);
    if (!raw || !PAYMENT_CODE.test(raw)) continue;
    const src = hashComments(raw);
    if (LIGHT_SUBSCRIPTION.test(src)) subs = true;
    if (STRIPE_CODE.test(src)) stripe = true;
    if (LIGHT_ONE_TIME.test(src)) out.oneTime = true;
    const open = src.match(LIGHT_CHECKOUT);
    if (open) {
      out.checkout = true;
      out.opensCheckout ||= { file: f, line: lineAt(src, open.index) };
    }
    const hook = src.match(LIGHT_HOOK) || (/webhook/i.test(f) && src.match(/\bdef\s+\w+/));
    if (!hook || LIGHT_ROUTES.test(f) || !STRIPE_CODE.test(src)) continue;
    const sig = src.match(LIGHT_SIGNED);
    const event = src.match(PAYMENT_EVENTS);
    out.handlers.push({ file: f, provider: 'stripe', light: true, signed: !!sig || LIGHT_FETCHES.test(src), fetched: !sig && LIGHT_FETCHES.test(src), check: sig ? { line: lineAt(src, sig.index) } : null, line: lineAt(src, hook.index), event: event ? event[0] : 'payment events' });
  }
  out.subscriptions = subs ? true : out.oneTime ? false : null;
  out.provider = out.handlers.find((h) => h.provider)?.provider || (stripe ? 'stripe' : null) || CODE_OF.map(([p]) => p).find((p) => seen.has(p)) || null;
  // Every payment service the code talks to, its webhooks' first.
  out.providers = [...new Set([...out.handlers.map((h) => h.provider).filter(Boolean), ...CODE_OF.map(([p]) => p).filter((p) => seen.has(p))])];
  const tracker = packageDeps(root).find((d) => TRACKERS.test(d));
  out.tracker = tracker ? TRACKER_NAME(tracker) : null;

  // The webhook and what it imports, one level down.
  const handlerFiles = new Set(out.handlers.filter((h) => !h.light).map((h) => h.file));
  const path1 = new Set(handlerFiles);
  for (const f of handlerFiles) for (const i of importsOf(get(f) || '', f, known)) if (SOURCE.test(i)) path1.add(i);
  out.paths = [...path1];
  out.swallowed = []; // failure paths that carry on
  out.logged = []; // …and only write to the log
  out.silent = []; // …and say nothing at all
  out.reported = []; // calls that tell someone (error tracking, Slack, Discord)
  out.checkIn = null;
  out.calls = [];
  out.dropped = [];
  for (const f of path1) {
    const src = get(f);
    if (!src) continue;
    const isHandler = handlerFiles.has(f);
    for (const p of failurePaths(src)) {
      if (!swallows(p, isHandler) || bestEffort(p)) continue;
      const where = { file: f, line: lineAt(src, p.at), kind: p.kind };
      out.swallowed.push(where);
      if (REPORTS.test(p.body)) continue;
      if (LOGS.test(p.body) || /^\s*console\.\w+\s*$/.test(p.body)) out.logged.push(where);
      else out.silent.push(where);
    }
    const tell = src.match(REPORTS);
    if (tell) out.reported.push({ file: f, line: lineAt(src, tell.index) });
    // The webhook tells Liftoff each event it handled (Liftoff Cloud's event copies).
    const ci = src.match(CHECKS_IN);
    if (ci && !out.checkIn) out.checkIn = { file: f, line: lineAt(src, ci.index) };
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
    if (m.opensCheckout) add('pay-hook-found', false, `the code opens a checkout (${at(m.opensCheckout)}) but nothing handles ${NAME[m.opensCheckout.provider] || who}'s webhook, so an order is lost if the buyer closes the tab after paying`);
    return findings;
  }
  add('pay-hook-found', true, `${handler.file} handles ${NAME[handler.provider] || who}'s events`);
  // Python and Ruby webhooks: only the signature is read (see LIGHT_SOURCE).
  const light = m.handlers.every((h) => h.light);

  if (!light) {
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
  }

  // Only the payment service can say a payment happened: an event without
  // its signature could come from anyone.
  const open = m.handlers.filter((h) => !h.signed);
  const checks = m.handlers.filter((h) => h.check?.line);
  const first = (key) => checks.find((h) => h.check[key]);
  const ignored = first('ignored');
  const parsed = first('parsed');
  const inCode = first('inCode');
  const unread = first('unread');
  const uncompared = first('uncompared');
  const whose = (h) => NAME[h.provider] || who;
  const where = (h, line = h.check.line) => `${h.check.file || h.file}:${line}`;
  if (open.length) add('pay-hook-signed', false, `${open[0].file}:${open[0].line} handles ${open[0].event} but never checks ${whose(open[0])}'s signature, so anyone could send a fake payment`);
  else if (ignored) add('pay-hook-signed', false, `${where(ignored, ignored.check.ignored)} catches a failed signature check and carries on, so a fake event still gets through`);
  else if (unread) add('pay-hook-signed', false, `${where(unread, unread.check.unread)} asks PayPal to check the signature but never reads its answer (verification_status SUCCESS), so a fake event still gets through`);
  else if (uncompared) add('pay-hook-signed', false, `${where(uncompared, uncompared.check.uncompared)} works out Lemon Squeezy's signature but never compares it with X-Signature, so a fake event still gets through`);
  else if (parsed) add('pay-hook-signed', false, `${where(parsed, parsed.check.parsed)} checks the signature on the parsed body, so every real ${whose(parsed)} event fails: pass the raw body`);
  else if (inCode) add('pay-hook-signed', false, `the webhook's signing secret is written in ${inCode.check.file || inCode.file}: keep it in an environment variable`);
  else if (checks.length) add('pay-hook-signed', true, `${where(checks[0])} checks ${whose(checks[0])}'s signature and refuses events that fail it`);
  else if (m.handlers.some((h) => h.fetched)) {
    const h = m.handlers.find((x) => x.fetched);
    add('pay-hook-signed', true, `${h.file} fetches each event back from ${whose(h)} before trusting it`);
  } else if (m.handlers.some((h) => h.hmac)) add('pay-hook-signed', true, `${m.handlers.find((h) => h.hmac).file} checks ${whose(m.handlers.find((h) => h.hmac))}'s signature itself`);
  return findings;
}

// What the payment code sells: 'orders' (one-time, like a shop or a bakery),
// 'subscriptions', or null when the code doesn't say.
export function sellsIn(root, files) {
  try {
    const subs = readMoney(root, files).subscriptions;
    return subs === true ? 'subscriptions' : subs === false ? 'orders' : null;
  } catch {
    return null;
  }
}

export function moneyScan(root, files, opts) {
  return checksFrom(readMoney(root, files), opts);
}
