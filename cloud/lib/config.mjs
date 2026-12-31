// Liftoff Cloud settings, all from environment variables (see cloud/README.md).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assistantName, tokensPerUsd } from './brand.mjs';
import { legalConfig } from './legal.mjs';
import { connectConfig } from './connect.mjs';
import { helpConfig } from './help.mjs';
import { liteSteps } from './engine.mjs';
import { guardConfig } from './guard.mjs';
import { cleanEmail, signinConfig } from './signin.mjs';

const MB = 1024 * 1024;
const positive = (v, fallback) => (Number(v) > 0 ? Number(v) : fallback);
const whole = (v, max, fallback) => (v !== undefined && v !== '' && Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= max ? Number(v) : fallback);
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const dayOfWeek = (v, fallback) => (DAYS.includes(String(v ?? '').toLowerCase()) ? DAYS.indexOf(String(v).toLowerCase()) : whole(v, 6, fallback));
const hourOfDay = (v, fallback) => whole(v, 23, fallback);
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const effortOf = (v, fallback) => (EFFORTS.includes(String(v ?? '').toLowerCase()) ? String(v).toLowerCase() : fallback);
const yes = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').toLowerCase());

export function loadConfig(env = process.env) {
  const port = Number(env.PORT || 8787);
  const dataDir = path.resolve(env.LIFTOFF_DATA_DIR || path.join(process.cwd(), 'data'));
  // Render sets RENDER_EXTERNAL_URL to the service's own https address.
  const publicUrl = (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/+$/, '');
  const production = env.NODE_ENV === 'production';
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  // The master secret encrypts stored keys and signs cookies. Production must set it;
  // locally one is generated once and kept in the data folder.
  let secret = env.LIFTOFF_CLOUD_SECRET || null;
  if (!secret) {
    if (production) throw new Error('Set LIFTOFF_CLOUD_SECRET (32+ random characters) in production.');
    const file = path.join(dataDir, 'secret.key');
    if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('base64url'), { mode: 0o600 });
    secret = fs.readFileSync(file, 'utf8').trim();
  }
  if (secret.length < 32) throw new Error('LIFTOFF_CLOUD_SECRET must be at least 32 characters.');

  // Liftoff's test browser (proof/), a private service. Render's blueprint
  // gives its address as host:port.
  let proofUrl = (env.LIFTOFF_PROOF_URL || '').trim().replace(/\/+$/, '') || null;
  if (proofUrl && !/^https?:\/\//.test(proofUrl)) proofUrl = `http://${proofUrl}`;
  const proofSecret = env.LIFTOFF_PROOF_SECRET || '';
  // A missing secret turns the test off instead of stopping the whole site.
  const proofProblem = proofUrl && proofSecret.length < 32 ? 'LIFTOFF_PROOF_URL is set but LIFTOFF_PROOF_SECRET (32+ characters, the same on the test browser) is not' : null;

  // Agent and environment ids come from the environment or from `npm run setup`.
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'agent.json'), 'utf8'));
  } catch {}

  return {
    port,
    host: env.HOST || '0.0.0.0',
    publicUrl,
    secureCookies: publicUrl.startsWith('https://'),
    production,
    dataDir,
    secret,
    // One-click account connect: the OAuth apps registered with each service (lib/connect.mjs).
    connect: connectConfig(env),
    github: {
      clientId: env.GITHUB_CLIENT_ID || null,
      clientSecret: env.GITHUB_CLIENT_SECRET || null,
      api: env.GITHUB_API_URL || 'https://api.github.com',
      web: env.GITHUB_WEB_URL || 'https://github.com',
    },
    // Signing in with Google, Apple or an emailed code (lib/signin.mjs), each
    // off until its LIFTOFF_SIGNIN_* settings are set. GitHub stays the
    // recommended way in.
    signin: signinConfig(env, production),
    // A one-click local sign-in for running Liftoff Cloud on your own machine.
    devLogin: env.LIFTOFF_DEV_LOGIN === '1' && !production,
    anthropic: {
      configured: !!(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN),
      agentId: env.LIFTOFF_AGENT_ID || saved.agentId || null,
      // Ids given as env vars are managed by you; otherwise the server creates and updates them.
      managed: !env.LIFTOFF_AGENT_ID,
      savedHash: saved.hash || null,
      environmentId: env.LIFTOFF_ENVIRONMENT_ID || saved.environmentId || null,
      workspace: env.ANTHROPIC_WORKSPACE_ID || 'default',
    },
    runBudgetUsd: Number(env.LIFTOFF_RUN_BUDGET_USD || 15),
    // The model runs use unless the person picks another: a model id or a mode
    // (see MODELS in lib/agent.mjs).
    runModel: env.LIFTOFF_RUN_MODEL || null,
    // What does the work behind each mode (ENGINES in lib/agent.mjs, routing
    // in lib/engine.mjs). LIFTOFF_LITE=1 lets Cruise hand light work (quiet
    // check-ups, runs of light steps only) to Lite, a much cheaper model.
    // Effort per engine: low, medium, high (the default), xhigh or max.
    engines: {
      lite: { on: yes(env.LIFTOFF_LITE), effort: effortOf(env.LIFTOFF_LITE_EFFORT, 'high'), steps: liteSteps(env.LIFTOFF_LITE_STEPS) },
      cruise: { effort: effortOf(env.LIFTOFF_CRUISE_EFFORT, 'high') },
      boost: { effort: effortOf(env.LIFTOFF_BOOST_EFFORT, 'high') },
    },
    // What people see (lib/brand.mjs): the assistant's name, and how many
    // tokens make a dollar of model spend.
    assistant: assistantName(env.LIFTOFF_ASSISTANT_NAME),
    tokensPerUsd: tokensPerUsd(env.LIFTOFF_TOKENS_PER_USD),
    maxRunsPerUser: Number(env.LIFTOFF_MAX_ACTIVE_RUNS || 3),
    // The assistant cofounder, the chat at the foot of every page (lib/help.mjs): its model and daily caps.
    help: helpConfig(env),
    // What Liftoff's own AI may cost (lib/guard.mjs): a daily limit for the
    // server, one for each person's free runs, runs only for admins and free
    // logins until payments are live, new accounts per network, LIFTOFF_AI=0.
    guard: guardConfig(env),
    maxUploadBytes: Number(env.LIFTOFF_MAX_UPLOAD_MB || 50) * MB,
    maxSourceBytes: Number(env.LIFTOFF_MAX_SOURCE_MB || 200) * MB,
    maxSourceFiles: Number(env.LIFTOFF_MAX_SOURCE_FILES || 40000),
    // Reading code (imports, rescans, Verify, zips for runs, pull request
    // checks) runs on worker threads, so a big app doesn't hold up every
    // other page (lib/workers.mjs). LIFTOFF_WORKERS=0 does it on the
    // server's own thread. A job stops after LIFTOFF_WORKER_MINUTES, and a
    // thread that needs more than LIFTOFF_WORKER_MEMORY_MB fails its job
    // instead of taking the server down.
    workers: {
      size: Math.min(Math.max(Math.floor(Number(env.LIFTOFF_WORKERS ?? 1)), 0), 8) || 0,
      timeoutMs: positive(env.LIFTOFF_WORKER_MINUTES, 5) * 60_000,
      memoryMb: positive(env.LIFTOFF_WORKER_MEMORY_MB, 256),
    },
    // Only for tests and local development: lets verify and Pulse reach private addresses.
    allowPrivateFetch: env.LIFTOFF_ALLOW_PRIVATE_FETCH === '1' && !production,
    // Ask each service whether a key works when it's connected (one read-only
    // request). Tests turn it off so they never reach real services.
    checkKeys: env.LIFTOFF_CHECK_KEYS !== '0',
    proof: { url: proofProblem ? null : proofUrl, secret: proofProblem || !proofUrl ? null : proofSecret, problem: proofProblem },
    // The domain of the addresses the sign-up test signs up with
    // (lib/signup-proof.mjs). Some sign-in services refuse example.com, so
    // it's Liftoff's own domain by default; point its MX at a catch-all so
    // the one confirmation email a test may send doesn't bounce.
    testEmailDomain: testDomain(env.LIFTOFF_TEST_EMAIL_DOMAIN, publicUrl),
    // What earlier runs learned goes to new runs (lib/playbook.mjs). LIFTOFF_PLAYBOOK=0 stops that.
    playbook: env.LIFTOFF_PLAYBOOK !== '0',
    // Launches a stack needs before /results publishes its numbers (lib/outcomes.mjs).
    resultsMinApps: positive(env.LIFTOFF_RESULTS_MIN_APPS, 10),
    // Weekly check-ups for Pro apps (lib/checkups.mjs): once a week, when the
    // code changed or a check broke, Pilot looks the app over and fixes what
    // broke in a draft pull request. Liftoff pays for it out of Pro, so each
    // one is capped (the session budget). LIFTOFF_CHECKUPS=0 turns them off.
    checkups: {
      on: env.LIFTOFF_CHECKUPS !== '0',
      capUsd: Math.min(positive(env.LIFTOFF_CHECKUP_USD, 3), 25),
      maxMinutes: positive(env.LIFTOFF_CHECKUP_MINUTES, 120),
    },
    // GitHub logins that can read the run records (lib/records.mjs).
    adminLogins: (env.LIFTOFF_ADMIN_LOGINS || '').split(',').map((l) => l.trim().toLowerCase()).filter(Boolean),
    // Where feedback from the app is emailed (lib/feedback.mjs); unset, the legal pages' contact address.
    feedbackEmail: cleanEmail(env.LIFTOFF_FEEDBACK_EMAIL),
    extraHosts: (env.LIFTOFF_EXTRA_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean),
    // Watching launched apps (lib/watch.mjs): uptime every few minutes, every
    // check again once a day. Runs inside this server, so it needs no worker.
    watch: {
      on: env.LIFTOFF_WATCH !== '0',
      uptimeMinutes: positive(env.LIFTOFF_UPTIME_MINUTES, 5),
      dailyHours: positive(env.LIFTOFF_DAILY_CHECK_HOURS, 24),
      // How often Stripe is asked about payment events it couldn't deliver to
      // an app's webhook (pay-delivery). 0 leaves it to the daily check.
      deliveryMinutes: env.LIFTOFF_DELIVERY_MINUTES === '0' ? 0 : positive(env.LIFTOFF_DELIVERY_MINUTES, 60),
      // How often open pull requests are looked at, where checking them is on (lib/prs.mjs).
      prMinutes: positive(env.LIFTOFF_PR_CHECK_MINUTES, 10),
      // The weekly digest (lib/digest.mjs): which day (0 Sunday … 6 Saturday)
      // and hour, in UTC. Monday 15:00 UTC is morning in the Americas and
      // afternoon in Europe.
      digestDay: dayOfWeek(env.LIFTOFF_DIGEST_DAY, 1),
      digestHour: hourOfDay(env.LIFTOFF_DIGEST_HOUR, 15),
    },
    // Where Pilot's traces go (lib/trace.mjs). The Cloudflare setup sets it;
    // unset, nothing is traced.
    traceUrl: env.LIFTOFF_TRACE_URL || null,
    // Who runs Liftoff, for its own privacy, terms and refund pages (lib/legal.mjs).
    legal: legalConfig(env),
    // The Launch Pass, Watch and Pro, paid through Liftoff's own Stripe account. Off until the key is set.
    billing: {
      secretKey: env.LIFTOFF_STRIPE_SECRET_KEY || null,
      webhookSecret: env.LIFTOFF_STRIPE_WEBHOOK_SECRET || null,
      passUsd: positive(env.LIFTOFF_PASS_USD, 99),
      // The monthly plans per app (lib/watch.mjs). Watch: every check again
      // each day, uptime and alerts, with no runs, so it costs Liftoff almost
      // nothing. LIFTOFF_WATCH_USD=0 stops offering it. Pro: Watch plus the
      // weekly check-up by the assistant (lib/checkups.mjs).
      watchUsd: env.LIFTOFF_WATCH_USD === undefined || env.LIFTOFF_WATCH_USD === '' ? 9 : Number(env.LIFTOFF_WATCH_USD) > 0 ? Number(env.LIFTOFF_WATCH_USD) : null,
      proUsd: positive(env.LIFTOFF_PRO_USD, 29),
      claudeUsd: positive(env.LIFTOFF_PASS_CLAUDE_USD, 50),
      // Done for you (lib/done.mjs): a Launch Pass where Pilot does every step,
      // with more tokens, and the money back if the app isn't Launch certified
      // within its days. Off until LIFTOFF_DONE_USD sets its price.
      done: {
        usd: Number(env.LIFTOFF_DONE_USD) > 0 ? Number(env.LIFTOFF_DONE_USD) : null,
        claudeUsd: positive(env.LIFTOFF_DONE_CLAUDE_USD, 100),
        days: Math.min(Math.round(positive(env.LIFTOFF_DONE_DAYS, 30)), 90),
        // Offered for apps up to this many code files, until real run costs say more.
        maxFiles: Math.round(positive(env.LIFTOFF_DONE_MAX_FILES, 400)),
      },
      freeLogins: (env.LIFTOFF_FREE_LOGINS || '').split(',').map((l) => l.trim().toLowerCase()).filter(Boolean),
      api: 'https://api.stripe.com',
    },
  };
}

function testDomain(given, publicUrl) {
  const d = String(given || '').trim().toLowerCase();
  if (/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(d)) return d;
  let host = '';
  try {
    host = new URL(publicUrl).hostname.replace(/^www\./, '');
  } catch {}
  return /\./.test(host) && !/^(localhost|[\d.]+)$/.test(host) && !/\.(onrender\.com|local|internal)$/.test(host) ? host : 'example.com';
}
