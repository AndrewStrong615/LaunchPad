// Launch reports: a dated snapshot of what Liftoff proved about an app, on a
// page anyone with the link can open, and the "Launch certified by Liftoff"
// badge for the app's own site, which links back to it.
//
// Certified means every required check ran on Liftoff's server and passed in
// the last 30 days. The badge follows the newest report for those 30 days;
// while Liftoff watches the app (Pro, lib/watch.mjs), it follows the daily
// checks instead, so it stays true for as long as the app is watched. Items Claude or the owner ticked by hand are listed as
// reported, never as proven, and a skipped check never counts as a pass.
// Other checks that fail are listed (without details) and lower the score,
// but don't block: pay-live, for one, fails until the payment account can
// take live charges (a test key just leaves it not done: the purchase test
// needs one).
import fs from 'node:fs';
import path from 'node:path';
import { checklistFor, usesOf } from '../../lib/catalog.mjs';
import { FEATURES, describe, featuresOf, knownFeatures, profileView } from '../../lib/profile.mjs';
import { canProve, sellsWithStripe } from '../../lib/verify.mjs';
import { STEPS } from '../../proof/protocol.mjs';
import { LOGO_EXT, imageType, logoFile } from '../../lib/identity.mjs';
import { stripeConnected as hasStripe, usesFor } from './accounts.mjs';
import { DEFAULT_ASSISTANT } from './brand.mjs';
import { HttpError } from './http.mjs';
import { legalLinks } from './legal.mjs';
import { verifyApp } from './tools.mjs';

export const PROOF_MAX_AGE_DAYS = 30;
const DAY = 86_400_000;
const KEEP_REPORTS = 20;
const REPORT_ID = /^rp_[A-Za-z0-9_-]{20}$/;
const SHOT = /^\d{2}-[a-z-]{1,20}\.jpg$/;
// The app's own logo, copied in when the report was made (lib/identity.mjs).
export const REPORT_LOGO = /^logo\.(png|jpg|gif|webp|ico|svg)$/;
const LABEL = Object.fromEntries(STEPS);

// What must be proven for a certificate: no secret keys ship in the code,
// and Supabase and Firebase apps have their data locked down. A web app's
// site is up on HTTPS with its legal pages, and (when it sells through
// Stripe, Paddle or Polar) the webhook and the whole purchase flow work;
// Lemon Squeezy's webhook too. An iPhone app passes the App Store's common
// rejection causes (IOS_REQUIRED) and has a TestFlight build. An app on
// both needs both. A service Liftoff can't check (the user's own) adds
// nothing: its items show as reported, never as proven. Only checks that fit
// what the app does count (lib/profile.mjs): an app that takes no payments is
// certified without a purchase test.
const IOS_REQUIRED = ['ios-purpose', 'ios-manifest', 'ios-delete', 'auth-apple', 'pay-restore', 'ios-privacy-url', 'beta-ios'];
export const certifiable = (state) => ['web', 'ios'].some((p) => (state.platforms || []).includes(p));
export function requiredChecks(state, { stripeConnected = false, uses = usesOf(state) } = {}) {
  const platforms = state.platforms || [];
  const ids = platforms.includes('web') ? ['host-deploy', 'host-https', 'land-legal', 'sec-keys'] : ['sec-keys'];
  const sells = platforms.includes('web') && knownFeatures(state).payments;
  if (sellsWithStripe(state, { stripeConnected, uses })) ids.push('pay-webhook', 'pay-e2e');
  else if (sells && (uses.payments === 'paddle' || uses.payments === 'polar')) ids.push('pay-webhook', 'pay-e2e');
  else if (sells && uses.payments === 'lemonsqueezy') ids.push('pay-webhook');
  if (uses.database === 'supabase' || uses.database === 'firebase') ids.push('sec-rls');
  if (platforms.includes('ios')) ids.push(...IOS_REQUIRED);
  const fit = new Set(checklistFor(state.platforms || [], featuresOf(state)).map((c) => c.id));
  return ids.filter((id) => fit.has(id));
}

