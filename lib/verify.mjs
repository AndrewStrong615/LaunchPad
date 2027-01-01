// `liftoff verify`: checks readiness items against the real services instead
// of trusting what was ticked. Each check returns
//   { id, ok: true | false | null, detail }
// where null means "couldn't check" (no live URL, account not connected, setting
// missing). Passing checks are ticked as verified; failing ones are unticked,
// so the checklist never claims something that isn't true.
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import { execFileSync } from 'node:child_process';
import { secretScan } from './scan.mjs';
import { ACCOUNTS, CHECKLIST, checklistFor, usesOf } from './catalog.mjs';
import { googleToken, serviceAccount } from './google.mjs';
import { featuresOf, knownFeatures } from './profile.mjs';
import { lightlyRead } from './detect.mjs';
import { LIVE_CHECKS, onSite } from './state.mjs';
import { PAY_NAME, moneyScan, readMoney } from './money.mjs';
import { dayOf, once, repoOf, supabaseRef, supabaseRefMissing } from './check-kit.mjs';
import { asCheck, cleanUrl, fileReader, howChecked, proofFor, recorder } from './evidence.mjs';
import { CODE_CHECKS } from './checks-code.mjs';
import { SITE_CHECKS } from './checks-site.mjs';
import { SERVICE_CHECKS, authOf, hostingOf, lastPurchaseTest, sentryRules } from './checks-services.mjs';
import { STORE_CHECKS } from './checks-stores.mjs';
import { SECURITY_CHECKS } from './checks-security.mjs';

// Addresses a host gives every app: they point at the host, but they aren't the
// owner's own domain.
const PLATFORM_HOSTS = /\.(vercel\.app|pages\.dev|workers\.dev|netlify\.app|onrender\.com|fly\.dev|herokuapp\.com|github\.io|gitlab\.io|web\.app|firebaseapp\.com|railway\.app|replit\.app|repl\.co|lovable\.app|lovableproject\.com|bolt\.host|surge\.sh|azurestaticapps\.net|amplifyapp\.com|deno\.dev|glitch\.me)$/;

const skip = (id, detail) => ({ id, ok: null, detail });
const pass = (id, detail) => ({ id, ok: true, detail });
const fail = (id, detail) => ({ id, ok: false, detail });
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// Test and sandbox keys are what the purchase test needs, so before launch
// they aren't a failure: pay-live just isn't done yet.
const NOT_LIVE_YET = 'fine until launch, since the purchase test needs it. Swap in the live key when you go live';
// How long Stripe gets to deliver an event before pay-delivery counts it as failed.
export const DELIVERY_GRACE_MS = 15 * 60_000;

const hostOf = (u) => {
  try {
    return new URL(u).hostname;
  } catch {
    return null;
  }
};

// Web apps that take payments through Stripe have their purchase flow proven
// from Stripe's own records (the pay-e2e check below), so Claude can't tick
// it by hand. Apps that sell through the app stores, Paddle or Lemon Squeezy
// still record their own test run until Liftoff can check those. An app that
// takes no payments (lib/profile.mjs) has no purchase flow to prove, even
// when Stripe is connected for another app.
export function purchaseProvenByStripe(state, { stripeConnected = false, uses = null } = {}) {
  if (!(state.platforms || []).includes('web') || !knownFeatures(state).payments) return false;
  const provider = state.steps?.payments?.provider;
  if (provider) return /stripe/i.test(provider);
  // The code sells through another provider (or the user named their own).
  const seller = uses?.payments || OTHER_SELLERS.find((p) => (state.payments || []).includes(p));
  if (seller && seller !== 'stripe' && !(state.payments || []).includes('stripe')) return false;
  return stripeConnected;
}
const OTHER_SELLERS = ['paddle', 'polar', 'lemonsqueezy', 'paypal'];
// The payment services Liftoff has checks for, and the ones whose API shows
// what they couldn't deliver to the app's webhook.
const SELLERS = ['stripe', 'paddle', 'polar', 'lemonsqueezy', 'paypal'];
export const DELIVERY_SELLERS = ['stripe', 'paddle', 'polar'];

// The payment service Liftoff can ask, every hour, about events it couldn't
// deliver to this app's webhook: Stripe as before, or Paddle or Polar when
// the app sells through them and they're connected, or Lemon Squeezy or
// PayPal once Liftoff gets copies of their events. `connected(id)` says
// whether an account is. null when there's none.
export function deliverySeller(state, { uses = null, connected = () => false } = {}) {
  if (sellsWithStripe(state, { stripeConnected: !!connected('stripe') })) return 'stripe';
  if (!(state.platforms || []).includes('web') || !knownFeatures(state).payments) return null;
  const p = (uses || usesOf(state)).payments;
  if (COPY_SELLERS.includes(p)) return state.deliveryCopy?.provider === p && connected(p) ? p : null;
  return (p === 'paddle' || p === 'polar') && connected(p) ? p : null;
}
const HOSTED = new Set(['host-env', 'host-previews', 'ci-deploy']);

// A web app that takes payments through Stripe: the payments step says so,
// the code uses Stripe, or (before either) Stripe is connected.
export function sellsWithStripe(state, { stripeConnected = false, uses = null } = {}) {
  if (purchaseProvenByStripe(state, { stripeConnected, uses })) return true;
  return (state.platforms || []).includes('web') && knownFeatures(state).payments && !state.steps?.payments?.provider && (state.payments || []).includes('stripe');
}

// Checks that ask the service the app uses for a category (usesOf in
// lib/catalog.mjs). A category nobody named falls back to the default, as
// before: Stripe, Supabase, Resend.
const DEFAULT_USE = { payments: 'stripe', database: 'supabase', email: 'resend', crashes: 'sentry' };
const BY_PROVIDER = {
  'pay-sdk': { cat: 'payments', on: ['stripe', 'paddle', 'polar', 'lemonsqueezy', 'paypal', 'revenuecat'] },
  'pay-portal': { cat: 'payments', on: ['stripe', 'paddle', 'polar', 'lemonsqueezy', 'paypal', 'revenuecat'] },
  'email-flows': { cat: 'email', on: ['resend', 'postmark', 'sendgrid'] },
  'crash-sourcemaps': { cat: 'crashes', on: ['sentry'] },
  'pay-products': { cat: 'payments', on: ['stripe', 'paddle', 'polar', 'lemonsqueezy', 'paypal'] },
  'pay-webhook': { cat: 'payments', on: ['stripe', 'paddle', 'polar', 'lemonsqueezy', 'paypal'] },
  'pay-live': { cat: 'payments', on: SELLERS },
  'pay-delivery': { cat: 'payments', on: DELIVERY_SELLERS },
  'sec-rls': { cat: 'database', on: ['supabase', 'firebase'] },
  'sec-backup': { cat: 'database', on: ['supabase', 'neon'] },
};

// Whether Liftoff can prove this item for this app. Items it can prove are
// never ticked by hand; items it can't (a service it has no check for, like
// the user's own) are ticked by whoever tested them and show as reported.
// `browser`: Liftoff's own test browser can run the purchase test (Liftoff
// Cloud), which proves sign-up and that Pro locks again after a cancel.
export function canProve(state, id, { uses = usesOf(state), stripeConnected = false, browser = false } = {}) {
  if (!VERIFIABLE.includes(id)) return false;
  const web = (state.platforms || []).includes('web');
  const tested = browser && sellsWithStripe(state, { stripeConnected, uses });
  // Read from the host's own records: Vercel and Netlify.
  if (HOSTED.has(id)) return ['vercel', 'netlify'].includes(hostingOf(state, uses));
  if (id === 'auth-signin') return tested || !!authOf(state, uses);
  if (id === 'pay-entitlement') return tested;
  if (id === 'pay-alerts') return web;
  if (id === 'mon-alerts') return web || !!state.liveUrl;
  // Lemon Squeezy and PayPal: proven from Liftoff's copies of their events, once on.
  const copied = (p) => COPY_SELLERS.includes(p) && state.deliveryCopy?.provider === p;
  if (id === 'pay-e2e') {
    const p = uses.payments || 'stripe';
    // Code that sells through Stripe counts before Stripe is connected: the
    // purchase is still proven from Stripe's records, once it is.
    if (p === 'stripe') return sellsWithStripe(state, { stripeConnected, uses });
    return web && !!knownFeatures(state).payments && (p === 'paddle' || p === 'polar' || copied(p));
  }
  if (id === 'pay-delivery' && copied(uses.payments)) return true;
  const rule = BY_PROVIDER[id];
  return !rule || rule.on.includes(uses[rule.cat] || DEFAULT_USE[rule.cat]);
}

// Where the app runs: its live URL, its web deploys and the preview the
// purchase flow test ran against.
export function appHosts(state) {
  const urls = [state.liveUrl, state.config?.['preview.url'], ...(state.deploys || []).filter((d) => d.platform === 'web').map((d) => d.url)];
  return new Set(urls.map((u) => u && hostOf(u)).filter(Boolean));
}

// A host belongs to the app when it is one of the app's hosts, a subdomain of
// one (Cloudflare Pages previews), or a preview of the same project on the
// same platform: my-app-git-main-me.vercel.app and my-app-3fa9c1-me.vercel.app
// for my-app.vercel.app, deploy-preview-4--my-app.netlify.app for my-app.netlify.app.
export function sameApp(host, known) {
  if (!host) return false;
  if (host === known || host.endsWith(`.${known}`)) return true;
  const [label, ...rest] = host.split('.');
  const [knownLabel, ...knownRest] = known.split('.');
  const domain = rest.join('.');
  if (domain !== knownRest.join('.') || !PLATFORM_HOSTS.test(host)) return false;
  const project = knownLabel.replace(/-git-.*$/, '');
  if (domain === 'vercel.app') return label.startsWith(`${project}-`);
  if (domain === 'netlify.app') return label.endsWith(`--${project}`);
  return false;
}

const listensFor = (endpoint, type) => endpoint.status === 'enabled' && ['*', type].some((t) => (endpoint.enabled_events || []).includes(t));

async function get(ctx, url, opts = {}) {
  const res = await ctx.fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(ctx.timeout), ...opts });
  return res;
}

