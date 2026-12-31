// The sample launch report at /sample: public, no sign-in, linked from the
// sign-in page and made to be shared, so people see what Liftoff gives them
// before they connect their code.
//
// Greenrow, the app in it, is made up, and the page says so at the top. The
// rest is the real thing: this file only says what each check found, in the
// words the checks in lib/ use, and assess() and renderReport() (report.mjs)
// work out the score, what's required, what's left and the page itself, the
// same as for anyone's app. A check added to the catalog shows as not proven
// here until it gets a line below (cloud/test/sample.test.mjs says which).
import { CHECKLIST, usesOf } from '../../lib/catalog.mjs';
import { STEPS } from '../../proof/protocol.mjs';
import { assess, profileFacts, renderReport } from './report.mjs';

export const SAMPLE_PATH = '/sample';
const AT = '2026-12-30T15:20:00.000Z';
const DAY = AT.slice(0, 10);
// .example is reserved, so it's never someone's real site.
const HOST = 'greenrow.example';

const PASSED = {
  'pay-products': '2 active recurring prices',
  'pay-sdk': 'Stripe in the code',
  'pay-webhook': `https://${HOST}/api/stripe/webhook exists and rejects unsigned requests (400)`,
  'pay-entitlement': `Liftoff's purchase test saw Pro lock again after cancelling in Stripe (${DAY})`,
  'pay-portal': "the app opens Stripe's billing portal (app/api/portal/route.ts:14), and people can cancel there",
  'pay-e2e': `test purchase cs_test_…k7Qd on ${DAY}: paid, cancelled, and your webhook accepted both`,
  'pay-delivery': 'Stripe delivered every event to your webhook in the last 7 days (test mode)',
  'pay-hook-found': "app/api/stripe/webhook/route.ts handles Stripe's events",
  'pay-hook-calls': 'the webhook calls no other services',
  'pay-hook-signed': "app/api/stripe/webhook/route.ts:11 checks Stripe's signature and refuses events that fail it",
  'auth-signin': `Liftoff's purchase test signed up a new user on ${DAY}`,
  'auth-delete': 'server code deletes the account (app/api/account/delete/route.ts:19)',
  'email-domain': `SPF and DKIM found on ${HOST}`,
  'email-flows': 'Resend delivered 12 emails in the last 30 days',
  'host-deploy': `https://${HOST} answered 200`,
  'host-domain': `${HOST} resolves`,
  'host-https': 'https on, http and www redirect',
  'host-env': 'all 9 variables the app needs are set for production in Vercel',
  'host-previews': 'Vercel builds a preview for every pull request',
  'mon-uptime': '/api/health ok and uptime workflow present',
  'ci-workflow': '.github/workflows/ci.yml runs on every push (41 runs so far)',
  'ci-tests': 'latest run "CI" on main passed',
  'ci-deploy': 'Vercel deploys main to production on every push',
  'ci-secrets': 'no keys in the repo, and the workflows need none',
  'land-page': 'title "Greenrow: plan your vegetable garden"',
  'land-cta': '“Start growing” leads to /signup, which loads',
  'land-og': 'og:image loads',
  'land-support': `hello@${HOST} is on the site, and ${HOST} accepts mail`,
  'land-capture': 'the home page has an email field',
  'grow-feedback': 'feedback link in components/footer.tsx:22',
  'sec-keys': 'no secret keys in client code or build output',
  'sec-owner': "1 route that opens a record by id also checks it's the person's own (app/api/plots/[id]/route.ts:16)",
  'sec-deps': 'no serious known holes (212 packages checked on OSV.dev)',
};
const FAILED = {
  'sec-rls': 'a logged-out stranger with the public key on the live site can read 38 rows of profiles (it has email): turn on row-level security for that table, with rules that let people read only their own rows',
  'land-legal': '/terms 404',
  'pay-hook-retry': "app/api/stripe/webhook/route.ts:34 catches the error and carries on, so Stripe hears OK and won't try again",
  'pay-hook-alert': 'app/api/stripe/webhook/route.ts:35 only writes the failure to the log, so nobody is told: report failures with error tracking such as Sentry',
  'pay-live': 'Stripe account cannot take live charges yet (finish activation)',
  'sec-rate': 'no rate limit on the email route: app/api/invite/route.ts',
  'sec-backup': 'no Supabase backup in the last week (free projects get none)',
  'pay-alerts': 'nothing alerts you when the payment webhook fails',
  'ana-sdk': 'no analytics in the code yet',
  'ana-identify': 'nothing identifies people after they sign in',
  'grow-activation': 'no activated event in the code',
  'crash-sourcemaps': "the build doesn't upload source maps to Sentry",
  'grow-kit': 'no launch kit in launch/ yet',
};
// Waiting on a service that isn't connected, or on something else first.
const SKIPPED = {
  'ana-events': 'PostHog not connected',
  'crash-sdk': 'Sentry not connected',
  'crash-alerts': 'Sentry not connected',
  'mon-alerts': 'set sentry.org and sentry.project to check crash alerts',
};
// Things Liftoff has no way to check, ticked by the owner.
const TICKED = ['sec-spend', 'sec-confirm'];
export const SAMPLE_COVERS = new Set([...Object.keys(PASSED), ...Object.keys(FAILED), ...Object.keys(SKIPPED), ...TICKED]);

