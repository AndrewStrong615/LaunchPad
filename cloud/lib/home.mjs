// The launch page at /: what someone who isn't signed in sees first.
//
// Nothing on it is made up: the app in the picture is the sample report's
// (sample.mjs, and it says it's a made-up app), the number of checks is counted
// from the catalog, and the prices are this server's. It also only offers what
// a visitor can do today: until payments are live it says so, and says what's
// free meanwhile and whether runs are open (offerOf).
import { CHECKLIST } from '../../lib/catalog.mjs';
import { SAMPLE_PATH, SAMPLE_STATE, sampleReport } from './sample.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const usd = (n) => `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const orList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}` : xs[0] || '');
const icon = (d, cls = '') => `<svg class="i${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const UP = '<path d="M12 19V6M6.5 11.5 12 6l5.5 5.5"/>';
const ARROW = icon('<path d="M5 12h14M13 6l6 6-6 6"/>');
const TICK = icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>');
const CROSS = icon('<path d="M7 7l10 10M17 7 7 17"/>');
const CHEVRON = icon('<path d="m6 9 6 6 6-6"/>', 'chev');

// The findings in the picture, from the sample report: why each matters to
// someone who isn't a developer, and what fixes it.
export const SHOWN = {
  'sec-rls': ['Anyone who opens your site can copy your users’ email addresses. No password needed.', 'Turn on row-level security for the table, with a rule that lets people read only their own rows.'],
  'land-legal': ['App stores and payment companies ask for these pages, and so do careful customers.', 'Publish the page at that address and link it in the footer.'],
  'pay-hook-retry': ['Someone pays, your server hiccups, and they never get what they bought. Stripe thinks all is well.', 'Answer with an error when handling a payment fails, so Stripe sends it again.'],
  'sec-rate': ['A script can send thousands of emails from your account overnight, on your bill.', 'Limit how often one person can call that route.'],
  'pay-live': ['Test cards work, so it looks finished. Real cards are turned down on launch day.', 'Finish Stripe’s activation form. Liftoff lists it early, because it can take days.'],
};

// What the checks cover, by the catalog's own categories, and where the answer comes from.
export const AREAS = [
  [['Security and safety'], 'Security', 'Leaked keys, a database strangers can read, records people can open that aren’t theirs, packages with known holes.', ['code', 'live site', 'database']],
  [['Payments and paywall', 'Payment webhook'], 'Payments', 'Buy, unlock, cancel, lock again, tried with a test card. And a webhook that doesn’t lose anyone’s payment.', ['code', 'live site', 'payments']],
  [['Accounts and email'], 'Sign-in and email', 'New people can sign up and delete their account, and your emails are set up to reach the inbox.', ['code', 'live site', 'services']],
  [['Hosting and domain', 'Builds and releases'], 'Hosting and releases', 'Your domain, HTTPS, the settings production needs, and tests that run before anything ships.', ['code', 'live site', 'host']],
  [['Landing page', 'Growth'], 'Landing page', 'Privacy and terms pages that load, a sign-up button that works, a preview when someone shares your link.', ['code', 'live site']],
  [['Analytics and crashes'], 'Analytics and crashes', 'You can see who signs up, and you hear about a crash before a customer tells you.', ['code', 'services']],
  [['App Store', 'Google Play'], 'App stores', 'Permission prompts, account deletion, screenshots, and the forms apps get turned away for.', ['code', 'store accounts']],
  [['AI features', 'Uploads', 'What people post'], 'AI, uploads and posts', 'AI calls kept on your server with a limit per person, private files, and a way to report posts.', ['code']],
];

// What this server sells today. paid: real payments are on. extras: with
// payments off, what a pass or plan pays for is free. pilot: whether a new
// visitor can start a run (paid, beta, closed or open).
export function offerOf({ billing, guard }) {
  const paid = guard.liveMoney;
  return { paid, extras: !billing.enabled, pilot: paid ? 'paid' : guard.betaOn ? 'beta' : guard.lockOn ? 'closed' : 'open' };
}

function picture() {
  const { report, findings } = sampleReport();
  const s = SAMPLE_STATE;
  const shown = Object.keys(SHOWN).map((id) => findings.find((f) => f.id === id)).filter(Boolean);
  const rows = shown.map((f, i) => `<li>