// What the report was tailored to, for the public page: what the app does,
// what it doesn't, and anything the code has that the owner turned off.
export function profileFacts(state) {
  const p = profileView(state);
  return {
    size: p.size,
    does: p.features.filter((f) => f.on).map((f) => f.id),
    overridden: p.overridden,
    // 'personal' when it's just for its owner: checks for customers weren't required.
    audience: p.audience.value,
  };
}

// Checks whose title alone points at a weakness when they haven't passed
// ("No secret keys in the client bundle" with a cross tells anyone where to
// look). The public page counts these without naming them until Liftoff
// proves them, or the team says they're done.
const SENSITIVE = new Set(['sec-keys', 'sec-rls', 'sec-rate', 'sec-spend', 'sec-backup', 'sec-owner', 'sec-deps', 'pay-webhook', 'pay-hook-signed', 'pay-entitlement', 'ci-secrets', 'ai-lock']);
export const unnamedInPublic = (c) => SENSITIVE.has(c.id) && c.status !== 'proven' && c.status !== 'reported';

const day = (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : null);
const FEATURE = Object.fromEntries(FEATURES.map((f) => [f.id, f]));

function statusOf(item, now, provable) {
  if (item.verify?.ok === false) return 'failed';
  if (item.done && item.by === 'verified') return item.at && now - Date.parse(item.at) <= PROOF_MAX_AGE_DAYS * DAY ? 'proven' : 'stale';
  if (item.done) return 'reported';
  return provable ? 'unproven' : 'open';
}

// The report for an app as it stands. Pure: the caller runs verify first.
export function assess(state, { now = Date.now(), stripeConnected = false, uses = usesOf(state), browser = false } = {}) {
  const required = new Set(requiredChecks(state, { stripeConnected, uses }));
  const checks = checklistFor(state.platforms || [], featuresOf(state)).map((c) => {
    const cur = state.checklist?.[c.id] || { done: false };
    const provable = canProve(state, c.id, { uses, stripeConnected, browser });
    const status = statusOf({ id: c.id, ...cur }, now, provable);
    const ticked = status === 'proven' || status === 'stale' || status === 'reported';
    return {
      id: c.id,
      title: c.title,
      category: c.category,
      required: required.has(c.id),
      status,
      // Liftoff has no way to check it (your AI spend caps, Liftoff's own rules).
      ownerOnly: !provable,
      by: cur.done ? cur.by || null : null,
      at: ticked ? cur.at || null : cur.verify?.at || null,
      // What the check found. A later skip keeps an earlier proof but says
      // nothing about it, so a proven item only shows a passing run's words.
      detail: (ticked ? cur.verify?.ok === true : true) ? cur.verify?.detail || null : null,
    };
  });
  const count = (s) => checks.filter((c) => c.status === s).length;
  const counts = { proven: count('proven'), reported: count('reported'), failed: count('failed'), unproven: count('unproven') + count('stale'), open: count('open'), total: checks.length };
  // Proven counts fully, reported half, everything else nothing. A check
  // only the owner can confirm (Liftoff has no way to check it) counts fully
  // once they tick it, so an app where everything is done can reach 100.
  const confirmed = checks.filter((c) => c.status === 'reported' && c.ownerOnly).length;
  counts.confirmed = confirmed;
  const score = checks.length ? Math.round((100 * (counts.proven + confirmed + (counts.reported - confirmed) / 2)) / checks.length) : 0;

  // missing goes into the report; why says what the check found, for the
  // owner's eyes only (a failure's details never go on the public page).
  const missing = [];
  const why = [];
  const add = (text, found = null) => {
    missing.push(text);
    why.push(found ? `${text}: ${found}` : text);
  };
  if (!certifiable(state)) add('Liftoff certifies web and iPhone apps for now. Google Play checks come next.');
  for (const c of checks.filter((x) => x.required && x.status !== 'proven')) {
    if (c.status === 'failed') add(`${c.title}: didn’t pass`, c.detail);
    else if (c.status === 'stale') add(`${c.title}: last proven ${day(c.at)}, more than ${PROOF_MAX_AGE_DAYS} days ago`);
    else if (c.status === 'reported') add(`${c.title}: ${c.by === 'auto' ? 'found in the code' : 'marked done by hand'}, not proven by Liftoff`);
    else add(`${c.title}: not proven by Liftoff yet`);
  }
  return { certified: missing.length === 0, missing, why, score, counts, checks };
}

