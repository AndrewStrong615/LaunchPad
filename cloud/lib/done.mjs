// Done for you (roadmap Phase 3, "done for you with a refund guarantee"): a
// Launch Pass at its own price (LIFTOFF_DONE_USD) with more tokens
// (LIFTOFF_DONE_CLAUDE_USD), where Pilot does every launch step in one run, in
// Cruise so the tokens go further, and a guarantee: if the app isn't Launch certified within
// LIFTOFF_DONE_DAYS of buying it, Liftoff refunds the payment by itself.
//
// Certified means what the launch report says (lib/report.mjs assess): every
// required check proven on Liftoff's server. Every verify reports here
// (lib/tools.mjs verifyApp), so the first one that certifies the app in time
// meets the guarantee, whoever started it: a run, the daily checks, or the
// owner pressing Verify.
//
// When the days are over and it isn't certified, the guarantee holds if the
// owner merged the last pull request Pilot opened for the app (Liftoff asks
// GitHub). Then the payment is refunded through Stripe, once (an idempotency
// key), and the pass is taken back like any refunded pass (lib/billing.mjs).
// If that pull request is still open or was closed without merging, the
// guarantee doesn't apply, and the owner hears why.
//
// The record is the pass's `done` in the owner's billing.json:
//   { at, session, until, outcome: null | 'met' | 'refunded' | 'lapsed' | 'void',
//     metAt, refund: { at, id, amount }, unmerged: { number, url }, waiting }
import { githubToken } from './importer.mjs';
import { noteRefusal } from './github-auth.mjs';

