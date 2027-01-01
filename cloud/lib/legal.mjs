// Liftoff Cloud's own legal pages: the privacy policy (/privacy), the terms
// of service (/terms) and the refund policy (/refunds). They're for Liftoff
// itself, not for people's apps, and say what this code does: prices, days
// and token counts come from the same settings billing uses, so the pages
// can't drift from what Checkout charges.
//
// Who runs Liftoff (name, address, contact email, governing law) comes from
// LIFTOFF_LEGAL_* settings. Until they're set, the pages show a marked
// placeholder in their place, the server says so when it starts with
// payments on, and admins see what's missing in Account settings.
//
// This is a careful plain-language draft, not legal advice: have someone
// qualified where the business is based read it before taking real payments.
import { PRO_DAYS_WITH_PASS } from './billing.mjs';
import { toTokens, tokenWord } from './brand.mjs';

// The day the wording below last changed. Bump it with any change to the text.
export const LEGAL_UPDATED = '2026-11-29';

// The details only the person running Liftoff can give, by setting.
export const LEGAL_FIELDS = [
  { key: 'name', env: 'LIFTOFF_LEGAL_NAME', label: 'Business name', hint: 'who runs Liftoff: a company, or your own legal name' },
  { key: 'email', env: 'LIFTOFF_LEGAL_EMAIL', label: 'Contact email', hint: 'where privacy, refund and legal questions go' },
  { key: 'address', env: 'LIFTOFF_LEGAL_ADDRESS', label: 'Postal address', hint: 'a business address people can write to' },
  { key: 'jurisdiction', env: 'LIFTOFF_LEGAL_JURISDICTION', label: 'Governing law', hint: 'for example "the State of Texas, United States"' },
];

const clean = (v, max = 200) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};

// What the legal pages need from settings.
export function legalConfig(env = process.env) {
  const email = clean(env.LIFTOFF_LEGAL_EMAIL, 120);
  const days = Number(env.LIFTOFF_REFUND_DAYS);
  return {
    name: clean(env.LIFTOFF_LEGAL_NAME, 120),
    email: email && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) ? email : null,
    address: clean(env.LIFTOFF_LEGAL_ADDRESS),
    jurisdiction: clean(env.LIFTOFF_LEGAL_JURISDICTION),
    hostedBy: clean(env.LIFTOFF_HOSTED_BY, 40) === 'Cloudflare' ? 'Cloudflare' : 'Render',
    updated: /^\d{4}-\d{2}-\d{2}$/.test(String(env.LIFTOFF_LEGAL_UPDATED || '')) ? env.LIFTOFF_LEGAL_UPDATED : LEGAL_UPDATED,
    // Days after buying a Launch Pass in which it's refunded in full, if barely used.
    refundDays: Number.isInteger(days) && days >= 0 && days <= 365 ? days : 14,
  };
}

// The details still showing as placeholders: [{ env, label, hint }].
export function legalMissing(config) {
  const l = config.legal || {};
  return LEGAL_FIELDS.filter((f) => !l[f.key]).map(({ env, label, hint }) => ({ env, label, hint }));
}

export const LEGAL_PATHS = { '/privacy': 'privacy', '/terms': 'terms', '/refunds': 'refunds' };

// The links every Liftoff page ends with.
export function legalLinks() {
  return '<nav class="legal-links" aria-label="Legal"><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/refunds">Refunds</a></nav>';
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const usd = (n) => `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const num = (n) => Number(n).toLocaleString('en-US');
const longDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// "a", "a or b", "a, b or c".
const orList = (items) => {
  const xs = items.filter(Boolean);
  return xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}` : xs[0] || '';
};

