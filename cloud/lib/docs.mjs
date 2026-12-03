// Current docs for Liftoff's built-in services, for Pilot. What Pilot knows
// about an API can be months old (a renamed endpoint, a new key format, a
// newer API version), and the sandbox can't open docs sites. liftoff_docs
// reads one page from the Liftoff server: only the service's own docs hosts,
// as text, kept for a few hours so many runs don't fetch the same page.
//
// Each page costs the run about 1 to 5 cents of tokens (up to 40,000
// characters, read again from the cache on later turns), so a run reads at
// most MAX_PER_RUN pages of built-in docs.
import { ACCOUNTS } from '../../lib/catalog.mjs';
import { fetchDocsPage } from './custom.mjs';

export const MAX_PER_RUN = 12;
const KEEP_MS = 6 * 3600000;
const MAX_CACHED = 300;

// index: the service's llms.txt (a list of its docs pages written for AI
// tools) where it has one; home: its docs' front page, read when there's no
// index. hosts: the only hosts pages and redirects may be on.
export const BUILTIN_DOCS = {
  stripe: { index: 'https://docs.stripe.com/llms.txt', home: 'https://docs.stripe.com/api', hosts: ['docs.stripe.com'] },
  paddle: { index: 'https://developer.paddle.com/llms.txt', home: 'https://developer.paddle.com/api-reference/overview', hosts: ['developer.paddle.com'] },
  polar: { index: 'https://polar.sh/docs/llms.txt', home: 'https://polar.sh/docs', hosts: ['polar.sh', 'docs.polar.sh'] },
  lemonsqueezy: { index: 'https://docs.lemonsqueezy.com/llms.txt', home: 'https://docs.lemonsqueezy.com/api', hosts: ['docs.lemonsqueezy.com'] },
  paypal: { home: 'https://developer.paypal.com/api/rest/', hosts: ['developer.paypal.com'] },
  revenuecat: { index: 'https://www.revenuecat.com/docs/llms.txt', home: 'https://www.revenuecat.com/docs/', hosts: ['www.revenuecat.com'] },
  vercel: { index: 'https://vercel.com/llms.txt', home: 'https://vercel.com/docs/rest-api', hosts: ['vercel.com'] },
  netlify: { index: 'https://docs.netlify.com/llms.txt', home: 'https://docs.netlify.com/', hosts: ['docs.netlify.com', 'open-api.netlify.com'] },
  cloudflare: { index: 'https://developers.cloudflare.com/llms.txt', home: 'https://developers.cloudflare.com/api/', hosts: ['developers.cloudflare.com'] },
  supabase: { index: 'https://supabase.com/llms.txt', home: 'https://supabase.com/docs', hosts: ['supabase.com'] },
  firebase: { home: 'https://firebase.google.com/docs', hosts: ['firebase.google.com'] },
  neon: { index: 'https://neon.com/llms.txt', home: 'https://neon.com/docs', hosts: ['neon.com', 'neon.tech', 'api-docs.neon.tech'] },
  clerk: { index: 'https://clerk.com/llms.txt', home: 'https://clerk.com/docs', hosts: ['clerk.com'] },
  posthog: { index: 'https://posthog.com/llms.txt', home: 'https://posthog.com/docs', hosts: ['posthog.com'] },
  sentry: { index: 'https://docs.sentry.io/llms.txt', home: 'https://docs.sentry.io/api/', hosts: ['docs.sentry.io'] },
  github: { home: 'https://docs.github.com/en/rest', hosts: ['docs.github.com'] },
  expo: { index: 'https://docs.expo.dev/llms.txt', home: 'https://docs.expo.dev/', hosts: ['docs.expo.dev'] },
  resend: { index: 'https://resend.com/docs/llms.txt', home: 'https://resend.com/docs', hosts: ['resend.com'] },
  sendgrid: { home: 'https://www.twilio.com/docs/sendgrid', hosts: ['www.twilio.com'] },
  postmark: { home: 'https://postmarkapp.com/developer', hosts: ['postmarkapp.com'] },
  'apple-developer': { home: 'https://developer.apple.com/documentation/appstoreconnectapi', hosts: ['developer.apple.com'] },
  'google-play': { home: 'https://developers.google.com/android-publisher', hosts: ['developers.google.com', 'developer.android.com'] },
};

const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// The built-in service a name means ("Stripe", "lemonsqueezy", "Expo (EAS)").
export function builtinDocsFor(ref) {
  const r = squash(ref);
  if (!r) return null;
  const id = Object.keys(BUILTIN_DOCS).find((k) => squash(k) === r || squash(ACCOUNTS[k]?.label) === r || (k === 'expo' && r === 'eas'));
  return id ? { id, name: ACCOUNTS[id]?.label || id, ...BUILTIN_DOCS[id] } : null;
}

const cache = new Map(); // url → { at, text }

// One page of a built-in service's docs. Without url: its index, or its
// docs' front page when it has none (or the index is gone).
export async function readBuiltinDocs(ctx, run, { service, url } = {}) {
  const svc = builtinDocsFor(service);
  if (!svc) throw new Error(`No built-in service "${service}".`);
  run.docPages = (run.docPages || 0) + 1;
  if (run.docPages > MAX_PER_RUN) throw new Error(`This run has read its ${MAX_PER_RUN} pages of built-in services' docs. Go with what you've read, and note what's still unclear in your summary.`);
  const allowed = (host) => svc.hosts.includes(host);
  const opts = { name: svc.name, allowed, hosts: svc.hosts.join(', ') };
  const read = async (href) => {
    let u;
    try {
      u = new URL(href, svc.home);
    } catch {
      throw new Error('url must be a web address');
    }
    const hit = cache.get(u.href);
    if (hit && Date.now() - hit.at < KEEP_MS) return hit.text;
    const text = await fetchDocsPage(ctx, { ...opts, url: u });
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value);
    cache.set(u.href, { at: Date.now(), text });
    return text;
  };
  if (url) return read(url);
  if (svc.index) {
    try {
      return await read(svc.index);
    } catch (e) {
      if (!e.status) throw e;
    }
  }
  return read(svc.home);
}

export function clearDocsCache() {
  cache.clear();
}
