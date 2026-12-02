// What an app does, as far as its launch goes: whether it takes payments,
// signs people in, keeps data on a server, sends email, uses AI models,
// takes uploads or shows what people post, and who it's for. Liftoff tailors
// the launch steps, the paperwork on "Needs you", the readiness checks and
// what a launch certificate requires to it, so a simple app isn't asked for
// Stripe and a complex one gets the extra checks it needs.
//
// The scan sees each one in the code (a library for it), as likely (a hint
// such as a pricing page, or what another one implies), or not at all.
// Only evidence puts something in the launch: the code, a pricing or
// checkout page, a sign-in that needs reset emails, or the owner's word.
// Liftoff never adds a thing just in case. For an app for other people it
// suggests sign-in and a database (`keep`), since most such apps need them,
// and leaves them out until the owner says yes; an app just for its owner
// (lib/purpose.mjs) or a static site gets no such suggestion. Each feature
// carries Liftoff's suggested answer for the owner to take or change. What
// the owner says wins.
import fs from 'node:fs';
import path from 'node:path';
import { pythonPackages, rubyGems } from './detect.mjs';

// Who the app is for. `personal` drops what only matters when other people
// use it (catalog.mjs `audience: 'customers'`).
export const AUDIENCES = {
  customers: { label: 'Other people', short: 'For other people', words: 'for other people' },
  personal: { label: 'Just me', short: 'Just you', words: 'just for you' },
};

// `does` and `doesnt` finish "Checked as an app that…" on a launch report.
export const FEATURES = [
  { id: 'payments', core: true, label: 'Takes payments', hint: 'Subscriptions or one-time purchases', does: 'takes payments', doesnt: "doesn't take payments" },
  { id: 'accounts', core: true, keep: true, label: 'People sign in', hint: 'Sign-up, sign-in and accounts', does: 'signs people in', doesnt: 'has no sign-in' },
  { id: 'database', core: true, keep: true, label: 'Saves data on a server', hint: 'A database the app reads and writes', does: 'saves data on a server', doesnt: 'keeps no data on a server' },
  { id: 'email', core: true, label: 'Sends email', hint: 'Welcome, receipt or password reset emails', does: 'sends email', doesnt: 'sends no email' },
  { id: 'ai', label: 'Uses AI models', hint: 'Calls OpenAI, Anthropic, Gemini or similar', does: 'uses AI models', doesnt: 'uses no AI models' },
  { id: 'uploads', label: 'People upload files', hint: 'Photos, documents or other files', does: 'takes file uploads', doesnt: 'takes no uploads' },
  { id: 'community', label: 'People post for others', hint: 'Posts, comments, reviews or chat others can see', does: 'shows what people post', doesnt: 'shows nothing people post' },
];
export const FEATURE_IDS = FEATURES.map((f) => f.id);
export const ALL_FEATURES = Object.freeze(Object.fromEntries(FEATURE_IDS.map((id) => [id, true])));

// ---------- reading the code ----------