// Everything the pages say that comes from settings, already escaped.
function facts(config) {
  const l = config.legal || legalConfig({});
  const b = config.billing;
  const rate = config.tokensPerUsd;
  const blank = (label) => `<mark class="fill">[${esc(label)}]</mark>`;
  const host = (() => {
    try {
      return new URL(config.publicUrl).host;
    } catch {
      return 'Liftoff Cloud';
    }
  })();
  return {
    name: l.name ? esc(l.name) : blank('Business name'),
    email: l.email ? `<a href="mailto:${esc(l.email)}">${esc(l.email)}</a>` : blank('Contact email'),
    address: l.address ? esc(l.address) : blank('Postal address'),
    jurisdiction: l.jurisdiction ? esc(l.jurisdiction) : blank('Governing law, for example the State of Texas, United States'),
    updated: esc(longDate(l.updated)),
    refundDays: esc(l.refundDays),
    host: esc(host),
    ai: esc(config.assistant),
    hostedBy: l.hostedBy,
    pass: esc(usd(b.passUsd)),
    pro: esc(usd(b.proUsd)),
    // Watch, the smaller monthly plan, when it's offered.
    watch: b.watchUsd ? esc(usd(b.watchUsd)) : null,
    tokens: esc(tokenWord(toTokens(b.claudeUsd, rate))),
    runTokens: esc(num(toTokens(config.runBudgetUsd, rate))),
    days: esc(PRO_DAYS_WITH_PASS),
    checkups: config.checkups?.on !== false,
    // The Helper chat (lib/help.mjs).
    helper: config.help?.on !== false,
    // The ways in besides GitHub that are on (lib/signin.mjs).
    signin: (() => {
      const g = config.signin || {};
      const on = { google: !!(g.google?.clientId && g.google?.clientSecret), apple: !!g.apple?.clientId, email: !!(g.email?.key && g.email?.from) };
      return { ...on, any: on.google || on.apple || on.email, ways: orList(['GitHub', on.google && 'Google', on.apple && 'Apple', on.email && 'an emailed code']) };
    })(),
    // Done for you (lib/done.mjs), when its price is set.
    done: b.done?.usd ? { usd: esc(usd(b.done.usd)), tokens: esc(tokenWord(toTokens(b.done.claudeUsd, rate))), days: esc(b.done.days) } : null,
  };
}

const h2 = (id, title) => `<h2 id="${id}">${title}</h2>`;
const p = (...parts) => `<p>${parts.join(' ')}</p>`;
const ul = (items) => `<ul>${items.filter(Boolean).map((i) => `<li>${i}</li>`).join('')}</ul>`;

// ---------- the terms of service ----------