async function json(ctx, url, headers, opts = {}) {
  const res = await ctx.fetch(url, { headers, signal: AbortSignal.timeout(ctx.timeout), ...opts });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

const bearer = (key) => ({ authorization: `Bearer ${key}` });
const short = (id) => (id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id);
const liveHost = (ctx) => (ctx.liveUrl ? hostOf(ctx.liveUrl) : null);
const nameOf = (ctx, id) => ctx.names?.[id] || ACCOUNTS[id]?.label || id;
const useOf = (ctx, cat) => ctx.uses[cat] || DEFAULT_USE[cat];
// Where a payment service's API doesn't show something, say so plainly
// instead of the general "can't check yet".
const CANT = {
  'pay-delivery': {
    lemonsqueezy: "Lemon Squeezy doesn't share webhook deliveries, so Liftoff can't check this: watch its webhook page",
    paypal: "PayPal doesn't share webhook deliveries, so Liftoff can't check this: see Webhooks Events in PayPal",
  },
  'pay-e2e': {
    lemonsqueezy: "Lemon Squeezy doesn't share webhook deliveries, so Liftoff can't prove a test purchase reached the app: tick it once tested",
    paypal: "PayPal doesn't share webhook deliveries, so Liftoff can't prove a test purchase reached the app: tick it once tested",
  },
};
// Liftoff Cloud can get a copy of each event instead (cloud/lib/copies.mjs).
const CANT_YET = {
  'pay-delivery': (n) => `${n} doesn't share webhook deliveries, so Liftoff can't check this on its own`,
  'pay-e2e': (n) => `${n} doesn't share webhook deliveries, so Liftoff can't prove a test purchase on its own`,
};
const cantCheck = (ctx, id, provider) => skip(id, (ctx.copies && COPY_SELLERS.includes(provider) && CANT_YET[id]?.(nameOf(ctx, provider)))
  || CANT[id]?.[provider] || `Liftoff can't check ${nameOf(ctx, provider)} for this yet; tick it once it's tested`);

// ---------- event copies: Lemon Squeezy and PayPal ----------
// Neither shares how its webhook deliveries went. Liftoff Cloud adds its own
// webhook to get a copy of each event, and the app's webhook tells Liftoff
// each one it handled (LIFTOFF_CHECKIN_URL). An event Liftoff got a copy of
// that the app never checked in for didn't reach it. ctx.copies holds the
// record per provider: { at, mode, copies: [{ key, type, at, test }], handled: [{ key, at }] }.
export const COPY_SELLERS = ['lemonsqueezy', 'paypal'];
const BOUGHT = {
  lemonsqueezy: ['order_created', 'subscription_created'],
  paypal: ['PAYMENT.CAPTURE.COMPLETED', 'CHECKOUT.ORDER.COMPLETED', 'PAYMENT.SALE.COMPLETED', 'BILLING.SUBSCRIPTION.ACTIVATED'],
};
const SUBSCRIBED = { lemonsqueezy: 'subscription_created', paypal: 'BILLING.SUBSCRIPTION.ACTIVATED' };
const ENDED = { lemonsqueezy: ['subscription_cancelled', 'subscription_expired'], paypal: ['BILLING.SUBSCRIPTION.CANCELLED', 'BILLING.SUBSCRIPTION.EXPIRED'] };
const RESEND = { lemonsqueezy: 'from the webhook page in Lemon Squeezy', paypal: 'from Webhooks Events in PayPal' };

// The event types the app's webhook handles: the ones its code names. A
// webhook that names none handles them all.
function copiesCounted(ctx, p, log) {
  const src = moneyOf(ctx).handlers.filter((h) => h.provider === p).map((h) => repoOf(ctx).src.get(h.file) || '').join('\n');
  const named = (t) => !!t && src.includes(t);
  const any = log.copies.some((c) => named(c.type));
  return (c) => !any || named(c.type);
}

function copyDelivery(ctx, id, p) {
  const log = ctx.copies?.[p];
  if (!log) return cantCheck(ctx, id, p);
  const name = nameOf(ctx, p);
  const since = Math.max(Date.parse(log.at) || 0, ctx.now - 7 * 86_400_000);
  const settled = ctx.now - DELIVERY_GRACE_MS;
  const counts = copiesCounted(ctx, p, log);
  const copies = log.copies.filter((c) => Date.parse(c.at) >= since && counts(c));
  const handled = new Set(log.handled.map((h) => h.key));
  const due = copies.filter((c) => Date.parse(c.at) <= settled);
  const missed = due.filter((c) => !handled.has(c.key));
  const checkIn = moneyOf(ctx).checkIn;
  const from = dayOf(since);
  const proof = [{ kind: 'note', looked: true, text: `Liftoff's own ${name} webhook got ${count(copies.length, 'copy', 'copies')} of payment events since ${from}; the app checked in for ${due.length - missed.length} of the ${due.length} older than 15 minutes` }];
  const result = (r) => ({ ...r, proof });
  const where = checkIn ? ` (${checkIn.file}:${checkIn.line})` : '';
  if (missed.length && !log.handled.length) {
    return result(fail(id, checkIn
      ? `${count(missed.length, 'event')} from ${name} since ${from}, but the webhook never checked in${where}: set LIFTOFF_CHECKIN_URL on your host and redeploy`
      : `the webhook doesn't tell Liftoff which events it handled: add the check-in line from the Live tab, then set LIFTOFF_CHECKIN_URL on your host`));
  }
  if (missed.length) {
    return result(fail(id, `${count(missed.length, 'payment event')} ${name} sent since ${dayOf(Math.min(...missed.map((c) => Date.parse(c.at))))} didn't reach the app: ${missed.length === 1 ? missed[0].type : [...new Set(missed.map((c) => c.type))].join(', ')}. Resend ${missed.length === 1 ? 'it' : 'them'} ${RESEND[p]} once the webhook is fixed.`));
  }
  if (!checkIn && !log.handled.length) return result(skip(id, `the webhook doesn't tell Liftoff which events it handled yet: add the check-in line from the Live tab`));
  return result(pass(id, due.length
    ? `every payment event ${name} sent since ${from} reached the app (${count(due.length, 'event')})`
    : `no payment events from ${name} since ${from} yet; Liftoff gets a copy of each one and checks it reached the app`));
}

// A test purchase whose event reached the app, and for a plan, its
// cancellation too: from the same copies and check-ins.
function copyE2e(ctx, id, p) {
  const log = ctx.copies?.[p];
  if (!log) return cantCheck(ctx, id, p);
  const name = nameOf(ctx, p);
  // Test and live webhooks are separate: only a test one gets test purchases.
  if (log.mode !== (p === 'paypal' ? 'sandbox' : 'test')) return skip(id, `checked with ${p === 'paypal' ? 'PayPal sandbox keys' : 'a Lemon Squeezy test-mode webhook'} only; the last result stands`);
  const since = ctx.now - 30 * 86_400_000;
  const handled = new Set(log.handled.map((h) => h.key));
  const recent = log.copies.filter((c) => Date.parse(c.at) >= since && (p !== 'lemonsqueezy' || c.test));
  const buys = recent.filter((c) => BOUGHT[p].includes(c.type));
  if (!buys.length) return noPurchase(ctx, id, `test purchase through ${name}`, '');
  let problem = null;
  for (const b of buys.slice().reverse()) {
    const what = `the test purchase on ${dayOf(b.at)}`;
    if (!handled.has(b.key)) {
      problem ||= fail(id, `${what} (${b.type}) didn't reach the app: its webhook never checked in for it`);
      continue;
    }
    if (b.type !== SUBSCRIBED[p]) return pass(id, `${what} reached the app (${b.type})`);
    const ended = recent.filter((c) => ENDED[p].includes(c.type) && Date.parse(c.at) >= Date.parse(b.at));
    if (!ended.length) {
      problem ||= skip(id, `${what} reached the app, but the test plan wasn't cancelled yet: cancel it so Liftoff sees Pro lock again`);
      continue;
    }
    if (!ended.some((c) => handled.has(c.key))) {
      problem ||= fail(id, `${what} reached the app, but its cancellation (${ended[0].type}) didn't`);
      continue;
    }
    return pass(id, `${what} reached the app, and its cancellation too`);
  }
  return problem;
}

// Which of the account's webhooks is this app's: the one at the live
// address, else at another of its addresses (a preview). With no address
// yet, one can't be told from another app's on the same account, so none is
// picked and the check waits. `what` names them: "Stripe webhook".
function appWebhook(ctx, id, list, what, urlOf = (e) => e.url) {
  const live = liveHost(ctx);
  const hosts = live ? new Set([live]) : appHosts(ctx.state);
  const where = [...hosts].join(' or ');
  if (!list.length) return { miss: fail(id, `no ${what}`) };
  const match = live ? list.find((e) => hostOf(urlOf(e)) === live) : list.find((e) => [...hosts].some((k) => sameApp(hostOf(urlOf(e)), k)));
  if (match) return { match };
  if (!hosts.size) return { miss: skip(id, `${count(list.length, what)} on the account: add the live address so Liftoff can tell which is this app's`) };
  return { miss: fail(id, `no ${what} points at ${where}`) };
}

// Before the app has an address, a purchase on the account can't be told
// from another app's, so none counts.
const NO_ADDRESS = 'add the live address first: Liftoff matches test purchases to the app by its address';

// A webhook route that takes an unsigned request would believe anyone.
async function rejectsUnsigned(ctx, id, url, who) {
  const res = await ctx.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(ctx.timeout) });
  const shown = cleanUrl(url);
  if (res.status === 404 || res.status === 405) return fail(id, `${shown} answered ${res.status}: route missing`);
  if (res.ok) return fail(id, `${shown} accepted an unsigned request: verify the ${who} signature`);
  return pass(id, `${shown} exists and rejects unsigned requests (${res.status})`);
}

// The live site's home page and its own scripts, fetched once: [{ text, where }].
function siteTexts(ctx) {
  return once(ctx.memo, 'siteTexts', async () => {
    const out = [];
    const res = await ctx.fetch(ctx.liveUrl, { redirect: 'follow', signal: AbortSignal.timeout(ctx.timeout) });
    if (!res.ok) return out;
    const html = (await res.text()).slice(0, 2_000_000);
    out.push({ text: html, where: 'the home page' });
    const base = res.url || ctx.liveUrl;
    const srcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => {
      try {
        return new URL(m[1], base).href;
      } catch {
        return null;
      }
    }).filter((s) => s && sameApp(hostOf(s), hostOf(base))).slice(0, 12);
    for (const s of srcs) {
      try {
        const r = await ctx.fetch(s, { redirect: 'follow', signal: AbortSignal.timeout(ctx.timeout) });
        if (r.ok) out.push({ text: (await r.text()).slice(0, 3_000_000), where: new URL(s).pathname });
      } catch {}
    }
    return out;
  });
}

// Stripe publishable keys the live site loads: { test, live }, each
// { key (masked), where }. Reads the home page and its own scripts.
const PUBLISHABLE = /\bpk_(test|live)_[A-Za-z0-9]{10,}/g;
async function publishableKeys(ctx) {
  const out = {};
  for (const { text, where } of await siteTexts(ctx)) {
    for (const m of String(text).matchAll(PUBLISHABLE)) out[m[1]] ||= { key: `pk_${m[1]}_…`, where };
  }
  return out;
}