// Libraries that mean the app does it. A regex matches a package name.
const LIBS = {
  payments: [/^stripe$/, /^@stripe\//, /^react-native-purchases/, /^@revenuecat\//, /^@lemonsqueezy\//, /^@paddle\//, /^react-native-iap$/, /^expo-iap$/, /^expo-in-app-purchases$/, /^@polar-sh\//, /^braintree/, /^@paypal\//, /^purchases_flutter$/, /^in_app_purchase$/, /^flutter_stripe$/, /^dj-stripe$/, /^paddle-python-sdk$/, /^paddle-billing$/, /^polar-sdk$/],
  accounts: [/^@clerk\//, /^@auth0\//, /^react-native-auth0$/, /^next-auth$/, /^@auth\//, /^lucia$/, /^better-auth$/, /^@kinde-oss\//, /^@supabase\/(ssr|auth-helpers-.*|auth-ui-react)$/, /^@react-native-firebase\/auth$/, /^passport$/, /^@workos-inc\//, /^@stackframe\//, /^expo-auth-session$/, /^expo-apple-authentication$/, /^@react-native-google-signin\//, /^@logto\//, /^@descope\//, /^supertokens-/, /^firebase_auth$/, /^google_sign_in$/, /^sign_in_with_apple$/, /^devise$/, /^omniauth/, /^rodauth/, /^clearance$/, /^sorcery$/, /^bcrypt$/, /^bcryptjs$/, /^flask-login$/, /^flask-security(-too)?$/, /^django-allauth$/, /^fastapi-users$/, /^djangorestframework-simplejwt$/, /^flask-jwt-extended$/],
  database: [/^@supabase\/supabase-js$/, /^supabase_flutter$/, /^firebase-admin$/, /^@react-native-firebase\/(firestore|database)$/, /^cloud_firestore$/, /^firebase_database$/, /^@?prisma(\/client)?$/, /^drizzle-orm$/, /^mongoose$/, /^mongodb$/, /^pg$/, /^postgres$/, /^mysql2?$/, /^@planetscale\/database$/, /^@neondatabase\//, /^@libsql\/client$/, /^@vercel\/(postgres|kv)$/, /^i?oredis$/, /^redis$/, /^@upstash\/redis$/, /^convex$/, /^kysely$/, /^typeorm$/, /^sequelize$/, /^knex$/, /^@aws-sdk\/(client|lib)-dynamodb$/, /^appwrite$/, /^pocketbase$/, /^@instantdb\//, /^better-sqlite3$/, /^sqlite3$/, /^psycopg2?(-binary)?$/, /^psycopg$/, /^asyncpg$/, /^sqlalchemy$/, /^flask-sqlalchemy$/, /^sqlmodel$/, /^peewee$/, /^tortoise-orm$/, /^pymongo$/, /^mongoengine$/, /^motor$/, /^mysqlclient$/, /^pymysql$/, /^dj-database-url$/, /^supabase$/, /^mongoid$/, /^sequel$/, /^activerecord$/],
  email: [/^resend$/, /^postmark$/, /^nodemailer$/, /^@sendgrid\/mail$/, /^mailgun(\.js|-js)$/, /^@react-email\//, /^react-email$/, /^@aws-sdk\/client-sesv?2?$/, /^@mailchimp\/mailchimp_transactional$/, /^@getbrevo\/brevo$/, /^@plunk\/node$/, /^loops$/, /^mailer$/, /^sendgrid(-ruby)?$/, /^postmark-rails$/, /^flask-mail$/, /^django-anymail$/, /^mailjet/],
  ai: [/^openai$/, /^@anthropic-ai\/sdk$/, /^ai$/, /^@ai-sdk\//, /^@google\/(generative-ai|genai)$/, /^@google-cloud\/vertexai$/, /^langchain$/, /^@langchain\//, /^cohere-ai$/, /^@mistralai\//, /^groq-sdk$/, /^replicate$/, /^together-ai$/, /^llamaindex$/, /^ollama$/, /^@huggingface\/inference$/, /^@fal-ai\//, /^@openrouter\//, /^google_generative_ai$/, /^dart_openai$/, /^firebase_(vertexai|ai)$/, /^anthropic$/, /^google-generativeai$/, /^google-genai$/, /^langchain-/, /^ruby-openai$/, /^ruby-anthropic$/, /^cohere$/, /^mistralai$/, /^groq$/, /^litellm$/, /^llama-index/],
  uploads: [/^uploadthing$/, /^@uploadthing\//, /^multer$/, /^formidable$/, /^busboy$/, /^@aws-sdk\/(client-s3|s3-request-presigner)$/, /^@vercel\/blob$/, /^cloudinary$/, /^next-cloudinary$/, /^@cloudinary\//, /^expo-(image|document)-picker$/, /^react-native-(image|document)-picker$/, /^@react-native-firebase\/storage$/, /^react-dropzone$/, /^(react-)?filepond$/, /^@uppy\//, /^@supabase\/storage-js$/, /^image_picker$/, /^file_picker$/, /^firebase_storage$/, /^carrierwave$/, /^shrine$/, /^django-storages$/, /^flask-uploads$/],
  community: [/^stream-chat/, /^@stream-io\//, /^getstream$/, /^@sendbird\//, /^sendbird/, /^talkjs$/, /^@talkjs\//, /^@cometchat\//, /^@liveblocks\/react-comments$/, /^stream_chat_flutter$/],
};

// Files that point at it (when no library says so outright).
const FILE_HINTS = {
  payments: /(^|\/)(pricing|paywall|checkout|billing|subscribe|subscriptions?|upgrade|premium)(\/|\.(m?[jt]sx?|vue|svelte|astro|dart|swift|kt|html?|py|rb|erb)$)/i,
  accounts: /(^|\/)(log-?in|sign-?in|sign-?up|register|auth|account)(\/|\.(m?[jt]sx?|vue|svelte|astro|dart|swift|kt|html?|py|rb|erb)$)/i,
  uploads: /(^|\/)uploads?(\/|\.(m?[jt]sx?|vue|svelte|dart|swift|kt)$)/i,
  community: /(^|\/)(comments?|forum|feed|community|chat)(\/|\.(m?[jt]sx?|vue|svelte|dart|swift|kt)$)/i,
};
// In an app that calls an AI model, a chat page is a chat with the AI, not
// with other people. So is a chat whose own code has an assistant's side of
// the conversation (an assistant driven some other way, like a CLI).
const COMMUNITY_NOT_CHAT = /(^|\/)(comments?|forum|feed|community)(\/|\.(m?[jt]sx?|vue|svelte|dart|swift|kt)$)/i;
const CHAT_FILE = /(^|\/)chats?(\/|\.(m?[jt]sx?|vue|svelte|dart|swift|kt)$)/i;
const ASSISTANT_SIDE = /\brole\s*[:=]+\s*['"]assistant['"]|['"]assistant['"]\s*[|:,;)\]]|\bassistant_(text|message|reply)\b/;
function assistantChat(root, paths) {
  if (!root) return false;
  let read = 0;
  for (const f of paths) {
    if (!CHAT_FILE.test(f) || !SOURCE.test(f) || read >= 40) continue;
    read++;
    try {
      const abs = path.join(root, f);
      if (fs.statSync(abs).size > 300_000) continue;
      if (ASSISTANT_SIDE.test(fs.readFileSync(abs, 'utf8'))) return true;
    } catch {}
  }
  return false;
}
const FILE_FOUND = {
  database: /(^|\/)(prisma\/schema\.prisma|drizzle\.config\.[jt]s|firestore\.rules|supabase\/migrations\/|db\/schema\.rb|db\/migrate\/|alembic\.ini)/,
};
// Words in the code that point at it.
const TEXT_HINTS = {
  payments: [
    [/checkout\.stripe\.com|buy\.stripe\.com/, 'a Stripe checkout link'],
    // Native in-app purchases, whose libraries aren't in a package list Liftoff
    // reads: StoreKit 2, the original StoreKit, RevenueCat's SDK, Play Billing.
    [/\bProduct\.products\s*\(\s*for\s*:|\bSKPaymentQueue\b|^\s*import\s+RevenueCat\b|\bPurchases\.configure\s*\(|com\.android\.billingclient/m, 'in-app purchase code'],
  ],
  uploads: [[/type=["']file["']/, 'a file picker']],
};
const SOURCE = /\.(m?[jt]sx?|vue|svelte|astro|dart|swift|kt|html?|py|rb|erb)$/i;
const SKIP = /(^|\/)(node_modules|\.git|\.next|dist|build|out|Pods|test|tests|__tests__|e2e|fixtures)\//;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Package names from package.json (and pubspec.yaml, requirements.txt,
// pyproject.toml, the Pipfile and the Gemfile) at the root and in each
// workspace app.
function packages(root, apps = []) {
  const names = new Set();
  for (const dir of [root, ...apps.map((a) => path.join(root, a.path))]) {
    const pkg = readJson(path.join(dir, 'package.json')) || {};
    for (const k of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })) names.add(k);
    let pubspec = '';
    try {
      pubspec = fs.readFileSync(path.join(dir, 'pubspec.yaml'), 'utf8');
    } catch {}
    for (const m of pubspec.matchAll(/^ {2}([a-z][a-z0-9_]*):/gm)) names.add(m[1]);
    for (const n of [...pythonPackages(dir), ...rubyGems(dir)]) names.add(n);
  }
  return [...names];
}

// Names people know, for the usual libraries; others show as the package name.
const LABEL = {
  stripe: 'Stripe', '@stripe/stripe-js': 'Stripe', '@stripe/react-stripe-js': 'Stripe', '@stripe/stripe-react-native': 'Stripe', 'react-native-purchases': 'RevenueCat', purchases_flutter: 'RevenueCat',
  '@clerk/nextjs': 'Clerk', '@clerk/clerk-react': 'Clerk', '@clerk/clerk-expo': 'Clerk', 'next-auth': 'NextAuth', 'better-auth': 'Better Auth', '@supabase/ssr': 'Supabase Auth',
  '@supabase/supabase-js': 'Supabase', supabase_flutter: 'Supabase', '@prisma/client': 'Prisma', prisma: 'Prisma', 'drizzle-orm': 'Drizzle', mongoose: 'MongoDB', mongodb: 'MongoDB', pg: 'Postgres', convex: 'Convex',
  resend: 'Resend', postmark: 'Postmark', nodemailer: 'Nodemailer', '@sendgrid/mail': 'SendGrid',
  openai: 'OpenAI', '@anthropic-ai/sdk': 'Anthropic', ai: 'The AI SDK', '@google/generative-ai': 'Gemini', '@google/genai': 'Gemini', langchain: 'LangChain', replicate: 'Replicate',
  uploadthing: 'UploadThing', '@vercel/blob': 'Vercel Blob', '@aws-sdk/client-s3': 'S3', cloudinary: 'Cloudinary', 'expo-image-picker': 'The image picker', 'expo-document-picker': 'The document picker', image_picker: 'The image picker',
  'stream-chat': 'Stream Chat', 'stream-chat-react': 'Stream Chat',
  devise: 'Devise', 'flask-login': 'Flask-Login', 'django-allauth': 'django-allauth', bcrypt: 'Password sign-in (bcrypt)', bcryptjs: 'Password sign-in (bcryptjs)', 'psycopg2': 'Postgres', 'psycopg2-binary': 'Postgres', psycopg: 'Postgres', sqlalchemy: 'SQLAlchemy', 'flask-sqlalchemy': 'SQLAlchemy', pymongo: 'MongoDB', anthropic: 'Anthropic', 'google-generativeai': 'Gemini', 'google-genai': 'Gemini', 'ruby-openai': 'OpenAI', sendgrid: 'SendGrid', 'sendgrid-ruby': 'SendGrid', carrierwave: 'CarrierWave',
};
const PROVIDER = { stripe: 'Stripe', revenuecat: 'RevenueCat', lemonsqueezy: 'Lemon Squeezy', paddle: 'Paddle', polar: 'Polar', paypal: 'PayPal' };
const found = (why) => ({ how: 'found', why });
const hint = (why) => ({ how: 'hint', why });

// What the code says about each feature, from a fresh scan of `root`.
// `files` are paths relative to the root (state.mjs's shallowFiles).
export function detectFeatures(detected, files = []) {
  const root = detected.root;
  const names = root ? packages(root, detected.apps || []) : [];
  const out = {};
  for (const id of FEATURE_IDS) {
    const lib = names.find((n) => (LIBS[id] || []).some((re) => re.test(n)));
    if (lib) out[id] = found(`${LABEL[lib] || lib} is in the code`);
  }
  const paths = files.map((f) => f.split(path.sep).join('/')).filter((f) => !SKIP.test(f));
  for (const [id, re] of Object.entries(FILE_FOUND)) {
    const f = !out[id] && paths.find((p) => re.test(p));
    if (f) out[id] = found(`${f} is in the code`);
  }
  // From what detect.mjs already knows (older scans keep only that).
  Object.assign(out, fromIntegrations(detected, out));
  for (const [id, re0] of Object.entries(FILE_HINTS)) {
    const re = id === 'community' && (out.ai || assistantChat(root, paths)) ? COMMUNITY_NOT_CHAT : re0;
    const f = !out[id] && paths.find((p) => re.test(p));
    if (f) out[id] = hint(`${f} is in the code`);
  }
  const textWanted = Object.keys(TEXT_HINTS).filter((id) => !out[id]);
  if (root && textWanted.length) {
    let read = 0;
    for (const f of paths) {
      if (!SOURCE.test(f) || read >= 600 || !textWanted.length) continue;
      let text = '';
      try {
        const abs = path.join(root, f);
        if (fs.statSync(abs).size > 300_000) continue;
        text = fs.readFileSync(abs, 'utf8');
      } catch {
        continue;
      }
      read++;
      for (const id of [...textWanted]) {
        const what = TEXT_HINTS[id].find(([re]) => re.test(text))?.[1];
        if (what) {
          out[id] = hint(`${what} is in ${f}`);
          textWanted.splice(textWanted.indexOf(id), 1);
        }
      }
    }
  }
  return out;
}

// Signals from detect.mjs's integrations, auth and payments.
function fromIntegrations(d, have = {}) {
  const i = d.integrations || {};
  const out = {};
  if (!have.payments && (d.payments || []).length) out.payments = found(`${PROVIDER[d.payments[0]] || d.payments[0]} is in the code`);
  if (!have.accounts && d.auth) out.accounts = found(`${{ clerk: 'Clerk', auth0: 'Auth0', nextAuth: 'NextAuth', firebaseAuth: 'Firebase Auth', supabaseAuth: 'Supabase Auth' }[d.auth] || d.auth} is in the code`);
  if (!have.database && i.supabase) out.database = found('Supabase is in the code');
  if (!have.email && (i.resend || i.postmark)) out.email = found(`${i.resend ? 'Resend' : 'Postmark'} is in the code`);
  // Supabase and Firebase do sign-in as well as data, and Firebase is often only data.
  if (!have.accounts && !out.accounts && (i.supabase || i.firebase)) out.accounts = hint(`${i.supabase ? 'Supabase' : 'Firebase'} is in the code, and apps usually sign people in with it`);
  if (!have.database && !out.database && i.firebase) out.database = hint('Firebase is in the code');
  return out;
}

// ---------- what the app does, all told ----------

// Steps whose progress means the app does it (Pilot set up payments, say),
// even before a rescan sees it in the code. A skipped step means nothing either way.
const STEPS_OF = { payments: ['payments', 'paywall', 'money-test'], accounts: ['auth'], database: ['database'], email: ['email'] };
const STEP_LABEL = { payments: 'Payments', paywall: 'Paywall', 'money-test': 'Purchase flow test', auth: 'Sign-in', database: 'Database', email: 'Email' };
function progressed(state, id) {
  return (STEPS_OF[id] || []).find((s) => {
    const st = state.steps?.[s];
    return st && (['done', 'running', 'blocked'].includes(st.status) || st.provider);
  });
}

const KEEP = new Set(FEATURES.filter((f) => f.keep).map((f) => f.id));
const CORE = new Set(FEATURES.filter((f) => f.core).map((f) => f.id));

// Hosted sign-in that keeps its own users and sends its own emails.
const HOSTED_AUTH = new Set(['clerk', 'auth0', 'firebaseAuth']);

// Who the app is for: { value: 'personal' | 'customers' | null, source:
// 'you' | 'scan' | null, why }. The owner's pick, else lib/purpose.mjs's
// guess from the code, else nobody knows yet.
export function audienceOf(state) {
  const said = state.profile?.audience;
  if (said && AUDIENCES[said]) return { value: said, source: 'you', why: null };
  const guess = state.profile?.purpose?.audience;
  if (guess?.value && AUDIENCES[guess.value]) return { value: guess.value, source: 'scan', why: guess.why || null };
  return { value: null, source: null, why: null };
}

// Each feature with whether it's on and why. Order matters: sign-in follows
// from payments, a database and email from sign-in.
export function resolveProfile(state) {
  const det = state.profile?.detected || fromIntegrations(state);
  const set = state.profile?.set || {};
  const web = (state.platforms || []).includes('web');
  const personal = audienceOf(state).value === 'personal';
  // A static site has no server of its own: sign-in or a database would be a service it adds.
  const staticSite = state.framework === 'Static site';
  const out = {};
  const pick = (id, implied = null, unneeded = null) => {
    const d = det[id] || {};
    const step = progressed(state, id);
    let r;
    if (typeof set[id] === 'boolean') r = { on: set[id], source: 'you', why: null };
    else if (d.how === 'found') r = { on: true, source: 'code', why: d.why };
    else if (step) r = { on: true, source: 'launch', why: `The ${STEP_LABEL[step]} step is under way` };
    else if (d.how === 'hint') r = { on: true, source: 'hint', why: d.why };
    else if (implied) r = { on: true, source: 'hint', why: implied };
    // What the code shows the app does without it (a shop's guest checkout).
    else if (unneeded) r = { on: false, source: 'scan', why: unneeded };
    // Not built yet isn't the same as not needed, but it isn't Liftoff's to
    // add: for an app for other people it suggests sign-in and a database,
    // and they stay out of the launch until the owner says yes.
    else if (KEEP.has(id) && !personal && !staticSite) r = { on: false, source: 'suggest', why: 'Most apps for other people need this' };
    // Left out, one tap from added: payments and email need evidence, and an
    // app just for its owner needs none of them.
    else if (CORE.has(id)) r = { on: false, source: 'maybe', why: personal ? 'Not in the code, and it’s just for you' : null };
    else r = { on: false, source: 'scan', why: null };
    // What the code shows, kept even when the owner says otherwise.
    r.inCode = d.how === 'found' ? d.why : null;
    // Liftoff's suggested answer, for the owner to take or change.
    r.suggest = r.source === 'you' ? null : r.on || r.source === 'suggest';
    out[id] = r;
  };
  pick('payments');
  // Only what's in the launch implies more; a suggestion implies nothing.
  const known = (id) => out[id].on;
  // A shop's one-time orders need no account: people check out as guests.
  const orders = state.profile?.sells === 'orders' && known('payments');
  pick('accounts', known('payments') && web && !orders ? 'Paying customers need an account to keep what they bought' : null, orders ? 'Sells one-time orders, and nothing in the code signs people in' : null);
  // Signing yourself in to your own app needs no user table or reset emails.
  const many = known('accounts') && !HOSTED_AUTH.has(state.auth) && !personal;
  pick('database', many ? 'Accounts need somewhere to keep each person’s data' : null);
  pick('email', many ? 'People who sign in need password reset emails' : null);
  pick('ai');
  pick('uploads');
  pick('community');
  return out;
}

// { payments: true, accounts: false, … }: what the launch covers.
// Two flags ride along, not listed as features: `orders` is true for an app
// whose payment code sells only one-time orders (subscription steps and
// checks, catalog.mjs `subscriptions`, leave its launch), and `personal` for
// an app just for its owner (catalog.mjs `audience`).
export function featuresOf(state) {
  const r = resolveProfile(state);
  const out = Object.fromEntries(FEATURE_IDS.map((id) => [id, r[id].on]));
  Object.defineProperty(out, 'orders', { value: r.payments.on && state.profile?.sells === 'orders', enumerable: false });
  return Object.defineProperty(out, 'personal', { value: audienceOf(state).value === 'personal', enumerable: false });
}

// Only what the code, the launch or the owner says the app does. Things that
// prove or sell something (the purchase test, Stripe's records) need this,
// so a Stripe key connected for another app doesn't pull this one in.
export function knownFeatures(state) {
  const r = resolveProfile(state);
  return Object.fromEntries(FEATURE_IDS.map((id) => [id, r[id].on]));
}

// How big the launch is: simple apps have no payments, sign-in or server
// data; complex ones do many things or ship to several platforms.
export function sizeOf(platforms = [], features = {}) {
  const on = FEATURE_IDS.filter((id) => features[id]).length;
  const weight = on + Math.max(0, platforms.length - 1);
  if (!features.payments && !features.accounts && !features.database && weight <= 1) return 'simple';
  return weight >= 5 ? 'complex' : 'standard';
}
export const SIZE_LABEL = { simple: 'Simple app', standard: 'Standard app', complex: 'Complex app' };

// "an AI chat, just for you": what the app looks like, in a few words.
export function looksLike(state, r = resolveProfile(state)) {
  const on = (id) => r[id].on;
  const p = state.platforms || [];
  const sells = state.profile?.sells;
  const kind = on('ai') && state.profile?.purpose?.chat ? 'an AI chat'
    : on('payments') && sells === 'orders' ? 'an online shop'
    : on('community') ? 'a community app'
    : on('payments') ? (sells === 'subscriptions' ? 'a subscription app' : 'a paid app')
    : on('ai') ? 'an AI app'
    : state.framework === 'Static site' ? 'a website'
    : !p.includes('web') && (p.includes('ios') || p.includes('android')) ? 'a mobile app'
    : 'an app';
  const who = AUDIENCES[audienceOf(state).value];
  return who ? `${kind}, ${who.words}` : kind;
}

// What the Flight Board and the launch plan show.
// Whether a phone app that can also build for the web (Expo, React Native,
// Flutter: state.web from lib/detect.mjs) is launched on the web too. The
// owner's answer wins; else a web deploy in the code, a live address or a
// finished deploy step says yes. Null for apps where it isn't a question.
export function webOf(state) {
  if (!state?.web) return null;
  const why = state.web.why
    || (state.liveUrl ? 'It has a live web address' : state.steps?.hosting?.status === 'done' ? 'Its deploy step is done' : null);
  const suggest = !!why;
  const pick = state.profile?.web;
  if (typeof pick === 'boolean') return { on: pick, source: 'you', suggest, why: why || 'Nothing in the code deploys it to the web' };
  return { on: suggest, source: state.web.why ? 'code' : why ? 'live' : 'scan', suggest, why: why || 'Nothing in the code deploys it to the web' };
}

export function profileView(state) {
  const r = resolveProfile(state);
  const features = Object.fromEntries(FEATURE_IDS.map((id) => [id, r[id].on]));
  const size = sizeOf(state.platforms || [], features);
  const aud = audienceOf(state);
  return {
    size,
    sizeLabel: SIZE_LABEL[size],
    confirmedAt: state.profile?.confirmedAt || null,
    // Who it's for: the owner's pick or Liftoff's guess (source 'scan'), with why.
    audience: { ...aud, label: AUDIENCES[aud.value]?.short || null },
    // A phone app that can also build for the web: on the web too, or not (webOf).
    web: webOf(state),
    looksLike: looksLike(state, r),
    // `suggest` is Liftoff's answer for one the owner hasn't answered (source isn't 'you').
    features: FEATURES.map((f) => ({ id: f.id, label: f.label, hint: f.hint, on: r[f.id].on, source: r[f.id].source, why: r[f.id].why, inCode: r[f.id].inCode, suggest: r[f.id].suggest })),
    // Suggested, though nothing in the code does it yet: out of the launch until the owner says yes.
    suggested: FEATURE_IDS.filter((id) => r[id].source === 'suggest'),
    // Left out because nothing shows the app needs it; one tap adds it.
    maybe: FEATURE_IDS.filter((id) => r[id].source === 'maybe'),
    // Things the code has that the owner says the app doesn't do. A launch
    // report says so, so turning payments off can't quietly skip its checks.
    overridden: FEATURE_IDS.filter((id) => r[id].source === 'you' && !r[id].on && r[id].inCode),
  };
}

// "takes payments, signs people in and sends email"
export function describe(features, { negative = false, or = false } = {}) {
  const words = FEATURES.filter((f) => (negative ? !features[f.id] : features[f.id])).map((f) => (negative ? f.doesnt : f.does));
  if (words.length <= 1) return words[0] || '';
  return `${words.slice(0, -1).join(', ')} ${or ? 'or' : 'and'} ${words.at(-1)}`;
}