function terms(f) {
  return [
    p(`These terms are the agreement between you and ${f.name} (“Liftoff”, “we”, “us”) for using Liftoff Cloud at ${f.host}, and ${f.ai}, the launch assistant inside it. By signing in, you agree to them. If you use Liftoff for a company, you agree for that company, and “you” means it too.`),
    p(`They work with our <a href="/privacy">Privacy Policy</a> and our <a href="/refunds">Refund Policy</a>, which are part of these terms.`),

    h2('account', '1. Your account'),
    ul([
      'You need to be at least 18, or the age of majority where you live if that’s higher, and able to enter a contract.',
      `You sign in with ${f.signin.ways}. Keep that account${f.signin.email ? ' and your email' : ''} safe: what’s done in Liftoff while you’re signed in is your responsibility.`,
      'An account is for one person. Don’t share it or sign in as someone else.',
    ]),

    h2('service', '2. What Liftoff does'),
    p(`Liftoff Cloud helps you take an app you built to launch. Free, for every app: importing it from GitHub or a zip, the scan (leaked keys included), Verify, Pulse, the Flight Board and the launch score. Paid, per app: the Launch Pass (section 6) and the monthly plans${f.watch ? ', Watch and Pro' : ', Pro'} (section 7).`),
    p('We improve Liftoff all the time, so features change. If we take away something you’ve paid for and haven’t been able to use yet, we refund that part.'),

    h2('code', '3. Your code and your apps'),
    ul([
      'Your code, your app and what it makes stay yours. We claim no ownership of them.',
      `You let us copy, store, scan and check your code, change it when you ask ${f.ai} to, and show you the results, only as needed to run Liftoff for you. That includes passing it to the companies that run parts of Liftoff for us, as the Privacy Policy lists.`,
      'You must have the right to every repository, file and key you bring to Liftoff.',
      'Your app is your responsibility: what it does, the people who use it, its own terms and privacy policy, and the laws that apply to it. Liftoff checks, for example, that your privacy and terms pages load, not that they’re right for your app.',
    ]),

    h2('keys', '4. Connected services and keys'),
    ul([
      `When you connect a service (Stripe, a host, a database and so on), you let Liftoff and ${f.ai} use that key for you: to do the launch work you ask for, to check your setup, and to watch it.`,
      `What those services charge you is between you and them. ${f.ai} asks before anything that spends money, changes DNS, goes live, submits to an app store or deletes something, and you decide.`,
      'Those services have their own terms, and we aren’t responsible for them or for what they do.',
      'You can disconnect a key in Liftoff, or cancel it at the service, at any time.',
    ]),

    h2('assistant', `5. ${f.ai}, the AI assistant`),
    ul([
      `${f.ai} works in a private sandbox with a copy of your code.`,
      `AI makes mistakes. Read what ${f.ai} changes before you merge or ship it: it hands code back as a pull request or a patch so you can.`,
      'You approve the risky steps. When you allow one, it’s your decision and your responsibility.',
      `Don’t use ${f.ai} to build anything illegal or harmful, or to get around these terms.`,
    ]),

    h2('launch-pass', '6. The Launch Pass'),
    ul([
      `The Launch Pass is one payment for one app: ${f.pass}, or what Stripe’s checkout page shows if that’s different (with a promotion code, for example). Prices are in US dollars. Taxes, where they apply, are shown at checkout.`,
      `For that app it opens cloud runs with ${f.ai}, Liftoff’s purchase test (for web apps that take payments through Stripe), launch reports and the “Launch certified” badge (for web and iPhone apps), and ${f.days} days of Liftoff watching the live app. The app’s page lists what its pass includes before you pay.`,
      `It includes ${f.tokens} for runs. Tokens measure ${f.ai}’s work, and each run asks before it uses more than ${f.runTokens}. Tokens have no cash value, belong to that app’s pass, and can’t be moved to another app, account or person. When they’re used up, another pass adds the same again. Removing an app and adding it back doesn’t reset them.`,
      'A pass isn’t a subscription and doesn’t renew.',
      f.done ? `<b>Done for you</b> is a Launch Pass for a small or medium web app from GitHub at ${f.done.usd}, with ${f.done.tokens} for runs. ${f.ai} does every launch step in one run, without stopping to ask about tokens, and opens a pull request for you to merge. It comes with a guarantee: if the app isn’t Launch certified within ${f.done.days} days of buying it, Liftoff refunds the payment by itself, as the <a href="/refunds#guarantee">Refund Policy</a> explains. It’s offered once per app.` : null,
    ]),

    h2('pro', f.watch ? '7. Watch and Pro' : '7. Pro'),
    ul([
      f.watch ? `Watch is ${f.watch} a month per app, for Liftoff watching it once it’s live: its site every few minutes, every launch check again each day (leaked keys included), and an alert when something breaks.` : null,
      f.watch ? `Pro is ${f.pro} a month per app: everything in Watch${f.checkups ? ', plus the weekly check-up below' : ''}.` : `Pro is ${f.pro} a month per app, for Liftoff watching it once it’s live: its site every few minutes, every launch check again each day, and an alert when something breaks.`,
      f.checkups ? `For apps from GitHub, Pro also includes a weekly check-up: when the app’s code changed or a check broke that week, ${f.ai} looks it over, fixes what it can and opens a draft pull request for you to review. Nothing changes in your app until you merge it. It doesn’t use the Launch Pass’s tokens, and you can turn it off on the app’s page.` : null,
      `${f.watch ? 'Each plan' : 'It'} renews each month until you cancel. Cancel any time on the app’s page or on Stripe’s billing page. Watching carries on until the end of the month you’ve paid for, and nothing more is charged.`,
      f.watch ? 'You can switch an app between Watch and Pro on its page. Stripe works out the difference for the rest of the month and adds it to, or takes it off, your next bill.' : null,
      `Added during the ${f.days} days that come with a Launch Pass, ${f.watch ? 'a plan' : 'Pro'} charges nothing until those days end. Cancel before then and you pay nothing. A Launch Pass bought for an app already on ${f.watch ? 'a plan' : 'Pro'} covers its next payment instead.`,
      `If a payment fails, Stripe tries again for a while and watching carries on. If it keeps failing, ${f.watch ? 'the plan' : 'Pro'} ends.`,
      'Before a price change applies to your plan, we tell you in Liftoff at least 30 days ahead, so you can cancel first.',
    ]),

    h2('refunds', '8. Refunds'),
    p(`The <a href="/refunds">Refund Policy</a> says when you can get your money back, and what a refund or a payment dispute changes. In short: a Launch Pass you’ve barely used is refunded in full within ${f.refundDays} days, ${f.done ? `Done for you is refunded by itself if the app isn’t Launch certified within ${f.done.days} days, ` : ''}and a refunded or disputed pass is taken back from its app.`),

    h2('reports', '9. Launch reports and the badge'),
    ul([
      'A launch report is a page anyone with its link can open. You choose to make and share it, and you can take it down at any time.',
      '“Launch certified” means every check Liftoff requires ran on Liftoff’s server and passed, as of the date the report or badge shows. It isn’t a security audit, a legal review, or a promise that your app is safe, secure or lawful.',
      'Liftoff withdraws a certificate when the app’s Launch Pass is refunded or its payment disputed, when watching finds a required check failing, or when we find the checks were misled.',
      'Don’t alter the badge, or say Liftoff certified something it didn’t.',
    ]),

    h2('watching', '10. Watching and alerts'),
    ul([
      'Watching checks your live site and services on a schedule and tells you in Slack or Discord when something breaks. It helps, but it isn’t a guarantee: checks and alerts can be late, wrong or missed.',
      'Only point Liftoff at sites and services you run or have permission to test.',
    ]),

    h2('rules', '11. What you can’t do'),
    ul([
      'Break the law, or use Liftoff for an app that does.',
      'Send malware, attack other systems, or test or scan sites you don’t have permission to.',
      'Get around limits, budgets or payments, or try to reach anyone else’s data.',
      'Overload Liftoff, use runs for work that isn’t about launching your app (mining, for example), or resell Liftoff without our written agreement.',
    ]),
    p('We may suspend or close an account that does these things. If we close your account when you’ve done nothing wrong, we refund what you’ve paid for and couldn’t use.'),

    h2('ending', '12. Ending'),
    ul([
      'You can delete your account at any time in Account settings. That removes your apps, code, runs and keys, ends any Pro plans straight away, and takes your report links down. Payments already made aren’t refunded, except as the Refund Policy says.',
      'If we stop offering Liftoff, we tell you at least 30 days before, and refund the part of what you’ve paid for that you couldn’t use.',
    ]),

    h2('warranty', '13. No warranty'),
    p('Liftoff is provided “as is” and “as available”. As far as the law allows, we make no promise that it will always work, find every problem, get your app accepted by an app store, or make your app succeed.'),

    h2('liability', '14. Limits on liability'),
    p('As far as the law allows, we aren’t liable for indirect or consequential losses, or for lost profits, revenue or data. Our total liability for any claim about Liftoff is limited to what you paid us in the 12 months before the claim, or US$100, whichever is more. Some places don’t allow these limits, so they may not apply to you.'),

    h2('changes', '15. Changes to these terms'),
    p('We may change these terms. The date at the top says when they last changed. Before a change that matters applies, we tell you in Liftoff. Using Liftoff after that means you accept the new terms.'),

    h2('law', '16. Law and disputes'),
    p(`These terms are governed by the laws of ${f.jurisdiction}, and disputes go to its courts, unless the law where you live gives you the right to use your own.`),

    h2('contact', '17. Contact'),
    p(`${f.name}, ${f.address}. Email ${f.email}.`),
  ].join('\n');
}