const PURCHASE = {
  open: `Opened ${HOST}`,
  'sign-up': 'Signed up as a new test user; the free plan shows Upgrade',
  checkout: 'Paid cs_test_…k7Qd with the 4242 test card',
  pro: 'Pro unlocked 3 s after paying',
  cancel: 'Liftoff cancelled sub_1Qx8…m2Lr in Stripe, as the Billing Portal would',
  locked: 'Pro locked again 2 s after cancelling',
  stripe: PASSED['pay-e2e'],
};

const found = (why) => ({ how: 'found', why });
const each = (o, fn) => Object.fromEntries(Object.entries(o).map(([id, detail]) => [id, fn(detail)]));
export const SAMPLE_STATE = {
  name: 'Greenrow',
  slug: 'greenrow',
  framework: 'Next.js',
  platforms: ['web'],
  liveUrl: `https://${HOST}`,
  payments: ['stripe'],
  integrations: { stripe: true, supabase: true, supabaseAuth: true, resend: true },
  steps: { hosting: { status: 'done', provider: 'Vercel' } },
  profile: {
    audience: 'customers',
    detected: { payments: found('Stripe is in the code'), accounts: found('Supabase Auth is in the code'), database: found('Supabase is in the code'), email: found('Resend is in the code') },
  },
  checklist: {
    ...each(PASSED, (detail) => ({ done: true, by: 'verified', at: AT, verify: { ok: true, detail, at: AT } })),
    ...each(FAILED, (detail) => ({ done: false, by: null, at: null, verify: { ok: false, detail, at: AT } })),
    ...each(SKIPPED, (detail) => ({ done: false, by: null, at: null, verify: { ok: null, detail, at: AT } })),
    ...Object.fromEntries(TICKED.map((id) => [id, { done: true, by: 'you', at: AT }])),
  },
};

// The report, and what the owner alone would see: why each check failed.
export function sampleReport() {
  const s = SAMPLE_STATE;
  const a = assess(s, { now: Date.parse(AT), stripeConnected: true, uses: usesOf(s), browser: true });
  const report = {
    id: 'sample',
    createdAt: AT,
    app: { name: s.name, logo: null, framework: s.framework, platforms: s.platforms, liveUrl: s.liveUrl, profile: profileFacts(s) },
    certified: a.certified,
    missing: a.missing,
    score: a.score,
    counts: a.counts,
    checks: a.checks.map((c) => ({ ...c, detail: c.status === 'proven' ? c.detail : null })),
    purchase: { at: AT, checkout: null, steps: STEPS.map(([name, label]) => ({ label, ok: true, detail: PURCHASE[name], shot: null })) },
  };
  const titles = Object.fromEntries(CHECKLIST.map((c) => [c.id, c.fail || `Not passing: ${c.title}`]));
  const order = Object.keys(FAILED);
  const findings = a.checks
    .filter((c) => c.status === 'failed')
    .sort((x, y) => y.required - x.required || order.indexOf(x.id) - order.indexOf(y.id))
    .map((c) => ({ id: c.id, title: titles[c.id], detail: c.detail, required: c.required }));
  return { report, findings };
}

// passOnly: payments are on, so reports and the purchase test come with the Launch Pass.
export function renderSample({ assistant, passOnly = false } = {}) {
  const { report, findings } = sampleReport();
  return renderReport(report, { assistant, sample: { findings, passOnly } });
}