const MIN = 60_000;
const HOUR = 60 * MIN;
const OPEN = new Set(['starting', 'running', 'needs-you', 'budget']);
const enc = encodeURIComponent;
const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const usd = (cents) => `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

export class DoneForYou {
  constructor(ctx, { now = () => Date.now() } = {}) {
    this.ctx = ctx;
    this.now = now;
    this.timer = null;
    this.ticking = null;
  }

  get cfg() {
    return this.ctx.config.billing?.done || {};
  }

  // The guarantee's record for this app, or null.
  record(uid, slug) {
    return this.ctx.billing.load(uid).passes[slug]?.done || null;
  }

  // Change the record and save it. fn gets the record and its pass.
  update(uid, slug, fn) {
    const { billing } = this.ctx;
    const b = billing.load(uid);
    const p = b.passes[slug];
    if (!p?.done) return null;
    fn(p.done, p);
    billing.save(uid, b);
    return p.done;
  }

  note(uid, slug, msg) {
    if (!this.ctx.store.loadApp(uid, slug)) return;
    this.ctx.store.updateApp(uid, slug, (s) => s.log.push({ at: new Date(this.now()).toISOString(), msg }));
  }

  // The payment Done for you was bought with.
  payment(p, d) {
    return (p?.paid || []).find((x) => x.session === d.session) || null;
  }

  // Pilot's last pull request on this app since Done for you was bought.
  lastPull(uid, slug, d) {
    const runs = this.ctx.store.listRuns(uid, slug)
      .filter((r) => r.pr?.number && !r.checkup && String(r.createdAt) >= d.at)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const pr = runs.at(-1)?.pr;
    return pr ? { number: pr.number, url: pr.url } : null;
  }

  // ---------- meeting it ----------

  // Verify ran (lib/tools.mjs verifyApp): certified in time meets the guarantee.
  checked(uid, slug, state) {
    try {
      const d = this.record(uid, slug);
      if (!d || d.outcome || this.now() > Date.parse(d.until)) return;
      if (!this.ctx.outcomes?.certifiedNow(uid, state)) return;
      const at = new Date(this.now()).toISOString();
      this.update(uid, slug, (x) => {
        x.outcome = 'met';
        x.metAt = at;
        delete x.waiting;
      });
      this.note(uid, slug, 'Launch certified, so Done for you’s guarantee is met');
    } catch (e) {
      console.error(`[liftoff-cloud] Done for you for ${slug}:`, e?.message || e);
    }
  }

  // ---------- when the days are over ----------

  // Runs whenever payments are on, so guarantees already sold are kept even
  // if Done for you stops being offered.
  start() {
    if (this.timer || !this.ctx.billing.enabled) return;
    const tick = () => this.tick().catch((e) => console.error('[liftoff-cloud] Done for you:', e?.stack || e));
    this.timer = setInterval(tick, HOUR);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = null;
    await Promise.allSettled([this.ticking]);
  }

  tick() {
    this.ticking ||= this.pass().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  async pass() {
    const { store, billing } = this.ctx;
    const now = this.now();
    for (const uid of store.listUsers()) {
      for (const [slug, p] of Object.entries(billing.load(uid).passes)) {
        const d = p?.done;
        if (!d || d.outcome || now <= Date.parse(d.until)) continue;
        try {
          await this.settle(uid, slug);
        } catch (e) {
          console.error(`[liftoff-cloud] Done for you for ${slug}:`, e?.message || e);
        }
      }
    }
  }

  // Wait and try again at the next tick, saying why.
  wait(uid, slug, why) {
    return this.update(uid, slug, (x) => {
      x.waiting = clip(why, 200);
    });
  }

  // The days are over: certified, or the money goes back if the owner merged
  // Pilot's last pull request. Safe to repeat.
  async settle(uid, slug) {
    const { store, billing } = this.ctx;
    const d = this.record(uid, slug);
    if (!d || d.outcome || this.now() <= Date.parse(d.until)) return d;
    const at = new Date(this.now()).toISOString();
    const p = billing.load(uid).passes[slug];
    const pay = this.payment(p, d);
    // Refunded or disputed already, or nothing was paid (a 100% promotion code): nothing to give back.
    if (!pay || pay.taken || !pay.payment) return this.update(uid, slug, (x) => {
      x.outcome = 'void';
      x.settledAt = at;
      delete x.waiting;
    });
    const state = store.loadApp(uid, slug);
    if (state && this.ctx.outcomes?.certifiedNow(uid, state)) {
      this.update(uid, slug, (x) => {
        x.outcome = 'met';
        x.metAt = at;
        delete x.waiting;
      });
      this.note(uid, slug, 'Launch certified, so Done for you’s guarantee is met');
      return this.record(uid, slug);
    }
    // Pilot's work has to be in the app for the checks to see it.
    const pull = state ? this.lastPull(uid, slug, d) : null;
    if (!state) return this.lapse(uid, slug, null, 'removed');
    if (pull) {
      const repo = state.source?.type === 'github' && state.source.owner && state.source.repo ? state.source : null;
      const token = githubToken(store, uid);
      if (!repo || !token) return this.wait(uid, slug, 'Liftoff needs the GitHub sign-in to see whether Pilot’s pull request was merged.');
      let pr;
      try {
        pr = await this.ctx.github.api(token, `/repos/${enc(repo.owner)}/${enc(repo.repo)}/pulls/${enc(pull.number)}`);
      } catch (e) {
        noteRefusal(store, uid, e);
        return this.wait(uid, slug, `Couldn’t read pull request #${pull.number} on GitHub: ${e?.message || e}`);
      }
      if (!pr?.merged_at) return this.lapse(uid, slug, pull, pr?.state === 'closed' ? 'closed' : 'open');
    }
    return this.refund(uid, slug, d, pay);
  }

  // The guarantee doesn't apply: say why, in the app's activity and the alert channel.
  async lapse(uid, slug, pull, why) {
    const at = new Date(this.now()).toISOString();
    const d = this.update(uid, slug, (x) => {
      x.outcome = 'lapsed';
      x.settledAt = at;
      x.why = why;
      if (pull) x.unmerged = pull;
      delete x.waiting;
    });
    this.ctx.billing.log({ event: 'done-lapsed', uid, slug, why, pr: pull?.number ?? null });
    if (why === 'removed') return d;
    const ai = this.ctx.config.assistant || 'Pilot';
    const what = why === 'closed' ? `was closed without merging` : 'wasn’t merged';
    this.note(uid, slug, `Done for you’s days are over. The guarantee doesn’t apply, because ${ai}’s pull request #${pull.number} ${what}.`);
    const state = this.ctx.store.loadApp(uid, slug);
    const text = `Liftoff: Done for you’s ${this.cfg.days} days for ${state?.name || slug} are over, and it isn’t Launch certified. ${ai}’s pull request ${pull.url} ${what}, so the guarantee doesn’t apply. You can still ask for a refund: ${this.ctx.config.publicUrl}/refunds`;
    await this.ctx.alerts?.send(uid, text).catch((e) => console.error('[liftoff-cloud] Done for you alert:', e?.message || e));
    return d;
  }

  // Refund the Done for you payment through Stripe, once.
  async refund(uid, slug, d, pay) {
    const { billing } = this.ctx;
    let r;
    try {
      r = await billing.stripe('POST', 'refunds', {
        payment_intent: pay.payment,
        'metadata[kind]': 'done_guarantee',
        'metadata[uid]': uid,
        'metadata[slug]': slug,
      }, { idempotencyKey: `liftoff-done-guarantee-${d.session}` });
    } catch (e) {
      return this.wait(uid, slug, `Stripe didn’t take the refund yet: ${e?.message || e}`);
    }
    if (!r?.id || r.status === 'failed' || r.status === 'canceled') return this.wait(uid, slug, `Stripe’s refund ${r?.status || 'didn’t come back'}. Liftoff tries again.`);
    const at = new Date(this.now()).toISOString();
    const amount = Number(r.amount ?? pay.amount ?? 0);
    const out = this.update(uid, slug, (x) => {
      x.outcome = 'refunded';
      x.settledAt = at;
      x.refund = { at, id: r.id, amount };
      delete x.waiting;
    });
    billing.log({ event: 'done-refund', uid, slug, session: d.session, refund: r.id, amount });
    // Take the pass back now, as Stripe's webhook would.
    const charge = typeof r.charge === 'string' ? r.charge : r.charge?.id;
    if (charge) await billing.moneyBack(charge, 'guarantee').catch((e) => console.error('[liftoff-cloud] Done for you refund:', e?.message || e));
    const state = this.ctx.store.loadApp(uid, slug);
    const text = `Liftoff: ${state?.name || slug} wasn’t Launch certified within Done for you’s ${this.cfg.days} days, so Liftoff refunded your ${usd(amount)} under its guarantee. It reaches your card in 5 to 10 days.`;
    await this.ctx.alerts?.send(uid, text).catch((e) => console.error('[liftoff-cloud] Done for you alert:', e?.message || e));
    return out;
  }

  // ---------- what the app page shows ----------

  view(uid, state) {
    const d = this.record(uid, state.slug);
    if (!d) return null;
    const p = this.ctx.billing.load(uid).passes[state.slug];
    const pay = this.payment(p, d);
    return {
      at: d.at,
      until: d.until,
      usd: pay?.amount != null ? pay.amount / 100 : this.cfg.usd,
      outcome: d.outcome || null,
      metAt: d.metAt || null,
      refund: d.refund ? { at: d.refund.at, usd: d.refund.amount / 100 } : null,
      why: d.why || null,
      unmerged: d.unmerged || null,
      waiting: d.waiting || null,
      pull: this.lastPull(uid, state.slug, d),
      // A run is going: the every-step button waits for it.
      busy: this.ctx.runs.list(uid, state.slug).some((r) => OPEN.has(r.status)),
    };
  }

  // ---------- what the Run records page shows admins ----------

  review() {
    const { store, billing } = this.ctx;
    const out = { on: !!this.cfg.usd, usd: this.cfg.usd, days: this.cfg.days, claudeUsd: this.cfg.claudeUsd, maxFiles: this.cfg.maxFiles, sold: 0, open: 0, met: 0, refunded: 0, lapsed: 0, refundedUsd: 0, spent: 0 };
    for (const uid of store.listUsers()) {
      for (const [slug, p] of Object.entries(billing.load(uid).passes)) {
        const d = p?.done;
        if (!d) continue;
        out.sold += 1;
        if (!d.outcome) out.open += 1;
        else if (d.outcome in out) out[d.outcome] += 1;
        if (d.refund) out.refundedUsd += d.refund.amount / 100;
        out.spent += store.listRuns(uid, slug).filter((r) => !r.checkup && String(r.createdAt) >= d.at).reduce((n, r) => n + (r.cost ?? 0), 0);
      }
    }
    out.spent = Math.round(out.spent * 100) / 100;
    out.refundedUsd = Math.round(out.refundedUsd * 100) / 100;
    return out;
  }
}