<button class="find" type="button" id="find-${f.id}" aria-expanded="${i === 0}" aria-controls="found-${f.id}">${CROSS}<span>${esc(f.title)}</span>${f.required ? '<span class="pill bad sm">Blocks launch</span>' : ''}</button>
<div class="found" id="found-${f.id}" role="region" aria-labelledby="find-${f.id}"${i === 0 ? '' : ' hidden'}>
<h3>What Liftoff found</h3><p class="evidence">${esc(f.detail)}</p>
<h3>Why it matters</h3><p>${esc(SHOWN[f.id][0])}</p>
<h3>The fix</h3><p>${esc(SHOWN[f.id][1])}</p>
</div></li>`).join('');
  const on = Math.round(report.score / 10);
  return `<figure class="shot">
<div class="shot-top"><span class="avatar" aria-hidden="true">G</span><div class="shot-app"><b>${esc(s.name)}</b><span>Web app, ${esc(s.framework)}, Supabase, Stripe</span></div>
<div class="shot-score"><span class="lights" aria-hidden="true">${Array.from({ length: 10 }, (_, i) => `<i${i < on ? ' class="on"' : ''}></i>`).join('')}</span><span><b>${esc(report.score)}</b> out of 100</span></div></div>
<ol class="finds">${rows}</ol>
<figcaption><span>${esc(s.name)} is a made-up app. ${esc(report.counts.proven)} checks passed, ${esc(findings.length)} didn’t.</span><a href="${SAMPLE_PATH}">See the whole report${ARROW}</a></figcaption>
</figure>`;
}

const checksTable = () => `<div class="areas">${AREAS.map(([cats, name, text, from]) => `<div class="area"><h3>${esc(name)}</h3><p>${esc(text)}</p><span class="from"><span class="sr">Read from: </span>${esc(from.join(' + '))}</span><span class="n"><b>${CHECKLIST.filter((c) => cats.includes(c.category)).length}</b> checks</span></div>`).join('')}</div>`;

function steps({ ai, pilot }) {
  const wait = pilot === 'closed' ? ` ${ai}’s runs open once payments are on.` : '';
  return `<ol class="trio">