// ---------- storing reports ----------

const reportsDir = (ctx, uid, slug) => path.join(ctx.store.appDir(uid, slug), 'reports');

// Run every check again, snapshot the result and give it a shareable link.
export async function createReport(ctx, uid, slug) {
  const { state } = await verifyApp(ctx, uid, slug, null, { by: 'report' });
  const now = Date.now();
  const a = assess(state, { now, stripeConnected: hasStripe(ctx.store, uid), uses: usesFor(ctx.store, uid, state), browser: !!ctx.proof?.enabled });
  const id = ctx.store.newPublicId('rp');
  const dir = path.join(reportsDir(ctx, uid, slug), id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  // Liftoff's latest purchase test is the evidence for pay-e2e, screenshots
  // included, when it passed inside the proof window.
  let purchase = null;
  const proof = state.proof?.latest;
  const payE2e = a.checks.find((c) => c.id === 'pay-e2e');
  if (proof?.status === 'passed' && payE2e?.status === 'proven' && now - Date.parse(proof.endedAt) <= PROOF_MAX_AGE_DAYS * DAY) {
    const from = path.join(ctx.store.appDir(uid, slug), 'proof', proof.id);
    purchase = {
      at: proof.endedAt,
      checkout: proof.checkout || null,
      steps: (proof.steps || []).map((s) => {
        let shot = null;
        if (typeof s.shot === 'string' && SHOT.test(s.shot)) {
          try {
            fs.copyFileSync(path.join(from, s.shot), path.join(dir, s.shot));
            shot = s.shot;
          } catch {}
        }
        return { label: LABEL[s.name] || s.name, ok: !!s.ok, detail: s.detail, shot };
      }),
    };
  }

  // The app's own logo, kept with the report so the page still shows it after the code changes.
  let logo = null;
  const own = logoFile(state.root, state.logo);
  if (own) {
    logo = `logo.${LOGO_EXT[own.type]}`;
    fs.writeFileSync(path.join(dir, logo), own.body, { mode: 0o600 });
  }

  const report = {
    id,
    createdAt: new Date(now).toISOString(),
    app: { name: state.name, logo, framework: state.framework, platforms: state.platforms, liveUrl: state.liveUrl || null, profile: profileFacts(state) },
    certified: a.certified,
    missing: a.missing,
    score: a.score,
    counts: a.counts,
    // Only what a passing check found is kept: a failure can point at a weakness.
    checks: a.checks.map((c) => ({ ...c, detail: c.status === 'proven' ? c.detail : null })),
    purchase,
  };
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 1), { mode: 0o600 });
  ctx.store.publish(id, { uid, slug });

  let dropped = [];
  ctx.store.updateApp(uid, slug, (s) => {
    s.report ||= { badgeId: null, history: [] };
    if (!s.report.badgeId) {
      s.report.badgeId = ctx.store.newPublicId('bd');
      ctx.store.publish(s.report.badgeId, { uid, slug });
    }
    s.report.history = [{ id, at: report.createdAt, certified: report.certified, score: report.score }, ...(s.report.history || [])];
    dropped = s.report.history.slice(KEEP_REPORTS);
    s.report.history = s.report.history.slice(0, KEEP_REPORTS);
    s.log.push({ at: report.createdAt, msg: `Launch report: ${report.certified ? 'certified' : 'not certified yet'}, score ${report.score}` });
  });
  for (const old of dropped) removeFiles(ctx, uid, slug, old.id);
  return report;
}

function removeFiles(ctx, uid, slug, id) {
  ctx.store.unpublish(id);
  if (REPORT_ID.test(id)) fs.rmSync(path.join(reportsDir(ctx, uid, slug), id), { recursive: true, force: true });
}