// ---------- the refund policy ----------

function refunds(f) {
  return [
    p(`Payments for Liftoff go through Stripe. To ask for a refund, email ${f.email} with ${f.signin.any ? 'the GitHub username or email address you sign in with' : 'your GitHub username'} and the app’s name. We answer within a few working days, and a refund reaches your card through Stripe, usually within 5 to 10 days.`),

    h2('launch-pass', 'The Launch Pass'),
    ul([
      `Within ${f.refundDays} days of buying it, you get a full refund if the pass has used fewer than ${f.runTokens} of its tokens (about one run) and no launch report has been made with it.`,
      'After that, or once it’s been used more, ask anyway. We look at every request, and may refund part of it, for example for the tokens left.',
      'If Liftoff couldn’t do what its page said for your app because of a problem on our side, we refund it.',
    ]),

    f.done ? h2('guarantee', 'The Done for you guarantee') : null,
    f.done ? ul([
      `If your app isn’t Launch certified within ${f.done.days} days of buying Done for you, Liftoff refunds the whole payment by itself. You don’t need to ask.`,
      'Launch certified means every check Liftoff requires was proven on Liftoff’s own server, as its launch report shows. Verify runs every day while Liftoff watches the app, and you can run it yourself at any time. The first time it certifies the app within the days, the guarantee is met.',
      `${f.ai}’s work has to be in your app for the checks to see it, so merge the last pull request ${f.ai} opens and deploy it. If that pull request is still open or was closed without merging when the days end, the guarantee doesn’t apply. You can still ask for a refund as this policy says.`,
      'If you remove the app from Liftoff before the days end, the guarantee ends with it.',
      'A refund under the guarantee takes the pass back from its app, like any refund (see below). The guarantee comes once per app.',
    ]) : null,

    h2('pro', f.watch ? 'Watch and Pro' : 'Pro'),
    ul([
      'Cancel any time, and you won’t be charged again. We don’t refund part of a month.',
      `Forgot to cancel? Ask within 7 days of a renewal, and we refund that month and end ${f.watch ? 'the plan' : 'Pro'} straight away.`,
      `The ${f.days} days of watching that come with a Launch Pass are free, so there’s nothing to refund for them.`,
      `Buy a Launch Pass for an app already on ${f.watch ? 'Watch or Pro' : 'Pro'}, and it covers that plan’s next payment instead of its ${f.days} days, as a credit Stripe takes off your next invoice.`,
    ]),

    h2('what-changes', 'What a refund changes'),
    ul([
      `A refunded Launch Pass is taken back from its app as soon as Stripe tells Liftoff: runs that are going stop, new runs can’t start, the purchase test and new launch reports lock, the watching days that came with it end, and a ${f.watch ? 'Watch or Pro' : 'Pro'} plan that hasn’t charged yet is cancelled.`,
      'The app’s “Launch certified” badge goes back to “launch report”, and its report pages say the certificate was withdrawn. The reports stay up until you take them down.',
      `A plan payment the pass covered is charged as usual, unless Stripe already took the credit off an invoice.`,
      `Buy a pass for the same app again and it starts a new ${f.days} days. Tokens used before the refund still count against it.`,
      f.watch ? 'A refund of the Watch or Pro month you’re in ends that plan straight away. A refund for an earlier month doesn’t change your plan.' : 'A refund of the Pro month you’re in ends Pro straight away. A refund for an earlier month doesn’t change your plan.',
      'A partial refund, given as a goodwill credit, changes nothing.',
    ]),

    h2('disputes', 'Disputes and chargebacks'),
    p(`Please write to us before you dispute a payment with your bank: it’s quicker for both of us. While a Launch Pass payment is disputed, the pass is on hold, just as if it were refunded. If the dispute closes with the payment standing, the pass comes back. A dispute of any Pro payment ends Pro straight away.${f.watch ? ' The same goes for Watch.' : ''}`),

    h2('rights', 'Your rights'),
    p('Nothing here takes away rights you have under the consumer law where you live.'),
  ].join('\n');
}