// What a sandbox looks like on the live site, for the other payment
// services: Paddle.js set to the sandbox (or a test_ client-side token), a
// Polar sandbox checkout, PayPal's sandbox client id. { fail } when it's
// there, { unsure } when the site's PayPal client id isn't the one Liftoff
// holds, null when nothing points at a sandbox.
async function siteSandbox(ctx, p) {
  for (const { text, where } of await siteTexts(ctx)) {
    if (p === 'paddle' && /paddle/i.test(text)) {
      const m = text.match(/Environment\.set\(\s*['"]sandbox['"]\s*\)|\benvironment\s*:\s*['"]sandbox['"]|['"]test_[a-f0-9]{24,}['"]/);
      if (m) return { fail: `the live site still opens Paddle's sandbox (${/test_/.test(m[0]) ? 'a test_… token' : 'sandbox setting'} in ${where}): set the live client-side token on your host and redeploy` };
    }
    if (p === 'polar' && /\bsandbox(-api)?\.polar\.sh\b/.test(text)) return { fail: `the live site still links to Polar's sandbox (sandbox.polar.sh in ${where}): use the live checkout link` };
    if (p === 'paypal' && /paypal/i.test(text)) {
      const ids = [...text.matchAll(/paypal\.com\/sdk\/js\?[^"'\s<>]*?client-id=([\w-]+)|\bclient-?[iI]d["']?\s*[:=]\s*["'](sb|A[\w-]{20,})["']/g)].map((m) => m[1] || m[2]);
      if (ids.includes('sb')) return { fail: `the live site still loads PayPal's sandbox (client-id=sb in ${where}): set the live client id on your host and redeploy` };
      const mine = ctx.env.PAYPAL_CLIENT_ID;
      const other = ids.find((i) => i !== mine);
      if (other && !ids.includes(mine)) return { unsure: `the live site loads PayPal with another client id (${other.slice(0, 4)}… in ${where}): Liftoff can't tell if it's the live one` };
    }
  }
  return null;
}

// Sandbox wired into the code with no live choice next to it: Paddle's
// Environment.sandbox, Polar's server: 'sandbox', PayPal's sandbox API.
// A file that picks one or the other (a setting) is the host's call.
const CODE_SANDBOX = {
  paddle: { re: /\benvironment\s*:\s*(Environment\.sandbox\b|['"]sandbox['"])|Paddle\.Environment\.set\(\s*['"]sandbox['"]\s*\)/, live: /Environment\.production\b|['"]production['"]/, hint: /paddle/i },
  polar: { re: /\bserver\s*:\s*['"]sandbox['"]/, live: /['"]production['"]/, hint: /polar/i },
  paypal: { re: /\b(api-m|api)\.sandbox\.paypal\.com\b|\bEnvironment\.Sandbox\b|\bSandboxEnvironment\s*\(/, live: /\b(api-m|api)\.paypal\.com\b|\bEnvironment\.Production\b|\bLiveEnvironment\s*\(/, hint: /paypal/i },
};
function sandboxInCode(ctx, p) {
  const rule = CODE_SANDBOX[p];
  if (!rule) return null;
  const repo = repoOf(ctx);
  for (const f of repo.find(rule.re)) {
    const text = repo.read(f);
    if (!rule.hint.test(text) || rule.live.test(text)) continue;
    return repo.where(f, rule.re);
  }
  return null;
}

// Live mode, for Paddle, Polar, Lemon Squeezy and PayPal: the code doesn't
// pin the sandbox, a live webhook points at the live address (sandbox and
// live webhooks are separate, each with its own secret), and the live site
// doesn't open the sandbox. `urls` are the live account's webhook addresses.
async function liveMode(ctx, id, p, urls, said) {
  const name = PAY_NAME[p];
  const code = sandboxInCode(ctx, p);
  if (code) return fail(id, `${code} uses ${name}'s sandbox, so the live app takes no real payments: pick it with a setting on your host`);
  const live = liveHost(ctx);
  if (!live) return pass(id, said);
  if (!urls.some((u) => sameApp(hostOf(u), live) || hostOf(u)?.endsWith(`.${live.replace(/^www\./, '')}`))) return fail(id, `no live ${name} webhook points at ${live}: sandbox and live webhooks are separate, each with its own secret`);
  const site = await siteSandbox(ctx, p);
  if (site?.fail) return fail(id, site.fail);
  if (site?.unsure) return skip(id, site.unsure);
  return pass(id, `${said}, and a live webhook points at ${live}`);
}

// No test purchase to judge: a proof from the last 30 days still stands.
function noPurchase(ctx, id, what, where) {
  const prev = ctx.state.checklist?.[id];
  if (prev?.by === 'verified' && prev.at) return skip(id, `no ${what}${where} in the last 30 days; last proven ${prev.at.slice(0, 10)}`);
  return fail(id, `no ${what}${where} in the last 30 days: run the purchase flow test`);
}

// ---------- payments through Paddle, Polar, Lemon Squeezy and PayPal ----------

const PADDLE_LIVE = 'https://api.paddle.com';
const PADDLE_SANDBOX = 'https://sandbox-api.paddle.com';
const POLAR_LIVE = 'https://api.polar.sh';
const POLAR_SANDBOX = 'https://sandbox-api.polar.sh';
const LEMON = 'https://api.lemonsqueezy.com/v1';
const PAYPAL_LIVE = 'https://api-m.paypal.com';
const PAYPAL_SANDBOX = 'https://api-m.sandbox.paypal.com';

// PayPal hands out an access token for the client id and secret, on the live
// host or the sandbox one: whichever takes them says which they are.
function paypalAuth(ctx) {
  return once(ctx.memo, 'paypal token', async () => {
    const basic = `Basic ${Buffer.from(`${ctx.env.PAYPAL_CLIENT_ID}:${ctx.env.PAYPAL_CLIENT_SECRET}`).toString('base64')}`;
    const order = ctx.modes?.paypal === 'sandbox' ? [PAYPAL_SANDBOX, PAYPAL_LIVE] : [PAYPAL_LIVE, PAYPAL_SANDBOX];
    for (const base of order) {
      const res = await ctx.fetch(`${base}/v1/oauth2/token`, { method: 'POST', headers: { authorization: basic, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: 'grant_type=client_credentials', signal: AbortSignal.timeout(ctx.timeout) });
      if (res.ok) return { base, headers: bearer((await res.json()).access_token) };
      if (res.status !== 401) throw new Error(`${hostOf(base)} answered ${res.status}`);
    }
    throw new Error("PayPal turned the client id and secret down on both live and sandbox");
  });
}

// What the code sells through PayPal: subscriptions (plans) or orders.
function paypalSells(ctx) {
  return once(ctx.memo, 'paypal sells', async () => {
    const repo = repoOf(ctx);
    return {
      subscriptions: repo.find(/\/v1\/billing\/subscriptions|\bcreateSubscription\s*[:(]|BILLING\.SUBSCRIPTION|intent=subscription/).length > 0,
      orders: repo.find(/\/v2\/checkout\/orders|\bcreateOrder\s*[:(]|OrdersCreateRequest|ordersController|purchase_units|purchaseUnits/).length > 0,
    };
  });
}

// Payment events a payment service couldn't deliver, one line:
// "transaction.completed ×2, subscription.updated".
const byType = (types) => {
  const n = {};
  for (const t of types) n[t] = (n[t] || 0) + 1;
  return Object.entries(n).sort((a, b) => b[1] - a[1]).map(([t, k]) => (k > 1 ? `${t} ×${k}` : t)).join(', ');
};
// Which of the account's webhooks are this app's, for the delivery checks:
// { mine } or { wait } (a skip) while there's no address or none points here.
function deliveryHooks(ctx, id, list, what, urlOf) {
  const hosts = appHosts(ctx.state);
  if (!hosts.size) return { wait: skip(id, list.length ? `add the live address so Liftoff can tell which ${what} is this app's` : `no ${what} yet`) };
  const mine = list.filter((e) => [...hosts].some((k) => sameApp(hostOf(urlOf(e)), k)));
  if (!mine.length) return { wait: skip(id, `no ${what} points at ${[...hosts].join(' or ')} yet`) };
  return { mine };
}

// Sandbox and live are separate hosts. New Paddle keys say which they are;
// older Paddle keys and Polar tokens are tried against live first.
function apiBase(ctx, provider) {
  return once(ctx.memo, `base ${provider}`, async () => {
    if (provider === 'paddle') {
      const key = ctx.env.PADDLE_API_KEY;
      if (/^pdl_sdbx_/.test(key) || ctx.modes?.paddle === 'sandbox') return PADDLE_SANDBOX;
      if (/^pdl_live_/.test(key) || ctx.modes?.paddle === 'live') return PADDLE_LIVE;
      const res = await ctx.fetch(`${PADDLE_LIVE}/event-types`, { headers: bearer(key), signal: AbortSignal.timeout(ctx.timeout) });
      return res.status === 401 || res.status === 403 ? PADDLE_SANDBOX : PADDLE_LIVE;
    }
    if (ctx.modes?.polar) return ctx.modes.polar === 'sandbox' ? POLAR_SANDBOX : POLAR_LIVE;
    const res = await ctx.fetch(`${POLAR_LIVE}/v1/products/?limit=1`, { headers: bearer(ctx.env.POLAR_ACCESS_TOKEN), signal: AbortSignal.timeout(ctx.timeout) });
    return res.status === 401 ? POLAR_SANDBOX : POLAR_LIVE;
  });
}

const lemonList = (r) => (Array.isArray(r.data) ? r.data : r.data ? [r.data] : []);
const lemonHeaders = (key) => ({ ...bearer(key), accept: 'application/vnd.api+json' });

const PAY = {
  paddle: {
    key: 'PADDLE_API_KEY',
    async products(ctx, id, key) {
      const base = await apiBase(ctx, 'paddle');
      const r = await json(ctx, `${base}/prices?status=active&per_page=50`, bearer(key));
      const prices = r.data || [];
      const recurring = prices.filter((p) => p.billing_cycle).length;
      return prices.length ? pass(id, `${count(prices.length, 'active Paddle price')}${recurring ? `, ${recurring} recurring` : ''}`) : fail(id, 'no active prices in Paddle');
    },
    async webhook(ctx, id, key) {
      const base = await apiBase(ctx, 'paddle');
      const r = await json(ctx, `${base}/notification-settings?active=true&per_page=200`, bearer(key));
      const dests = (r.data || []).filter((n) => n.type === 'url' && n.active !== false && n.traffic_source !== 'simulation');
      const { match, miss } = appWebhook(ctx, id, dests, 'active Paddle notification destination', (n) => n.destination);
      if (!match) return miss;
      const ev = (match.subscribed_events || []).map((e) => e?.name || e);
      const missing = ['transaction.completed', 'subscription.updated', 'subscription.canceled'].filter((n) => !ev.includes(n));
      if (missing.length) return fail(id, `Paddle destination is missing ${missing.join(', ')}`);
      return rejectsUnsigned(ctx, id, match.destination, 'Paddle-Signature');
    },
    async live(ctx, id, key) {
      const base = await apiBase(ctx, 'paddle');
      if (base === PADDLE_SANDBOX) return skip(id, `Paddle key is a sandbox key for now: ${NOT_LIVE_YET}`);
      const r = await json(ctx, `${base}/notification-settings?active=true&per_page=200`, bearer(key));
      const dests = (r.data || []).filter((n) => n.type === 'url' && n.active !== false && n.traffic_source !== 'simulation');
      return liveMode(ctx, id, 'paddle', dests.map((n) => n.destination), 'live Paddle key');
    },
    // Paddle keeps every notification with its delivery status: needs_retry
    // (it failed and Paddle will try again) or failed (Paddle has given up).
    // Only the app's own destinations count, and only notifications more than
    // a quarter of an hour old.
    async delivery(ctx, id, key) {
      const base = await apiBase(ctx, 'paddle');
      const auth = bearer(key);
      let settings;
      try {
        settings = await json(ctx, `${base}/notification-settings?active=true&per_page=200`, auth);
      } catch (e) {
        if (/answered 403$/.test(e.message)) return skip(id, "the Paddle key can't read notifications: give it Read on notifications and notification settings");
        throw e;
      }
      const dests = (settings.data || []).filter((n) => n.type === 'url' && n.active !== false && n.traffic_source !== 'simulation');
      const { mine, wait } = deliveryHooks(ctx, id, dests, 'active Paddle notification destination', (n) => n.destination);
      if (wait) return wait;
      const from = new Date(ctx.now - 7 * 86_400_000).toISOString();
      const to = new Date(ctx.now - DELIVERY_GRACE_MS).toISOString();
      const r = await json(ctx, `${base}/notifications?notification_setting_id=${mine.map((n) => encodeURIComponent(n.id)).join(',')}&status=needs_retry,failed&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&per_page=200`, auth);
      const failed = (r.data || []).filter((n) => n.status === 'needs_retry' || n.status === 'failed');
      const mode = base === PADDLE_SANDBOX ? ' (sandbox)' : '';
      if (!failed.length) return pass(id, `Paddle delivered every event to your webhook in the last 7 days${mode}`);
      const n = `${failed.length}${r.meta?.pagination?.has_more ? '+' : ''}`;
      const oldest = failed.map((x) => x.occurred_at).filter(Boolean).sort()[0];
      const gaveUp = failed.filter((x) => x.status === 'failed').length;
      return fail(id, [
        `Paddle couldn't deliver ${n} ${failed.length === 1 ? 'event' : 'events'} to your webhook${oldest ? ` since ${dayOf(oldest)}` : ''}${mode}: ${byType(failed.map((x) => x.type))}.`,
        gaveUp ? `Paddle has stopped retrying ${gaveUp === failed.length ? (gaveUp === 1 ? 'it' : 'them') : `${gaveUp} of them`}: replay ${gaveUp === 1 ? 'it' : 'them'} from Paddle once the webhook is fixed.` : 'Paddle is still retrying.',
        !mode && moneyOf(ctx).handlers.some((h) => h.provider === 'paddle' && h.check?.line) ? "Check your host has the live destination's secret key, not the sandbox one." : null,
      ].filter(Boolean).join(' '));
    },
    // A completed sandbox transaction whose transaction.completed notification
    // the app accepted, then its subscription cancelled and subscription.canceled
    // accepted too: Paddle keeps each notification's delivery status.
    async e2e(ctx, id, key) {
      const base = await apiBase(ctx, 'paddle');
      if (base !== PADDLE_SANDBOX) return skip(id, 'checked in the Paddle sandbox only; the last result stands');
      const auth = bearer(key);
      const since = new Date(ctx.now - 30 * 86_400_000).toISOString();
      const [txns, settings] = await Promise.all([
        json(ctx, `${base}/transactions?status=completed&created_at[GTE]=${encodeURIComponent(since)}&order_by=created_at[DESC]&per_page=50`, auth),
        json(ctx, `${base}/notification-settings?active=true&per_page=200`, auth),
      ]);
      const listens = (type) => (settings.data || []).some((n) => n.type === 'url' && n.active !== false && (n.subscribed_events || []).some((e) => (e?.name || e) === type));
      if (!listens('transaction.completed')) return fail(id, 'no active Paddle notification destination listens for transaction.completed, so the app never hears about a purchase');
      const hosts = appHosts(ctx.state);
      if (!hosts.size) return skip(id, NO_ADDRESS);
      const onThisApp = (t) => !t.checkout?.url || [...hosts].some((k) => sameApp(hostOf(t.checkout.url), k));
      const bought = (txns.data || []).filter(onThisApp);
      if (!bought.length) return noPurchase(ctx, id, 'completed Paddle sandbox transaction', hosts.size ? ` on ${[...hosts].join(' or ')}` : '');
      const accepted = async (entity, type) => {
        const r = await json(ctx, `${base}/notifications?filter=${encodeURIComponent(entity)}&status=delivered&per_page=50`, auth);
        return (r.data || []).some((n) => n.type === type);
      };
      let firstProblem = null;
      for (const t of bought.slice(0, 5)) {
        const what = `test transaction ${short(t.id)} on ${dayOf(t.created_at)}`;
        if (!(await accepted(t.id, 'transaction.completed'))) {
          firstProblem ||= fail(id, `${what} completed, but your webhook hasn't accepted transaction.completed (Paddle is still retrying it)`);
          continue;
        }
        if (!t.subscription_id) return pass(id, `${what}: paid, and your webhook accepted it`);
        const sub = (await json(ctx, `${base}/subscriptions/${encodeURIComponent(t.subscription_id)}`, auth)).data;
        if (sub?.status !== 'canceled') {
          firstProblem ||= fail(id, `${what} was paid and your webhook accepted it, but the subscription was never cancelled, so "Pro locks again" wasn't tested`);
          continue;
        }
        if (!listens('subscription.canceled')) return fail(id, 'no active Paddle notification destination listens for subscription.canceled, so a cancelled user keeps Pro');
        if (!(await accepted(sub.id, 'subscription.canceled'))) {
          firstProblem ||= fail(id, `${what} was paid and cancelled, but your webhook hasn't accepted subscription.canceled (Paddle is still retrying it)`);
          continue;
        }
        return pass(id, `${what}: paid, cancelled, and your webhook accepted both`);
      }
      return firstProblem;
    },
  },

  polar: {
    key: 'POLAR_ACCESS_TOKEN',
    async products(ctx, id, key) {
      const base = await apiBase(ctx, 'polar');
      const r = await json(ctx, `${base}/v1/products/?is_archived=false&limit=100`, bearer(key));
      const n = (r.items || []).length;
      return n ? pass(id, count(n, 'active Polar product')) : fail(id, 'no active products in Polar');
    },
    async webhook(ctx, id, key) {
      const base = await apiBase(ctx, 'polar');
      const r = await json(ctx, `${base}/v1/webhooks/endpoints?limit=100`, bearer(key));
      const eps = (r.items || []).filter((e) => e.enabled !== false && (!e.format || e.format === 'raw'));
      const { match, miss } = appWebhook(ctx, id, eps, 'enabled Polar webhook');
      if (!match) return miss;
      const ev = match.events || [];
      const missing = [];
      if (!ev.includes('order.paid')) missing.push('order.paid');
      if (!ev.includes('subscription.revoked') && !ev.includes('subscription.canceled')) missing.push('subscription.revoked');
      if (missing.length) return fail(id, `Polar webhook is missing ${missing.join(', ')}`);
      return rejectsUnsigned(ctx, id, match.url, 'webhook');
    },
    async live(ctx, id, key) {
      const base = await apiBase(ctx, 'polar');
      if (base === POLAR_SANDBOX) return skip(id, `Polar token is a sandbox token for now: ${NOT_LIVE_YET}`);
      const r = await json(ctx, `${base}/v1/webhooks/endpoints?limit=100`, bearer(key));
      const eps = (r.items || []).filter((e) => e.enabled !== false && (!e.format || e.format === 'raw'));
      return liveMode(ctx, id, 'polar', eps.map((e) => e.url), 'production Polar token');
    },
    // Polar lists every delivery with whether it succeeded. An event counts
    // when a delivery to the app's endpoint failed more than a quarter of an
    // hour ago and no later delivery of it succeeded.
    async delivery(ctx, id, key) {
      const base = await apiBase(ctx, 'polar');
      const auth = bearer(key);
      const eps = ((await json(ctx, `${base}/v1/webhooks/endpoints?limit=100`, auth)).items || []).filter((e) => e.enabled !== false && (!e.format || e.format === 'raw'));
      const { mine, wait } = deliveryHooks(ctx, id, eps, 'enabled Polar webhook', (e) => e.url);
      if (wait) return wait;
      const since = encodeURIComponent(new Date(ctx.now - 7 * 86_400_000).toISOString());
      const list = (ep, ok) => json(ctx, `${base}/v1/webhooks/deliveries?endpoint_id=${encodeURIComponent(ep.id)}&succeeded=${ok}&start_timestamp=${since}&limit=100`, auth).then((r) => r.items || []);
      const [bad, good] = await Promise.all([false, true].map((ok) => Promise.all(mine.slice(0, 3).map((ep) => list(ep, ok))).then((x) => x.flat())));
      const delivered = new Set(good.map((d) => d.webhook_event?.id).filter(Boolean));
      const typeOf = (d) => {
        if (d.webhook_event?.type) return d.webhook_event.type;
        try {
          return JSON.parse(d.webhook_event?.payload || '{}').type || 'event';
        } catch {
          return 'event';
        }
      };
      const events = new Map();
      for (const d of bad) {
        const ev = d.webhook_event?.id || d.id;
        if (delivered.has(ev) || d.webhook_event?.succeeded === true) continue;
        const at = Date.parse(d.webhook_event?.created_at || d.created_at);
        if (!(at <= ctx.now - DELIVERY_GRACE_MS)) continue;
        if (!events.has(ev) || at < events.get(ev).at) events.set(ev, { at, type: typeOf(d) });
      }
      const mode = base === POLAR_SANDBOX ? ' (sandbox)' : '';
      if (!events.size) return pass(id, `Polar delivered every event to your webhook in the last 7 days${mode}`);
      const failed = [...events.values()];
      const oldest = Math.min(...failed.map((e) => e.at));
      return fail(id, [
        `Polar couldn't deliver ${failed.length} ${failed.length === 1 ? 'event' : 'events'} to your webhook since ${dayOf(oldest)}${mode}: ${byType(failed.map((e) => e.type))}.`,
        'Redeliver them from Polar once the webhook is fixed.',
        !mode && moneyOf(ctx).handlers.some((h) => h.provider === 'polar' && h.check?.line) ? "Check your host has the live webhook's secret, not the sandbox one." : null,
      ].filter(Boolean).join(' '));
    },
    // A paid sandbox order whose order.paid delivery the app accepted, then its
    // subscription cancelled and that delivery accepted too (Polar lists every
    // delivery with whether it succeeded). Polar orders don't carry the
    // checkout's address, so the newest orders of the organization count.
    async e2e(ctx, id, key) {
      const base = await apiBase(ctx, 'polar');
      if (base !== POLAR_SANDBOX) return skip(id, 'checked in the Polar sandbox only; the last result stands');
      const auth = bearer(key);
      const since = new Date(ctx.now - 30 * 86_400_000).toISOString();
      const [orders, endpoints] = await Promise.all([
        json(ctx, `${base}/v1/orders/?limit=100&sorting=-created_at&created_after=${encodeURIComponent(since)}`, auth),
        json(ctx, `${base}/v1/webhooks/endpoints?limit=100`, auth),
      ]);
      const listens = (type) => (endpoints.items || []).some((e) => e.enabled !== false && (e.events || []).includes(type));
      if (!listens('order.paid')) return fail(id, 'no enabled Polar webhook listens for order.paid, so the app never hears about a purchase');
      const paid = (orders.items || []).filter((o) => o.paid || o.status === 'paid');
      if (!paid.length) return noPurchase(ctx, id, 'paid Polar sandbox order', '');
      const seen = {};
      const accepted = async (type, entity) => {
        seen[type] ||= json(ctx, `${base}/v1/webhooks/deliveries?event_type=${type}&succeeded=true&limit=100&start_timestamp=${encodeURIComponent(since)}`, auth);
        return ((await seen[type]).items || []).some((d) => d.succeeded && String(d.webhook_event?.payload || '').includes(entity));
      };
      let firstProblem = null;
      for (const o of paid.slice(0, 5)) {
        const what = `test order ${short(o.id)} on ${dayOf(o.created_at)}`;
        if (!(await accepted('order.paid', o.id))) {
          firstProblem ||= fail(id, `${what} was paid, but your webhook hasn't accepted order.paid`);
          continue;
        }
        if (!o.subscription_id) return pass(id, `${what}: paid, and your webhook accepted it`);
        const sub = await json(ctx, `${base}/v1/subscriptions/${encodeURIComponent(o.subscription_id)}`, auth);
        if (sub?.status !== 'canceled') {
          firstProblem ||= fail(id, `${what} was paid and your webhook accepted it, but the subscription was never cancelled, so "Pro locks again" wasn't tested`);
          continue;
        }
        if (!listens('subscription.revoked') && !listens('subscription.canceled')) return fail(id, 'no enabled Polar webhook listens for subscription.revoked, so a cancelled user keeps Pro');
        if (!(await accepted('subscription.revoked', sub.id)) && !(await accepted('subscription.canceled', sub.id))) {
          firstProblem ||= fail(id, `${what} was paid and cancelled, but your webhook hasn't accepted the cancellation`);
          continue;
        }
        return pass(id, `${what}: paid, cancelled, and your webhook accepted both`);
      }
      return firstProblem;
    },
  },

  // Lemon Squeezy marks what it returns with test_mode, which says whether
  // the key is a test one. Its API doesn't show webhook deliveries, so the
  // delivery check and the purchase test are the owner's to tick (CANT).
  lemonsqueezy: {
    key: 'LEMONSQUEEZY_API_KEY',
    async products(ctx, id, key) {
      const r = await json(ctx, `${LEMON}/products?page[size]=50`, lemonHeaders(key));
      const n = lemonList(r).filter((p) => p.attributes?.status === 'published').length;
      return n ? pass(id, count(n, 'published Lemon Squeezy product')) : fail(id, 'no published products in Lemon Squeezy');
    },
    async webhook(ctx, id, key) {
      const r = await json(ctx, `${LEMON}/webhooks?page[size]=50`, lemonHeaders(key));
      const hooks = lemonList(r).map((w) => w.attributes || {});
      const { match, miss } = appWebhook(ctx, id, hooks, 'Lemon Squeezy webhook');
      if (!match) return miss;
      const ev = match.events || [];
      const missing = [];
      if (!ev.includes('order_created') && !ev.includes('subscription_created')) missing.push('order_created');
      if (ev.includes('subscription_created')) for (const n of ['subscription_updated', 'subscription_expired']) if (!ev.includes(n)) missing.push(n);
      if (missing.length) return fail(id, `Lemon Squeezy webhook is missing ${missing.join(', ')}`);
      return rejectsUnsigned(ctx, id, match.url, 'X-Signature');
    },
    async live(ctx, id, key) {
      const hooks = lemonList(await json(ctx, `${LEMON}/webhooks?page[size]=50`, lemonHeaders(key))).map((w) => w.attributes || {});
      let marked = hooks.filter((h) => typeof h.test_mode === 'boolean');
      if (!marked.length) marked = lemonList(await json(ctx, `${LEMON}/products?page[size]=10`, lemonHeaders(key))).map((p) => p.attributes || {}).filter((p) => typeof p.test_mode === 'boolean');
      const known = ctx.modes?.lemonsqueezy;
      if (!marked.length && !known) return skip(id, "Lemon Squeezy didn't say if this key is in test mode: add the webhook in Lemon Squeezy first");
      const live = marked.length ? marked.some((x) => x.test_mode === false) : known === 'live';
      if (!live) return skip(id, `Lemon Squeezy key is a test-mode key for now: ${NOT_LIVE_YET}`);
      return liveMode(ctx, id, 'lemonsqueezy', hooks.filter((h) => h.test_mode === false).map((h) => h.url), 'live-mode Lemon Squeezy key');
    },
  },

  // PayPal: a client id and secret. Its API lists webhooks and their events
  // but not how their deliveries went, so the delivery check and the purchase
  // test are the owner's to tick (CANT).
  paypal: {
    key: 'PAYPAL_CLIENT_SECRET',
    also: ['PAYPAL_CLIENT_ID'],
    async products(ctx, id) {
      const sells = await paypalSells(ctx);
      if (sells.orders && !sells.subscriptions) return pass(id, 'PayPal orders take their amount from the code, so nothing is needed in PayPal');
      const { base, headers } = await paypalAuth(ctx);
      const r = await json(ctx, `${base}/v1/billing/plans?page_size=20&total_required=true`, headers);
      const active = (r.plans || []).filter((x) => x.status === 'ACTIVE').length;
      if (active) return pass(id, count(active, 'active PayPal plan'));
      return sells.subscriptions ? fail(id, 'no active plans in PayPal, and the app sells subscriptions') : skip(id, "no PayPal plans, and Liftoff can't tell from the code what the app sells");
    },
    async webhook(ctx, id) {
      const { base, headers } = await paypalAuth(ctx);
      const hooks = (await json(ctx, `${base}/v1/notifications/webhooks`, headers)).webhooks || [];
      const { match, miss } = appWebhook(ctx, id, hooks, 'PayPal webhook');
      if (!match) return miss;
      const ev = (match.event_types || []).map((e) => e?.name || e);
      const has = (n) => ev.includes('*') || ev.includes(n);
      const sells = await paypalSells(ctx);
      const missing = [];
      if (sells.subscriptions) for (const n of ['BILLING.SUBSCRIPTION.ACTIVATED', 'BILLING.SUBSCRIPTION.CANCELLED']) if (!has(n)) missing.push(n);
      if ((sells.orders || !sells.subscriptions) && !has('PAYMENT.CAPTURE.COMPLETED') && !has('CHECKOUT.ORDER.COMPLETED')) missing.push('PAYMENT.CAPTURE.COMPLETED');
      if (missing.length) return fail(id, `PayPal webhook is missing ${missing.join(', ')}`);
      return rejectsUnsigned(ctx, id, match.url, 'PayPal');
    },
    async live(ctx, id) {
      const { base, headers } = await paypalAuth(ctx);
      if (base === PAYPAL_SANDBOX) return skip(id, `PayPal keys are sandbox keys for now: ${NOT_LIVE_YET}`);
      const hooks = (await json(ctx, `${base}/v1/notifications/webhooks`, headers)).webhooks || [];
      return liveMode(ctx, id, 'paypal', hooks.map((h) => h.url), 'live PayPal keys');
    },
  },
};

async function payCheck(ctx, id, kind, p = useOf(ctx, 'payments')) {
  if (p === 'stripe') return STRIPE[kind](ctx);
  const impl = PAY[p]?.[kind];
  if (!impl) return cantCheck(ctx, id, p);
  const key = ctx.env[PAY[p].key];
  if (!key || (PAY[p].also || []).some((k) => !ctx.env[k])) return skip(id, `${nameOf(ctx, p)} not connected`);
  return impl(ctx, id, key);
}

// The payment services the app sells through: the one it uses first, then
// any other the code installs or has a webhook for (Stripe and PayPal side
// by side, say). Only services Liftoff has checks for.
function sellersOf(ctx) {
  const main = useOf(ctx, 'payments');
  const code = [...(ctx.state.payments || []), ...moneyOf(ctx).handlers.map((h) => h.provider)];
  return [main, ...new Set(code.filter((p) => SELLERS.includes(p) && p !== main))];
}

// A check asked of every payment service the app sells through, as one
// result. Any failure fails it; it passes when each service passes (`spare`
// services, whose API can't show this, are named instead of counted);
// otherwise it waits on the first that couldn't be checked.
async function everySeller(ctx, id, ask, { spare = [] } = {}) {
  const sellers = sellersOf(ctx);
  if (sellers.length === 1) return ask(sellers[0]);
  const results = await Promise.all(sellers.map(async (p) => ({ p, r: await Promise.resolve().then(() => ask(p)).catch((e) => skip(id, `couldn't check ${nameOf(ctx, p)}: ${e.message}`)) })));
  const named = (x) => (new RegExp(`^${nameOf(ctx, x.p)}\\b`, 'i').test(x.r.detail) ? x.r.detail : `${nameOf(ctx, x.p)}: ${x.r.detail}`);
  const counted = results.filter((x) => !spare.includes(x.p));
  const failed = results.filter((x) => x.r.ok === false);
  const proof = results.flatMap((x) => x.r.proof || []);
  const withProof = (r) => (proof.length ? { ...r, proof } : r);
  if (failed.length) return withProof(fail(id, failed.map(named).join(' ')));
  const waiting = counted.find((x) => x.r.ok !== true);
  if (waiting || !counted.length) return withProof(skip(id, named(waiting || results[0])));
  const left = results.filter((x) => spare.includes(x.p)).map((x) => nameOf(ctx, x.p));
  return withProof(pass(id, `${counted.map(named).join('; ')}${left.length ? `; ${listOfNames(left)} ${left.length === 1 ? "doesn't" : "don't"} share deliveries, so ${left.length === 1 ? "its aren't" : "theirs aren't"} checked` : ''}`));
}
const listOfNames = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// ---------- databases: Firebase rules, Neon and Supabase backups ----------

// Firestore and Storage rules that leave data open: no condition or "if true",
// test-mode rules that open everything until a date, or a catch-all match that
// lets any signed-in user read and write every document.
export function openRules(source, now = Date.now()) {
  const text = String(source || '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const found = [];
  const ops = (m) => m.replace(/\s+/g, '').split(',').filter(Boolean).join(', ');
  for (const m of text.matchAll(/allow\s+([a-z,\s]+?)\s*(?::\s*if\s+([^;]*))?;/g)) {
    const cond = (m[2] || '').replace(/\s+/g, ' ').trim();
    if (!cond || cond === 'true') found.push(`anyone can ${ops(m[1])}`);
    const t = cond.match(/^request\.time < timestamp\.date\((\d{4}), ?(\d{1,2}), ?(\d{1,2})\)$/);
    if (t && Date.UTC(+t[1], +t[2] - 1, +t[3]) > now) found.push(`test-mode rules let anyone ${ops(m[1])} until ${t[1]}-${t[2].padStart(2, '0')}-${t[3].padStart(2, '0')}`);
  }
  for (const m of text.matchAll(/match\s+\/\{\w+=\*\*\}\s*\{/g)) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (i < text.length && depth) depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0, i++;
    for (const a of text.slice(start, i).matchAll(/allow\s+([a-z,\s]+?)\s*:\s*if\s+([^;]*);/g)) {
      if (/^request\.auth\s*!=\s*null$/.test(a[2].trim()) && /write|create|update|delete/.test(a[1])) found.push(`any signed-in user can ${ops(a[1])} every document`);
    }
  }
  return [...new Set(found)];
}

const RULES_API = 'https://firebaserules.googleapis.com/v1';

// What the code says about row-level security before the database is
// connected: Firebase rules files that leave data open, or Supabase
// migrations that make tables without turning row-level security on. Only a
// problem counts; rules that look fine still wait for the live database.
export function rlsInCode(ctx, db) {
  const root = ctx.root;
  if (!root) return null;
  const read = fileReader(root);
  const lineOf = (text, re) => Math.max(1, String(text).slice(0, Math.max(0, String(text).search(re))).split('\n').length);
  if (db === 'firebase' || db == null) {
    let conf = null;
    try {
      conf = JSON.parse(read('firebase.json') || 'null');
    } catch {}
    const files = [...new Set([conf?.firestore?.rules, conf?.storage?.rules, 'firestore.rules', 'storage.rules'].filter((f) => typeof f === 'string' && !f.includes('..')))];
    const problems = [];
    const proof = [];
    for (const f of files) {
      const text = read(f);
      if (!text) continue;
      const found = openRules(text, ctx.now);
      if (!found.length) continue;
      problems.push(`${f} in the code: ${found.slice(0, 2).join('; ')}`);
      const at = lineOf(text, /allow\s/);
      proof.push({ kind: 'code', file: f, line: at, text: String(text).split('\n')[at - 1] ?? '' });
    }
    if (problems.length) return { ...fail('sec-rls', problems.join('; ')), proof };
  }
  if (db === 'supabase' || db == null) {
    const dir = 'supabase/migrations';
    let names = [];
    try {
      names = fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.sql')).sort();
    } catch {}
    if (!names.length) return null;
    const made = new Map();
    const secured = new Set();
    const isPublic = (schema) => !schema || schema.toLowerCase() === 'public';
    for (const f of names) {
      const sql = String(read(`${dir}/${f}`)).replace(/--.*$/gm, '');
      for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?(\w+)"?\.)?"?(\w+)"?/gi)) {
        if (isPublic(m[1]) && !made.has(m[2].toLowerCase())) made.set(m[2].toLowerCase(), f);
      }
      for (const m of sql.matchAll(/alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:"?(\w+)"?\.)?"?(\w+)"?\s+enable\s+row\s+level\s+security/gi)) {
        if (isPublic(m[1])) secured.add(m[2].toLowerCase());
      }
    }
    const open = [...made.keys()].filter((t) => !secured.has(t));
    if (!open.length) return null;
    const first = made.get(open[0]);
    const text = read(`${dir}/${first}`);
    const at = lineOf(text, new RegExp(`create\\s+table[^;]*\\b${open[0]}\\b`, 'i'));
    const list = open.length > 3 ? `${open.slice(0, 3).join(', ')} and ${open.length - 3} more` : open.join(', ');
    return {
      ...fail('sec-rls', `${dir} makes ${open.length === 1 ? 'the table' : 'tables'} ${list} without turning on row-level security, so anyone with the public key can read and change ${open.length === 1 ? 'it' : 'them'}`),
      proof: [{ kind: 'code', file: `${dir}/${first}`, line: at, text: String(text).split('\n')[at - 1] ?? '' }],
    };
  }
  return null;
}

async function firebaseRules(ctx, id) {
  const sa = serviceAccount(ctx.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (!sa) return skip(id, 'Firebase not connected');
  const project = ctx.config['firebase.project'] || sa.project_id;
  if (!project) return skip(id, 'set firebase.project');
  const auth = bearer(await googleToken(ctx, sa, 'https://www.googleapis.com/auth/firebase.readonly'));
  const r = await json(ctx, `${RULES_API}/projects/${encodeURIComponent(project)}/releases?pageSize=100`, auth);
  const releases = (r.releases || []).filter((x) => /\/releases\/(cloud\.firestore|firebase\.storage)/.test(x.name) && /^projects\/[\w.-]+\/rulesets\/[\w-]+$/.test(x.rulesetName || ''));
  if (!releases.length) return skip(id, `no Firestore or Storage rules deployed in ${project}`);
  const problems = [];
  const kinds = new Set();
  for (const rel of releases.slice(0, 6)) {
    const kind = rel.name.includes('firebase.storage') ? 'Storage' : 'Firestore';
    kinds.add(kind);
    const set = await json(ctx, `${RULES_API}/${rel.rulesetName}`, auth);
    for (const p of openRules((set.source?.files || []).map((f) => f.content || '').join('\n'), ctx.now)) problems.push(`${kind}: ${p}`);
  }
  return problems.length ? fail(id, [...new Set(problems)].slice(0, 3).join('; ')) : pass(id, `${[...kinds].join(' and ')} rules don't leave data open`);
}

// ---------- the stranger test ----------
// The live site ships its Supabase address and public key: that's how
// Supabase works, and anyone can copy them from the page. So Liftoff asks
// each table, as a logged-out visitor holding that key, how many rows it
// would hand over. It's a HEAD request with a count: no row comes back and
// none is kept. Tables come from the database when Supabase is connected,
// else from the code (.from('table') calls and migrations).
const SITE_SUPABASE = /https:\/\/([a-z0-9]{20})\.supabase\.co\b/;
const PUBLIC_KEY = /\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}|sb_publishable_[A-Za-z0-9_-]{16,})/g;
const STRANGER_TABLES = 30;
// Tables a stranger reading is a leak whatever their columns hold, and
// columns that make any table's rows private. Everything else a stranger
// can read is named in the pass as readable, for the owner to judge.
const PRIVATE_TABLE = /^(users?|accounts?|customers?|clients?|orders?|payments?|invoices?|subscriptions?|purchases?|transactions?|messages?|chats?|conversations?|contacts?|leads?|notes?|journals?|journal_entries|diary|diaries|addresses|bookings?|appointments?|patients?|employees?|applications?|submissions?|api_keys?|tokens?|secrets?|sessions?)$/i;
const PRIVATE_COLUMN = /^(email|email_address|phone|phone_number|mobile|address|street_address|home_address|postcode|postal_code|zip|zip_code|password|password_hash|token|access_token|refresh_token|api_key|secret|ssn|dob|date_of_birth|birth_date|birthday|salary|iban|card_number|stripe_customer_id|ip|ip_address)$|_(email|phone|password|token|secret|api_key)$/i;

function jwtClaims(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

// The project and public key the live site loads: { ref, key, where } or null.
// Only a key made for visitors counts: a legacy anon JWT for that project,
// or a publishable key. A service-role key on the site is sec-keys' to fail.
function siteSupabase(ctx) {
  if (!ctx.liveUrl) return Promise.resolve(null);
  return once(ctx.memo, 'siteSupabase', async () => {
    const texts = await siteTexts(ctx).catch(() => []);
    const at = texts.find((t) => SITE_SUPABASE.test(String(t.text)));
    if (!at) return null;
    const ref = String(at.text).match(SITE_SUPABASE)[1];
    // The key next to the address first, then any of the site's other scripts.
    for (const { text, where } of [at, ...texts.filter((t) => t !== at)]) {
      for (const m of String(text).matchAll(PUBLIC_KEY)) {
        const key = m[1];
        if (key.startsWith('sb_publishable_')) return { ref, key, where };
        const c = jwtClaims(key);
        if (c?.role === 'anon' && (!c.ref || c.ref === ref)) return { ref, key, where };
      }
    }
    return { ref, key: null, where: at.where };
  });
}

// Tables the code reads (supabase.from('x'), not storage.from('bucket')) or
// its migrations make: [{ name }].
function codeTables(ctx) {
  const repo = repoOf(ctx);
  const names = new Set();
  for (const f of repo.find(/\.from\(\s*['"`]\w/)) {
    for (const m of String(repo.read(f)).matchAll(/(\bstorage\s*)?\.from\(\s*['"`]([A-Za-z_]\w{0,62})['"`]\s*\)/g)) if (!m[1]) names.add(m[2]);
  }
  let migrations = [];
  try {
    migrations = fs.readdirSync(path.join(ctx.root, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
  } catch {}
  for (const f of migrations) {
    const sql = String(repo.read(`supabase/migrations/${f}`) || '').replace(/--.*$/gm, '');
    for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?(\w+)"?\.)?"?(\w+)"?/gi)) if (!m[1] || m[1].toLowerCase() === 'public') names.add(m[2]);
  }
  return [...names].map((name) => ({ name }));
}

// Tables (and views) in the public schema, with whether row-level security
// is on and their column names: [{ name, view, rls, cols }].
async function supabaseTables(ctx, token, ref) {
  const sql = "select c.relname as name, c.relkind <> 'r' and c.relkind <> 'p' as view, c.relrowsecurity as rls, coalesce((select array_agg(a.attname::text order by a.attnum) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped), '{}') as cols from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm') order by c.relname";
  const rows = await json(ctx, `https://api.supabase.com/v1/projects/${ref}/database/query`, { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ query: sql }) });
  return (Array.isArray(rows) ? rows : []).map((r) => ({ name: String(r.name), view: !!r.view, rls: r.rls !== false, cols: Array.isArray(r.cols) ? r.cols.map(String) : null }));
}

// Each table a logged-out visitor can read rows of: [{ name, rows, private, why }].
async function strangerReads(ctx, site, tables) {
  const out = [];
  const list = tables.slice(0, STRANGER_TABLES);
  for (let i = 0; i < list.length; i += 6) {
    await Promise.all(list.slice(i, i + 6).map(async (t) => {
      try {
        const res = await ctx.fetch(`https://${site.ref}.supabase.co/rest/v1/${encodeURIComponent(t.name)}?select=*&limit=1`, { method: 'HEAD', headers: { apikey: site.key, prefer: 'count=exact' }, signal: AbortSignal.timeout(ctx.timeout) });
        if (!res.ok) return;
        const rows = Number((res.headers.get('content-range') || '').match(/\/(\d+)$/)?.[1] || 0);
        if (!rows) return;
        const col = (t.cols || []).find((c) => PRIVATE_COLUMN.test(c));
        const priv = PRIVATE_TABLE.test(t.name) || !!col;
        out.push({ name: t.name, rows, private: priv, why: col ? `it has ${col}` : '' });
      } catch {}
    }));
  }
  return out.sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name));
}

// Supabase's own security advisor, errors only. The endpoint is marked
// experimental, so when it's missing or changed this adds nothing.
async function supabaseAdvisor(ctx, token, ref) {
  try {
    const r = await json(ctx, `https://api.supabase.com/v1/projects/${ref}/advisors/security`, bearer(token));
    return (r.lints || []).filter((l) => l.level === 'ERROR' && (l.categories || []).includes('SECURITY'));
  } catch {
    return [];
  }
}

const listOf = (items, max = 3) => (items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', '));

async function supabaseRls(ctx, id) {
  const token = ctx.env.SUPABASE_ACCESS_TOKEN;
  const site = await siteSupabase(ctx);
  const ref = token ? await supabaseRef(ctx) : null;
  const tables = token && ref ? await supabaseTables(ctx, token, ref) : null;
  // The stranger asks the project the live site uses: the database's own
  // list when that's the connected one, else what the code names.
  const asked = site?.key ? (tables && site.ref === ref ? tables : codeTables(ctx)) : [];
  const read = asked.length ? await strangerReads(ctx, site, asked) : [];
  const leaks = read.filter((r) => r.private);
  if (leaks.length) {
    const shown = leaks.slice(0, 3).map((r) => `${count(r.rows, 'row')} of ${r.name}${r.why ? ` (${r.why})` : ''}`);
    return fail(id, `a logged-out stranger with the public key on the live site can read ${listOf(shown)}: turn on row-level security for ${leaks.length === 1 ? 'that table' : 'those tables'}, with rules that let people read only their own rows`);
  }
  const strangerSaw = asked.length ? `a logged-out stranger with the site's public key read nothing private from ${count(Math.min(asked.length, STRANGER_TABLES), 'table')}` : '';
  const open = read.map((r) => `${r.name} (${count(r.rows, 'row')})`);
  const readable = open.length ? `anyone can read ${listOf(open)}, fine if ${open.length === 1 ? "it's" : "they're"} meant to be public` : '';
  if (!token) return skip(id, strangerSaw ? `${strangerSaw} the code names${readable ? `; ${readable}` : ''}; connect Supabase so Liftoff checks every table` : 'Supabase not connected');
  if (!ref) return skip(id, supabaseRefMissing(ctx, 'row-level security'));
  const off = tables.filter((t) => !t.view && !t.rls).map((t) => t.name);
  if (off.length) return fail(id, `RLS off on: ${off.join(', ')}`);
  const advised = await supabaseAdvisor(ctx, token, ref);
  if (advised.length) {
    const said = [...new Set(advised.map((l) => `${l.title || l.name}${l.metadata?.name ? ` (${l.metadata.name})` : ''}`))];
    return fail(id, `Supabase's security advisor: ${listOf(said)}`);
  }
  return pass(id, ['RLS on for every public table', strangerSaw, readable].filter(Boolean).join('; '));
}

const NEON = 'https://console.neon.tech/api/v2';

async function neonBackup(ctx, id) {
  const key = ctx.env.NEON_API_KEY;
  if (!key) return skip(id, 'Neon not connected');
  let project = ctx.config['neon.project'];
  if (!project) {
    const list = (await json(ctx, `${NEON}/projects?limit=2`, bearer(key))).projects || [];
    if (list.length !== 1) return skip(id, list.length ? 'set neon.project: the key sees more than one project' : 'the Neon key sees no projects');
    project = list[0].id;
  }
  const p = (await json(ctx, `${NEON}/projects/${encodeURIComponent(project)}`, bearer(key))).project || {};
  const secs = Number(p.history_retention_seconds || 0);
  if (!secs) return fail(id, 'Neon history retention is off, so the database can\'t be restored to an earlier point');
  const span = secs >= 86_400 ? count(Math.round(secs / 86_400), 'day') : count(Math.round(secs / 3600), 'hour');
  return pass(id, `Neon keeps ${span} of history for point-in-time restore`);
}

async function supabaseBackup(ctx, id) {
  const token = ctx.env.SUPABASE_ACCESS_TOKEN;
  if (!token) return skip(id, 'Supabase not connected');
  const ref = await supabaseRef(ctx);
  if (!ref) return skip(id, supabaseRefMissing(ctx, 'backups'));
  const r = await json(ctx, `https://api.supabase.com/v1/projects/${ref}/database/backups`, bearer(token));
  if (r.pitr_enabled) return pass(id, 'point-in-time recovery on');
  const week = (r.backups || []).filter((b) => /completed/i.test(b.status || '') && ctx.now - Date.parse(b.inserted_at) < 8 * 86_400_000).length;
  return week ? pass(id, `${count(week, 'backup')} in the last week`) : fail(id, 'no Supabase backup in the last week (free projects get none)');
}

export function githubRepo(state) {
  if (state.config?.['github.repo']) return state.config['github.repo'];
  try {
    const remote = execFileSync('git', ['-C', state.root, 'remote', 'get-url', 'origin'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const m = remote.match(/github\.com[:/]([^/]+\/[^/.]+)(\.git)?$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// What the app's payment code does (lib/money.mjs), read once per verify.
const moneyOf = (ctx) => (ctx.memo.money ||= readMoney(ctx.root, ctx.files || []));
// What the code scan says about the payment webhook (lib/money.mjs), read once per verify.
const hookFindings = (ctx) => (ctx.memo.hooks ||= ctx.state.lastScan?.findings?.some((f) => /^pay-hook-/.test(f.id)) ? ctx.state.lastScan.findings : moneyScan(ctx.root, ctx.files || [], { provider: ctx.state.payments?.[0] || null }));
const STRIPE_PORTAL = /billingPortal\.sessions\.create|billing_portal\/sessions|billing\.stripe\.com\/p\/login/;
const PORTAL = {
  paddle: /customer[-_ ]?portal|customerPortal|customerPortalSessions|management_urls|managementUrls/i,
  polar: /customer[-_ ]?portal|customerPortal|customerSessions|polar\.sh\/[\w-]+\/portal/i,
  lemonsqueezy: /customer_portal|customerPortal|customer-portal/i,
  // PayPal buyers manage their plan in PayPal, or the app cancels it for them.
  paypal: /paypal\.com\/myaccount\/autopay|\/v1\/billing\/subscriptions\/[^'"`\s]*\/cancel|\bcancelSubscription\s*\(/i,
};
const isRecurring = (p) => p.type === 'recurring' || !!p.recurring;
const stripePrices = (ctx, key) => once(ctx.memo, 'stripePrices', () => json(ctx, 'https://api.stripe.com/v1/prices?active=true&limit=100', bearer(key)).then((r) => r.data || []));

// Whether the app sells subscriptions, or one-time orders like a shop or a
// bakery: what its code opens Checkout for, else what's on sale in Stripe.
// When neither says, it counts as subscriptions, as it always did.
async function sellsSubscriptions(ctx, key) {
  const code = moneyOf(ctx).subscriptions;
  if (code !== null) return code;
  const prices = await stripePrices(ctx, key).catch(() => []);
  return prices.length ? prices.some(isRecurring) : true;
}

// Stripe: the default payments provider.
const STRIPE = {
  async products(ctx) {
    const key = ctx.env.STRIPE_SECRET_KEY;
    if (!key) return skip('pay-products', 'Stripe not connected');
    const prices = await stripePrices(ctx, key);
    const recurring = prices.filter(isRecurring).length;
    const subs = await sellsSubscriptions(ctx, key);
    if (subs && recurring) return pass('pay-products', `${count(recurring, 'active recurring price')}${prices.length > recurring ? `, ${prices.length - recurring} one-time` : ''}`);
    if (!subs && prices.length) return pass('pay-products', `${count(prices.length, 'active price')}${recurring ? `, ${recurring} recurring` : ''}`);
    // Checkout can take its prices from the code instead (price_data).
    if (moneyOf(ctx).priceData) return pass('pay-products', 'the code sets its prices at checkout (price_data), so none are needed in Stripe');
    if (subs) return fail('pay-products', prices.length ? `no active recurring prices in Stripe, only ${count(prices.length, 'one-time price')}, and the app sells subscriptions` : 'no active recurring prices in Stripe');
    return fail('pay-products', 'no active prices in Stripe');
  },
  async webhook(ctx) {
    const key = ctx.env.STRIPE_SECRET_KEY;
    if (!key) return skip('pay-webhook', 'Stripe not connected');
    const r = await json(ctx, 'https://api.stripe.com/v1/webhook_endpoints?limit=100', { authorization: `Bearer ${key}` });
    const eps = (r.data || []).filter((e) => e.status === 'enabled');
    const { match, miss } = appWebhook(ctx, 'pay-webhook', eps, 'enabled Stripe webhook');
    if (!match) return miss;
    // A shop's one-time orders need only the payment; subscriptions need their changes too.
    const money = moneyOf(ctx);
    const paid = money.intents && !money.checkout ? 'payment_intent.succeeded' : 'checkout.session.completed';
    const needed = [paid, ...((await sellsSubscriptions(ctx, key)) ? ['customer.subscription.updated', 'customer.subscription.deleted'] : [])];
    const ev = match.enabled_events || [];
    const missing = ev.includes('*') ? [] : needed.filter((n) => !ev.includes(n));
    if (missing.length) return fail('pay-webhook', `webhook is missing ${missing.join(', ')}`);
    // A webhook that exists but rejects deliveries is the classic silent failure.
    return rejectsUnsigned(ctx, 'pay-webhook', match.url, 'Stripe');
  },
  async live(ctx) {
    const key = ctx.env.STRIPE_LIVE_SECRET_KEY || ctx.env.STRIPE_SECRET_KEY;
    if (!key) return skip('pay-live', 'Stripe not connected');
    if (!key.startsWith('sk_live_') && !key.startsWith('rk_live_')) return skip('pay-live', `Stripe key is a test key for now: ${NOT_LIVE_YET}`);
    const r = await json(ctx, 'https://api.stripe.com/v1/account', { authorization: `Bearer ${key}` });
    if (!r.charges_enabled) return fail('pay-live', 'Stripe account cannot take live charges yet (finish activation)');
    if (!r.payouts_enabled) return fail('pay-live', 'Stripe payouts are not enabled yet (add a bank account)');
    // What bites at launch: test mode still wired into the live app. Live
    // and test webhooks are separate in Stripe, each with its own signing
    // secret, and the live site's code says which publishable key it loads.
    const live = liveHost(ctx);
    if (live) {
      const eps = ((await json(ctx, 'https://api.stripe.com/v1/webhook_endpoints?limit=100', bearer(key))).data || []).filter((e) => e.status === 'enabled');
      if (!eps.some((e) => sameApp(hostOf(e.url), live) || hostOf(e.url)?.endsWith(`.${live.replace(/^www\./, '')}`))) return fail('pay-live', `no live-mode Stripe webhook points at ${live}: test and live webhooks are separate, each with its own signing secret`);
      const keys = await publishableKeys(ctx);
      if (keys.test && !keys.live) return fail('pay-live', `the live site still loads Stripe with a test key (${keys.test.key} in ${keys.test.where}): set the live publishable key on your host and redeploy`);
    }
    return pass('pay-live', live ? `live key, charges and payouts on, and a live webhook points at ${live}` : 'live key, charges and payouts enabled');
  },
  // Stripe keeps trying to deliver an event the webhook didn't accept: for up
  // to 3 days in live mode, a few times in test mode. An event it still hasn't
  // delivered after a quarter of an hour means the webhook is failing, the
  // silent failure that loses orders. Stripe doesn't say which webhook an
  // event failed at, so only events this app's webhooks listen for count.
  async delivery(ctx) {
    const key = ctx.env.STRIPE_LIVE_SECRET_KEY || ctx.env.STRIPE_SECRET_KEY;
    if (!key) return skip('pay-delivery', 'Stripe not connected');
    const live = /^(sk|rk)_live_/.test(key);
    const auth = bearer(key);
    const since = Math.floor(ctx.now / 1000) - 7 * 86_400;
    const settled = Math.floor((ctx.now - DELIVERY_GRACE_MS) / 1000);
    let endpoints;
    let events;
    try {
      [endpoints, events] = await Promise.all([
        json(ctx, 'https://api.stripe.com/v1/webhook_endpoints?limit=100', auth),
        json(ctx, `https://api.stripe.com/v1/events?delivery_success=false&limit=100&created[gte]=${since}&created[lte]=${settled}`, auth),
      ]);
    } catch (e) {
      if (/answered 40[13]$/.test(e.message)) return skip('pay-delivery', "the Stripe key can't read events: give it Read on Events and Webhook endpoints");
      throw e;
    }
    const hosts = appHosts(ctx.state);
    const enabled = (endpoints.data || []).filter((e) => e.status === 'enabled');
    if (!hosts.size) return skip('pay-delivery', enabled.length ? 'add the live address so Liftoff can tell which Stripe webhook is this app\'s' : 'no enabled Stripe webhook yet');
    const mine = enabled.filter((e) => [...hosts].some((k) => sameApp(hostOf(e.url), k)));
    if (!mine.length) return skip('pay-delivery', `no enabled Stripe webhook points at ${[...hosts].join(' or ')} yet`);
    const mode = live ? '' : ' (test mode)';
    const failed = (events.data || []).filter((ev) => mine.some((e) => listensFor(e, ev.type)));
    if (!failed.length) return pass('pay-delivery', `Stripe delivered every event to your webhook in the last 7 days${mode}`);
    const types = byType(failed.map((ev) => ev.type));
    const oldest = Math.min(...failed.map((ev) => ev.created));
    const n = `${failed.length}${events.has_more ? '+' : ''}`;
    const others = enabled.filter((e) => !mine.includes(e));
    const shared = failed.some((ev) => others.some((e) => listensFor(e, ev.type)));
    return fail('pay-delivery', [
      `Stripe couldn't deliver ${n} ${failed.length === 1 && !events.has_more ? 'event' : 'events'} to your webhook since ${dayOf(oldest)}${mode}: ${types}.`,
      shared ? "Another webhook on this Stripe account listens for these too, and Stripe doesn't say which one failed." : null,
      live ? 'Stripe retries for up to 3 days, then stops.' : 'In test mode Stripe retries only a few times.',
      live && moneyOf(ctx).handlers.some((h) => h.provider === 'stripe' && h.check?.line) ? "Check your host has the live webhook's signing secret, not the test one." : null,
    ].filter(Boolean).join(' '));
  },
  // The purchase flow, proven from Stripe's records instead of a test report:
  // a test-mode Checkout on this app was paid and the app's webhook accepted
  // the event, then the subscription was cancelled and the webhook accepted
  // that too. Wherever the test ran (CI, a laptop, a person clicking), this
  // can't pass unless a purchase really went through the app's own Checkout.
  async e2e(ctx) {
    const key = ctx.env.STRIPE_SECRET_KEY;
    if (!sellsWithStripe(ctx.state, { stripeConnected: !!key, uses: ctx.uses })) return skip('pay-e2e', "proven by Stripe for web apps; this app's own test run stands");
    if (!key) return skip('pay-e2e', 'Stripe not connected');
    if (!/^(sk|rk)_test_/.test(key)) return skip('pay-e2e', 'checked in Stripe test mode only; the last result stands');
    const auth = { authorization: `Bearer ${key}` };
    const since = Math.floor(ctx.now / 1000) - 30 * 86_400; // Stripe keeps events for 30 days
    const [sessions, endpoints, paidEvents, cancelEvents] = await Promise.all([
      json(ctx, `https://api.stripe.com/v1/checkout/sessions?status=complete&limit=100&created[gte]=${since}&expand[]=data.subscription`, auth),
      json(ctx, 'https://api.stripe.com/v1/webhook_endpoints?limit=100', auth),
      json(ctx, `https://api.stripe.com/v1/events?type=checkout.session.completed&limit=100&created[gte]=${since}`, auth),
      json(ctx, `https://api.stripe.com/v1/events?type=customer.subscription.deleted&limit=100&created[gte]=${since}`, auth),
    ]);
    const eps = endpoints.data || [];
    // An event with no webhook waiting on it was delivered, but only if a webhook listens for it.
    if (!eps.some((e) => listensFor(e, 'checkout.session.completed'))) return fail('pay-e2e', 'no enabled Stripe webhook listens for checkout.session.completed, so the app never hears about a purchase');

    const hosts = appHosts(ctx.state);
    if (!hosts.size && !ctx.checkout) return skip('pay-e2e', NO_ADDRESS);
    const onThisApp = (sess) => [...hosts].some((k) => sameApp(hostOf(sess.success_url || sess.return_url || ''), k));
    // A purchase test that watched the app itself (Liftoff Cloud's browser)
    // and saw it fail outranks Stripe's records from before it: Stripe can
    // show a purchase paid, cancelled and delivered while the app kept Pro
    // switched on. Only purchases made after that test count.
    const failedAt = ctx.checkout ? null : Date.parse(ctx.failedTest?.at || '') || null;
    const afterFail = (sess) => !failedAt || sess.created * 1000 > failedAt;
    // After Liftoff's own test browser ran the purchase, judge that checkout alone.
    const wanted = ctx.checkout ? (sess) => sess.id === ctx.checkout : (sess) => onThisApp(sess) && afterFail(sess);
    const bought = (sessions.data || [])
      .filter((sess) => sess.status === 'complete' && ['paid', 'no_payment_required'].includes(sess.payment_status) && wanted(sess))
      .sort((a, b) => b.created - a.created);
    if (!bought.length && ctx.checkout) return fail('pay-e2e', `Stripe doesn't list the test checkout ${ctx.checkout.slice(0, 8)}…${ctx.checkout.slice(-4)} as complete and paid`);
    if (!bought.length && failedAt) return fail('pay-e2e', `the purchase test failed on ${new Date(failedAt).toISOString().slice(0, 10)}${ctx.failedTest.detail ? ` (${String(ctx.failedTest.detail).slice(0, 160)})` : ''}, and there's no test purchase since: fix it and run the purchase test again`);
    if (!bought.length) {
      const where = hosts.size ? ` on ${[...hosts].join(' or ')}` : '';
      const prev = ctx.state.checklist?.['pay-e2e'];
      if (prev?.by === 'verified' && prev.at) return skip('pay-e2e', `no test purchase${where} in the last 30 days; last proven ${prev.at.slice(0, 10)}`);
      // A shop's one-time orders: no subscription test to run, so a test order proves it.
      if (moneyOf(ctx).subscriptions === false) return fail('pay-e2e', `no paid test order${where} in the last 30 days: place one on the site with Stripe's test card 4242 4242 4242 4242`);
      return fail('pay-e2e', `no paid test checkout${where} in the last 30 days: run the purchase flow test${hosts.size ? ' (set preview.url if it ran somewhere else)' : ''}`);
    }

    const delivered = (list, id) => {
      const ev = (list.data || []).find((e) => e.data?.object?.id === id);
      return !!ev && ev.pending_webhooks === 0;
    };
    let firstProblem = null; // from the newest purchase, which is the one the user just ran
    for (const sess of bought) {
      const what = `test purchase ${sess.id.slice(0, 8)}…${sess.id.slice(-4)} on ${new Date(sess.created * 1000).toISOString().slice(0, 10)}`;
      if (!delivered(paidEvents, sess.id)) {
        firstProblem ||= fail('pay-e2e', `${what} was paid, but your webhook hasn't accepted checkout.session.completed (Stripe is still retrying it)`);
        continue;
      }
      if (sess.mode !== 'subscription') return pass('pay-e2e', `${what}: paid, and your webhook accepted it`);
      const sub = sess.subscription && typeof sess.subscription === 'object' ? sess.subscription : null;
      if (sub?.status !== 'canceled') {
        firstProblem ||= fail('pay-e2e', `${what} was paid and your webhook accepted it, but the subscription was never cancelled, so "Pro locks again" wasn't tested`);
        continue;
      }
      if (!eps.some((e) => listensFor(e, 'customer.subscription.deleted'))) return fail('pay-e2e', 'no enabled Stripe webhook listens for customer.subscription.deleted, so a cancelled user keeps Pro');
      if (!delivered(cancelEvents, sub.id)) {
        firstProblem ||= fail('pay-e2e', `${what} was paid and cancelled, but your webhook hasn't accepted customer.subscription.deleted (Stripe is still retrying it)`);
        continue;
      }
      return pass('pay-e2e', `${what}: paid, cancelled, and your webhook accepted both`);
    }
    return firstProblem;
  },
};

// ---------- the checks ----------

const CHECKS = {
  // Hosting and landing page: hit the live URL.
  async 'host-deploy'(ctx) {
    if (!ctx.liveUrl) return skip('host-deploy', 'no live URL recorded yet');
    const res = await get(ctx, ctx.liveUrl, { redirect: 'follow' });
    return res.ok ? pass('host-deploy', `${ctx.liveUrl} answered ${res.status}`) : fail('host-deploy', `${ctx.liveUrl} answered ${res.status}`);
  },
  async 'host-https'(ctx) {
    if (!ctx.liveUrl) return skip('host-https', 'no live URL recorded yet');
    const u = new URL(ctx.liveUrl);
    if (u.protocol !== 'https:') return fail('host-https', 'live URL is not https');
    // Ask for the app's own path: a site under a path (a GitHub Pages
    // project site) has nothing at the host's root.
    const plain = `http://${u.host}${u.pathname}`;
    const res = await get(ctx, plain);
    const loc = res.headers.get('location') || '';
    if (![301, 302, 307, 308].includes(res.status) || !loc.startsWith('https://')) {
      return fail('host-https', `${plain.replace(/\/$/, '')} does not redirect to https (got ${res.status})`);
    }
    if (!PLATFORM_HOSTS.test(u.hostname)) {
      const other = u.hostname.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`;
      try {
        const r2 = await get(ctx, `https://${other}/`);
        const loc2 = r2.headers.get('location') || '';
        if (![301, 302, 307, 308].includes(r2.status) || !loc2.includes(u.hostname)) {
          return fail('host-https', `https://${other} should redirect to ${u.hostname} (got ${r2.status})`);
        }
      } catch {
        return fail('host-https', `https://${other} doesn't answer; add it and redirect it to ${u.hostname}`);
      }
    }
    return pass('host-https', 'https on, http and www redirect');
  },
  async 'host-domain'(ctx) {
    if (!ctx.liveUrl) return skip('host-domain', 'no live URL recorded yet');
    const host = new URL(ctx.liveUrl).hostname;
    if (PLATFORM_HOSTS.test(host)) return fail('host-domain', `${host} is the host's default domain, not your own`);
    const looked = (what) => [{ kind: 'note', looked: true, text: `Looked up ${host}'s address (DNS A record): ${what}` }];
    try {
      const ips = await ctx.resolve4(host);
      return ips.length ? { ...pass('host-domain', `${host} resolves`), proof: looked(ips.slice(0, 3).join(', ')) } : { ...fail('host-domain', `${host} has no A record`), proof: looked('none') };
    } catch (e) {
      return { ...fail('host-domain', `${host} doesn't resolve (${e.code || e.message})`), proof: looked(`the lookup failed (${e.code || e.message})`) };
    }
  },
  async 'land-page'(ctx) {
    if (!ctx.liveUrl) return skip('land-page', 'no live URL recorded yet');
    const html = await ctx.page();
    const title = (html.match(/<title[^>]*>([^<]*)</i) || [])[1]?.trim();
    const h1 = /<h1[\s>]/i.test(html);
    return title && h1 ? pass('land-page', `title "${title}"`) : fail('land-page', 'home page has no <title> or <h1>');
  },
  async 'land-og'(ctx) {
    if (!ctx.liveUrl) return skip('land-og', 'no live URL recorded yet');
    const html = await ctx.page();
    const img = (html.match(/<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']+)/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image["']/i) || [])[1];
    if (!img) return fail('land-og', 'no og:image meta tag');
    const res = await get(ctx, new URL(img, ctx.liveUrl).href, { redirect: 'follow' });
    return res.ok ? pass('land-og', 'og:image loads') : fail('land-og', `og:image answered ${res.status}`);
  },
  async 'land-legal'(ctx) {
    if (!ctx.liveUrl) return skip('land-legal', 'no live URL recorded yet');
    const bad = [];
    for (const p of ['/privacy', '/terms']) {
      const res = await get(ctx, onSite(ctx.liveUrl, p), { redirect: 'follow' });
      if (!res.ok) bad.push(`${p} ${res.status}`);
    }
    return bad.length ? fail('land-legal', bad.join(', ')) : pass('land-legal', '/privacy and /terms load');
  },
  async 'mon-uptime'(ctx) {
    if (!ctx.liveUrl) return skip('mon-uptime', 'no live URL recorded yet');
    // A static site has no API to ask: its health is the page itself.
    const p = ctx.config['health.path'] || (ctx.state?.framework === 'Static site' ? '/' : '/api/health');
    let url = onSite(ctx.liveUrl, p);
    let res = await get(ctx, url, { redirect: 'follow' });
    // No path set and nothing at the usual one: the other common names for it.
    if (!res.ok && p === '/api/health' && !ctx.config['health.path']) {
      for (const other of ['/healthz', '/health']) {
        const r = await get(ctx, onSite(ctx.liveUrl, other), { redirect: 'follow' }).catch(() => null);
        if (!r?.ok) continue;
        [url, res] = [onSite(ctx.liveUrl, other), r];
        break;
      }
    }
    const shown = new URL(url).pathname;
    if (!res.ok) return fail('mon-uptime', `${shown} answered ${res.status}`);
    const hasWorkflow = ctx.files.some((f) => /\.github\/workflows\/.*uptime.*\.ya?ml$/.test(f.split(path.sep).join('/')));
    return hasWorkflow ? pass('mon-uptime', `${shown} ok and uptime workflow present`) : fail('mon-uptime', `${shown} ok but no uptime workflow`);
  },

  // Payments: ask the provider the app sells through.
  'pay-products': (ctx) => payCheck(ctx, 'pay-products', 'products'),
  'pay-webhook': (ctx) => payCheck(ctx, 'pay-webhook', 'webhook'),
  // Live keys for every payment service the app sells through.
  'pay-live': (ctx) => everySeller(ctx, 'pay-live', (p) => payCheck(ctx, 'pay-live', 'live', p)),
  'pay-e2e': (ctx) => {
    const p = useOf(ctx, 'payments');
    if (COPY_SELLERS.includes(p)) return (ctx.state.platforms || []).includes('web') ? copyE2e(ctx, 'pay-e2e', p) : skip('pay-e2e', "checked for web apps; this app's own test run stands");
    if (PAY[p]?.e2e) return (ctx.state.platforms || []).includes('web') ? payCheck(ctx, 'pay-e2e', 'e2e') : skip('pay-e2e', "checked for web apps; this app's own test run stands");
    if (CANT['pay-e2e'][p]) return cantCheck(ctx, 'pay-e2e', p);
    return STRIPE.e2e(ctx);
  },
  // Payment events the payment service still hasn't delivered to the app's
  // webhook a quarter of an hour on: the silent failure that loses orders.
  // Stripe, Paddle and Polar keep delivery records Liftoff can read; Lemon
  // Squeezy and PayPal don't share theirs, so they're named, not counted,
  // until Liftoff gets copies of their events (copyDelivery).
  'pay-delivery': (ctx) => everySeller(ctx, 'pay-delivery', (p) => (p === 'stripe' ? STRIPE.delivery(ctx) : COPY_SELLERS.includes(p) ? copyDelivery(ctx, 'pay-delivery', p) : PAY[p]?.delivery ? payCheck(ctx, 'pay-delivery', 'delivery', p) : cantCheck(ctx, 'pay-delivery', p)), { spare: COPY_SELLERS.filter((p) => !ctx.copies?.[p]) }),

  // Customers can manage or cancel their plan: the app opens the payment
  // service's portal (Stripe's must be set up to allow cancelling). One-time
  // orders have no plan, and the app stores manage their own subscriptions.
  async 'pay-portal'(ctx) {
    if (!(ctx.state.platforms || []).includes('web')) return pass('pay-portal', 'the App Store and Google Play let people manage and cancel their plan');
    const p = useOf(ctx, 'payments');
    const repo = repoOf(ctx);
    if (p === 'stripe') {
      const key = ctx.env.STRIPE_SECRET_KEY;
      if (!key) return skip('pay-portal', 'Stripe not connected');
      if (!(await sellsSubscriptions(ctx, key))) return pass('pay-portal', 'one-time orders only, so there\'s no plan to manage');
      const opens = repo.find(STRIPE_PORTAL);
      if (!opens.length) return fail('pay-portal', "the app never opens Stripe's billing portal, so people can't cancel");
      const configs = (await json(ctx, 'https://api.stripe.com/v1/billing_portal/configurations?active=true&limit=10', bearer(key))).data || [];
      if (!configs.length) return fail('pay-portal', "Stripe's billing portal isn't set up yet: save its settings in Stripe");
      if (!configs.some((c) => c.features?.subscription_cancel?.enabled)) return fail('pay-portal', "Stripe's billing portal doesn't let people cancel");
      return pass('pay-portal', `the app opens Stripe's billing portal (${repo.where(opens[0], STRIPE_PORTAL)}), and people can cancel there`);
    }
    const re = PORTAL[p];
    if (!re) return cantCheck(ctx, 'pay-portal', p);
    const found = repo.find(re);
    if (p === 'paypal') {
      if (!(await paypalSells(ctx)).subscriptions) return pass('pay-portal', 'one-time PayPal orders only, so there\'s no plan to manage');
      return found.length ? pass('pay-portal', `the app lets people cancel their PayPal plan (${repo.where(found[0], re)})`) : fail('pay-portal', "the app doesn't let people cancel their PayPal plan or point them to PayPal to do it");
    }
    return found.length ? pass('pay-portal', `the app links to ${nameOf(ctx, p)}'s customer portal (${repo.where(found[0], re)})`) : fail('pay-portal', `the app doesn't link to ${nameOf(ctx, p)}'s customer portal`);
  },

  // Pro follows the server's record: Liftoff's purchase test saw it lock
  // again once the subscription was cancelled in Stripe. A one-time order
  // has nothing to lock, so its webhook must record the order on the server.
  'pay-entitlement'(ctx) {
    const t = lastPurchaseTest(ctx.state, ctx.now);
    const again = 'run the purchase test: it checks Pro locks again after a cancel';
    if (!t) return skip('pay-entitlement', again);
    const [pro, cancel, locked] = ['pro', 'cancel', 'locked'].map((n) => t.step(n));
    const on = dayOf(t.at);
    if (pro && !pro.ok) return fail('pay-entitlement', `Liftoff's purchase test: Pro didn't unlock after paying (${on})`);
    if (locked?.ok) return pass('pay-entitlement', `Liftoff's purchase test saw Pro lock again after cancelling in Stripe (${on})`);
    if (locked) return fail('pay-entitlement', `Liftoff's purchase test: Pro stayed on after cancelling in Stripe, so the app trusts the browser (${on})`);
    if (pro?.ok && /one-time|nothing to cancel/i.test(cancel?.detail || '')) {
      const found = hookFindings(ctx).find((f) => f.id === 'pay-hook-found');
      return found?.ok ? pass('pay-entitlement', `Liftoff's purchase test unlocked the order, and your webhook records it on the server (${on})`) : fail('pay-entitlement', 'the purchase unlocked, but no webhook records the order on the server');
    }
    return skip('pay-entitlement', again);
  },

  // Someone is told when the payment webhook fails: Liftoff watches Stripe's
  // deliveries and has a channel to alert (Liftoff Cloud), or the webhook
  // reports its failures to Sentry, which has alert rules.
  async 'pay-alerts'(ctx) {
    const w = ctx.watching;
    if (w?.deliveries && w.channel) return pass('pay-alerts', `Liftoff asks ${PAY_NAME[w.from] || 'Stripe'} every hour about payment events the webhook didn't take, and alerts you in ${w.channel}`);
    const hook = hookFindings(ctx).find((f) => f.id === 'pay-hook-alert');
    if (hook?.ok) {
      const rules = await sentryRules(ctx);
      // Told some other way than error tracking: a message to the owner needs no alert rules.
      const told = moneyOf(ctx);
      if (rules === null && !told.tracker && told.reported.some((r) => !/capture|sentry|bugsnag|rollbar|honeybadger|newrelic|noticeError|highlight|logrocket/i.test(r.by))) return pass('pay-alerts', `the webhook tells someone when it fails (${told.reported[0].file}:${told.reported[0].line})`);
      if (rules === null) return skip('pay-alerts', 'set sentry.org and sentry.project to check the alerts');
      return rules ? pass('pay-alerts', `webhook failures are reported, and Sentry has ${count(rules, 'alert rule')}`) : fail('pay-alerts', 'webhook failures go to Sentry, but it has no alert rules');
    }
    // A phone app selling through the App Store or Google Play, with no webhook of its own in the code.
    if (!hook && !(ctx.state?.platforms || []).includes('web')) return skip('pay-alerts', 'Liftoff can’t check alerts for App Store and Google Play purchases yet');
    return fail('pay-alerts', w?.canDeliveries ? 'nothing alerts you when a payment fails: turn on watching with a Slack or Discord channel' : 'nothing alerts you when the payment webhook fails');
  },

  // Crashes: ask Sentry.
  async 'crash-sdk'(ctx) {
    const token = ctx.env.SENTRY_AUTH_TOKEN;
    const org = ctx.config['sentry.org'];
    const proj = ctx.config['sentry.project'];
    if (!token || !org || !proj) return skip('crash-sdk', 'set sentry.org and sentry.project to check events arrive');
    const r = await json(ctx, `https://sentry.io/api/0/projects/${org}/${proj}/events/?per_page=1`, { authorization: `Bearer ${token}` });
    return r.length ? pass('crash-sdk', 'Sentry has received events') : fail('crash-sdk', 'Sentry has never received an event: send a test error');
  },
  async 'crash-alerts'(ctx) {
    const token = ctx.env.SENTRY_AUTH_TOKEN;
    const org = ctx.config['sentry.org'];
    const proj = ctx.config['sentry.project'];
    if (!token || !org || !proj) return skip('crash-alerts', 'set sentry.org and sentry.project');
    // Classic alert rules, or a newer Sentry organization's alert workflows.
    const n = await sentryRules(ctx);
    return n ? pass('crash-alerts', count(n, 'alert rule')) : fail('crash-alerts', 'no Sentry alert rules');
  },

  // Analytics: ask PostHog which events exist. Sign-up and upgrade events
  // only count for apps that sign people in and take payments; any app
  // should track its core action.
  async 'ana-events'(ctx) {
    const key = ctx.env.POSTHOG_PERSONAL_API_KEY;
    const proj = ctx.config['posthog.project'];
    if (!key || !proj) return skip('ana-events', 'set posthog.project to check events arrive');
    const host = ctx.config['posthog.host'] || 'https://us.posthog.com';
    const r = await json(ctx, `${host}/api/projects/${proj}/event_definitions/?limit=200`, { authorization: `Bearer ${key}` });
    const names = new Set((r.results || []).map((e) => e.name));
    const f = featuresOf(ctx.state);
    const needed = [f.accounts && 'signed_up', f.payments && 'upgraded_to_pro'].filter(Boolean);
    if (!needed.length) {
      const own = [...names].filter((n) => !n.startsWith('$'));
      return own.length ? pass('ana-events', `PostHog sees the app's own events (${own.slice(0, 3).join(', ')})`) : fail('ana-events', "PostHog has only seen automatic events: track the app's core action");
    }
    const missing = needed.filter((n) => !names.has(n));
    if (!missing.length) return pass('ana-events', `${needed.join(' and ')} arrive${needed.length === 1 ? 's' : ''}`);
    // An event the code never sends won't arrive however long you wait: say so.
    const src = [...repoOf(ctx).src.values()];
    const unsent = src.length ? missing.filter((n) => !src.some((text) => text.includes(`'${n}'`) || text.includes(`"${n}"`) || text.includes(`\`${n}\``))) : [];
    const ask = { signed_up: 'when someone signs up', upgraded_to_pro: "when someone's Pro first unlocks" };
    if (unsent.length) return fail('ana-events', `the code never sends ${unsent.join(' or ')}: track ${unsent.map((n) => `${n} ${ask[n]}`).join(', and ')}`);
    return fail('ana-events', `PostHog has never seen ${missing.join(', ')}`);
  },

  // CI: ask GitHub about the latest run on the branch that ships.
  async 'ci-tests'(ctx) {
    const token = ctx.env.GITHUB_TOKEN;
    const repo = ctx.repo;
    if (!token) return skip('ci-tests', 'GitHub not connected');
    if (!repo) return skip('ci-tests', 'set github.repo: no GitHub remote found');
    const gh = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' };
    // Only what ships counts: the branch Liftoff reads the app from, or the
    // repo's default branch. A run on an unmerged pull request's branch isn't
    // a test that runs before anything ships.
    const src = ctx.state?.source;
    let branch = src?.type === 'github' && src.fullName?.toLowerCase() === repo.toLowerCase() && src.ref ? src.ref : null;
    if (!branch) branch = await json(ctx, `https://api.github.com/repos/${repo}`, gh).then((x) => x.default_branch || null, () => null);
    const q = branch ? `&branch=${encodeURIComponent(branch)}` : '';
    const r = await json(ctx, `https://api.github.com/repos/${repo}/actions/runs?per_page=20&exclude_pull_requests=true${q}`, gh);
    // Runs GitHub starts itself (GitHub Pages' "pages build and deployment",
    // Dependabot, CodeQL's default setup) aren't the app's tests.
    // A run from a workflow file the repo no longer has (deleted, renamed)
    // doesn't say anything about the code as it is.
    const code = repoOf(ctx);
    const files = new Set(code.workflows().map(([f]) => f));
    const known = code.files.length > 0; // the code was read, so its workflows are known
    const kept = (w) => !known || !w.path || !files.size || files.has(String(w.path).replace(/@.*$/, ''));
    const own = (r.workflow_runs || []).filter((w) => w.event !== 'dynamic' && !String(w.path || '').startsWith('dynamic/') && (!branch || !w.head_branch || w.head_branch === branch) && kept(w));
    if (known && !files.size && (r.workflow_runs || []).some((w) => /^\.github\/workflows\//.test(String(w.path || '')))) return fail('ci-tests', 'no CI workflow in .github/workflows now, so nothing runs the tests');
    const run = own.find((w) => w.status === 'completed');
    const on = branch ? ` on ${branch}` : '';
    if (!run) {
      if (own.length) return fail('ci-tests', `no finished workflow runs${on} yet`);
      // GitHub gave only that branch's runs: ask once more for any branch, to
      // say where CI did run (a pull request that isn't merged yet).
      const any = branch && !(r.workflow_runs || []).length
        ? await json(ctx, `https://api.github.com/repos/${repo}/actions/runs?per_page=20&exclude_pull_requests=true`, gh).catch(() => null)
        : r;
      const elsewhere = (any?.workflow_runs || []).find((w) => branch && w.head_branch && w.head_branch !== branch && w.event !== 'dynamic' && !String(w.path || '').startsWith('dynamic/'));
      if (elsewhere) return fail('ci-tests', `no workflow runs${on} yet: "${elsewhere.name}" only ran on ${elsewhere.head_branch}, so merge it first`);
      return fail('ci-tests', !(r.workflow_runs || []).length ? `no finished workflow runs${on}` : `no workflow of the app's own has run${on} (GitHub's "${r.workflow_runs[0].name}" doesn't run its tests)`);
    }
    return run.conclusion === 'success' ? pass('ci-tests', `latest run "${run.name}"${on} passed`) : fail('ci-tests', `latest run "${run.name}"${on} ${run.conclusion}`);
  },

  // Database: row-level security (Supabase) or open rules (Firebase), and backups.
  // The live database decides. Until it's connected, the code's own rules
  // file or migrations can still show the data left open.
  async 'sec-rls'(ctx) {
    const db = useOf(ctx, 'database');
    const live = db === 'supabase' ? await supabaseRls(ctx, 'sec-rls') : db === 'firebase' ? await firebaseRules(ctx, 'sec-rls') : await cantCheck(ctx, 'sec-rls', db);
    if (live.ok !== null) return live;
    return rlsInCode(ctx, db) || live;
  },
  'sec-backup'(ctx) {
    const db = useOf(ctx, 'database');
    if (db === 'supabase') return supabaseBackup(ctx, 'sec-backup');
    if (db === 'neon') return neonBackup(ctx, 'sec-backup');
    return cantCheck(ctx, 'sec-backup', db);
  },

  // Secrets in the shipped code: scan locally.
  async 'sec-keys'(ctx) {
    const scan = (ctx.memo.secretScan ||= secretScan(ctx.root));
    const hits = (ctx.memo.secrets ||= scan.hits);
    const read = fileReader(ctx.root);
    const proof = [
      { kind: 'note', looked: true, text: `Looked for ${scan.kinds} kinds of secret key in ${scan.looked} files, build output included (.env files and tests left out)` },
      ...hits.slice(0, 3).map((h) => ({ kind: 'code', file: h.file, line: h.line, text: String(read(h.file)).split('\n')[h.line - 1] ?? '' })),
    ];
    return hits.length
      ? { ...fail('sec-keys', hits.slice(0, 3).map((h) => `${h.kind} in ${h.file}`).join('; ') + (hits.length > 3 ? ` (+${hits.length - 3} more)` : '')), proof }
      : { ...pass('sec-keys', 'no secret keys in client code or build output'), proof };
  },

  // Email: SPF and DKIM records on the sending domain.
  async 'email-domain'(ctx) {
    const domain = ctx.config['email.domain'];
    if (!domain) return skip('email-domain', 'set email.domain');
    const txt = async (name) => {
      try {
        return (await ctx.resolveTxt(name)).map((r) => r.join(''));
      } catch {
        return [];
      }
    };
    const provider = useOf(ctx, 'email');
    // SendGrid says itself whether it has verified the domain's records.
    if (provider === 'sendgrid' && ctx.env.SENDGRID_API_KEY) {
      const list = await json(ctx, `https://api.sendgrid.com/v3/whitelabel/domains?domain=${encodeURIComponent(domain)}&limit=50`, bearer(ctx.env.SENDGRID_API_KEY));
      const d = (Array.isArray(list) ? list : []).find((x) => x.domain === domain);
      if (!d) return fail('email-domain', `${domain} isn't set up for sending in SendGrid`);
      return d.valid ? pass('email-domain', `SendGrid has verified ${domain}'s DNS records`) : fail('email-domain', `SendGrid hasn't verified ${domain}'s DNS records yet`);
    }
    const selector = ctx.config['email.dkim'] || { resend: 'resend', sendgrid: 's1' }[provider];
    if (!selector) return skip('email-domain', `set email.dkim to the DKIM selector ${nameOf(ctx, provider)} gave you`);
    const candidates = [domain, `send.${domain}`];
    let spf = false;
    for (const c of candidates) if ((await txt(c)).some((r) => r.startsWith('v=spf1'))) spf = true;
    // Postmark sends from its own return path, so the domain needs DKIM only.
    if (provider === 'postmark') spf = true;
    const dkim = (await txt(`${selector}._domainkey.${domain}`)).some((r) => r.includes('p='));
    if (!spf || !dkim) return fail('email-domain', `${!spf ? 'SPF' : ''}${!spf && !dkim ? ' and ' : ''}${!dkim ? 'DKIM' : ''} missing on ${domain}`);
    return pass('email-domain', `${provider === 'postmark' ? 'DKIM' : 'SPF and DKIM'} found on ${domain}`);
  },
};

// The checks in their own files: the code (lib/checks-code.mjs), the live
// site (lib/checks-site.mjs), the services the app runs on
// (lib/checks-services.mjs), the app stores (lib/checks-stores.mjs) and the
// deeper security checks (lib/checks-security.mjs).
Object.assign(CHECKS, CODE_CHECKS, SITE_CHECKS, SERVICE_CHECKS, STORE_CHECKS, SECURITY_CHECKS);

export const VERIFIABLE = Object.keys(CHECKS);

function defaultCtx(state, env, files, overrides) {
  const ctx = {
    state,
    root: state.root,
    liveUrl: state.liveUrl,
    config: state.config || {},
    env,
    files,
    repo: undefined,
    now: Date.now(),
    checkout: null, // a Checkout Session id: pay-e2e checks only that purchase
    failedTest: null, // { at, detail } of a purchase test that failed: pay-e2e ignores purchases before it
    timeout: 10_000,
    fetch: globalThis.fetch,
    resolve4: dns.resolve4,
    resolveTxt: dns.resolveTxt,
    resolveMx: dns.resolveMx,
    // What Liftoff Cloud watches for the app: { uptime, deliveries, canDeliveries, from, channel }.
    watching: null,
    uses: null, // what the app uses per category (usesOf); Liftoff Cloud adds the user's own services
    names: {}, // labels for the user's own services, by id
    modes: {}, // sandbox or live per account, when the key check found out
    copies: undefined, // Liftoff Cloud: its copies of Lemon Squeezy and PayPal events, by provider ({} when none are on)
    cleanup: [], // what the checks opened and verify closes at the end
    ...overrides,
  };
  ctx.uses ||= usesOf(state);
  ctx.memo = {};
  // Several checks read the home page; fetch it once.
  ctx.page = () => once(ctx.memo, 'home', () => ctx
    .fetch(ctx.liveUrl, { redirect: 'follow', signal: AbortSignal.timeout(ctx.timeout) })
    .then((res) => (res.ok ? res.text() : '')));
  // Liftoff Cloud passes the repo (or null) itself: its copies have no git remote.
  if (ctx.repo === undefined) ctx.repo = githubRepo(state);
  return ctx;
}

// Requests that carry no key or cookie (a page of the live site, a probe of
// the webhook) are what anyone could see, so a piece of the answer is kept as
// proof. Requests with a key, and the package lookups, keep only a count.
const PUBLIC_DATA = /(^|\.)(osv\.dev|npmjs\.org|npmjs\.com|googleapis\.com)$/;
const CREDENTIALS = /^(authorization|cookie|x-api-key|apikey|x-auth-token|x-postmark-server-token|private-token)$/i;
function anonymous(url, opts = {}) {
  const h = opts.headers;
  const names = !h ? [] : typeof h.keys === 'function' && !Array.isArray(h) ? [...h.keys()] : Array.isArray(h) ? h.map((p) => p[0]) : Object.keys(h);
  return !names.some((n) => CREDENTIALS.test(n)) && !PUBLIC_DATA.test(hostOf(String(url?.url ?? url)) || '');
}

// Checks that look for something in JavaScript and TypeScript source (and
// Swift, Kotlin, Dart). In a Python or Ruby app, not finding it there proves
// nothing, so they wait instead of failing. What a service saw still counts.
const READS_SOURCE = new Set(['ana-sdk', 'ana-identify', 'grow-activation', 'auth-delete', 'ai-server', 'ai-limits', 'ai-errors', 'ai-cap', 'up-limits', 'up-private', 'ugc-report', 'ugc-filter', 'ugc-remove', 'grow-feedback', 'grow-review', 'crash-sourcemaps', 'pay-restore', 'auth-apple', 'sec-owner', 'sec-rate']);
const unreadIn = (lang, r) => lang && r.ok === false && READS_SOURCE.has(r.id) && !/PostHog|Sentry/.test(r.detail || '')
  ? skip(r.id, `Liftoff can't read this in ${lang} code yet: check it yourself`)
  : r;

// Run every check that applies to the app (or just `only`) and return results.
// Each result carries `proof` (lib/evidence.mjs): the requests the check made
// and what came back, and the lines of code it read.
export async function runVerify(state, { env = process.env, files = [], only = null, ...overrides } = {}) {
  const ctx = defaultCtx(state, env, files, overrides);
  const rec = recorder(ctx.fetch, { own: anonymous });
  ctx.fetch = rec.fetch;
  // Every check that fits the app, including ones added to the catalog since it was last read.
  const fit = new Set(checklistFor(state.platforms || [], featuresOf(state)).map((c) => c.id));
  const ids = VERIFIABLE.filter((id) => fit.has(id) && (!only || only.includes(id)));
  const lang = lightlyRead(state.framework);
  const runs = await Promise.all(
    ids.map(async (id) => {
      const { result, seen } = await asCheck(async () => {
        try {
          return await CHECKS[id](ctx);
        } catch (e) {
          return skip(id, `couldn't check: ${e.message}`);
        }
      });
      return { result: unreadIn(lang, result), seen };
    }),
  );
  // Close what the checks opened (a Google Play edit).
  await Promise.all((ctx.cleanup || []).map((f) => f()));
  await rec.settle();
  const repo = ctx.memo.repo;
  const read = (f) => repo?.src.get(f) ?? fileReader(ctx.root)(f);
  return runs.map(({ result, seen }) => {
    let proof = proofFor(result, seen, rec.log, read);
    // Every result says how it was reached, even with nothing to point at.
    if (!proof.length && (result.ok === true || result.ok === false)) proof = [howChecked(result.id, result.id in CODE_CHECKS ? repo?.files?.length || 0 : 0)];
    const { proof: _, ...rest } = result;
    return proof.length ? { ...rest, proof } : rest;
  });
}

// Write results into the checklist.
export function applyVerify(state, results) {
  const at = new Date().toISOString();
  const known = new Set(CHECKLIST.map((c) => c.id));
  for (const r of results) {
    if (!state.checklist[r.id] && known.has(r.id)) state.checklist[r.id] = { done: false, by: null, at: null };
    const cur = state.checklist[r.id];
    if (!cur) continue;
    cur.verify = { ok: r.ok, detail: r.detail, at, ...(r.proof?.length ? { proof: r.proof } : {}) };
    if (r.ok === true) Object.assign(cur, { done: true, by: 'verified', at });
    else if (r.ok === false) Object.assign(cur, { done: false, by: null, at: null });
    // No live address any more: a proof of the site from when it had one
    // (made before liveAddressChanged took them back) doesn't stand.
    else if (!state.liveUrl && LIVE_CHECKS.includes(r.id) && cur.by === 'verified') Object.assign(cur, { done: false, by: null, at: null });
  }
  state.lastVerifiedAt = at;
  return state;
}

// A check Liftoff proves itself counts once verify proves it (or the code
// scan finds it), never on someone's word: a tick by hand, or by Claude from
// before the check became one Liftoff can prove (Stripe connected later), is
// taken back. `provable(id)` says which checks Liftoff proves for this app.
// Returns the ids taken back.
export function dropHandTicks(state, provable) {
  const back = [];
  for (const [id, cur] of Object.entries(state.checklist || {})) {
    if (!cur?.done || cur.by === 'verified' || cur.by === 'auto' || !provable(id)) continue;
    Object.assign(cur, { done: false, by: null, at: null });
    back.push(id);
  }
  return back;
}
