// The Launch Pass: Liftoff Cloud charges once per app, through Liftoff's own
// Stripe account (not the person's), for the parts that cost money to run or
// that only Liftoff can grant:
//
//   - cloud runs, with a set amount of tokens included (Claude time,
//     counted in Liftoff's own unit: see lib/brand.mjs)
//   - Liftoff's purchase test in its own browser
//   - launch reports and the "Launch certified" badge
//
// Importing, the scan, verify, Pulse, the Flight Board and the readiness
// score stay free: they're how people see what's left before they pay.
//
// Watch and Pro are the monthly plans, per app, for watching it once it's
// live (lib/watch.mjs): uptime, every check again each day (leaked keys and
// the security checks with them), and alerts. Watch is just that, at a small
// price, for people still finding out whether anyone wants their app. Pro adds
// the assistant's weekly check-up (lib/checkups.mjs). Every Launch Pass comes
// with 30 days of watching, and a plan started during those days charges
// nothing until they end. A pass bought for an app already paying for Watch
// or Pro covers that plan's next payment instead, as a credit on the
// person's Stripe customer (passOnPlan). Each is a Stripe subscription on the same account,
// one per app, which the person switches, cancels or manages from the app's
// page. Underneath both are the same kind of subscription ('pro' in Stripe's
// metadata), with metadata.plan saying which: 'watch', or 'pro' when it's
// missing (plans bought before Watch existed).
//
// Billing is off until LIFTOFF_STRIPE_SECRET_KEY is set, and then everything
// above needs a pass. Stripe Checkout takes the payment; the pass is granted
// when the person comes back from Checkout (the server reads the session from
// Stripe) or when Stripe's webhook says so, whichever is first. Pro follows
// the subscription as Stripe's webhook reports it, read again from Stripe each
// time so events arriving out of order can't leave it wrong.
//
// Done for you (lib/done.mjs) is a Launch Pass bought at its own price, with
// more tokens: Pilot does every step, and if the app isn't Launch certified
// within its days, Liftoff refunds it by itself. It's off until its price is
// set (LIFTOFF_DONE_USD), and it's the same pass underneath, so a refund or a
// dispute does to it what it does to any pass.
//
// Money back works the same way: on a refund or a dispute, the charge is read
// again from Stripe. A Launch Pass whose payment is fully refunded, or
// disputed, is taken back: its paid parts lock, its watching days end, a Pro
// plan that hasn't charged yet ends, a plan payment it covered and Stripe
// hasn't used yet is charged as usual, and its certificate is withdrawn
// (report.mjs badgeNow). A dispute that closes with the payment standing gives
// it back. A refund of the Pro month someone is in, or a dispute of any Pro
// payment, ends Pro at once. Partial refunds change nothing. The refund policy
// people read (legal.mjs) says the same.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError } from './http.mjs';
import { toTokens, tokenWord } from './brand.mjs';
import { stripeConnected } from './accounts.mjs';
import { codeSize } from './archive.mjs';
import { sellsOf } from './importer.mjs';
import { sellsWithStripe } from '../../lib/verify.mjs';