// ---------- the privacy policy ----------

function privacy(f) {
  const item = (title, text) => `<li><b>${title}.</b> ${text}</li>`;
  return [
    p(`This policy says what Liftoff Cloud collects about you, why, who else gets it, and what you can do about it. ${f.name} (“we”) runs Liftoff and is responsible for your data. Questions go to ${f.email}.`),

    h2('collect', 'What we collect'),
    ul([
      item('When you sign in with GitHub', `Your GitHub username, name, profile picture and account id, and an access token with the <code>repo</code>, <code>workflow</code> and <code>read:user</code> permissions. Liftoff uses the token to list and import your repositories (private ones too), push the branches ${f.ai} makes (with the GitHub Actions workflows it sets up, like CI), open pull requests, add GitHub Actions secrets when you approve it, and post Liftoff’s check on pull requests if you turn that on. We don’t ask GitHub for your email address.`),
      f.signin.any ? item(`When you sign in with ${orList([f.signin.google && 'Google', f.signin.apple && 'Apple', f.signin.email && 'email'])}`, `Your email address${f.signin.google || f.signin.apple ? `, the account id ${orList([f.signin.google && 'Google', f.signin.apple && 'Apple'])} gives Liftoff, and your name${f.signin.google ? ' and profile picture' : ''} if ${f.signin.google && f.signin.apple ? 'they share' : 'it shares'} ${f.signin.google ? 'them' : 'it'}` : ''}.${f.signin.email ? ' To sign in by email, we send a one-time code to your address through Resend.' : ''} If you connect GitHub later, the GitHub details above are added.`) : null,
      item('Your apps', 'The code you import from GitHub or a zip, what the scan and checks find, the Flight Board’s steps, tasks, notes and settings, and your app’s live address.'),
      item('Keys for the services you connect', `Encrypted on our server (AES-256-GCM) and never sent back to your browser. For the services Liftoff lists, a copy goes into a vault of your own at our AI provider so runs can use them: the sandbox only sees a placeholder, and the real key is added on the way to that service. Keys for services you add yourself stay on our server.`),
      item(`Runs with ${f.ai}`, `What you write to ${f.ai} and what it does: its messages, questions, the steps you approve, the changes it makes and the files it hands back.`),
      f.helper ? item('The Helper', `What you write in the Helper chat goes to Anthropic, our AI provider, to answer you, with the last few messages, what Liftoff shows about your apps (like their names, steps, checks, to-dos, connected services and latest run), and the last error on your screen. Text that looks like a key is taken out first. We don’t save the chat. We count your messages for the day, to keep to the daily limit.`) : null,
      item('Run records', `For every run we keep a record without you in it: the stack, how each step went, which checks passed, the cost, the errors, short notes ${f.ai} writes about what went wrong and what fixed it, and when the app was first certified. It has no name, app name, repository, code, keys or chat, and links, emails, addresses and key-like text are taken out of its error messages and notes. The app appears only as a code that can’t be traced back once your account is gone. We use these records to make Liftoff better: ${f.ai} gets the notes from your app’s earlier runs, and a note we have read and approved can help runs on other apps built the same way, without anything that points to you or your app.`),
      item('The purchase test', 'Liftoff’s test browser signs up on your app’s test deploy with a made-up address (liftoff+…@example.com), pays with Stripe’s test card, and takes a screenshot of each step. We keep the last 5 tests.'),
      item('Watching', 'Your live site’s answers to uptime checks, the results of the daily checks, incidents, your site’s HTTPS certificate and your domain’s public registration details, and, if you turn it on, what Liftoff found in your pull requests.'),
      item('Alerts', 'The Slack or Discord webhook address you give us (encrypted), and whether you get the weekly digest.'),
      item('Feedback', 'What you write when you press Feedback, your sign-in name, your email address if you add one so we can reply, the page you were on, the last error it showed you, and which browser you use. Text that looks like a key is taken out.'),
      item('Payments', 'Stripe takes the payment, and we never see or store your card. We keep what Stripe tells us: checkout, subscription and customer ids, amounts, dates, status, and whether a payment was refunded or disputed.'),
      item('Launch reports and badges', 'Reports you publish are public pages, with what you see on them. We count visits that come through your badge. To count each visitor once every 10 minutes we use their IP address, in memory only: it isn’t stored.'),
      item('Cookies and your browser', `One cookie keeps you signed in (<code>lc_sid</code>, for 30 days) and one lasts 10 minutes while you sign in with GitHub (<code>lc_oauth</code>)${f.signin.google || f.signin.apple ? ` or ${orList([f.signin.google && 'Google', f.signin.apple && 'Apple'])} (<code>lc_signin</code>)` : ''}${f.signin.email ? '. Another lasts 15 minutes after you ask for an email code (<code>lc_email</code>)' : ''}. Your light or dark choice is also kept in your browser. Your profile picture loads from GitHub${f.signin.google ? ' or Google' : ''}. There are no analytics, advertising or tracking cookies, and no other outside scripts.`),
      item('Logs', 'Our server and our host keep short-lived technical logs (addresses, pages asked for, errors) to keep Liftoff running and secure.'),
    ]),

    h2('use', 'How we use it'),
    ul([
      `To run Liftoff for you: import and scan your app, run ${f.ai}, check your live services, watch your app, and send the alerts and reports you ask for.`,
      'To take payments, and keep the records tax and accounting law requires.',
      'To keep Liftoff secure and stop abuse.',
      'To improve Liftoff, from the run records above.',
    ]),
    p('We don’t sell your data, share it for advertising, or use your code or chats to train AI models. If you’re in the EU or UK, we rely on our contract with you to run Liftoff, on legal duties for payment records, and on our legitimate interest in keeping Liftoff secure and improving it.'),

    h2('share', 'Who else gets it'),
    p('Only what each needs to do its part:'),
    ul([
      f.hostedBy === 'Cloudflare'
        ? item('Cloudflare', `hosts Liftoff’s server and its data. It also keeps a record of ${f.ai}’s runs${f.helper ? ' and the Helper’s answers' : ''} for seven days: times, token counts, and which launch steps, model and tools they used, never messages or code.`)
        : item('Render', 'hosts Liftoff’s server and its disk, in the United States.'),
      item('Anthropic', `our AI provider. It runs ${f.ai} in sandboxes it hosts${f.helper ? ', answers in the Helper chat' : ''} and keeps the vault for your keys, and it doesn’t train its models on this data.`),
      item('GitHub', 'for sign-in, and for your repositories when you use them with Liftoff.'),
      f.signin.google ? item('Google', 'for sign-in, if you use it.') : null,
      f.signin.apple ? item('Apple', 'for sign-in, if you use it.') : null,
      f.signin.email ? item('Resend', 'sends the sign-in codes to your email address, and the feedback you send us to our inbox.') : null,
      item('Stripe', 'for payments.'),
      item('Slack or Discord', 'only the alerts and digest you set up.'),
      item('The services you connect', `when Liftoff or ${f.ai} uses your key with them for you.`),
      item('Domain registries', 'when Liftoff looks up your domain’s public registration.'),
      item('Authorities', 'when the law requires it, or to protect someone’s safety or our rights.'),
    ]),
    p('If Liftoff is sold or merged, your data moves with it, under this policy.'),

    h2('where', 'Where it’s kept'),
    p(`${f.hostedBy === 'Cloudflare' ? 'Liftoff’s server and data are on Cloudflare’s network' : 'Liftoff’s server is in the United States'}, and the companies above may handle data in the United States and other countries. If you live elsewhere, your data goes there, with the protections the law requires.`),

    h2('keep', 'How long we keep it'),
    ul([
      'Your account, apps, code, runs and keys: until you delete the app or your account.',
      'Feedback you send: until you delete your account. A copy emailed to us stays in our inbox until we delete it; ask, and we will.',
      'Watching: 24 hours of uptime checks, 90 days of daily totals and the last 50 incidents for each app. Purchase tests: the last 5.',
      'Payment records: as long as tax and accounting law requires.',
      'Run records: kept, without you in them.',
      f.hostedBy === 'Cloudflare' ? 'Copies in our host’s backups: 30 days.' : 'Copies in our host’s backups go after a short time.',
    ]),

    h2('delete', 'Deleting your data'),
    p(`Account settings, then Delete account, removes your apps, imported code, run history, keys and the feedback you sent, deletes your vault at our AI provider, ends your Pro plans, takes your report and badge links down, and takes back Liftoff’s access to your GitHub. What stays: the run records (without you in them), and payment records with your account’s id, the app’s short name and Stripe’s ids and amounts, but no name or email. To remove a single app, use its page.`),

    h2('rights', 'Your rights'),
    p(`Depending on where you live (the EU, the UK and California, for example), you can ask to see your data, correct it, delete it, get a copy, or object to how we use it. Email ${f.email} and we’ll answer within a month. You can also complain to your local data protection authority.`),

    h2('security', 'Security'),
    p('Keys are encrypted at rest, everything travels over HTTPS, the sign-in cookie can’t be read by scripts, your code runs only in our AI provider’s sandboxes and never on our server, and Liftoff’s checks only reach public addresses. No system is perfectly secure. If a breach affects your data, we tell you as the law requires.'),

    h2('children', 'Children'),
    p('Liftoff is for adults, and isn’t meant for anyone under 18.'),

    h2('changes', 'Changes'),
    p('We post changes here with a new date, and tell you in Liftoff before a big one applies.'),

    h2('contact', 'Contact'),
    p(`${f.name}, ${f.address}. Email ${f.email}.`),
  ].join('\n');
}

const PAGES = {
  privacy: { title: 'Privacy Policy', body: privacy },
  terms: { title: 'Terms of Service', body: terms },
  refunds: { title: 'Refund Policy', body: refunds },
};

// One of the pages, as HTML. home: where the Liftoff link goes.
export function renderLegal(which, config, { home = '/' } = {}) {
  const page = PAGES[which];
  if (!page) return null;
  const f = facts(config);
  const others = Object.entries(PAGES).filter(([k]) => k !== which).map(([k, v]) => `<a href="/${k}">${esc(v.title)}</a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(page.title)} · Liftoff Cloud</title><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/report.css"></head><body><main class="legal">
<header class="top"><a class="brand" href="${esc(home)}">Liftoff</a><span>${esc(page.title)}</span></header>
<h1>${esc(page.title)}</h1><p class="meta">Last updated ${f.updated}</p>
${page.body(f)}
<footer><nav class="legal-links" aria-label="Legal">${others}</nav></footer>
</main></body></html>`;
}