<li><div class="mini" aria-hidden="true"><div class="mini-row"><span class="avatar">G</span><b>greenrow</b><span class="pill good sm">Scanned</span></div><div class="mini-row"><span class="grow">Leaked keys</span><span class="ok">${TICK}</span></div><div class="mini-row"><span class="grow">Open database</span><span class="no">${CROSS}</span></div></div>
<h3>Scan it</h3><p>Pick a GitHub repo or upload a zip. Liftoff reads the code, without running it, and lists what stands between you and launch.</p></li>
<li><div class="mini ask" aria-hidden="true"><div class="mini-row"><b>${ai} asks</b><span class="pill accent sm">Your move</span></div><p>Turn on row-level security for the profiles table?</p><div class="mini-acts"><span>Not now</span><span class="ink">Allow</span></div></div>
<h3>Fix it</h3><p>Every problem says what’s wrong and where. Fix it yourself, or have ${ai}, Liftoff’s coding agent, do it and open a pull request.${wait}</p></li>
<li><div class="mini" aria-hidden="true"><div class="mini-row"><b>Purchase test</b><span class="pill good sm">Passed</span></div><div class="mini-row"><span class="grow">Pro unlocked after paying</span><span class="ok">${TICK}</span></div><div class="mini-row"><span class="grow">Pro locked after cancelling</span><span class="ok">${TICK}</span></div></div>
<h3>Prove it</h3><p>Liftoff tries the real thing: your live site, your database, a purchase with a test card. You get a launch report you can share.</p></li>
</ol>`;
}

function prices(config, offer, ai) {
  const b = config.billing;
  const list = (xs) => `<ul>${xs.filter(Boolean).map((x) => `<li>${TICK}<span>${esc(x)}</span></li>`).join('')}</ul>`;
  const soon = offer.paid ? '' : '<span class="pill sm">Not on sale yet</span>';
  const plan = (name, price, per, forWho, items, extra = '') => `<div class="plan${name === 'Free' ? ' free' : ''}"><div class="plan-name"><h3>${name}</h3>${name === 'Free' ? '' : soon}</div><p class="price"><b>${price}</b> <span>${per}</span></p><p class="for">${forWho}</p>${list(items)}${extra}</div>`;
  const watching = ['Every check again each day', `Your live site checked every ${config.watch.uptimeMinutes} minutes`, 'Alerts in Slack or Discord', 'A weekly summary'];
  const checkup = config.checkups?.on !== false ? `A weekly check-up by ${config.assistant}, who fixes what broke in a pull request (apps from GitHub)` : null;
  const plans = [
    plan('Free', '$0', 'for every app', 'Find out where you stand.', ['The scan, security checks included', 'Checks on your live site and services', 'A score and the list of what’s left', 'As often as you like'], '<a class="btn primary" href="/login">Scan your app free</a>'),
    plan('Launch Pass', usd(b.passUsd), 'once, per app', 'Get it launched.', [`${config.assistant} does the launch steps with you`, 'The purchase test, with a screenshot of each step (Stripe web apps)', 'A launch report and a badge for your site', '30 days of watching']),
    b.watchUsd ? plan('Watch', usd(b.watchUsd), 'a month, per app', 'Keep it working.', watching) : '',
    plan('Pro', usd(b.proUsd), 'a month, per app', b.watchUsd ? 'Keep it fixed.' : 'Keep it working.', [...(b.watchUsd ? ['Everything in Watch'] : watching), checkup]),
  ].filter(Boolean);
  const done = b.done?.usd && offer.paid ? `<p class="note"><b>Done for you, ${usd(b.done.usd)}.</b> ${ai} does every launch step in one run. If the app isn’t Launch certified within ${esc(b.done.days)} days, you’re <a href="/refunds#guarantee">refunded</a>. For web apps from GitHub, up to a certain size.</p>` : '';
  const now = offer.paid ? 'Prices are in US dollars. Cancel a monthly plan any time. See the <a href="/refunds">refund policy</a>.'
    : `<b>Payments aren’t on yet.</b> ${offer.extras ? 'Until they are, the purchase test, launch reports and watching are free too.' : 'The free scan and checks work today.'}${{ beta: ` ${ai}’s runs are in a free beta, with a small share for each person.`, closed: ` ${ai}’s runs open once payments are on.`, open: '' }[offer.pilot]}`;
  return `<div class="plans n${plans.length}">${plans.join('')}</div><p class="note">${now}</p>${done}`;
}

function questions(others, pilot, ai) {
  const way = others.length ? ` Rather not? Sign in with ${esc(orList(others))} and upload a zip instead.` : '';
  return [
    ['What can Liftoff see in my code?', `Signing in with GitHub gives Liftoff read and write access to your repositories, private ones too. GitHub’s own screen calls it “Full control of private repositories”. Liftoff imports only the ones you pick.${way}`],
    ['Will it change my app?', `Not without you. The scan only reads. ${ai} works on a copy of your code and hands changes back as a pull request, or a patch if you uploaded a zip. It asks before anything that costs money, changes your domain’s settings or goes live.`],
    ['Where do my keys go?', `They’re encrypted on Liftoff’s server and never shown again. ${ai} only ever sees a placeholder, and your Accounts page logs each time a key is used. The scan needs no keys at all.`],
    ['Is my code used to train AI?', `No. Liftoff doesn’t, and neither does Anthropic, the company whose AI runs ${ai}. The <a href="/privacy">privacy policy</a> says who gets what.`],
    ['I built mine with Lovable, Bolt, v0, Replit or Cursor. Will it work?', 'Yes, if you can put the code on GitHub or download it as a zip. Web apps get the most checks. iPhone and Android apps work too, though Google Play apps can’t be Launch certified yet.'],
    ['Do I need to know how to code?', `No. Problems are written in plain words, with the file and line underneath. You can paste one into the tool you built with${pilot === 'closed' ? '' : `, or have ${ai} fix it`}.`],
    ['If everything passes, is my app secure?', 'It means Liftoff found no problem where it looked. Each proven check shows what was looked at and what it doesn’t prove. It isn’t a security audit.'],
    ['Can I delete everything later?', 'Yes, in Account settings. Your apps, code, run history and keys go. Payment records and run records without your name in them stay, as the <a href="/privacy">privacy policy</a> says.'],
  ].map(([q, a]) => `<details><summary>${q}${CHEVRON}</summary><p>${a}</p></details>`).join('');
}

// config, the offer (offerOf), and the ways in besides GitHub (signin.options()).
export function renderHome({ config, offer, signin = {} }) {
  const ai = esc(config.assistant);
  const others = [signin.google && 'Google', signin.apple && 'Apple', signin.email && 'an email code'].filter(Boolean);
  const url = config.publicUrl.replace(/\/$/, '');
  const title = 'Liftoff: find out if your app is ready to launch';
  const about = 'Liftoff checks the app you built for leaked keys, open databases, broken payments and missing pages, and helps you fix what it finds. The scan is free.';
  const email = config.legal?.email;
  const brand = `<a class="brand" href="/"><span class="mark">${icon(UP, 'i-up')}</span><span>Liftoff</span></a>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><meta name="description" content="${about}"><link rel="canonical" href="${esc(url)}/">