const SESSION = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
const SUB = /^sub_[A-Za-z0-9_]{8,200}$/;
const CUSTOMER = /^cus_[A-Za-z0-9_]{6,200}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CHARGE = /^(ch|py)_[A-Za-z0-9_]{8,200}$/;
const PAYMENT = /^pi_[A-Za-z0-9_]{8,200}$/;
const INVOICE = /^in_[A-Za-z0-9_]{8,200}$/;
const KIND = 'launch_pass';
const PRO = 'pro';
// The monthly plans, by what metadata.plan says. Anything else is Pro.
const planOf = (v) => (v === 'watch' ? 'watch' : 'pro');
const PLAN_NAME = { watch: 'Watch', pro: 'Pro' };
// What someone sees who tries to buy before Liftoff takes real payments.
export const NOT_YET = 'Liftoff isn’t taking payments yet. The free scan, checks and Verify work now.';
// The subscription states that keep Pro on. past_due: a payment failed and
// Stripe is retrying it, so watching carries on while it does.
const PRO_ON = new Set(['active', 'trialing', 'past_due']);
// If Stripe's word about a renewal never arrives, Pro stays on this long past
// the end of the paid month before it stops.
const PRO_GRACE = 3 * 86_400_000;
// Stripe wants a trial to end at least 48 hours after Checkout opens.
const MIN_TRIAL_S = 49 * 3600;
const SUB_EVENTS = new Set(['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'customer.subscription.paused', 'customer.subscription.resumed']);
// Stripe's events for money going back, or coming back: each one is followed
// to its charge, and the charge is read again from Stripe.
const MONEY_EVENTS = new Set(['charge.refunded', 'charge.refund.updated', 'refund.created', 'refund.updated', 'refund.failed', 'charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed', 'charge.dispute.funds_withdrawn', 'charge.dispute.funds_reinstated']);
// A dispute in one of these states holds the payment back until it closes.
// 'lost' keeps it back; won, warning_closed and prevented give it back.
const DISPUTE_OPEN = new Set(['warning_needs_response', 'warning_under_review', 'needs_response', 'under_review']);
// A subscription in one of these states is over in Stripe already.
const SUB_OVER = new Set(['canceled', 'incomplete_expired']);
const OPEN_RUN = new Set(['starting', 'running', 'needs-you', 'budget']);
const LIVE_KEY = /^(sk|rk)_live_/;
const MAX_SKEW_S = 300;
// Watching (lib/watch.mjs) is what Pro pays for. Every Launch Pass comes
// with this many days of it, so people see it work before they're asked to pay.
export const PRO_DAYS_WITH_PASS = 30;
const DAY = 86_400_000;
// Why an app can't buy Done for you (Billing.doneFit), as people read it.
const DONE_WHY = {
  off: 'Done for you isn’t offered on this server.',
  free: 'This account’s apps are free, so there’s nothing to buy.',
  'not-web': 'Done for you is for web apps for now.',
  'not-github': 'Done for you needs the app from GitHub, for the pull requests.',
  used: 'Done for you and its guarantee come once per app, and this app had them.',
  'has-pass': 'This app already has its Launch Pass.',
  'too-big': 'Done for you is for small and medium apps for now. The Launch Pass works for this one.',
};

// What the pass adds for one app. The purchase test runs on web apps that
// take payments through Stripe, and only web and iPhone apps can be
// certified so far, so an app the pass can't fully serve yet isn't sold those parts.
// onPlan: the plan the app already pays for ({ word, usd }), whose next
// payment the pass covers in place of its days of watching.
export const passIncludes = (name, { web = true, ios = false, purchaseTest = true, watch = true, onPlan = null } = {}) => [
  `${name} runs the launch steps in the cloud`,
  purchaseTest ? 'Liftoff’s own purchase test, with screenshots' : null,
  web || ios ? 'Launch reports and the “Launch certified” badge' : 'A launch report to share, with every check and a score',
  watch ? (onPlan ? `${onPlan.word}’s next payment covered ($${onPlan.usd}), in place of ${PRO_DAYS_WITH_PASS} days of watching` : `${PRO_DAYS_WITH_PASS} days of Liftoff watching the live app, with alerts`) : null,
].filter(Boolean);

// What the pass doesn't do for this app yet, said before anyone pays.
export function passLater({ web = true, ios = false, purchaseTest = true, orders = false } = {}) {
  if (!web && ios) return 'Liftoff’s purchase test is for web apps for now. It doesn’t buy through the App Store yet.';
  if (!web) return 'For Google Play apps, Liftoff’s purchase test and the “Launch certified” badge come later. Web and iPhone apps get the badge now.';
  if (orders) return 'Liftoff’s purchase test buys a subscription, so it doesn’t run on one-time orders yet. Stripe’s records still prove each payment.';
  if (!purchaseTest) return 'Liftoff’s purchase test is for apps that take payments through Stripe. It opens for this app once it does.';
  return null;
}

// A pass holds while any payment for it still stands. Each payment in
// p.paid may carry taken: { why, at, open, charge, claudeUsd } once Stripe
// says it was refunded or disputed.
export function passHolds(p) {
  if (!p) return false;
  const paid = p.paid || [];
  return !paid.length || paid.some((x) => !x.taken);
}

// The Claude time on a pass, without what came with payments taken back.
export function includedUsd(p) {
  const back = (p.paid || []).reduce((n, x) => n + (x.taken ? x.taken.claudeUsd || 0 : 0), 0);
  return money(Math.max(0, (p.claudeUsd || 0) - back));
}

// A person's records without what was bought with Stripe's test key. Stripe
// keeps test and live apart, so to a live key those customers and plans don't
// exist, and a test card must not keep a pass open. A customer always comes
// with a plan: with only test plans, it's a test customer.
function liveOnly(b) {
  const live = (all, isTest) => Object.fromEntries(Object.entries(all).filter(([, x]) => !isTest(x)));
  const passes = live(b.passes, (p) => p.paid?.length && p.paid.every((x) => x.livemode === false));
  const pro = live(b.pro, (sub) => sub.livemode === false);
  return { ...b, passes, pro, customer: Object.keys(pro).length ? b.customer : null };
}

const money = (n) => Math.round(n * 100) / 100;
const cents = (usd) => String(Math.round(usd * 100));
const idOf = (v) => (typeof v === 'string' ? v : typeof v?.id === 'string' ? v.id : null);
const isoOf = (unix) => (Number.isFinite(unix) && unix > 0 ? new Date(unix * 1000).toISOString() : null);
const dayOf = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

// Stripe didn't answer, or couldn't just now: the same request may go through
// later. Any other 4xx is Stripe's final word.
const worthRetrying = (e) => !(e?.stripeStatus >= 400 && e.stripeStatus < 500) || e.stripeStatus === 409 || e.stripeStatus === 429;

// Stripe's webhook signature: t=<unix>,v1=<hex hmac of "<t>.<body>">.
export function checkStripeSignature(secret, header, raw, now = Date.now()) {
  const parts = {};
  for (const kv of String(header || '').split(',')) {
    const [k, v] = kv.split('=');
    if (k && v) (parts[k.trim()] ||= []).push(v.trim());
  }
  const t = Number(parts.t?.[0]);
  if (!Number.isFinite(t) || Math.abs(now / 1000 - t) > MAX_SKEW_S) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest();
  return (parts.v1 || []).some((sig) => {
    const got = Buffer.from(sig, 'hex');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  });
}

export class Billing {
  constructor(ctx, fetch = globalThis.fetch) {
    this.ctx = ctx;
    this.cfg = ctx.config.billing;
    this.fetch = fetch;
    this.told = {}; // when admins last heard about each kind of payment trouble
  }

  get enabled() {
    return !!this.cfg.secretKey;
  }

  // ---------- records ----------

  file(uid) {
    return path.join(this.ctx.store.userDir(uid), 'billing.json');
  }

  load(uid) {
    try {
      const b = JSON.parse(fs.readFileSync(this.file(uid), 'utf8'));
      const all = { passes: b.passes || {}, sessions: b.sessions || [], pro: b.pro || {}, customer: b.customer || null, ...(b.held?.length ? { held: b.held } : {}) };
      return LIVE_KEY.test(this.cfg.secretKey) ? liveOnly(all) : all;
    } catch {
      return { passes: {}, sessions: [], pro: {}, customer: null };
    }
  }

  save(uid, b) {
    const file = this.file(uid);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(b, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  // Every checkout and payment, one JSON line each, kept for the books (and
  // the free scan to Launch Pass numbers). User ids only, no names or emails.
  log(entry) {
    try {
      const dir = path.join(this.ctx.config.dataDir, 'billing');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.appendFileSync(path.join(dir, 'log.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
    } catch (e) {
      this.notifyAdmins('books', 'A line for the payment books couldn’t be saved. The payment itself isn’t affected.', e);
    }
  }

  // GitHub logins that get every pass free (the team, testers).
  free(uid) {
    const login = String(this.ctx.store.getUser(uid)?.login || '').toLowerCase();
    return !!login && this.cfg.freeLogins.includes(login);
  }

  // The app's Launch Pass while it holds: at least one of its payments
  // hasn't been refunded or disputed. Null otherwise.
  pass(uid, slug) {
    const p = this.load(uid).passes[slug];
    return passHolds(p) ? p : null;
  }

  // A pass that was taken back (every payment refunded or disputed):
  // { at, why: 'refund' | 'dispute', open } where open means the dispute
  // hasn't closed yet. Null when there's no such pass, or nothing is locked.
  revoked(uid, slug) {
    if (!this.enabled || this.free(uid)) return null;
    const p = this.load(uid).passes[slug];
    if (!p || passHolds(p)) return null;
    const last = (p.paid || []).map((x) => x.taken).filter(Boolean).sort((a, b) => String(a.at).localeCompare(String(b.at))).at(-1);
    return last ? { at: last.at, why: last.why, open: !!last.open, ...(p.done?.refund && last.why === 'refund' ? { guarantee: true } : {}) } : null;
  }

  // Whether the paid parts are open for this app.
  unlocked(uid, slug) {
    return !this.enabled || this.free(uid) || !!this.pass(uid, slug);
  }

  // This app's Pro subscription as last heard from Stripe, or null.
  subscription(uid, slug) {
    return this.load(uid).pro[slug] || null;
  }

  // Whether a subscription keeps Pro on now.
  subOn(sub, now = Date.now()) {
    if (!sub || !PRO_ON.has(sub.status)) return false;
    const end = Date.parse(sub.periodEnd || '');
    return !end || now < end + PRO_GRACE;
  }

  // Whether Liftoff watches this app: { active, via, until, plan, level }.
  // via is 'open' (payments off, so everything is free), 'free' (a
  // LIFTOFF_FREE_LOGINS login), 'pro' (a monthly plan, Watch or Pro), 'pass'
  // (the days that come with the Launch Pass), 'ended' (those days are over)
  // or 'none' (no pass yet). plan says where the monthly plan stands, for the
  // page. level is what's included now: 'pro' (the weekly check-up too),
  // 'watch' (watching only: the Watch plan, or the pass's days), or null.
  pro(uid, slug, now = Date.now()) {
    if (!this.enabled) return { active: true, via: 'open', until: null, plan: null, level: 'pro' };
    if (this.free(uid)) return { active: true, via: 'free', until: null, plan: null, level: 'pro' };
    const sub = this.subscription(uid, slug);
    if (this.subOn(sub, now)) {
      // A Launch Pass bought while on the plan covers its next payment.
      const credit = (this.pass(uid, slug)?.paid || []).find((x) => x.credit?.txn && !x.taken && !x.credit.back)?.credit;
      const plan = {
        status: sub.status,
        renewsAt: sub.cancelAt ? null : sub.periodEnd,
        endsAt: sub.cancelAt,
        chargesFrom: sub.status === 'trialing' ? sub.trialEnd : null,
        pastDue: sub.status === 'past_due',
        ...(credit && now < Date.parse(credit.until || '') ? { covered: { at: credit.until, usd: credit.usd } } : {}),
      };
      return { active: true, via: 'pro', until: sub.cancelAt || null, plan, level: planOf(sub.plan) };
    }
    const p = this.pass(uid, slug);
    if (!p) return { active: false, via: 'none', until: null, plan: null, level: null };
    const until = Date.parse(p.at) + PRO_DAYS_WITH_PASS * DAY;
    return { active: now < until, via: now < until ? 'pass' : 'ended', until: new Date(until).toISOString(), plan: null, level: now < until ? 'watch' : null };
  }

  // A monthly plan's price: Watch's, or Pro's. Null when Watch isn't offered.
  planUsd(plan) {
    return planOf(plan) === 'watch' ? this.cfg.watchUsd || null : this.cfg.proUsd;
  }

  // The runs a pass pays for: not the ones from before it was first bought (the
  // free beta), nor Pro's weekly check-ups, which Pro pays for (lib/checkups.mjs).
  passRuns(uid, slug, p) {
    const since = p.paid?.[0]?.at || p.at || '';
    return this.ctx.store.listRuns(uid, slug).filter((r) => !r.checkup && String(r.createdAt) >= since);
  }

  // Claude time on the pass, in dollars: what's included, what finished runs
  // cost, and what open runs may still spend (their budget), so a new run
  // never takes more than is left. used = spent + held, where held is what
  // open runs may still spend. People see it in tokens (tokensOf).
  claudeTime(uid, slug) {
    const p = this.pass(uid, slug);
    if (!p) return null;
    let spent = p.spentBefore || 0;
    let held = 0;
    for (const r of this.passRuns(uid, slug, p)) {
      const live = this.ctx.runs?.live?.get(r.id) || r;
      const cost = live.cost ?? 0;
      spent += cost;
      if (OPEN_RUN.has(live.status)) held += Math.max(0, (live.budgetUsd ?? 0) - cost);
    }
    const included = includedUsd(p);
    const used = spent + held;
    return { included, used: money(used), left: money(Math.max(0, included - used)), spent: money(spent), held: money(held) };
  }

  get rate() {
    return this.ctx.config.tokensPerUsd;
  }

  // The pass's Claude time as people see it: tokens spent, tokens held for
  // runs still going, and what's left.
  tokensOf(t) {
    const tokens = (usd) => toTokens(usd, this.rate);
    return { included: tokens(t.included), used: tokens(t.spent), held: tokens(t.held), left: tokens(t.left), usedUp: t.left < 1 };
  }

  usedUpError(t) {
    return new HttpError(402, `The ${tokenWord(toTokens(t.included, this.rate))} that came with this app's Launch Pass are used up.`);
  }

  // ---------- what the paid parts check ----------

  require(uid, slug, what) {
    if (this.unlocked(uid, slug)) return;
    if (this.notYet(uid)) throw new HttpError(402, `${what} is part of the Launch Pass, which opens once Liftoff takes payments. The free scan, checks and Verify work now.`);
    throw new HttpError(402, `${what} is part of the Launch Pass for this app ($${this.cfg.passUsd}, once). Get it on the app's page.`);
  }

  // The budget a new run gets: the usual per-run budget, or what's left of
  // the pass's Claude time if that's less. whole: everything that's left (Done
  // for you's every-step run, so it doesn't stop to ask about tokens).
  runBudget(uid, slug, { whole = false } = {}) {
    this.require(uid, slug, 'Running a launch in the cloud');
    const usual = this.ctx.config.runBudgetUsd;
    if (!this.enabled || this.free(uid)) return usual;
    const t = this.claudeTime(uid, slug);
    if (t.left < 1) throw this.usedUpError(t);
    return whole ? t.left : Math.min(usual, t.left);
  }

  // How much a paused run may add to its budget.
  raiseLimit(uid, slug, add) {
    if (!this.enabled || this.free(uid)) return add;
    this.require(uid, slug, 'Running a launch in the cloud');
    const t = this.claudeTime(uid, slug);
    if (t.left < 1) throw this.usedUpError(t);
    return Math.min(add, t.left);
  }

  // When an app is removed, what its runs cost stays counted against its pass,
  // so removing and importing it again doesn't reset its tokens. Its Pro plan
  // stops renewing first (the month already paid for stays, in case the app
  // comes back); if Stripe can't be reached, the app isn't removed.
  async appRemoved(uid, slug) {
    const sub = this.subscription(uid, slug);
    if (this.enabled && this.subOn(sub) && !sub.cancelAt) await this.setRenewal(uid, slug, false, 'app-removed');
    const b = this.load(uid);
    const p = b.passes[slug];
    if (!p) return;
    const used = this.passRuns(uid, slug, p).reduce((n, r) => n + (r.cost ?? 0), 0);
    p.spentBefore = money((p.spentBefore || 0) + used);
    this.save(uid, b);
  }

  // Which parts of the pass this app can use now. The purchase test signs up
  // and buys a subscription, so a shop that sells one-time orders isn't sold it.
  fit(uid, state) {
    const orders = sellsOf(state) === 'orders';
    return {
      web: (state.platforms || []).includes('web'),
      ios: (state.platforms || []).includes('ios'),
      purchaseTest: !orders && sellsWithStripe(state, { stripeConnected: stripeConnected(this.ctx.store, uid) }),
      orders,
      watch: !!this.ctx.config.watch?.on,
      github: state.source?.type === 'github',
      onPlan: this.coverable(uid, state.slug),
    };
  }

  // The plan whose next payment a Launch Pass bought now would cover:
  // { word, plan, usd, until } for an app paying for Watch or Pro, renewing, with no
  // pass holding (a pass bought again for more tokens adds no new days).
  // Null otherwise, and the pass comes with its days of watching.
  coverable(uid, slug) {
    if (!this.enabled || this.free(uid) || this.pass(uid, slug)) return null;
    return this.planToCover(uid, slug);
  }

  // Whether this app can buy Done for you now: { offer, why }. offer is its
  // price, tokens and days; why says what's missing when there's none.
  doneFit(uid, state) {
    const d = this.cfg.done || {};
    const fit = this.fit(uid, state);
    const p = this.load(uid).passes[state.slug];
    let why = null;
    if (!this.enabled || !d.usd) why = 'off';
    else if (this.free(uid)) why = 'free';
    else if (!fit.web) why = 'not-web';
    else if (!fit.github) why = 'not-github';
    else if (p?.done) why = 'used'; // the guarantee is once per app
    else if (passHolds(p)) why = 'has-pass';
    // Bigger apps take more tokens than it includes: not until real run costs say how many.
    else if ((this.sizeOf(state)?.files ?? 0) > (d.maxFiles || Infinity)) why = 'too-big';
    return { offer: why ? null : { usd: d.usd, tokens: toTokens(d.claudeUsd, this.rate), days: d.days }, why };
  }

  // The app's code size from its import (lib/archive.mjs codeSize). Apps
  // imported before it was measured are measured once here.
  sizeOf(state) {
    if (state.size) return state.size;
    const key = `${state.root}@${state.source?.importedAt || ''}`;
    this.sizes ||= new Map();
    if (!this.sizes.has(key)) {
      let size = null;
      try {
        size = state.root ? codeSize(state.root) : null;
      } catch {
        size = null;
      }
      this.sizes.set(key, size);
    }
    return this.sizes.get(key);
  }

  // What the Flight Board shows.
  view(uid, state) {
    // Off, everything is free; the Plan tab still says what's for sale, and at what price.
    if (!this.enabled) return { enabled: false, unlocked: true, off: { passUsd: this.cfg.passUsd, watchUsd: this.cfg.watchUsd || null, proUsd: this.cfg.proUsd, doneUsd: this.cfg.done?.usd || null } };
    const free = this.free(uid);
    const p = this.pass(uid, state.slug);
    const fit = this.fit(uid, state);
    return {
      enabled: true,
      unlocked: free || !!p,
      free,
      // runTokens: what one run may use before it checks with the person.
      price: { usd: this.cfg.passUsd, tokens: toTokens(this.cfg.claudeUsd, this.rate), runTokens: toTokens(this.ctx.config.runBudgetUsd, this.rate) },
      includes: passIncludes(this.ctx.config.assistant, fit),
      later: passLater(fit),
      testMode: /^(sk|rk)_test_/.test(this.cfg.secretKey),
      // Payments aren't live yet (lib/guard.mjs): in production with a test
      // key, only admins and free logins can buy, since anyone else could pay
      // with a test card for runs that stay locked.
      notYet: this.notYet(uid),
      pass: p ? { at: p.at, tokens: this.tokensOf(this.claudeTime(uid, state.slug)) } : null,
      // A pass that was refunded or is disputed: { at, why, open }.
      revoked: p ? null : this.revoked(uid, state.slug),
      // Pro: its price, and whether there's a Stripe billing page to send people to.
      pro: { usd: this.cfg.proUsd, billingPage: !!this.load(uid).customer },
      // Watch, the smaller monthly plan, when it's offered.
      watch: this.cfg.watchUsd ? { usd: this.cfg.watchUsd } : null,
      // Done for you, when this app can buy it (lib/done.mjs).
      done: this.doneFit(uid, state).offer,
    };
  }

  // ---------- Stripe ----------

  // missingOk: a 404 (the thing is gone from Stripe) answers null instead of failing.
  // idempotencyKey: Stripe does a POST with the same key only once.
  async stripe(method, pathname, form = null, { problem, missingOk = false, idempotencyKey = null } = {}) {
    const res = await this.fetch(`${this.cfg.api}/v1/${pathname}`, {
      method,
      headers: { authorization: `Bearer ${this.cfg.secretKey}`, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.json().catch(() => ({}));
    if (missingOk && res.status === 404) return null;
    if (!res.ok) {
      console.error(`[liftoff-cloud] Stripe ${method} ${pathname}: ${res.status} ${body.error?.message || ''}`);
      throw Object.assign(new HttpError(502, problem || "Stripe didn't take the request just now. Try again in a minute."), { stripeStatus: res.status });
    }
    return body;
  }

  // The line on Stripe's Checkout page and receipt: what this app gets.
  description(uid, state) {
    const { web, ios, purchaseTest, watch, onPlan } = this.fit(uid, state);
    const parts = [`cloud runs with ${this.ctx.config.assistant} and ${tokenWord(toTokens(this.cfg.claudeUsd, this.rate))}`];
    if (purchaseTest) parts.push('the purchase test');
    parts.push(web || ios ? 'the launch report and badge' : 'a launch report');
    if (watch) parts.push(onPlan ? `${onPlan.word}’s next payment ($${onPlan.usd})` : `${PRO_DAYS_WITH_PASS} days of watching`);
    return `For ${String(state.name).slice(0, 80)}: ${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}.`;
  }

  // Done for you's line on Checkout and the receipt.
  doneDescription(uid, state) {
    const d = this.cfg.done;
    const onPlan = this.coverable(uid, state.slug);
    return `For ${String(state.name).slice(0, 80)}: ${this.ctx.config.assistant} does every launch step for you, with ${tokenWord(toTokens(d.claudeUsd, this.rate))}, the purchase test where it applies, the launch report and badge, and ${onPlan ? `${onPlan.word}’s next payment ($${onPlan.usd})` : `${PRO_DAYS_WITH_PASS} days of watching`}. If it isn't Launch certified within ${d.days} days, Liftoff refunds this payment.`;
  }

  // The line under Checkout's pay button: where Liftoff's terms and refund
  // policy are (lib/legal.mjs). Stripe shows it as plain text.
  termsLine(pro = false) {
    const base = this.ctx.config.publicUrl;
    return `${pro ? 'Renews monthly until you cancel. ' : ''}By paying, you agree to Liftoff's terms (${base}/terms) and refund policy (${base}/refunds).`;
  }

  // Whether this person can't buy yet: payments aren't live, and they aren't
  // an admin (who tests with Stripe's test card) or a free login.
  notYet(uid) {
    return !!this.ctx.guard?.locked(uid);
  }

  notYetError() {
    return new HttpError(403, NOT_YET);
  }

  // A Checkout page for this app's pass, or for Done for you (plan 'done').
  // Returns where to send the browser.
  async checkout(uid, slug, { plan = 'pass' } = {}) {
    if (!this.enabled) throw new HttpError(404, 'Payments are off on this server.');
    if (this.notYet(uid)) throw this.notYetError();
    const state = this.ctx.store.loadApp(uid, slug);
    if (!state) throw new HttpError(404, 'No such app');
    const done = plan === 'done';
    if (done) {
      const { why } = this.doneFit(uid, state);
      if (why) throw new HttpError(409, DONE_WHY[why] || DONE_WHY.off);
    }
    // Once the pass's tokens are used up, another pass adds the same again.
    else if (this.free(uid) || (this.pass(uid, slug) && this.claudeTime(uid, slug).left >= 1)) throw new HttpError(409, 'This app already has its Launch Pass.');
    const usd = done ? this.cfg.done.usd : this.cfg.passUsd;
    const base = this.ctx.config.publicUrl;
    const form = {
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': cents(usd),
      'line_items[0][price_data][product_data][name]': done ? 'Liftoff Done for you' : 'Liftoff Launch Pass',
      'line_items[0][price_data][product_data][description]': done ? this.doneDescription(uid, state) : this.description(uid, state),
      'custom_text[submit][message]': this.termsLine(),
      allow_promotion_codes: 'true',
      client_reference_id: uid,
      'metadata[kind]': KIND,
      'metadata[uid]': uid,
      'metadata[slug]': slug,
      'payment_intent_data[metadata][kind]': KIND,
      'payment_intent_data[metadata][uid]': uid,
      'payment_intent_data[metadata][slug]': slug,
      success_url: `${base}/billing/done?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${base}/#${encodeURIComponent(slug)}/plan`,
    };
    if (done) form['metadata[plan]'] = form['payment_intent_data[metadata][plan]'] = 'done';
    const session = await this.stripe('POST', 'checkout/sessions', form);
    this.log({ event: 'checkout', uid, slug, session: session.id, usd, ...(done ? { plan: 'done' } : {}) });
    if (typeof session.url !== 'string' || !/^https:\/\//.test(session.url)) throw new HttpError(502, "Stripe didn't return a checkout page.");
    return { url: session.url };
  }

  // Back from Checkout: read the session from Stripe (never trust the URL)
  // and grant the pass, or start Pro, if it's this person's and paid.
  // Returns the app's slug, whether it's done, and which it was.
  async confirm(uid, sessionId) {
    if (!this.enabled) throw new HttpError(404, 'Payments are off on this server.');
    if (!SESSION.test(String(sessionId || ''))) throw new HttpError(400, 'Bad checkout id');
    const s = await this.stripe('GET', `checkout/sessions/${sessionId}`);
    if (![KIND, PRO].includes(s.metadata?.kind) || s.metadata?.uid !== uid) throw new HttpError(404, 'No such checkout');
    if (s.metadata.kind === PRO) {
      const sub = await this.proFrom(s, 'return');
      return { slug: s.metadata.slug, paid: !!sub && PRO_ON.has(sub.status), kind: PRO, plan: planOf(sub?.plan || s.metadata.plan) };
    }
    this.grantFrom(s, 'return');
    await this.passOnPlan(s, 'return');
    return { slug: s.metadata.slug, paid: this.isPaid(s), kind: KIND, plan: s.metadata.plan === 'done' ? 'done' : 'pass' };
  }

  isPaid(s) {
    return s.status === 'complete' && ['paid', 'no_payment_required'].includes(s.payment_status);
  }

  // Record the pass from a Checkout session, once per session.
  grantFrom(s, via) {
    const { uid, slug } = s.metadata || {};
    if (s.metadata?.kind !== KIND || !this.isPaid(s)) return false;
    if (!this.ctx.store.getUser(uid) || !SLUG.test(slug || '')) return false;
    const b = this.load(uid);
    if (b.sessions.includes(s.id)) return false;
    b.sessions.push(s.id);
    const prev = b.passes[slug];
    const done = s.metadata.plan === 'done';
    const claudeUsd = done ? this.cfg.done.claudeUsd : this.cfg.claudeUsd;
    const at = new Date().toISOString();
    // Bought again after a refund: a new pass with its own 30 days. What runs
    // used before still counts, as it does for a removed app.
    b.passes[slug] = {
      at: passHolds(prev) ? prev.at : at,
      claudeUsd: money((prev?.claudeUsd || 0) + claudeUsd),
      spentBefore: prev?.spentBefore || 0,
      paid: [...(prev?.paid || []), { session: s.id, payment: idOf(s.payment_intent), amount: s.amount_total ?? null, currency: s.currency || null, livemode: !!s.livemode, claudeUsd, ...(done ? { plan: 'done' } : {}), at }],
      // Done for you's guarantee, once per app: its days start now (lib/done.mjs).
      ...(prev?.done ? { done: prev.done } : done ? { done: { at, session: s.id, until: new Date(Date.now() + this.cfg.done.days * DAY).toISOString(), outcome: null } } : {}),
    };
    this.save(uid, b);
    this.log({ event: 'paid', via, uid, slug, session: s.id, amount: s.amount_total ?? null, currency: s.currency || null, livemode: !!s.livemode, ...(done ? { plan: 'done' } : {}) });
    if (this.ctx.store.loadApp(uid, slug)) {
      this.ctx.store.updateApp(uid, slug, (st) => st.log.push({ at, msg: done ? 'Done for you bought' : 'Launch Pass bought' }));
    }
    return true;
  }

  // A Launch Pass bought for an app already paying for Watch or Pro: its
  // days of watching would go unused, so the plan's next payment is covered
  // instead, as a credit on the person's Stripe customer that Stripe takes
  // off their next invoice. Only for the payment that started the pass's
  // days, and once (pay.credit says how it went; Stripe's idempotency key
  // makes the webhook and the return from Checkout safe together). If Stripe
  // can't be reached, the pass stands and the webhook adds the credit: there
  // the failure is thrown, so Stripe sends the event again until it's in.
  async passOnPlan(s, via) {
    const { uid, slug } = s.metadata || {};
    if (s.metadata?.kind !== KIND || !this.isPaid(s) || !this.ctx.store.getUser(uid) || !SLUG.test(slug || '')) return null;
    const find = () => {
      const b = this.load(uid);
      const p = b.passes[slug];
      return { b, p, pay: p?.paid?.find((x) => x.session === s.id) };
    };
    let { b, p, pay } = find();
    if (!pay || pay.credit !== undefined) return pay?.credit || null;
    const plan = pay.at === p.at && !pay.taken ? this.planToCover(uid, slug) : null;
    if (!plan) {
      pay.credit = false;
      this.save(uid, b);
      return null;
    }
    const name = String(this.ctx.store.loadApp(uid, slug)?.name || slug).slice(0, 80);
    let txn;
    try {
      txn = await this.stripe('POST', `customers/${b.customer}/balance_transactions`, {
        amount: `-${cents(plan.usd)}`,
        currency: 'usd',
        description: `Launch Pass for ${name}: covers the next ${plan.word} payment`,
        'metadata[kind]': 'pass_credit',
        'metadata[uid]': uid,
        'metadata[slug]': slug,
        'metadata[session]': s.id,
      }, { idempotencyKey: `pass-credit-${s.id}` });
    } catch (e) {
      this.log({ event: 'pass-credit-failed', via, uid, slug, session: s.id, error: String(e?.message || e).slice(0, 200) });
      if (via === 'webhook') {
        if (worthRetrying(e)) throw e;
        this.notifyAdmins('credit', `The credit for a Launch Pass bought on ${plan.word} didn’t go through, and Stripe won’t take it on another try (checkout ${s.id}).`, e);
      }
      return null;
    }
    ({ b, p, pay } = find());
    if (!pay || pay.credit !== undefined) return pay?.credit || null;
    pay.credit = { usd: plan.usd, plan: plan.plan, txn: String(txn?.id || ''), customer: b.customer, until: plan.until, at: new Date().toISOString() };
    this.save(uid, b);
    this.log({ event: 'pass-credit', via, uid, slug, session: s.id, usd: plan.usd, plan: plan.plan, txn: pay.credit.txn });
    if (this.ctx.store.loadApp(uid, slug)) {
      this.ctx.store.updateApp(uid, slug, (st) => st.log.push({ at: pay.credit.at, msg: `The Launch Pass covers ${plan.word}’s next payment ($${plan.usd})` }));
    }
    return pay.credit;
  }

  // The plan a pass payment just made can cover: like coverable(), but with
  // the pass already granted.
  planToCover(uid, slug) {
    const sub = this.subscription(uid, slug);
    if (!sub || sub.status !== 'active' || !this.subOn(sub) || sub.cancelAt || !(sub.usd > 0)) return null;
    if (!CUSTOMER.test(String(this.load(uid).customer || ''))) return null;
    return { word: PLAN_NAME[planOf(sub.plan)], plan: planOf(sub.plan), usd: sub.usd, until: sub.periodEnd };
  }

  // The pass is gone: a plan payment it covered is charged after all, as far
  // as Stripe hasn't used the credit yet (what's left on the customer's
  // balance). Once per payment.
  async creditsBack(uid, slug, via) {
    const b = this.load(uid);
    const p = b.passes[slug];
    for (const pay of p?.paid || []) {
      const c = pay.credit;
      if (!c?.txn || c.back) continue;
      const cus = await this.stripe('GET', `customers/${c.customer}`, null, { missingOk: true });
      const left = cus && !cus.deleted ? Math.max(0, -(Number(cus.balance) || 0)) : 0;
      const back = Math.min(Number(cents(c.usd)), left);
      if (back > 0) {
        await this.stripe('POST', `customers/${c.customer}/balance_transactions`, {
          amount: String(back),
          currency: 'usd',
          description: 'Launch Pass refunded: the plan payment it covered is charged as usual',
          'metadata[kind]': 'pass_credit_back',
          'metadata[uid]': uid,
          'metadata[slug]': slug,
          'metadata[session]': pay.session,
        }, { idempotencyKey: `pass-credit-back-${pay.session}` });
      }
      const fresh = this.load(uid);
      const x = fresh.passes[slug]?.paid?.find((y) => y.session === pay.session);
      if (!x?.credit) continue;
      x.credit.back = { usd: money(back / 100), at: new Date().toISOString() };
      this.save(uid, fresh);
      this.log({ event: 'pass-credit-back', via, uid, slug, session: pay.session, usd: money(back / 100) });
    }
  }

  // ---------- Pro ----------

  // What a monthly plan is called on Checkout, receipts and invoices, and
  // the line under it.
  planProduct(plan, state) {
    const name = String(state.name).slice(0, 80);
    if (planOf(plan) === 'watch') {
      return { name: 'Liftoff Watch', description: `Liftoff watches ${name}: every launch check again each day, leaked keys included, its live site every few minutes, and alerts when something breaks.` };
    }
    return {
      name: 'Liftoff Pro',
      description: `Liftoff watches ${name}: its live site every few minutes, every launch check again each day, and alerts when something breaks.${this.ctx.config.checkups?.on && state.source?.type === 'github' ? ` Each week the code changed or a check broke, ${this.ctx.config.assistant} looks it over and opens a pull request with fixes.` : ''}`,
    };
  }

  // A Checkout page for this app's monthly plan: Pro, or Watch. During the
  // days that come with the Launch Pass, the first payment waits until they end.
  async proCheckout(uid, slug, now = Date.now(), { plan = 'pro' } = {}) {
    if (!this.enabled) throw new HttpError(404, 'Payments are off on this server.');
    if (this.notYet(uid)) throw this.notYetError();
    const state = this.ctx.store.loadApp(uid, slug);
    if (!state) throw new HttpError(404, 'No such app');
    plan = planOf(plan);
    const usd = this.planUsd(plan);
    if (!usd) throw new HttpError(409, 'Watch isn’t offered on this server. Pro is.');
    const cur = this.pro(uid, slug, now);
    if (cur.via === 'free') throw new HttpError(409, 'Liftoff watches this account’s apps for free.');
    if (cur.via === 'pro') throw new HttpError(409, cur.level === plan ? `This app is already on ${PLAN_NAME[plan]}.` : `This app is on ${PLAN_NAME[cur.level]}. Switch plans on its Plan tab.`);
    const base = this.ctx.config.publicUrl;
    const product = this.planProduct(plan, state);
    const form = {
      mode: 'subscription',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': cents(usd),
      'line_items[0][price_data][recurring][interval]': 'month',
      'line_items[0][price_data][product_data][name]': product.name,
      'line_items[0][price_data][product_data][description]': product.description,
      'custom_text[submit][message]': this.termsLine(true),
      allow_promotion_codes: 'true',
      client_reference_id: uid,
      'metadata[kind]': PRO,
      'metadata[uid]': uid,
      'metadata[slug]': slug,
      'metadata[plan]': plan,
      'subscription_data[metadata][kind]': PRO,
      'subscription_data[metadata][uid]': uid,
      'subscription_data[metadata][slug]': slug,
      'subscription_data[metadata][plan]': plan,
      success_url: `${base}/billing/done?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${base}/#${encodeURIComponent(slug)}/plan`,
    };
    const trialEnd = cur.via === 'pass' ? Math.floor(Date.parse(cur.until) / 1000) : 0;
    if (trialEnd - now / 1000 >= MIN_TRIAL_S) form['subscription_data[trial_end]'] = String(trialEnd);
    const customer = this.load(uid).customer;
    if (customer) form.customer = customer;
    const session = await this.stripe('POST', 'checkout/sessions', form);
    this.log({ event: 'pro-checkout', uid, slug, session: session.id, plan, usd, trialEnd: isoOf(Number(form['subscription_data[trial_end]'])) });
    if (typeof session.url !== 'string' || !/^https:\/\//.test(session.url)) throw new HttpError(502, "Stripe didn't return a checkout page.");
    return { url: session.url };
  }

  // A finished Pro checkout: the subscription it made, read from Stripe.
  async proFrom(s, via) {
    const { uid, slug } = s.metadata || {};
    if (s.metadata?.kind !== PRO || !this.ctx.store.getUser(uid) || !SLUG.test(slug || '')) return null;
    const id = typeof s.subscription === 'string' ? s.subscription : s.subscription?.id;
    if (!SUB.test(id || '')) return null;
    return this.syncSub(id, via, { uid, slug });
  }

  // Read a subscription from Stripe and keep what it says. `expect` is the
  // person and app the caller already knows it's for.
  async syncSub(id, via, expect = null) {
    const sub = await this.stripe('GET', `subscriptions/${id}`);
    const { kind, uid, slug } = sub.metadata || {};
    if (kind !== PRO || sub.id !== id || !this.ctx.store.getUser(uid) || !SLUG.test(slug || '')) return null;
    if (expect && (expect.uid !== uid || expect.slug !== slug)) return null;
    return this.keepSub(uid, slug, sub, via) ? this.subscription(uid, slug) : null;
  }

  // Save a subscription Stripe sent back. Returns false when it isn't kept.
  // ended: what the app's activity says if this ends Pro (default "Pro ended").
  keepSub(uid, slug, sub, via, ended = 'Pro ended') {
    const b = this.load(uid);
    const cur = b.pro[slug];
    const status = String(sub.status || '');
    if (cur && cur.sub !== sub.id && this.subOn(cur)) {
      // A second plan for the same app (two Checkout tabs, say): keep the
      // first, and log it so the second can be refunded and cancelled.
      if (PRO_ON.has(status)) this.log({ event: 'pro-duplicate', via, uid, slug, sub: sub.id, keeps: cur.sub });
      return false;
    }
    const periodEnd = isoOf(sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end);
    const at = new Date().toISOString();
    // Which plan: Stripe's metadata says, or what was kept for this
    // subscription before when a caller didn't pass it on.
    const plan = sub.metadata?.plan ? planOf(sub.metadata.plan) : cur?.sub === sub.id ? planOf(cur.plan) : 'pro';
    const amount = sub.items?.data?.[0]?.price?.unit_amount;
    const next = {
      sub: sub.id,
      status,
      plan,
      // The monthly price Stripe charges, when it says.
      usd: Number.isFinite(amount) ? money(amount / 100) : cur?.sub === sub.id && cur.plan === plan && cur.usd ? cur.usd : this.planUsd(plan),
      periodEnd,
      cancelAt: sub.cancel_at_period_end ? periodEnd : isoOf(sub.cancel_at),
      trialEnd: isoOf(sub.trial_end),
      startedAt: cur?.sub === sub.id ? cur.startedAt : at,
      updatedAt: at,
      livemode: !!sub.livemode,
    };
    b.pro[slug] = next;
    if (CUSTOMER.test(String(sub.customer || ''))) b.customer = sub.customer;
    this.save(uid, b);
    const wasOn = cur?.sub === sub.id && PRO_ON.has(cur.status);
    const isOn = PRO_ON.has(status);
    const switched = wasOn && isOn && planOf(cur.plan) !== plan;
    if (cur?.status !== status || cur?.sub !== sub.id || cur?.cancelAt !== next.cancelAt || switched) this.log({ event: 'pro', via, uid, slug, sub: sub.id, status, plan, cancelAt: next.cancelAt, livemode: next.livemode });
    const word = PLAN_NAME[plan];
    const note = isOn && !wasOn ? `${word} started`
      : !isOn && wasOn ? (planOf(cur.plan) === 'watch' ? ended.replace(/^Pro\b/, 'Watch') : ended)
      : switched ? `Switched to ${word}`
      : isOn && next.cancelAt && !cur?.cancelAt ? `${word} set to end on ${dayOf(next.cancelAt)}`
      : isOn && !next.cancelAt && cur?.cancelAt ? `${word} set to renew again`
      : status === 'past_due' && cur?.status !== 'past_due' ? `${word} payment failed: Stripe is retrying it`
      : null;
    if (note && this.ctx.store.loadApp(uid, slug)) this.ctx.store.updateApp(uid, slug, (st) => st.log.push({ at, msg: note }));
    return true;
  }

  // Stop Pro renewing (it runs to the end of the month paid for), or keep it.
  async setRenewal(uid, slug, renew, via = 'app') {
    if (!this.enabled) throw new HttpError(404, 'Payments are off on this server.');
    const cur = this.subscription(uid, slug);
    if (!this.subOn(cur)) throw new HttpError(404, 'This app isn’t on Pro.');
    const word = PLAN_NAME[planOf(cur.plan)];
    const sub = await this.stripe('POST', `subscriptions/${cur.sub}`, { cancel_at_period_end: renew ? 'false' : 'true' }, { problem: renew ? `Stripe didn't take that just now, so ${word} still ends as planned. Try again in a minute.` : `Stripe didn't take that just now, so ${word} still renews. Try again in a minute.` });
    if (sub.id !== cur.sub) throw new HttpError(502, 'Stripe answered about another plan.');
    this.keepSub(uid, slug, { ...sub, metadata: { ...(sub.metadata || {}), kind: PRO, uid, slug } }, via);
    return this.pro(uid, slug);
  }

  // Move this app's plan between Watch and Pro, on the same subscription.
  // Stripe works out the difference for the rest of the month and puts it on
  // the next bill (a credit when it's Watch). During the pass's days nothing
  // is charged either way. The plan gets its own product, so receipts and
  // invoices say which it is.
  async switchPlan(uid, slug, to, via = 'app') {
    if (!this.enabled) throw new HttpError(404, 'Payments are off on this server.');
    to = planOf(to);
    const usd = this.planUsd(to);
    if (!usd) throw new HttpError(409, 'Watch isn’t offered on this server.');
    const cur = this.subscription(uid, slug);
    if (!this.subOn(cur)) throw new HttpError(404, 'This app isn’t on a monthly plan.');
    if (planOf(cur.plan) === to) throw new HttpError(409, `This app is already on ${PLAN_NAME[to]}.`);
    const from = PLAN_NAME[planOf(cur.plan)];
    if (cur.cancelAt) throw new HttpError(409, `${from} is set to end. Keep it first, then switch.`);
    if (cur.status === 'past_due') throw new HttpError(409, `Stripe couldn’t take the last ${from} payment. Update the card first, then switch.`);
    const state = this.ctx.store.loadApp(uid, slug);
    if (!state) throw new HttpError(404, 'No such app');
    const problem = `Stripe didn't take that just now, so this app stays on ${from}. Try again in a minute.`;
    const now = await this.stripe('GET', `subscriptions/${cur.sub}`, null, { problem });
    const item = now?.items?.data?.[0];
    if (now?.id !== cur.sub || !/^si_[A-Za-z0-9_]{6,200}$/.test(String(item?.id || ''))) throw new HttpError(502, problem);
    const product = await this.stripe('POST', 'products', this.planProduct(to, state), { problem });
    if (!/^prod_[A-Za-z0-9_]{6,200}$/.test(String(product?.id || ''))) throw new HttpError(502, problem);
    const sub = await this.stripe('POST', `subscriptions/${cur.sub}`, {
      'items[0][id]': item.id,
      'items[0][price_data][currency]': 'usd',
      'items[0][price_data][product]': product.id,
      'items[0][price_data][unit_amount]': cents(usd),
      'items[0][price_data][recurring][interval]': 'month',
      'metadata[kind]': PRO,
      'metadata[uid]': uid,
      'metadata[slug]': slug,
      'metadata[plan]': to,
      proration_behavior: 'create_prorations',
    }, { problem });
    if (sub.id !== cur.sub) throw new HttpError(502, 'Stripe answered about another plan.');
    this.keepSub(uid, slug, { ...sub, metadata: { ...(sub.metadata || {}), kind: PRO, uid, slug, plan: to } }, via);
    this.log({ event: 'pro-switch', via, uid, slug, sub: cur.sub, from: planOf(cur.plan), to, usd });
    return this.pro(uid, slug);
  }

  // What this person has bought, newest first, for Account settings: each
  // Launch Pass payment (and whether it was refunded or disputed) and each
  // app's Pro plan. Amounts are Stripe's, in the smallest unit of currency.
  purchases(uid) {
    if (!this.enabled) return { enabled: false, items: [], billingSlug: null };
    const b = this.load(uid);
    const name = (slug) => this.ctx.store.loadApp(uid, slug)?.name || slug;
    const items = [];
    for (const [slug, p] of Object.entries(b.passes)) {
      for (const x of p.paid || []) {
        items.push({
          kind: 'pass', slug, app: name(slug), at: x.at || p.at, amount: x.amount ?? null, currency: x.currency || 'usd', test: !x.livemode,
          // Done for you (lib/done.mjs) is a Launch Pass at its own price, and says so.
          ...(x.plan === 'done' ? { plan: 'done', guarantee: !!p.done?.refund && x.session === p.done.session } : {}),
          receipt: PAYMENT.test(String(x.payment || '')), payment: PAYMENT.test(String(x.payment || '')) ? x.payment : null,
          tokens: toTokens(x.claudeUsd ?? this.cfg.claudeUsd, this.rate),
          // The plan payment it covered, bought while the app was on Watch or Pro.
          covered: x.credit?.txn ? { plan: planOf(x.credit.plan), usd: x.credit.usd } : null,
          back: x.taken ? { why: x.taken.why, at: x.taken.at, open: !!x.taken.open } : null,
        });
      }
    }
    for (const [slug, sub] of Object.entries(b.pro)) {
      items.push({ kind: 'pro', plan: planOf(sub.plan), slug, app: name(slug), at: sub.startedAt || sub.updatedAt, usd: sub.usd || this.planUsd(sub.plan) || this.cfg.proUsd, test: !sub.livemode, on: this.subOn(sub), status: sub.status, renewsAt: sub.cancelAt ? null : sub.periodEnd, endsAt: sub.cancelAt, chargesFrom: sub.status === 'trialing' ? sub.trialEnd : null });
    }
    items.sort((x, y) => String(y.at).localeCompare(String(x.at)));
    // Stripe's billing page (card, invoices, plans) opens from any app with Pro.
    const billingSlug = b.customer ? Object.keys(b.pro)[0] || null : null;
    return { enabled: true, items, billingSlug };
  }

  // Stripe's receipt for one of this person's Launch Pass payments.
  async receipt(uid, payment) {
    if (!this.enabled) throw new HttpError(404, 'Payments are off on this server.');
    const mine = Object.values(this.load(uid).passes).some((p) => (p.paid || []).some((x) => x.payment === payment));
    if (!PAYMENT.test(String(payment || '')) || !mine) throw new HttpError(404, 'No such payment');
    const pi = await this.stripe('GET', `payment_intents/${payment}?expand[]=latest_charge`, null, { problem: "Stripe didn't send the receipt just now. Try again in a minute." });
    const url = pi?.latest_charge?.receipt_url;
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) throw new HttpError(404, 'Stripe has no receipt for that payment yet.');
    return { url };
  }

  // Stripe's own page for the person's card, invoices and plans.
  async billingPage(uid, slug) {
    if (!this.enabled) throw new HttpError(404, 'Payments are off on this server.');
    const customer = this.load(uid).customer;
    if (!customer) throw new HttpError(404, 'Nothing billed by Liftoff yet.');
    const s = await this.stripe('POST', 'billing_portal/sessions', { customer, return_url: `${this.ctx.config.publicUrl}/#${encodeURIComponent(slug)}/plan` }, { problem: "Stripe's billing page didn't open just now. Try again in a minute." });
    if (typeof s.url !== 'string' || !/^https:\/\//.test(s.url)) throw new HttpError(502, "Stripe didn't return a billing page.");
    return { url: s.url };
  }

  // ---------- money back: refunds and disputes ----------

  // A charge Stripe says was refunded or disputed (or given back): read it
  // again from Stripe, find what it paid for, and follow it. Safe to repeat.
  async moneyBack(chargeId, via) {
    if (!CHARGE.test(String(chargeId || ''))) return null;
    const ch = await this.stripe('GET', `charges/${chargeId}`, null, { missingOk: true });
    if (!ch || ch.id !== chargeId) return null;
    const disputes = (await this.stripe('GET', `disputes?${new URLSearchParams({ charge: chargeId, limit: '10' })}`)).data || [];
    const refunded = ch.refunded === true;
    const lost = disputes.some((d) => d.status === 'lost');
    const open = disputes.some((d) => DISPUTE_OPEN.has(d.status));
    const facts = {
      charge: ch.id,
      // Fully refunded, or disputed (open or lost): the payment is taken back.
      taken: refunded ? 'refund' : lost || open ? 'dispute' : null,
      open: !refunded && !lost && open,
      partial: !refunded && Number(ch.amount_refunded) > 0,
      livemode: !!ch.livemode,
    };
    // A Launch Pass is found by its Checkout session, which has our metadata.
    const payment = idOf(ch.payment_intent);
    if (PAYMENT.test(payment || '')) {
      const list = await this.stripe('GET', `checkout/sessions?${new URLSearchParams({ payment_intent: payment, limit: '1' })}`);
      const s = (list.data || []).find((x) => x?.metadata?.kind === KIND && SESSION.test(String(x.id || '')));
      if (s) return this.passMoneyBack(s, facts, via);
    }
    return this.proMoneyBack(ch, payment, facts, via);
  }

  // A Launch Pass payment taken back, or given back. Taking back the last
  // payment that holds the pass locks the app's paid parts again.
  async passMoneyBack(s, facts, via) {
    const { uid, slug } = s.metadata || {};
    if (!this.ctx.store.getUser(uid) || !SLUG.test(slug || '')) return null;
    const b = this.load(uid);
    const p = b.passes[slug];
    const pay = p?.paid?.find((x) => x.session === s.id);
    const at = new Date().toISOString();
    if (!pay) {
      // Refunded before the pass was granted (the tab closed and the webhook
      // was missed): never grant it. Given back later, grant it then.
      const held = new Set(b.held || []);
      if (facts.taken && !b.sessions.includes(s.id)) {
        b.sessions.push(s.id);
        b.held = [...held, s.id];
        this.save(uid, b);
        this.log({ event: 'pass-held', via, why: facts.taken, uid, slug, session: s.id, charge: facts.charge, livemode: facts.livemode });
      } else if (!facts.taken && held.has(s.id)) {
        b.held = [...held].filter((x) => x !== s.id);
        b.sessions = b.sessions.filter((x) => x !== s.id);
        this.save(uid, b);
        this.grantFrom(s, via);
        await this.passOnPlan(s, via);
      }
      return { kind: KIND, holds: !!this.pass(uid, slug) };
    }
    const held = passHolds(p);
    const before = pay.taken ? `${pay.taken.why}:${!!pay.taken.open}` : '';
    const after = facts.taken ? `${facts.taken}:${!!facts.open}` : '';
    if (facts.partial && !facts.taken && !pay.partial) {
      // Part of the money back, as a goodwill credit: the pass stays as it is.
      pay.partial = at;
      this.save(uid, b);
      this.log({ event: 'pass-partial-refund', via, uid, slug, session: s.id, charge: facts.charge, livemode: facts.livemode });
    }
    if (before !== after) {
      if (facts.taken) pay.taken = { why: facts.taken, open: facts.open, at: pay.taken?.at || at, charge: facts.charge, claudeUsd: pay.claudeUsd ?? money((p.claudeUsd || 0) / p.paid.length) };
      else delete pay.taken;
      this.save(uid, b);
      this.log({ event: facts.taken ? 'pass-taken-back' : 'pass-given-back', via, why: facts.taken, open: facts.open, uid, slug, session: s.id, charge: facts.charge, livemode: facts.livemode });
      const holds = passHolds(p);
      const tokens = () => tokenWord(toTokens(pay.taken.claudeUsd, this.rate));
      let msg = null;
      if (held && !holds) {
        msg = facts.taken === 'dispute'
          ? 'Launch Pass on hold: its payment is disputed. Runs, the purchase test and new reports are locked, and the “Launch certified” badge is withdrawn.'
          : p.done?.refund && pay.plan === 'done'
            ? 'Done for you refunded under its guarantee. Runs, the purchase test and new reports are locked again.'
            : 'Launch Pass refunded. Runs, the purchase test and new reports are locked again, and the “Launch certified” badge is withdrawn.';
      } else if (!held && holds) msg = before.startsWith('refund') ? 'Launch Pass back on: the refund didn’t go through.' : 'Launch Pass back on: the payment dispute closed with the payment standing.';
      else if (!holds) msg = facts.taken === 'dispute' && !facts.open ? 'The payment dispute closed, and the Launch Pass stays off for this app.' : null;
      else if (facts.taken === 'refund') msg = `A Launch Pass payment was refunded, so its ${tokens()} came off this app’s pass.`;
      else if (facts.taken === 'dispute') msg = `A Launch Pass payment is disputed, so its ${tokens()} are held back.`;
      else msg = 'A Launch Pass payment stands again.';
      if (msg && this.ctx.store.loadApp(uid, slug)) this.ctx.store.updateApp(uid, slug, (st) => st.log.push({ at, msg }));
    }
    // What a pass that's gone takes with it. Each part checks where things
    // stand, so a retried event finishes what a failed one started.
    if (!passHolds(p)) await this.passGone(uid, slug, via);
    // The payment stands and its credit on the plan never went in: now it does.
    else if (!facts.taken && pay.credit === undefined) await this.passOnPlan(s, via);
    return { kind: KIND, holds: passHolds(p) };
  }

  // The app's pass is gone: its open runs stop, and a Pro plan still in the
  // free days that came with the pass ends before it charges anything. A run
  // that couldn't be stopped doesn't hold up the rest, and is thrown at the
  // end: from the webhook, Stripe sends the event again and it's tried again.
  async passGone(uid, slug, via) {
    const runs = this.ctx.runs;
    let failed = null;
    if (runs) {
      for (const r of runs.list(uid, slug)) {
        if (!OPEN_RUN.has(r.status)) continue;
        try {
          await runs.stop(uid, slug, r.id);
        } catch (e) {
          failed = e;
          console.error(`[liftoff-cloud] stopping ${r.id} after the pass went:`, e?.message || e);
        }
      }
    }
    const sub = this.subscription(uid, slug);
    if (sub?.status === 'trialing' && this.subOn(sub)) await this.endSubNow(uid, slug, sub.sub, via, 'Pro ended with the Launch Pass, before its first payment.');
    await this.creditsBack(uid, slug, via);
    if (failed) throw failed;
  }

  // A Pro payment refunded or disputed. A refund for the month the app is in,
  // or any dispute, ends Pro now (an earlier month's refund is a credit).
  // Pro doesn't come back by itself when a dispute closes: start it again.
  async proMoneyBack(ch, payment, facts, via) {
    if (!facts.taken) return null;
    // Older Stripe API versions put the invoice on the charge; newer ones
    // list it under invoice payments.
    let inv = idOf(ch.invoice);
    if (!inv && PAYMENT.test(payment || '')) {
      try {
        const list = await this.stripe('GET', `invoice_payments?${new URLSearchParams({ 'payment[type]': 'payment_intent', 'payment[payment_intent]': payment, limit: '1' })}`);
        inv = idOf(list.data?.[0]?.invoice);
      } catch (e) {
        // Older API versions don't know this address. Stripe being down is
        // another matter: a refund mustn't be passed over for it.
        if (worthRetrying(e)) throw e;
        inv = null;
      }
    }
    if (!INVOICE.test(inv || '')) return null;
    const invoice = await this.stripe('GET', `invoices/${inv}`, null, { missingOk: true });
    const subId = idOf(invoice?.subscription) || idOf(invoice?.parent?.subscription_details?.subscription);
    if (!SUB.test(subId || '')) return null;
    const sub = await this.stripe('GET', `subscriptions/${subId}`, null, { missingOk: true });
    const { kind, uid, slug } = sub?.metadata || {};
    if (!sub || kind !== PRO || sub.id !== subId || !this.ctx.store.getUser(uid) || !SLUG.test(slug || '')) return null;
    if (facts.taken === 'refund' && idOf(sub.latest_invoice) !== inv) {
      this.log({ event: 'pro-refund-earlier-month', via, uid, slug, sub: subId, charge: facts.charge, livemode: facts.livemode });
      return { kind: PRO, ended: false };
    }
    const ended = facts.taken === 'refund' ? 'Pro ended: its payment for this month was refunded.' : 'Pro ended: one of its payments is disputed.';
    if (SUB_OVER.has(sub.status)) {
      this.keepSub(uid, slug, sub, via, ended);
      return { kind: PRO, ended: true };
    }
    await this.endSubNow(uid, slug, subId, via, ended, sub);
    this.log({ event: 'pro-taken-back', via, why: facts.taken, uid, slug, sub: subId, charge: facts.charge, livemode: facts.livemode });
    return { kind: PRO, ended: true };
  }

  // Cancel a Pro subscription in Stripe now, not at the end of the month.
  // known: the subscription as just read from Stripe, when the caller has it.
  async endSubNow(uid, slug, subId, via, ended, known = null) {
    const cur = known || (await this.stripe('GET', `subscriptions/${subId}`, null, { missingOk: true }));
    if (!cur) return null;
    const metadata = (s) => ({ ...(s.metadata || {}), kind: PRO, uid, slug });
    if (SUB_OVER.has(cur.status)) {
      this.keepSub(uid, slug, { ...cur, metadata: metadata(cur) }, via, ended);
      return cur;
    }
    const done = await this.stripe('DELETE', `subscriptions/${subId}`, null, { problem: "Stripe didn't take that just now. Try again in a minute.", missingOk: true });
    if (done) this.keepSub(uid, slug, { ...done, metadata: metadata(done) }, via, ended);
    return done;
  }

  // Deleting the account ends every Pro plan on it now, so nothing renews
  // for apps that no longer exist. If Stripe can't be reached, the account
  // isn't deleted.
  async accountDeleted(uid) {
    if (!this.enabled) return;
    for (const [slug, sub] of Object.entries(this.load(uid).pro)) {
      if (!sub?.sub || SUB_OVER.has(sub.status)) continue;
      try {
        await this.endSubNow(uid, slug, sub.sub, 'account-deleted', 'Pro ended');
      } catch {
        throw new HttpError(502, "Couldn't end your Pro plans in Stripe just now, so nothing was deleted. Try again in a minute.");
      }
    }
  }

  // Stripe's webhook: the pass when the person closes the tab before coming
  // back, every change to a Pro plan (renewed, failed, cancelled, ended), and
  // refunds and disputes.
  async webhook(raw, signature) {
    if (!this.enabled || !this.cfg.webhookSecret) throw new HttpError(404, 'Not found');
    if (!checkStripeSignature(this.cfg.webhookSecret, signature, raw)) throw new HttpError(400, 'Bad signature');
    let ev;
    try {
      ev = JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'Bad JSON');
    }
    try {
      await this.handleEvent(ev);
    } catch (e) {
      // Stripe hears it failed and sends the event again, for about three days.
      this.notifyAdmins('event', `A payment event from Stripe wasn’t handled (${String(ev.type).slice(0, 60)}, ${String(ev.id).slice(0, 60)}). Stripe will send it again for about three days.`, e);
      throw e;
    }
    return { received: true };
  }

  async handleEvent(ev) {
    if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(ev.type)) {
      const s = ev.data?.object || {};
      if (typeof s.id === 'string' && SESSION.test(s.id)) {
        if (s.metadata?.kind === PRO) await this.proFrom(s, 'webhook');
        else {
          this.grantFrom(s, 'webhook');
          await this.passOnPlan(s, 'webhook');
        }
      }
    }
    if (SUB_EVENTS.has(ev.type)) {
      // The event says which plan changed; Stripe itself says how it stands now.
      const sub = ev.data?.object || {};
      if (sub.metadata?.kind === PRO && SUB.test(String(sub.id || ''))) await this.syncSub(sub.id, 'webhook');
    }
    if (MONEY_EVENTS.has(ev.type)) {
      // A charge, a refund or a dispute: whichever it is, follow its charge.
      const o = ev.data?.object || {};
      await this.moneyBack(o.object === 'charge' ? o.id : idOf(o.charge), 'webhook');
    }
  }

  // Tell the admins a payment needs a look: their Slack or Discord channel,
  // and the address feedback goes to. At most once an hour for each kind of
  // trouble, however many events fail; every failure is in the server's log.
  notifyAdmins(kind, what, err) {
    console.error(`[liftoff-cloud] ${what}`, err?.stack || err);
    const now = Date.now();
    if (now - (this.told[kind] || 0) < 3600_000) return;
    this.told[kind] = now;
    try {
      const text = `Liftoff: ${what}\nWhy: ${String(err?.message || err).slice(0, 200)}`;
      this.ctx.guard?.alertAdmins(text);
      const to = this.ctx.feedback?.mailTo;
      if (to) this.ctx.signin.deliver({ to, subject: 'Liftoff: a payment needs a look', text }).catch((e) => console.error('[liftoff-cloud] payment alert email:', e?.message || e));
    } catch (e) {
      console.error('[liftoff-cloud] payment alert:', e?.message || e);
    }
  }
}
