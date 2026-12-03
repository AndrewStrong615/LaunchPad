// The launch steps `/liftoff:launch` runs, the accounts they need, and
// the release-readiness checklist shown on the Flight Board. Steps, checks
// and paperwork fit an app by the platforms it ships to and by what it does
// (lib/profile.mjs): an app that takes no payments gets no payment steps.
import { ALL_FEATURES } from './profile.mjs';

// Third-party accounts. Each one is connected once and reused by every app.
// `category` says which launch step it can serve (see PROVIDERS below).
export const ACCOUNTS = {
  'apple-developer': { label: 'Apple Developer', category: 'stores', env: ['APP_STORE_CONNECT_KEY_ID', 'APP_STORE_CONNECT_ISSUER_ID', 'APP_STORE_CONNECT_KEY'], note: '$99/year membership', url: 'https://developer.apple.com/programs/enroll/' },
  'google-play': { label: 'Google Play Console', category: 'stores', env: ['GOOGLE_PLAY_SERVICE_ACCOUNT_JSON'], note: '$25 one-time fee', url: 'https://play.google.com/console/signup' },
  stripe: { label: 'Stripe', category: 'payments', env: ['STRIPE_SECRET_KEY'], note: 'card payments and subscriptions', url: 'https://dashboard.stripe.com/apikeys' },
  paddle: { label: 'Paddle', category: 'payments', env: ['PADDLE_API_KEY'], note: 'payments, handles sales tax for you', url: 'https://vendors.paddle.com/authentication-v2' },
  polar: { label: 'Polar', category: 'payments', env: ['POLAR_ACCESS_TOKEN'], note: 'payments, handles sales tax for you', url: 'https://polar.sh/dashboard' },
  lemonsqueezy: { label: 'Lemon Squeezy', category: 'payments', env: ['LEMONSQUEEZY_API_KEY'], note: 'shutting down March 31, 2027', url: 'https://app.lemonsqueezy.com/settings/api' },
  paypal: { label: 'PayPal', category: 'payments', env: ['PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET'], note: 'PayPal and card payments', url: 'https://developer.paypal.com/dashboard/applications' },
  revenuecat: { label: 'RevenueCat', category: 'payments', env: ['REVENUECAT_API_KEY'], note: 'mobile subscriptions', url: 'https://app.revenuecat.com/' },
  vercel: { label: 'Vercel', category: 'hosting', env: ['VERCEL_TOKEN'], note: 'web hosting', url: 'https://vercel.com/account/tokens' },
  netlify: { label: 'Netlify', category: 'hosting', env: ['NETLIFY_AUTH_TOKEN'], note: 'web hosting', url: 'https://app.netlify.com/user/applications#personal-access-tokens' },
  cloudflare: { label: 'Cloudflare', category: 'hosting', env: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'], note: 'alternative host', url: 'https://dash.cloudflare.com/profile/api-tokens' },
  supabase: { label: 'Supabase', category: 'database', env: ['SUPABASE_ACCESS_TOKEN'], note: 'database and auth', url: 'https://supabase.com/dashboard/account/tokens' },
  firebase: { label: 'Firebase', category: 'database', env: ['FIREBASE_SERVICE_ACCOUNT_JSON'], note: 'database, sign-in and hosting', url: 'https://console.firebase.google.com/project/_/settings/serviceaccounts/adminsdk' },
  neon: { label: 'Neon', category: 'database', env: ['NEON_API_KEY'], note: 'Postgres database', url: 'https://console.neon.tech/app/settings/api-keys' },
  clerk: { label: 'Clerk', category: 'auth', env: ['CLERK_SECRET_KEY'], note: 'sign-in and user accounts', url: 'https://dashboard.clerk.com/last-active?path=api-keys' },
  posthog: { label: 'PostHog', category: 'analytics', env: ['POSTHOG_PERSONAL_API_KEY'], note: 'product analytics', url: 'https://app.posthog.com/settings/user-api-keys' },
  sentry: { label: 'Sentry', category: 'crashes', env: ['SENTRY_AUTH_TOKEN'], note: 'crash tracking', url: 'https://sentry.io/settings/account/api/auth-tokens/' },
  github: { label: 'GitHub', category: 'builds', env: ['GITHUB_TOKEN'], note: 'CI/CD and secrets', url: 'https://github.com/settings/tokens' },
  expo: { label: 'Expo (EAS)', category: 'builds', env: ['EXPO_TOKEN'], note: 'cloud builds', url: 'https://expo.dev/settings/access-tokens' },
  resend: { label: 'Resend', category: 'email', env: ['RESEND_API_KEY'], note: 'transactional email', url: 'https://resend.com/api-keys' },
  sendgrid: { label: 'SendGrid', category: 'email', env: ['SENDGRID_API_KEY'], note: 'transactional email', url: 'https://app.sendgrid.com/settings/api_keys' },
  postmark: { label: 'Postmark', category: 'email', env: ['POSTMARK_SERVER_TOKEN'], note: 'transactional email', url: 'https://account.postmarkapp.com/servers' },
};

// What a step can be built on. The first entry is the default; the others
// stand in for it when the app's code already uses them (each pair is the
// account id and the detection flag from lib/detect.mjs). Sign-in has no
// default account: Supabase Auth, Auth.js and Better Auth need none.
export const PROVIDERS = {
  database: [['supabase', 'supabase'], ['firebase', 'firebase'], ['neon', 'neon']],
  auth: [['clerk', 'clerk'], ['firebase', 'firebaseAuth']],
  hosting: [['vercel', 'vercel'], ['netlify', 'netlify'], ['cloudflare', 'cloudflare'], ['firebase', 'firebaseHosting']],
  payments: [['stripe', 'stripe'], ['paddle', 'paddle'], ['polar', 'polar'], ['lemonsqueezy', 'lemonsqueezy'], ['paypal', 'paypal']],
  email: [['resend', 'resend'], ['sendgrid', 'sendgrid'], ['postmark', 'postmark']],
  analytics: [['posthog', 'posthog']],
  crashes: [['sentry', 'sentry']],
};
export const CATEGORIES = { payments: 'Payments', auth: 'Sign-in', database: 'Database', hosting: 'Hosting', email: 'Email', analytics: 'Analytics', crashes: 'Crash tracking', other: 'Something else' };

const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// The service an app uses for each category: what a finished step recorded,
// else what the code uses, else one of the user's own services for that
// category (`custom`: [{ id, name, category }]), else nothing (the step's
// default account applies).
export function usesOf(state, { custom = [] } = {}) {
  const uses = {};
  const i = state?.integrations || {};
  for (const [cat, list] of Object.entries(PROVIDERS)) {
    const recorded = Object.entries(STEP_CATEGORY).filter(([, c]) => c === cat).map(([id]) => state?.steps?.[id]?.provider).find(Boolean);
    const own = custom.filter((c) => c.category === cat);
    const named = recorded && (list.find(([id]) => squash(id) === squash(recorded) || squash(ACCOUNTS[id]?.label) === squash(recorded))?.[0] || own.find((c) => squash(c.name) === squash(recorded) || c.id === recorded)?.id);
    const detected = list.find(([, flag]) => i[flag])?.[0];
    const pick = named || detected || own[0]?.id;
    if (pick) uses[cat] = pick;
  }
  return uses;
}

// Launch steps. `needs` lists steps that must be finished first (only the
// ones that apply to the app count), and `/liftoff:launch` runs them in that order.
// `platforms` limits a step to apps that ship there and `features` to apps
// that do one of those things; `audience: 'customers'` leaves it out of an
// app just for its owner; `skill` is the plugin skill that does the work;
// `does` is what `liftoff plan --explain` prints.
export const STEPS = [
  { id: 'database', label: 'Database', skill: 'database', features: ['database'], accounts: ['supabase'], needs: [],
    does: 'Creates the database and tables with row-level security, plus backups.' },
  { id: 'auth', label: 'Sign-in', skill: 'auth', features: ['accounts'], accounts: [], needs: ['database'],
    does: 'Adds sign-up and sign-in (email + social, Sign in with Apple when required) and server-side account deletion.' },
  { id: 'hosting', label: 'Deploy and domain', skill: 'hosting', platforms: ['web'], accounts: ['vercel'], needs: [],
    does: 'Deploys to production with env vars and preview deploys; connects your domain after you approve DNS.' },
  { id: 'payments', label: 'Payments', skill: 'payments', features: ['payments'], accounts: ['stripe'], needs: ['auth', 'hosting'],
    does: 'Creates products and prices in test mode, checkout, billing portal and a verified webhook at the live URL.' },
  { id: 'paywall', label: 'Paywall', skill: 'payments', features: ['payments'], subscriptions: true, accounts: { web: ['stripe'], ios: ['revenuecat'], android: ['revenuecat'] }, needs: ['payments'],
    does: 'Adds the upgrade screen, the Pro gate that reads the server entitlement, and Restore Purchases on mobile.' },
  { id: 'email', label: 'Email', skill: 'email', features: ['email'], accounts: ['resend'], needs: ['auth'],
    does: 'Sends welcome, receipt and password reset emails from your domain with SPF and DKIM.' },
  { id: 'safety', label: 'Abuse and spend limits', skill: 'safety', features: ['ai', 'uploads', 'community'], accounts: [], needs: ['auth'],
    does: 'Keeps AI calls on the server with per-user limits, limits uploads by size and type, and adds report and block for what people post.' },
  { id: 'analytics', label: 'Analytics', skill: 'analytics', audience: 'customers', accounts: ['posthog'], needs: ['auth'],
    does: 'Installs PostHog, tracks the funnel (sign up, activation, paywall, upgrade) and identifies users.' },
  { id: 'crashes', label: 'Crash tracking', skill: 'crash-reports', accounts: ['sentry'], needs: [],
    does: 'Installs Sentry with releases, source maps or dSYMs, and an alert for new issues.' },
  { id: 'cicd', label: 'CI/CD', skill: 'ci-cd', accounts: ['github'], needs: ['hosting'],
    does: 'GitHub Actions: build and test every push, deploy main, mobile builds on tags.' },
  { id: 'money-test', label: 'Purchase flow test', skill: 'money-path-test', features: ['payments'], subscriptions: true, accounts: [], needs: ['paywall', 'cicd'],
    does: 'Adds an end-to-end test that buys Pro with a test card, checks it unlocks, cancels and checks it locks again.' },
  { id: 'monitoring', label: 'Uptime + alerts', skill: 'monitoring', accounts: [], needs: ['crashes'],
    does: 'Adds a health endpoint, an uptime check and alerts for downtime, crash spikes, failed webhooks and failed payments.' },
  { id: 'landing', label: 'Landing page', skill: 'landing-page', audience: 'customers', accounts: [], needs: ['hosting'],
    does: 'Builds the landing page with email capture, privacy, terms and social previews.' },
  { id: 'growth', label: 'Growth basics', skill: 'growth', audience: 'customers', accounts: [], needs: ['analytics', 'landing'],
    does: 'Adds a review prompt, in-app feedback, the activation event and a launch kit (Product Hunt, posts, press kit).' },
  { id: 'testflight', label: 'TestFlight beta', skill: 'beta-builds', platforms: ['ios'], accounts: ['apple-developer'], needs: ['cicd'],
    does: 'Builds and uploads to TestFlight and invites you as a tester.' },
  { id: 'play-testing', label: 'Play test track', skill: 'beta-builds', platforms: ['android'], accounts: ['google-play'], needs: ['cicd'],
    does: 'Uploads to the Play internal testing track with Play App Signing.' },
  { id: 'store-checks', label: 'Review pre-check', skill: 'store-readiness', platforms: ['ios', 'android'], audience: 'customers', accounts: [], needs: ['landing', 'paywall'],
    does: 'Runs the rejection pre-scan and fixes what it finds: purpose strings, account deletion, review notes, export compliance.' },
  { id: 'store-listing', label: 'Store listing', skill: 'store-submission', platforms: ['ios', 'android'], audience: 'customers', accounts: [], needs: ['store-checks', 'testflight', 'play-testing'],
    does: 'Writes the listing, makes captioned screenshots and uploads the metadata. Stops before Submit for your approval.' },
];

export const STEP_STATUSES = ['todo', 'running', 'done', 'skipped', 'blocked'];

// Whether a step, check or paperwork item fits an app: it ships to one of the
// item's platforms, does one of the item's features, and is for its audience.
// Leaving out `features` counts every feature as on and the app as one for
// other people (the full launch).
export function fits(item, platforms, features = ALL_FEATURES) {
  if (item.platforms && !item.platforms.some((p) => platforms.includes(p))) return false;
  if (item.features && !item.features.some((f) => features[f])) return false;
  // Subscription-only steps and checks: not for a shop's one-time orders.
  if (item.subscriptions && features.orders) return false;
  // Landing pages and store listings are for other people; a lock is for an app just for you.
  if (item.audience === 'customers' && features.personal) return false;
  if (item.audience === 'personal' && !features.personal) return false;
  return true;
}

export function stepsFor(platforms, features = ALL_FEATURES) {
  return orderByNeeds(STEPS.filter((s) => fits(s, platforms, features)));
}

// The steps a step waits on, limited to those that apply to this app.
export function needsFor(step, platforms, features = ALL_FEATURES) {
  const ids = new Set(STEPS.filter((s) => fits(s, platforms, features)).map((s) => s.id));
  return (step.needs || []).filter((id) => ids.has(id));
}

// Stable topological order: keeps catalog order, but never puts a step before what it needs.
export function orderByNeeds(steps) {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const out = [];
  const seen = new Set();
  const visiting = new Set();
  const visit = (s) => {
    if (seen.has(s.id)) return;
    if (visiting.has(s.id)) throw new Error(`Step dependency cycle at "${s.id}"`);
    visiting.add(s.id);
    for (const n of s.needs || []) if (byId.has(n)) visit(byId.get(n));
    visiting.delete(s.id);
    seen.add(s.id);
    out.push(s);
  };
  for (const s of steps) visit(s);
  return out;
}

// The category of service each step is built on (paywall sells through the
// same provider as payments).
export const STEP_CATEGORY = { database: 'database', auth: 'auth', hosting: 'hosting', payments: 'payments', paywall: 'payments', email: 'email', analytics: 'analytics', crashes: 'crashes' };

// The accounts a step needs. `uses` (from usesOf) swaps the step's default
// account for the one the app already uses: Paddle instead of Stripe, Neon
// instead of Supabase, or one of the user's own services.
export function accountsForStep(step, platforms, uses = {}) {
  let base;
  if (Array.isArray(step.accounts)) base = step.accounts;
  else {
    const set = new Set();
    for (const p of platforms) for (const a of step.accounts[p] || []) set.add(a);
    base = [...set];
  }
  const cat = STEP_CATEGORY[step.id];
  const pick = cat && uses[cat];
  if (!pick) return base;
  // Mobile stores sell through RevenueCat whatever the web uses.
  if (step.id === 'paywall' && !platforms.includes('web')) return base;
  const defaults = new Set(PROVIDERS[cat].map(([id]) => id));
  return [...new Set([...base.filter((a) => !defaults.has(a)), pick])];
}

export function accountsFor(platforms, features = ALL_FEATURES, uses = {}) {
  const set = new Set();
  for (const step of stepsFor(platforms, features)) for (const a of accountsForStep(step, platforms, uses)) set.add(a);
  return [...set];
}

// Slow, human-only paperwork. Added as dated tasks the first time an app is
// read, so it runs in parallel with the build instead of stalling the launch.
// `when(platforms, features, providers)` decides whether it applies (providers:
// the payment services the code uses); `days` is the typical lead time.
// Paperwork that stops applying (the owner says the app takes no payments)
// leaves the task list while it's open.
// `payments` paperwork only blocks release once Liftoff knows the app takes
// payments (the code, the launch or the owner says so). While payments are
// only kept in case the app needs them, it's a heads-up that blocks nothing.
export const PAPERWORK = [
  { key: 'apple-enroll', short: 'Join the Apple Developer Program', title: 'Enroll in the Apple Developer Program ($99/yr). Organizations need a D-U-N-S number first.', days: '1–2 days (D-U-N-S: up to 2 weeks)', blocks: true,
    url: 'https://developer.apple.com/programs/enroll/', when: (p) => p.includes('ios') },
  { key: 'apple-paid-apps', short: 'Sign Apple’s Paid Apps Agreement', payments: true, title: 'Sign the Paid Apps Agreement and add banking and tax info in App Store Connect. In-app purchases do not load until it is active.', days: '1–3 days', blocks: true,
    url: 'https://appstoreconnect.apple.com/business', when: (p, f) => p.includes('ios') && f.payments },
  { key: 'play-verify', short: 'Set up a Google Play developer account', title: 'Create a Google Play developer account ($25) and finish identity verification.', days: '2–7 days', blocks: true,
    url: 'https://play.google.com/console/signup', when: (p) => p.includes('android') },
  { key: 'play-closed-test', short: 'Start the Google Play closed test', title: 'Start the 12-tester closed test on Google Play (new personal accounts must run it 14 days before production).', days: '14 days', blocks: true,
    url: 'https://support.google.com/googleplay/android-developer/answer/14151465', when: (p, f) => p.includes('android') && !f.personal },
  { key: 'play-merchant', short: 'Set up Google Play payments', payments: true, title: 'Set up a Google Play payments profile (merchant account) for in-app subscriptions.', days: '1–3 days', blocks: true,
    url: 'https://support.google.com/googleplay/android-developer/answer/7161426', when: (p, f) => p.includes('android') && f.payments },
  { key: 'stripe-activate', short: 'Activate your Stripe account', payments: true, title: 'Activate your Stripe account: business details, bank account for payouts, identity check.', days: '1–3 days', blocks: true,
    // Stripe in the code, on any platform (a phone app selling physical goods), or a web app that will take payments.
    url: 'https://dashboard.stripe.com/account/onboarding', when: (p, f, pay) => f.payments && (pay.includes('stripe') || (p.includes('web') && !pay.length)) },
  { key: 'ai-spend-cap', short: 'Set a spend limit with your AI provider', title: 'Set a monthly spend limit with your AI provider (the billing or limits page of OpenAI, Anthropic or Google AI Studio), so a bug or a flood of requests can’t run up the bill.', days: '5 minutes', blocks: false,
    url: null, when: (p, f) => f.ai },
  // An app just for you can live at the host's free address.
  { key: 'domain', short: 'Buy a domain', title: 'Pick and buy a domain for the app (DNS can take up to 48 hours to spread).', days: 'same day, DNS up to 48 hours', blocks: false,
    url: null, when: (p, f) => !f.personal },
  // A heads-up rather than paperwork: nothing to start today, but the app can't
  // keep selling through it.
  { key: 'lemonsqueezy-shutdown', short: 'Move off Lemon Squeezy', title: 'Lemon Squeezy takes no new sign-ups and shuts down on March 31, 2027. Plan the move to Stripe, Paddle or Polar before then.', days: 'before March 31, 2027', blocks: false, notice: true,
    url: 'https://www.lemonsqueezy.com/blog/2026-update', when: (p, f, pay) => pay.includes('lemonsqueezy') },
];

export function paperworkFor(platforms, features = ALL_FEATURES, providers = []) {
  return PAPERWORK.filter((w) => w.when(platforms, features, providers));
}
export const PAPERWORK_KEYS = new Set(PAPERWORK.map((w) => w.key));
// A to-do's name in a few words, for lists across apps (the Overview).
export const PAPERWORK_SHORT = Object.fromEntries(PAPERWORK.map((w) => [w.key, w.short]));

const path_sep = /[\\/]/;

// Release-readiness checklist. `auto` names a check that can be verified
// from the repo; everything else is ticked by Claude or by hand. Like steps,
// `platforms` and `features` limit an item to the apps it fits.
// The titles are goals ("No secret keys in the client bundle"), so where a
// check didn't pass, `fail` says what's wrong instead.
const FAIL = {
  'pay-products': 'No active prices found for the app',
  'pay-webhook': 'The payment webhook isn’t set up right',
  'pay-live': 'The payment account can’t take live payments yet',
  'pay-e2e': 'The purchase flow isn’t proven end to end yet',
  'pay-delivery': 'Payment events aren’t reaching your webhook',
  'pay-hook-found': 'Payments are only recorded if the buyer comes back to your site',
  'pay-hook-retry': 'The payment webhook says OK even when it fails',
  'pay-hook-alert': 'The payment webhook has no failure alert',
  'pay-hook-calls': 'The webhook can hang on, or miss errors from, another service',
  'pay-hook-signed': 'Anyone could send your webhook a fake payment',
  'sec-owner': 'A signed-in person may open someone else’s records',
  'sec-rate': 'Sign-in, AI or email routes have no rate limit',
  'sec-deps': 'A package the app installs has a known security hole',
  'sec-keys': 'A secret key is exposed in the app’s code',
  'sec-rls': 'The database is open to strangers',
  'sec-backup': 'Database backups are off',
  'host-deploy': 'The production site isn’t answering',
  'host-https': 'HTTPS or its redirects need fixing',
  'host-domain': 'The custom domain isn’t set up',
  'land-page': 'The home page has no title or headline',
  'land-og': 'No social preview image yet',
  'land-legal': 'The privacy or terms page is missing',
  'mon-uptime': 'No uptime check on the live site yet',
  'crash-sdk': 'Crash reports aren’t arriving',
  'crash-alerts': 'No alerts for new crashes yet',
  'ana-events': 'The app’s key events aren’t tracked yet',
  'ci-tests': 'Tests aren’t running before release',
  'email-domain': 'The email domain is missing SPF or DKIM',
  'ios-purpose': 'A permission prompt doesn’t say why',
  'ios-export': 'Export compliance isn’t answered',
  'ios-manifest': 'The privacy manifest is missing a reason Apple asks for',
  'ios-delete': 'People can’t delete their account in the app',
  'ios-review-notes': 'Notes for the App Store reviewer are missing',
  'ai-lock': 'Anyone with the link can use it',
  'ai-cap': 'An AI call has no cap on its reply length',
};
// What a pass doesn't prove, for the checks where that matters most. A
// green tick means Liftoff found nothing wrong where it looked, not that the
// app is secure; these say where it didn't look.
export const LIMITS = {
  'sec-keys': 'Finds known key formats in code that ships to browsers and phones. A key in an odd format, or one leaked some other way, can slip past.',
  'sec-rls': 'Row-level security is on for every table, and a logged-out stranger holding the public key the live site ships got no private rows. Liftoff doesn’t yet sign in as one person to read another’s rows, and an empty table can’t show a leak.',
  'sec-owner': 'Read in the code: routes that open a record by an id and check sign-in. It doesn’t yet sign in as a second person to try it.',
  'sec-rate': 'Finds a rate limit in the code for sign-in, AI and email routes. It doesn’t send a flood of requests to test the limit.',
  'sec-deps': 'Only known holes listed on OSV.dev, in the exact versions the lockfile installs. Without a lockfile, the lowest version package.json allows. New or unreported problems won’t show. Only package names and versions are sent.',
  'sec-backup': 'Backups are switched on. Liftoff doesn’t restore one to check it works.',
  'pay-webhook': 'Liftoff sends one request without a signature and expects a refusal. It doesn’t send a fake signed event.',
  'pay-hook-signed': 'Read in the webhook’s code, for Stripe, Paddle, Polar, Lemon Squeezy and PayPal. Liftoff can’t see whether the host has the right signing secret; the delivery records show that once real events flow.',
  'pay-delivery': 'The payment service’s own delivery records for the last 7 days (Stripe, Paddle or Polar), for the key Liftoff holds (test or live). Lemon Squeezy and PayPal don’t share theirs: with event copies on, Liftoff counts an event as delivered when the app’s webhook checks in for it.',
  'pay-e2e': 'A test purchase from the payment service’s own records (Stripe, Paddle or Polar), or from Liftoff’s copies of the events and the webhook’s check-ins (Lemon Squeezy, PayPal). Live mode uses a different webhook and signing secret: swap them in at launch.',
  'pay-live': 'A live key, a live webhook at the live address, and no test keys or sandbox on the live site’s home page and scripts. Liftoff can’t read the values on your host.',
  'host-env': 'Names only: Liftoff checks each variable the code reads is set for production, not that its value is right.',
  'host-https': 'Checks the redirects and that HTTPS answers, not the certificate’s settings.',
  'ai-server': 'Finds AI calls in the code that ships to browsers and phones. A call through a third-party proxy can slip past.',
  'ai-lock': 'A sign-in library or a password check in the code, or a live site that asks for one. Liftoff doesn’t try to get past it.',
  'ai-cap': 'Read in the code: a reply length cap (max_tokens or maxOutputTokens) on each AI call. A cap set at the provider doesn’t show here.',
  'auth-signin': 'Someone signed in recently, or Liftoff’s sign-up test signed up a new user with an email and password, confirmed the email and signed in. Liftoff doesn’t try social sign-in or magic links.',
  'land-support': 'A support email on the site whose domain takes mail, or a contact page that loads. Liftoff doesn’t send an email to see that someone answers.',
  'mon-uptime': 'The live site answered, and something checks it on a schedule. Liftoff doesn’t prove an alert reaches you when it goes down.',
  'ios-manifest': 'Read in the app’s own Swift and Objective-C code, its PrivacyInfo.xcprivacy files and Expo’s ios.privacyManifests. Packages bring their own manifests, and React Native 0.74 and later merges them when the pods install. Liftoff doesn’t build the app to see the final file.',
};
const C = (category, id, title, extra = {}) => ({ category, id, title, ...(FAIL[id] ? { fail: FAIL[id] } : {}), ...(LIMITS[id] ? { limits: LIMITS[id] } : {}), ...extra });
const PAY = { features: ['payments'] };
// Only for apps that sell a plan, not a shop's one-time orders (lib/profile.mjs featuresOf).
const SUBS = { features: ['payments'], subscriptions: true };
const HOOK = { platforms: ['web'], features: ['payments'] };
const SIGN_IN = { features: ['accounts'] };
// Only when other people use the app: store listings, landing pages, growth.
const OTHERS = { audience: 'customers' };

export const CHECKLIST = [
  C('Payments and paywall', 'pay-products', 'Products and prices created in test mode', PAY),
  C('Payments and paywall', 'pay-sdk', 'Payments SDK installed', { auto: 'payments-sdk', ...PAY }),
  C('Payments and paywall', 'pay-webhook', 'Payment webhook gets the right events and verifies signatures', PAY),
  C('Payments and paywall', 'pay-restore', 'Restore purchases works', { platforms: ['ios', 'android'], ...PAY }),
  C('Payments and paywall', 'pay-entitlement', 'Pro features check the entitlement, not the client', SUBS),
  C('Payments and paywall', 'pay-live', 'Live keys swapped in for production', PAY),
  C('Payments and paywall', 'pay-portal', 'Customers can manage or cancel their plan', SUBS),
  C('Payments and paywall', 'pay-e2e', 'Purchase flow tested end to end (buy, unlock, cancel, lock)', PAY),
  C('Payments and paywall', 'pay-alerts', 'Alerts for failed webhooks and failed payments', PAY),

  // What happens when a payment's follow-up goes wrong: from Stripe's own
  // delivery records (pay-delivery) and from reading the webhook's code
  // (lib/money.mjs). Web apps, where Liftoff reads the server code.
  C('Payment webhook', 'pay-delivery', 'Every payment event reached your webhook', HOOK),
  C('Payment webhook', 'pay-hook-found', 'A webhook records each payment, even if the buyer never comes back', HOOK),
  C('Payment webhook', 'pay-hook-retry', 'The webhook asks for a retry when handling a payment fails', HOOK),
  C('Payment webhook', 'pay-hook-alert', 'Someone is told when the payment webhook fails', HOOK),
  C('Payment webhook', 'pay-hook-calls', 'The webhook’s calls to other services time out and check the answer', HOOK),
  C('Payment webhook', 'pay-hook-signed', 'The webhook checks the payment service’s signature', HOOK),

  C('Accounts and email', 'auth-signin', 'Sign up and sign in work', SIGN_IN),
  C('Accounts and email', 'auth-apple', 'Sign in with Apple offered next to other social sign-in', { platforms: ['ios'], ...SIGN_IN, ...OTHERS }),
  // An app just for you has nobody else's account to delete.
  C('Accounts and email', 'auth-delete', 'Account deletion removes server data', { ...SIGN_IN, ...OTHERS }),
  C('Accounts and email', 'email-domain', 'Email domain has SPF and DKIM records', { features: ['email'] }),
  C('Accounts and email', 'email-flows', 'Welcome, receipt and password reset emails send', { features: ['email'] }),

  C('Hosting and domain', 'host-deploy', 'Production deploy is live', { platforms: ['web'] }),
  C('Hosting and domain', 'host-domain', 'Custom domain points at the host', { platforms: ['web'], ...OTHERS }),
  C('Hosting and domain', 'host-https', 'HTTPS on, www redirects to the apex (or back)', { platforms: ['web'] }),
  C('Hosting and domain', 'host-env', 'Production environment variables set', { platforms: ['web'] }),
  C('Hosting and domain', 'host-previews', 'Preview deploys for pull requests', { platforms: ['web'] }),

  C('Analytics and crashes', 'ana-sdk', 'Analytics SDK installed', { auto: 'analytics-sdk', ...OTHERS }),
  C('Analytics and crashes', 'ana-events', 'Key events tracked: sign up, upgrade, core action', OTHERS),
  C('Analytics and crashes', 'ana-identify', 'Users identified after sign in', { ...SIGN_IN, ...OTHERS }),
  C('Analytics and crashes', 'crash-sdk', 'Crash reporting SDK installed', { auto: 'crash-sdk' }),
  C('Analytics and crashes', 'crash-sourcemaps', 'Source maps or dSYMs uploaded on release'),
  C('Analytics and crashes', 'crash-alerts', 'Alert on new crash types'),
  C('Analytics and crashes', 'mon-uptime', 'Uptime check on the live URL or API', { auto: 'uptime-workflow' }),
  C('Analytics and crashes', 'mon-alerts', 'Alerts for downtime and crash spikes'),

  C('Builds and releases', 'ci-workflow', 'CI workflow runs on every push', { auto: 'ci-workflow' }),
  C('Builds and releases', 'ci-tests', 'Tests run before anything ships'),
  C('Builds and releases', 'ci-deploy', 'Pushing to main deploys to production'),
  C('Builds and releases', 'ci-secrets', 'Secrets stored in CI, not in the repo'),
  C('Builds and releases', 'ci-versioning', 'Build numbers bump automatically', { platforms: ['ios', 'android'] }),
  C('Builds and releases', 'beta-ios', 'TestFlight build uploaded', { platforms: ['ios'] }),
  C('Builds and releases', 'beta-ios-testers', 'Internal testers invited', { platforms: ['ios'] }),
  C('Builds and releases', 'beta-android', 'Internal testing track build uploaded', { platforms: ['android'] }),
  C('Builds and releases', 'beta-android-signing', 'Play App Signing set up and upload key backed up', { platforms: ['android'] }),

  C('Landing page', 'land-page', 'Landing page live with a clear headline', OTHERS),
  C('Landing page', 'land-cta', 'Download or sign-up button works', OTHERS),
  C('Landing page', 'land-og', 'Social preview image and meta tags', OTHERS),
  C('Landing page', 'land-legal', 'Privacy policy and terms pages', { auto: 'legal-pages', ...OTHERS }),
  C('Landing page', 'land-support', 'Support email or contact page', OTHERS),
  C('Landing page', 'land-capture', 'Email capture or waitlist on the landing page', OTHERS),

  C('Growth', 'grow-review', 'Store review prompt after a success moment', { platforms: ['ios', 'android'], ...OTHERS }),
  C('Growth', 'grow-feedback', 'In-app feedback link', OTHERS),
  C('Growth', 'grow-activation', 'Activation event defined and tracked', OTHERS),
  C('Growth', 'grow-kit', 'Launch kit drafted (Product Hunt, posts, press kit)', OTHERS),

  C('App Store', 'ios-purpose', 'Every permission prompt explains why the app needs it', { platforms: ['ios'] }),
  C('App Store', 'ios-manifest', 'The privacy manifest gives a reason for each API Apple asks about', { platforms: ['ios'] }),
  C('App Store', 'ios-delete', 'People can delete their account from inside the app', { platforms: ['ios'], ...SIGN_IN, ...OTHERS }),
  C('App Store', 'ios-iap-review', 'In-app purchases attached to the version', { platforms: ['ios'], ...PAY }),
  C('App Store', 'ios-nutrition', 'Privacy nutrition labels filled in', { platforms: ['ios'], ...OTHERS }),
  C('App Store', 'ios-privacy-url', 'Privacy policy linked in App Store Connect', { platforms: ['ios'], ...OTHERS }),
  C('App Store', 'ios-export', 'Export compliance answered', { platforms: ['ios'] }),
  C('App Store', 'ios-age', 'Content questions for the age rating answered', { platforms: ['ios'], ...OTHERS }),
  C('App Store', 'ios-review-notes', 'Notes for the reviewer, with a working demo account if the app has sign-in', { platforms: ['ios'], ...OTHERS }),
  C('App Store', 'ios-screens', 'iPhone screenshots in both required sizes', { platforms: ['ios'], ...OTHERS }),
  C('App Store', 'ios-listing', 'Listing uploaded: name, subtitle, keywords, description', { platforms: ['ios'], ...OTHERS }),

  C('Google Play', 'play-listing', 'Store listing: icon, feature graphic, screenshots', { platforms: ['android'], ...OTHERS }),
  C('Google Play', 'play-data-safety', 'Data safety form', { platforms: ['android'], ...OTHERS }),
  C('Google Play', 'play-content', 'Content rating questionnaire', { platforms: ['android'], ...OTHERS }),
  C('Google Play', 'play-target', 'Target audience and ads declaration', { platforms: ['android'], ...OTHERS }),
  C('Google Play', 'play-delete', 'Account deletion URL', { platforms: ['android'], ...SIGN_IN, ...OTHERS }),
  C('Google Play', 'play-listing-upload', 'Listing text uploaded to Play Console', { platforms: ['android'], ...OTHERS }),
  C('Google Play', 'play-testers', 'Closed test with 12 testers for 14 days (new personal accounts)', { platforms: ['android'], ...OTHERS }),

  C('Security and safety', 'sec-keys', 'No secret keys in the client bundle'),
  C('Security and safety', 'sec-rls', 'Database row-level security on', { features: ['database'] }),
  C('Security and safety', 'sec-owner', 'People can open only their own records', { ...SIGN_IN, ...OTHERS }),
  C('Security and safety', 'sec-rate', 'Rate limits on auth and paid endpoints', { features: ['accounts', 'payments', 'ai', 'email'], ...OTHERS }),
  C('Security and safety', 'sec-deps', 'No known security holes in the packages the app installs'),
  C('Security and safety', 'sec-spend', 'Spend caps on pay-per-use services', { features: ['database', 'ai', 'uploads'] }),
  C('Security and safety', 'sec-backup', 'Database backups on', { features: ['database'] }),
  C('Security and safety', 'sec-confirm', 'Liftoff asks before money, DNS or store actions'),
  // An app just for you, on the web: its address alone mustn't let anyone spend your AI credits or read your data.
  C('Security and safety', 'ai-lock', 'Only you can open it, with a password or sign-in', { platforms: ['web'], features: ['ai', 'database', 'uploads'], audience: 'personal' }),

  // Extra checks for apps that do more.
  C('AI features', 'ai-server', 'AI calls go through your server, never straight from the app', { features: ['ai'] }),
  C('AI features', 'ai-limits', 'Each person has a limit on AI requests', { features: ['ai'], ...OTHERS }),
  C('AI features', 'ai-cap', 'Each AI call caps how long a reply can be', { features: ['ai'] }),
  C('AI features', 'ai-errors', 'The app copes when the AI is slow, down or says no', { features: ['ai'] }),

  C('Uploads', 'up-limits', 'Uploads are limited by size and file type', { features: ['uploads'] }),
  C('Uploads', 'up-private', 'Uploaded files are private unless meant to be shared', { features: ['uploads'] }),

  C('What people post', 'ugc-report', 'People can report posts and block other users', { features: ['community'] }),
  C('What people post', 'ugc-filter', 'Objectionable content is filtered before others see it', { features: ['community'] }),
  C('What people post', 'ugc-remove', 'You can remove content and ban accounts quickly', { features: ['community'] }),
  C('What people post', 'ugc-terms', 'Terms forbid abuse, and people agree to them when they join', { features: ['community'] }),
];

export function checklistFor(platforms, features = ALL_FEATURES) {
  return CHECKLIST.filter((c) => fits(c, platforms, features));
}

export function autoCheck(key, detected, files) {
  const i = detected.integrations;
  switch (key) {
    case 'payments-sdk':
      return i.stripe || i.revenuecat;
    case 'analytics-sdk':
      return i.posthog;
    case 'crash-sdk':
      return i.sentry;
    case 'ci-workflow':
      return i.githubActions;
    case 'uptime-workflow':
      return files.some((f) => /\.github\/workflows\/.*uptime.*\.ya?ml$/.test(f.split(path_sep).join('/')));
    case 'legal-pages':
      return files.some((f) => /privacy/i.test(f)) && files.some((f) => /terms/i.test(f));
    default:
      return false;
  }
}