<meta property="og:type" content="website"><meta property="og:site_name" content="Liftoff"><meta property="og:title" content="Your app works. Is it ready for strangers?"><meta property="og:description" content="${about}"><meta property="og:url" content="${esc(url)}/"><meta property="og:image" content="${esc(url)}/og.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="Your app works. Is it ready for strangers?"><meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><script src="/theme.js"></script><script src="/home.js"></script><link rel="stylesheet" href="/board.css"><link rel="stylesheet" href="/home.css"></head>
<body class="home">
<a class="skip" href="#start">Skip to the page</a>
<header class="topbar">${brand}<nav class="links" aria-label="On this page"><a href="#checks">What it checks</a><a href="#how">How it works</a><a href="#prices">Prices</a><a href="#questions">Questions</a></nav>
<div class="top-end"><button class="btn quiet icon-only theme-btn" id="theme" type="button" aria-label="Switch to dark mode" hidden>${icon('<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>', 'only-light')}${icon('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>', 'only-dark')}</button><a class="btn quiet" href="/login">Sign in</a><a class="btn primary top-cta" href="/login">Scan your app free</a></div></header>
<main id="start">
<section class="intro"><h1>Your app works. <span>Is it ready for strangers?</span></h1>
<div class="pitch"><p>Liftoff checks the app you built for leaked keys, open databases, broken payments and missing pages. Then it helps you fix what it finds.</p><div class="acts"><a class="btn primary big" href="/login">Scan your app free${ARROW}</a><span>No card needed. Takes about a minute.</span></div></div>
${picture()}</section>
<section id="checks"><div class="head"><h2>${CHECKLIST.length} checks. You only see the ones that fit your app.</h2><p>Liftoff proves most of them itself, by reading your code, opening your live site and asking the services you connect. A few, like a spending limit, only you can tick.</p></div>${checksTable()}</section>
<section id="how"><div class="head"><h2>How it works</h2></div>${steps({ ai, pilot: offer.pilot })}</section>
<section id="prices"><div class="head"><h2>Finding the problems is free</h2><p>Pay when you want help fixing them, or want someone to keep watch.</p></div>${prices(config, offer, ai)}</section>
<section id="questions" class="ask-us"><div class="head"><h2>Questions</h2>${email ? `<p>Something else? <a href="mailto:${esc(email)}">${esc(email)}</a></p>` : ''}</div><div class="qa">${questions(others, offer.pilot, ai)}</div></section>
<section class="last"><h2>Find it before your first customer does.</h2><a class="btn primary big" href="/login">Scan your app free${ARROW}</a></section>
</main>
<footer class="home-foot">${brand}<nav aria-label="More"><a href="${SAMPLE_PATH}">Sample report</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/refunds">Refunds</a></nav></footer>
</body></html>`;
}