export function loadReport(ctx, uid, slug, id) {
  if (!REPORT_ID.test(id || '')) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(reportsDir(ctx, uid, slug), id, 'report.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function reportShot(ctx, uid, slug, id, file) {
  if (!REPORT_ID.test(id || '') || !SHOT.test(file || '')) return null;
  try {
    return fs.readFileSync(path.join(reportsDir(ctx, uid, slug), id, file));
  } catch {
    return null;
  }
}

export function reportLogo(ctx, uid, slug, id, file) {
  if (!REPORT_ID.test(id || '') || !REPORT_LOGO.test(file || '')) return null;
  try {
    const body = fs.readFileSync(path.join(reportsDir(ctx, uid, slug), id, file));
    const type = imageType(body);
    return type ? { body, type } : null;
  } catch {
    return null;
  }
}

// Take a report down: its link stops working.
export function deleteReport(ctx, uid, slug, id) {
  const state = ctx.store.loadApp(uid, slug);
  if (!state?.report?.history?.some((r) => r.id === id)) throw new HttpError(404, 'No such report');
  removeFiles(ctx, uid, slug, id);
  return ctx.store.updateApp(uid, slug, (s) => {
    s.report.history = s.report.history.filter((r) => r.id !== id);
  });
}

// The newest report, which the badge links to.
export function latestReport(state) {
  return state.report?.history?.[0] || null;
}

// What the badge says now: { certified, live, at, until, uptime, uptimeFrom }.
// uptimeFrom is set when watching began less than 30 days ago, so uptime
// covers only the time since.
// - Watched (Pro, or the days that come with the Launch Pass) once the first
//   uptime check is in: live. Certified while every required check still
//   passes on Liftoff's daily run and the site isn't down, whatever the
//   newest report said. at is the last full check.
// - Not watched: the newest report, if it was certified, for the proof
//   window (until), then a plain "launch report" that claims nothing.
// - Withdrawn: the app's Launch Pass was refunded or its payment is
//   disputed (billing.mjs revoked). Nothing certified, watched or not, until a
//   pass holds again. withdrawn is when.
export function badgeNow(ctx, uid, state, now = Date.now()) {
  const latest = latestReport(state);
  if (!latest) return { certified: false, live: false, at: null, until: null, uptime: null };
  const revoked = ctx.billing?.revoked(uid, state.slug);
  if (revoked) return { certified: false, live: false, at: latest.at, until: null, uptime: null, withdrawn: revoked.at };
  const w = ctx.watch.view(uid, state);
  if (w.watching && w.uptime) {
    const a = assess(state, { now, stripeConnected: hasStripe(ctx.store, uid), uses: usesFor(ctx.store, uid, state), browser: !!ctx.proof?.enabled });
    const at = [latest.at, w.daily?.at].filter(Boolean).sort().at(-1);
    return { certified: a.certified && w.status !== 'down', live: true, at, until: null, uptime: w.uptime.month ?? null, uptimeFrom: w.uptime.from || null };
  }
  const until = Date.parse(latest.at) + PROOF_MAX_AGE_DAYS * DAY;
  return { certified: !!latest.certified && now < until, live: false, at: latest.at, until: latest.certified ? new Date(until).toISOString() : null, uptime: null };
}

// Badge clicks are kept beside the reports, not in the app's state, so a
// click doesn't count as the app changing.
const clicksFile = (ctx, uid, slug) => path.join(reportsDir(ctx, uid, slug), 'clicks.json');

export function badgeClicks(ctx, uid, slug) {
  try {
    const n = JSON.parse(fs.readFileSync(clicksFile(ctx, uid, slug), 'utf8')).clicks;
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function countClick(ctx, uid, slug) {
  const file = clicksFile(ctx, uid, slug);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ clicks: badgeClicks(ctx, uid, slug) + 1, at: new Date().toISOString() }), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// What the Flight Board shows.
export function reportView(ctx, uid, state) {
  const a = assess(state, { stripeConnected: hasStripe(ctx.store, uid), uses: usesFor(ctx.store, uid, state), browser: !!ctx.proof?.enabled });
  const base = ctx.config.publicUrl;
  const badgeId = state.report?.badgeId || null;
  const history = (state.report?.history || []).map((r) => ({ ...r, url: `${base}/r/${r.id}` }));
  return {
    now: { certified: a.certified, missing: a.why, score: a.score, counts: { ...a.counts, auto: a.checks.filter((c) => c.status === 'reported' && c.by === 'auto').length }, unnamed: a.checks.filter(unnamedInPublic).length },
    latest: history[0] || null,
    history,
    badge: badgeId ? { url: `${base}/b/${badgeId}`, image: `${base}/b/${badgeId}.svg`, clicks: badgeClicks(ctx, uid, state.slug), says: badgeNow(ctx, uid, state) } : null,
  };
}

// ---------- the badge ----------

const textWidth = (s) => Math.round([...s].reduce((w, ch) => w + (/[il.,:'|!]/.test(ch) ? 3.2 : /[mwMW]/.test(ch) ? 9.5 : /[A-Z0-9]/.test(ch) ? 7.4 : 6.3), 0));

// b is badgeNow()'s answer (or a report entry: { certified, at }).
export function badgeSvg(b) {
  const left = 'Liftoff';
  const date = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const right = !b?.certified ? 'launch report' : b.live ? 'launch certified · watched' : `launch certified · ${date(b.at)}`;
  const lw = textWidth(left) + 16;
  const rw = textWidth(right) + 16;
  const w = lw + rw;
  const color = b?.certified ? '#0c9466' : '#6b7280';
  const label = !b?.certified ? 'Liftoff launch report' : b.live ? `Liftoff: launch certified, watched and checked again ${date(b.at)}` : `Liftoff: ${right}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${label}"><title>${label}</title>`
    + `<clipPath id="r"><rect width="${w}" height="20" rx="4" fill="#fff"/></clipPath><g clip-path="url(#r)">`
    + `<rect width="${lw}" height="20" fill="#1f2328"/><rect x="${lw}" width="${rw}" height="20" fill="${color}"/></g>`
    + `<g fill="#fff" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">`
    + `<text x="${lw / 2}" y="14">${left}</text><text x="${lw + rw / 2}" y="14">${right}</text></g></svg>`;
}

// ---------- the public page ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const longDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
// Who ticked an item by hand. 'claude' is the assistant, shown by its Liftoff name.
const BY = { you: 'the owner', verified: 'Liftoff' };
const TICK = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 7 10 16l-4-4"/></svg>';
const CROSS = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const DOT = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/></svg>';

// A list shows its first few rows (required ones first); the rest fold under
// "Show N more", so a long report doesn't run on. No script: a <details>.
const ROWS_SHOWN = 5;
function section(title, intro, rows, { folded = false, count = rows.length } = {}) {
  if (!rows.length) return '';
  const head = `${esc(title)} <span class="n">${count}</span>`;
  const cut = !folded && rows.length > ROWS_SHOWN + 1;
  const first = cut ? rows.slice(0, ROWS_SHOWN) : rows;
  const rest = cut ? `<details class="more"><summary><span class="show">Show ${rows.length - ROWS_SHOWN} more</span><span class="hide">Show fewer</span></summary><ul class="checks">${rows.slice(ROWS_SHOWN).join('')}</ul></details>` : '';
  const list = `${intro ? `<p class="intro">${esc(intro)}</p>` : ''}<div class="list${cut ? ' cut' : ''}"><ul class="checks">${first.join('')}</ul>${rest}</div>`;
  return folded ? `<section><details><summary><h2>${head}</h2></summary>${list}</details></section>` : `<section><h2>${head}</h2>${list}</section>`;
}

// A public page shouldn't point at a weakness: failed checks show no details,
// and security checks that haven't passed are counted, not named. Reports
// made before this rule follow it too, since it applies as the page is drawn.
// now: badgeNow() for the app, when this is its newest report; newer: the
// newest report's id, when this one isn't; withdrawn: when Liftoff withdrew
// the app's certificate (its Launch Pass was refunded or disputed), for every
// report of the app. Why is never said. embed: the owner sees the same page
// on the app's Report tab, framed by Liftoff Cloud: without the top bar and
// the sign-up button, in the app's light or dark, and links open a new tab.
// sample: { findings, passOnly } for the made-up app at /sample (sample.mjs):
// the same page, marked as a sample, plus why each check failed, which on a
// real app only its owner sees.
export function renderReport(report, { home = '/', assistant = DEFAULT_ASSISTANT, now = null, newer = null, withdrawn = null, embed = false, sample = null } = {}) {
  const r = report;
  const by = (who) => (who === 'claude' ? assistant : BY[who]);
  const unnamed = r.checks.filter(unnamedInPublic).length;
  const checks = r.checks.filter((c) => !unnamedInPublic(c));
  const row = (c, icon, cls, note) => `<li class="${cls}">${icon}<div><div class="t">${esc(c.title)}${c.required ? ' <span class="req">Required</span>' : ''}</div>${note ? `<div class="d">${esc(note)}</div>` : ''}</div></li>`;
  // The report's own date is at the top, so a row only says its date when it differs.
  const onDay = (iso) => (iso && day(iso) !== day(r.createdAt) ? day(iso) : null);
  const proven = checks.filter((c) => c.status === 'proven').sort((a, b) => b.required - a.required).map((c) => row(c, TICK, 'ok', [c.detail, onDay(c.at) && `checked ${onDay(c.at)}`].filter(Boolean).join(' · ')));
  const failed = checks.filter((c) => c.status === 'failed').sort((a, b) => b.required - a.required).map((c) => row(c, CROSS, 'bad', onDay(c.at) && `didn’t pass on ${onDay(c.at)}`));
  const unproven = checks.filter((c) => c.status === 'unproven' || c.status === 'stale').sort((a, b) => b.required - a.required).map((c) => row(c, DOT, 'none', c.status === 'stale' ? `last proven ${day(c.at)}` : null));
  if (unnamed) unproven.push(row({ title: `${unnamed} security check${unnamed === 1 ? '' : 's'}` }, DOT, 'none', `Not named on this page until Liftoff proves ${unnamed === 1 ? 'it' : 'them'}, so the page doesn't point at a weakness.`));
  const reported = checks.filter((c) => c.status === 'reported').map((c) => row(c, DOT, 'rep', `${c.by === 'auto' ? 'found in the code by Liftoff’s scan' : `marked done by ${by(c.by) || 'hand'}`}${onDay(c.at) ? ` on ${onDay(c.at)}` : ''}`));
  const open = checks.filter((c) => c.status === 'open').map((c) => row(c, DOT, 'none', null));

  const purchase = r.purchase ? `<section><h2>Purchase test</h2><p class="intro">Liftoff's own browser bought, cancelled and re-checked a subscription on ${esc(longDate(r.purchase.at))}${r.purchase.checkout ? ` (Stripe test checkout ${esc(r.purchase.checkout)})` : ''}. Stripe's records confirmed it.</p><ol class="steps">${r.purchase.steps.map((s) => `<li class="${s.ok ? 'ok' : 'bad'}">${s.ok ? TICK : CROSS}<div><div class="t">${esc(s.label)}</div><div class="d">${esc(s.detail)}</div></div>${s.shot ? `<a class="shot" href="${esc(`/r/${r.id}/${s.shot}`)}"><img src="${esc(`/r/${r.id}/${s.shot}`)}" alt="${esc(`Screenshot: ${s.label}`)}" loading="lazy"></a>` : ''}</li>`).join('')}</ol>${sample ? '<p class="after">A real report also has a screenshot of each step.</p>' : ''}</section>` : '';

  // What the checks were tailored to. Reports from before this have no profile.
  const prof = r.app.profile;
  let tailored = '';
  if (prof && Array.isArray(prof.does)) {
    const pick = (ids) => Object.fromEntries((ids || []).filter((id) => FEATURE[id]).map((id) => [id, true]));
    const on = pick(prof.does);
    // Reports from before 30 Nov 2026 kept sign-in and a database in without code (`unsure`).
    const kept = pick(prof.unsure);
    const yes = describe(Object.fromEntries(Object.keys(on).filter((id) => !kept[id]).map((id) => [id, true])));
    // What it doesn't do, for the parts that change a launch most.
    const no = describe({ ...on, email: true, ai: true, uploads: true, community: true }, { negative: true });
    const name = esc(r.app.name);
    const checked = yes ? `It checked ${name} as an app that ${esc(yes)}${no ? ` (it ${esc(no)})` : ''}.`
      : !Object.keys(kept).length ? `It checked ${name} as a simple app${no ? ` (it ${esc(no)})` : ''}.`
      : no ? `It checked ${name} as an app that ${esc(no)}.` : '';
    // Not built yet isn't the same as not needed, so those checks still count.
    const stays = Object.keys(kept).length ? ` Nothing in its code ${esc(describe(kept, { or: true }))} yet, so those checks stay in until the team says the app won't need them.` : '';
    const owner = (prof.overridden || []).filter((id) => FEATURE[id]);
    const said = owner.length ? ` The team says it ${owner.map((id) => FEATURE[id].doesnt).join(' and ')}, though its code suggests otherwise, so those checks weren't required.` : '';
    const own = prof.audience === 'personal' ? ` It's just for its owner, so checks for customers (a landing page, analytics, store listings) weren't required.` : '';
    tailored = `<p class="tailored">Liftoff tailors its checks to what an app does.${checked ? ` ${checked}` : ''}${stays}${esc(said)}${esc(own)}</p>`;
  }
  // The sample's address is made up, so it isn't a link.
  const live = sample ? esc(String(r.app.liveUrl || '').replace(/^https?:\/\//, '')) : r.app.liveUrl && /^https?:\/\//.test(r.app.liveUrl) ? `<a href="${esc(r.app.liveUrl)}" rel="nofollow noopener">${esc(r.app.liveUrl.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a>` : '';
  const verdict = r.certified && withdrawn
    ? `<div class="verdict">${DOT}<div><div class="v">Certificate withdrawn</div><div class="d">Liftoff withdrew this launch's certificate on ${esc(longDate(withdrawn))}. The checks below are as they stood on ${esc(longDate(r.createdAt))}.</div></div></div>`
    : r.certified
    ? `<div class="verdict ok">${TICK}<div><div class="v">Launch certified</div><div class="d">Every required check ran on Liftoff's server and passed.</div></div></div>`
    : `<div class="verdict">${DOT}<div><div class="v">Not certified yet</div><div class="d">${esc(r.missing.length)} thing${r.missing.length === 1 ? '' : 's'} still to prove before Liftoff can certify this launch.</div></div></div>`;
  // Where things stand since this snapshot. Never why something stopped passing.
  let since = '';
  if (newer) since = `<p class="since">${DOT}<span>This is an earlier report. <a href="${esc(`/r/${newer}`)}">See the newest one</a>.</span></p>`;
  else if (withdrawn) since = '';
  else if (now?.live && now.certified) since = `<p class="since ok">${TICK}<span>Liftoff is watching ${esc(r.app.name)}: every required check passed again on ${esc(longDate(now.at))}${now.uptime !== null && now.uptime !== undefined ? `, and the site was up ${esc(now.uptime)}% ${now.uptimeFrom ? `since ${esc(longDate(now.uptimeFrom))}` : 'of the last 30 days'}` : ''}.</span></p>`;
  else if (now?.live) since = `<p class="since">${DOT}<span>Liftoff is watching ${esc(r.app.name)} and checks it again every day. Not every required check passes right now, so the badge doesn't say certified until they do.</span></p>`;
  else if (r.certified && now && !now.certified) since = `<p class="since">${DOT}<span>Liftoff certifies a launch for ${PROOF_MAX_AGE_DAYS} days after its report, or for as long as Liftoff keeps watching the app. This certificate ended on ${esc(longDate(now.until))}.</span></p>`;

  const title = sample ? 'Sample launch report · Liftoff' : `${esc(r.app.name)}: launch report · Liftoff`;
  const about = 'What Liftoff tells you about your app before launch: what works, what’s broken and why. A sample, for a made-up app.';
  // A sample is for finding and sharing; a real report is for whoever has its link.
  const meta = sample
    ? `<meta name="description" content="${about}"><meta property="og:title" content="Sample launch report · Liftoff"><meta property="og:description" content="${about}"><meta property="og:type" content="website">`
    : '<meta name="robots" content="noindex">';
  const banner = sample ? `<aside class="sample" aria-label="About this sample"><b>This is a sample.</b> ${esc(r.app.name)} is a made-up app, not a real customer, and its results are examples. The checks, the scoring and the page are the ones your app gets.</aside>` : '';
  const owner = sample ? section('What needs fixing', 'On a real app, only the owner sees these reasons. The public report leaves them out, so it never points anyone at a weakness.', sample.findings.map((f) => row(f, CROSS, 'bad', f.detail))) : '';
  const start = sample ? `<p class="start"><a class="cta" href="${esc(home)}">Scan your app for free</a></p><p>The free scan reads your code. Checks on your live site and services run once you add its address and connect them.${sample.passOnly ? ' The purchase test and a report to share come with the Launch Pass.' : ''}</p>` : `<p><a class="cta" href="${esc(home)}">Launch your app with Liftoff</a></p>`;

  return `<!doctype html><html lang="en"${embed ? ' class="embed"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${meta}<title>${title}</title>
${embed ? '<base target="_blank"><script src="/theme.js"></script>' : ''}<link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/report.css"></head><body><main>
${embed ? '' : `<header class="top"><a class="brand" href="${esc(home)}">Liftoff</a><span>${sample ? 'Sample launch report' : 'Launch report'}</span></header>`}
${banner}
<h1>${REPORT_LOGO.test(r.app.logo || '') ? `<img class="app-logo" src="${esc(`/r/${r.id}/${r.app.logo}`)}" alt="">` : ''}${esc(r.app.name)}</h1><p class="meta">${[esc(r.app.framework), esc((r.app.platforms || []).join(', ')), live].filter(Boolean).join(' · ')}</p>
${verdict}
${since}
${tailored}
<div class="facts"><div><div class="k">Checked</div><div class="v">${esc(longDate(r.createdAt))}</div></div><div><div class="k">Launch score</div><div class="v">${esc(r.score)}<span>/100</span></div></div><div><div class="k">Proven by Liftoff</div><div class="v">${esc(r.counts.proven)}<span> of ${esc(r.counts.total)}</span></div></div></div>
${owner}
${section('Proven by Liftoff', "Each of these was checked from Liftoff's own server against the live services, not ticked by hand.", proven)}
${purchase}
${section("Didn't pass", null, failed)}
${section('Not proven yet', null, unproven, { count: unproven.length - (unnamed ? 1 : 0) + unnamed })}
${section('Reported, not proven', `Done according to the team, ${assistant} or the code scan. Liftoff counts these as half in the score and never certifies on them, except the few it has no way to check, which count in full.`, reported)}
${section('Still open', 'Steps no one has marked done yet.', open, { folded: true })}
<footer><p>Liftoff certifies a launch only when every required check (no secret keys ship in the code; for a web app, the site is live on HTTPS with privacy and terms pages, and for apps that sell through Stripe, a webhook and a full test purchase; for an iPhone app, the App Store's common rejection causes and a TestFlight build) ran on its server and passed in the ${PROOF_MAX_AGE_DAYS} days before the report. Other checks are shown as they stood and count toward the score. Checks that don't fit what the app does are left out. A passing check means Liftoff found no problem where it looked. It isn't a full security audit. This page is a snapshot from ${esc(longDate(r.createdAt))}.</p>
${embed ? '' : start}
${legalLinks()}</footer>
</main></body></html>`;
}

// A report link that no longer works.
export function renderMissing({ home = '/' } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Report not found · Liftoff</title><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/report.css"></head>
<body><main class="gone"><header class="top"><a class="brand" href="${esc(home)}">Liftoff</a><span>Launch report</span></header>
<h1>This report isn't here</h1><p class="meta">Its owner took it down, or the link is wrong.</p>${legalLinks()}</main></body></html>`;
}
