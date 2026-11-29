// Checks Liftoff proves on the app's live site: what a visitor finds on the
// home page (a way to get help, a button that leads somewhere, a way to
// leave an email) and the pages an app store or a community app needs.
// Pages drawn in the browser are read through their own scripts
// (lib/check-kit.mjs pageOf), and the code fills in what a script can't show.
import { fail, linksOf, loads, pageOf, pass, repoOf, sameSite, skip } from './check-kit.mjs';
import { onSite } from './state.mjs';

const noLive = (id) => skip(id, 'no live URL recorded yet');
const pathOf = (u) => {
  try {
    const x = new URL(u);
    return x.pathname + x.search;
  } catch {
    return u;
  }
};
const shortUrl = (u, base) => (sameSite(u, base) ? pathOf(u) : u.replace(/^https?:\/\//, '').slice(0, 80));
const quote = (t) => `“${t.trim().slice(0, 40)}”`;

async function home(ctx, id) {
  const page = await pageOf(ctx, ctx.liveUrl);
  if (!page.ok) throw Object.assign(new Error(`${ctx.liveUrl} answered ${page.status}`), { failed: fail(id, `${ctx.liveUrl} answered ${page.status}`) });
  return page;
}
const guard = (id, fn) => async (ctx) => {
  if (!ctx.liveUrl) return noLive(id);
  try {
    return await fn(ctx, await home(ctx, id));
  } catch (e) {
    if (e.failed) return e.failed;
    throw e;
  }
};

// ---------- support ----------

const EMAIL = /mailto:([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/gi;
const PLAIN_EMAIL = /\b(support|help|hello|contact|team|info|feedback)@[a-z0-9.-]+\.[a-z]{2,}\b/gi;
const CONTACT_PATH = /\/(contact|contact-us|support|help|helpdesk|faq)(\/|$|[?#.])/i;
const CONTACT_TEXT = /^(contact( us)?|support|help( center)?|get in touch|talk to us|email us)$/i;

// notes: the lookups, for the check's proof.
async function acceptsMail(ctx, domain, notes = []) {
  let mx = [];
  let why = null;
  try {
    mx = await ctx.resolveMx(domain);
  } catch (e) {
    why = e?.code || e?.message || 'failed';
  }
  const found = (mx || []).map((r) => r?.exchange).filter(Boolean);
  notes.push({ kind: 'note', looked: true, text: `Looked up ${domain}'s mail servers (MX records): ${found.length ? found.slice(0, 2).join(', ') : why ? `the lookup failed (${why})` : 'none'}` });
  return (mx || []).length > 0;
}

// ---------- the main button ----------

const CTA_TEXT = /\b(sign ?up|get started|start (free|now|for free|here|your)|try (it )?(free|now|for free)|join( now| free| us| the waitlist)?|create (an |your )?account|download|get the app|app store|google play|buy( now)?|order( now)?|book( now)?|subscribe|register|start (a |your )?(free )?trial|free trial|get access|early access|log ?in|sign ?in)\b/i;
const STORE_LINK = /^https:\/\/(apps\.apple\.com|itunes\.apple\.com|play\.google\.com\/store|testflight\.apple\.com)\//;
const CTA_PATH = /\/(sign-?up|register|join|get-started|start|login|log-in|sign-?in|auth|download|pricing|checkout|buy|order|app|dashboard)(\/|$|[?#])/i;
const BUTTON = /<button\b[^>]*>([\s\S]*?)<\/button>/gi;
const SIGNUP_FORM = /<input\b[^>]*type\s*=\s*["']?password/i;

// ---------- email capture ----------

const EMAIL_INPUT = /<input\b[^>]*\btype\s*=\s*["']?email\b|\btype\s*:\s*["']email["']|autoComplete\s*[:=]\s*["']email["']/i;
const WAITLIST = /convertkit|\bck\.page|list-manage\.com|mailchimp|beehiiv|buttondown|substack\.com\/(embed|subscribe)|loops\.so|getwaitlist|waitlist|tally\.so|formspree|mailerlite|klaviyo|getlaunchlist|kickofflabs|prefinery/i;

// ---------- terms ----------

const ABUSE = /\babus(e|ive)\b|harass|hate speech|hateful|threaten|illegal (content|activit)|prohibited (content|conduct|uses?|activit)|objectionable|offensive content|bully|you (may|must|will|agree) not\b|not (post|upload|share) /i;
const AGREE = /(agree|accept|consent)[^.<>]{0,80}\b(terms|Terms|TOS|tos)\b|\b(terms|Terms)\b[^.<>]{0,60}\b(agree|accept)|agreeToTerms|acceptTerms|termsAccepted|accepted_terms|tos_?accepted|acceptedTos/;

// ---------- account deletion ----------

const DELETE_PATHS = ['/delete-account', '/account/delete', '/account-deletion', '/delete-my-account', '/data-deletion', '/delete'];
const DELETE_TEXT = /delet(e|ion)\b[^.<]{0,40}\baccount|\baccount\b[^.<]{0,20}\bdelet|request[^.<]{0,30}\bdelet|erase your (data|account)/i;

export const SITE_CHECKS = {
  // A support email (on a domain that takes mail) or a contact page that loads.
  'land-support': guard('land-support', async (ctx, page) => {
    const all = `${page.html}\n${page.bundles}`;
    const emails = [...new Set([...all.matchAll(EMAIL)].map((m) => m[1].toLowerCase()))];
    if (!emails.length) emails.push(...new Set([...page.text.matchAll(PLAIN_EMAIL)].map((m) => m[0].toLowerCase())));
    emails.sort((a, b) => Number(/^(support|help)@/.test(b)) - Number(/^(support|help)@/.test(a)));
    let noMail = null;
    const proof = [];
    const withProof = (r) => (proof.length ? { ...r, proof } : r);
    const asked = new Set();
    for (const email of emails.slice(0, 3)) {
      const domain = email.split('@')[1];
      if (asked.has(domain)) continue; // one lookup per domain
      asked.add(domain);
      if (await acceptsMail(ctx, domain, proof)) return withProof(pass('land-support', `${email} is on the site, and ${domain} accepts mail`));
      noMail ||= `${email} is on the site, but ${domain} has no mail server (MX record)`;
    }
    const contact = linksOf(page).find((l) => !/^mailto:/.test(l.href) && ((sameSite(l.href, page.url) && CONTACT_PATH.test(pathOf(l.href))) || CONTACT_TEXT.test(l.text) || /^https:\/\/(support|help)\./.test(l.href)));
    if (contact) {
      const r = await loads(ctx, contact.href);
      if (r.ok) return withProof(pass('land-support', `the contact page (${shortUrl(contact.href, page.url)}) loads`));
      return withProof(fail('land-support', noMail || `the contact link ${shortUrl(contact.href, page.url)} answered ${r.status}`));
    }
    return withProof(fail('land-support', noMail || 'no support email or contact link on the home page'));
  }),

  // The home page's main button leads to a page that loads.
  'land-cta': guard('land-cta', async (ctx, page) => {
    const signup = ctx.config['signup.path'] ? onSite(ctx.liveUrl, ctx.config['signup.path']) : null;
    const links = linksOf(page).filter((l) => /^https?:/.test(l.href) && l.href.split('#')[0] !== page.url.split('#')[0]);
    const score = (l) => (STORE_LINK.test(l.href) ? 3 : CTA_TEXT.test(l.text) ? 2 : (signup && l.href === signup) || (sameSite(l.href, page.url) && CTA_PATH.test(pathOf(l.href))) || /buy\.stripe\.com/.test(l.href) ? 1 : 0);
    const picks = links.filter((l) => score(l) > 0).sort((a, b) => score(b) - score(a));
    const seen = new Set();
    let broken = null;
    for (const l of picks) {
      if (seen.has(l.href) || seen.size >= 3) continue;
      seen.add(l.href);
      const r = await loads(ctx, l.href);
      const what = l.text ? quote(l.text) : 'The main button';
      if (r.ok) return pass('land-cta', `${what} leads to ${shortUrl(l.href, page.url)}, which loads`);
      broken ||= `${what} leads to ${shortUrl(l.href, page.url)}, which answered ${r.status}`;
    }
    if (broken) return fail('land-cta', broken);
    if (SIGNUP_FORM.test(page.html)) return pass('land-cta', 'the sign-up form is on the home page');
    const button = [...page.html.matchAll(BUTTON)].map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).find((t) => CTA_TEXT.test(t));
    if (button || (page.shell && signup)) {
      if (!signup) return skip('land-cta', `set signup.path so Liftoff can follow ${quote(button)}`);
      const r = await loads(ctx, signup);
      return r.ok ? pass('land-cta', `${button ? quote(button) : 'Sign-up'} is on the home page, and ${pathOf(signup)} loads`) : fail('land-cta', `${pathOf(signup)} answered ${r.status}`);
    }
    return fail('land-cta', 'no sign-up or download button on the home page');
  }),

  'land-capture': guard('land-capture', async (ctx, page) => {
    const all = `${page.html}\n${page.bundles}`;
    if (EMAIL_INPUT.test(all)) return pass('land-capture', 'the home page has an email field');
    const w = all.match(WAITLIST);
    if (w) return pass('land-capture', `the home page has a waitlist form (${w[0]})`);
    if (page.shell) {
      const found = repoOf(ctx).find(new RegExp(`${EMAIL_INPUT.source}|${WAITLIST.source}`, 'i'), { side: 'client' });
      if (found.length) return pass('land-capture', `an email form is in the code (${found[0]}); the page is drawn in the browser`);
    }
    return fail('land-capture', 'no email field or waitlist on the home page');
  }),

  // The terms ban abuse, and signing up says you agree to them.
  'ugc-terms': guard('ugc-terms', async (ctx, page) => {
    const link = linksOf(page).find((l) => sameSite(l.href, page.url) && (/\bterms\b/i.test(l.text) || /\/(terms|tos|terms-of-(service|use)|legal\/terms)(\/|$|[.?#])/i.test(pathOf(l.href))));
    const url = link?.href || onSite(ctx.liveUrl, '/terms');
    const terms = await pageOf(ctx, url);
    if (!terms.ok) return fail('ugc-terms', `the terms page (${pathOf(url)}) answered ${terms.status}`);
    const repo = repoOf(ctx);
    const termsCode = terms.shell ? repo.find(ABUSE, { only: /(^|\/)[^/]*(terms|tos|legal)[^/]*(\/|\.)/i }) : [];
    const bans = ABUSE.test(terms.text) || termsCode.length > 0;
    const signup = ctx.config['signup.path'] ? await pageOf(ctx, onSite(ctx.liveUrl, ctx.config['signup.path'])) : page;
    const agrees = AGREE.test(`${signup.html}\n${signup.bundles}`) || AGREE.test(`${page.html}\n${page.bundles}`) || repo.find(AGREE, { side: 'client' }).length > 0;
    if (bans && agrees) return pass('ugc-terms', 'the terms ban abuse, and sign-up says people agree to them');
    return fail('ugc-terms', !bans && !agrees ? `the terms (${pathOf(terms.url)}) don't ban abuse, and sign-up doesn't ask people to agree` : !bans ? `the terms (${pathOf(terms.url)}) don't ban abuse or harassment` : "sign-up doesn't say people agree to the terms");
  }),

  // Google Play wants a web page where people can ask for their account to be deleted.
  'play-delete': guard('play-delete', async (ctx, page) => {
    const fromLinks = linksOf(page).filter((l) => sameSite(l.href, page.url) && (/delet/i.test(l.href) || /delet/i.test(l.text))).map((l) => l.href);
    const tries = [...new Set([...fromLinks, ...DELETE_PATHS.map((p) => onSite(ctx.liveUrl, p))])].slice(0, 8);
    for (const url of tries) {
      const p = await pageOf(ctx, url).catch(() => null);
      if (p?.ok && (DELETE_TEXT.test(p.text) || (p.shell && DELETE_TEXT.test(p.bundles)))) return pass('play-delete', `account deletion page at ${pathOf(p.url)}`);
    }
    const privacy = await pageOf(ctx, onSite(ctx.liveUrl, '/privacy')).catch(() => null);
    if (privacy?.ok && DELETE_TEXT.test(privacy.text)) return pass('play-delete', `the privacy page (${pathOf(privacy.url)}) says how to delete an account`);
    return fail('play-delete', 'no account deletion page on the site (like /delete-account)');
  }),
};
