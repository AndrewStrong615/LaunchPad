// Checks Liftoff proves by reading the app's code: free, local, and run on
// every Verify against the copy Liftoff has (Rescan brings it up to date).
// They look for the thing itself (a rate limiter, a call that deletes the
// account, a moderation API) with patterns, not a parser, so each result
// names the file it found, or says what it looked for.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { count, fail, json, listOf, once, pass, repoOf, skip, supabaseRef } from './check-kit.mjs';
import { scanSecrets } from './scan.mjs';
import { lightlyRead } from './detect.mjs';
import { codeOnly } from './money.mjs';

const first = (files, n = 3) => `${files.slice(0, n).join(', ')}${files.length > n ? ` (+${files.length - n} more)` : ''}`;
const SDK_NAMES = (repo, list) => [...new Set(list.filter(([re]) => repo.has(re)).map(([, name]) => name))];

// ---------- found in the code ----------

const PAY_SDKS = [
  [/^(stripe|@stripe\/(stripe-js|react-stripe-js|stripe-react-native))$/, 'Stripe'],
  [/^@paddle\/(paddle-js|paddle-node-sdk)$/, 'Paddle'],
  [/^@polar-sh\/[\w-]+$/, 'Polar'],
  [/^@lemonsqueezy\/lemonsqueezy\.js$/, 'Lemon Squeezy'],
  [/^(@paypal\/[\w-]+|paypal-rest-sdk)$/, 'PayPal'],
  [/^react-native-purchases(-ui)?$/, 'RevenueCat'],
  [/^(expo-iap|react-native-iap|expo-in-app-purchases)$/, 'in-app purchases'],
];
const PAY_IN_CODE = [
  [/\bbuy\.stripe\.com\/|checkout\.stripe\.com/, 'Stripe Payment Links'],
  [/\bwww\.paypal\.com\/sdk\/js\b/, 'PayPal'],
  [/^\s*import\s+(StoreKit|RevenueCat)\b|\bpurchases_flutter\b|\bin_app_purchase\b|com\.android\.billingclient/m, 'in-app purchases'],
];

const ANALYTICS = [
  [/^posthog-(js|node|react-native)$|^@posthog\//, 'PostHog'],
  [/^@vercel\/analytics$/, 'Vercel Analytics'],
  [/^(plausible-tracker|next-plausible|@plausible-analytics\/[\w-]+)$/, 'Plausible'],
  [/^(react-ga4|react-ga|vue-gtag|@next\/third-parties|@analytics\/google-analytics)$/, 'Google Analytics'],
  [/^(fathom-client|@fathom-analytics\/[\w-]+)$/, 'Fathom'],
  [/^(mixpanel-browser|mixpanel-react-native|mixpanel)$/, 'Mixpanel'],
  [/^@amplitude\//, 'Amplitude'],
  [/^@segment\/|^analytics-node$/, 'Segment'],
  [/^@react-native-firebase\/analytics$/, 'Firebase Analytics'],
  [/^@aptabase\//, 'Aptabase'],
  [/^@openpanel\//, 'OpenPanel'],
  [/^@umami\//, 'Umami'],
  [/^pirsch-sdk$/, 'Pirsch'],
];
// Analytics added with a script tag rather than a package.
export const ANALYTICS_TAGS = [
  [/googletagmanager\.com\/(gtag|gtm)|gtag\(\s*['"]config/, 'Google Analytics'],
  [/plausible\.io\/js\//, 'Plausible'],
  [/cloud\.umami\.is|umami[\w.-]*\/script\.js|data-website-id=/, 'Umami'],
  [/cdn\.usefathom\.com/, 'Fathom'],
  [/simpleanalyticscdn\.com/, 'Simple Analytics'],
  [/static\.cloudflareinsights\.com/, 'Cloudflare Web Analytics'],
  [/\b(us|eu)(-assets)?\.i\.posthog\.com|app\.posthog\.com\/static|posthog\.init\(/, 'PostHog'],
  [/cdn\.mxpnl\.com|mixpanel\.init\(/, 'Mixpanel'],
  [/cdn\.segment\.com/, 'Segment'],
  [/\/_vercel\/insights\/script\.js/, 'Vercel Analytics'],
  [/\bgetAnalytics\s*\(/, 'Firebase Analytics'],
  [/matomo\.(js|php)/, 'Matomo'],
];

function onPush(text) {
  const lines = String(text).split('\n');
  const i = lines.findIndex((l) => /^["']?(on|true)["']?\s*:/.test(l));
  if (i < 0) return false;
  const block = [lines[i].replace(/^["']?(on|true)["']?\s*:/, '')];
  for (const l of lines.slice(i + 1)) {
    if (/^\S/.test(l)) break;
    block.push(l);
  }
  return /\b(push|pull_request|pull_request_target)\b/.test(block.join('\n'));
}

// ---------- AI ----------

const AI_SDK = /(?:from\s+|require\s*\(\s*|import\s*\(\s*)['"](openai|@anthropic-ai\/sdk|@google\/generative-ai|@google\/genai|groq-sdk|@mistralai\/mistralai|cohere-ai|replicate|together-ai|ollama|@huggingface\/inference|@fal-ai\/[\w-]+|@ai-sdk\/(?!react|vue|svelte|ui-utils|rsc)[\w-]+|@langchain\/(?!core)[\w-]+)['"]/;
const AI_HOSTS = /api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.groq\.com|api\.mistral\.ai|api\.replicate\.com|openrouter\.ai\/api|api\.together\.xyz|api\.deepseek\.com|api\.x\.ai\//;
const AI_CORE = /(?:from\s+|require\s*\(\s*)['"]ai['"]/;
const AI_PUBLIC_KEY = /\b(NEXT_PUBLIC|EXPO_PUBLIC|VITE|PUBLIC|REACT_APP|NUXT_PUBLIC|GATSBY)_[A-Z0-9_]*(OPENAI|ANTHROPIC|CLAUDE|GEMINI|GOOGLE_AI|GENAI|GROQ|MISTRAL|REPLICATE|OPENROUTER|COHERE|DEEPSEEK|XAI|TOGETHER|HUGGINGFACE)[A-Z0-9_]*\b/;
const BROWSER_OK = /dangerouslyAllowBrowser\s*:\s*true/;
const LIMITER = /rate.?limit|ratelimit|limiter|throttl|quota|\bcredits?\b|usage_?(count|limit)|usage(Count|Limit)|max_?requests|requests_?per|daily_?limit|dailyLimit|per_?user_?limit/i;
const HANDLES = /\btry\s*\{|\.catch\s*\(|\bonError\s*[:(]|\bcatch\s*\(/;
const TIMED = /timeout|AbortSignal|abortSignal|\bsignal\s*:|maxRetries|export\s+const\s+maxDuration|maxDuration\s*:|withTimeout|Promise\.race/i;

// A cap on how long a reply can be, which caps what one AI call costs, or a
// cap on the cost itself (an agent session's budget).
const REPLY_CAP = /\bmax_?tokens\b|\bmaxTokens\b|max_output_tokens|maxOutputTokens|max_completion_tokens|maxCompletionTokens|max_new_tokens|num_predict|maxOutputTokenCount|\bmax_list_cost\b/;
// Something that keeps an app just for you private: a sign-in library, or a
// password, a token or a session checked before the app answers.
// A build that bundles or minifies, so crash reports need source maps.
const BUNDLES = /\b(vite|webpack|esbuild|rollup|parcel|tsc|terser|uglifyjs|babel|next|astro|nuxt|svelte-kit|remix|gatsby|react-scripts|tsup|bun build)\b/i;
const BUNDLER_CONFIG = /(^|\/)(vite|webpack|rollup|esbuild|parcel|astro|svelte|next|nuxt|tsup)\.config\.[cm]?[jt]s$|(^|\/)\.parcelrc$|(^|\/)tsconfig\.json$/;
const LOCK_LIBS = /^(@clerk\/[\w-]+|@auth0\/[\w-]+|next-auth|@auth\/core|better-auth|lucia|@kinde-oss\/[\w-]+|@supabase\/(ssr|auth-helpers-[\w-]+)|express-basic-auth|basic-auth|http-auth|koa-basic-auth|@hono\/basic-auth|passport|iron-session|@workos-inc\/[\w-]+|@stackframe\/[\w-]+|@logto\/[\w-]+)$/;
// The code that checks: Basic auth, a header or cookie it reads, a password
// or passphrase compared on the server (bcrypt, argon2), a signed session
// cookie, or a sign-in service's own calls.
const LOCK_CODE = /www-authenticate|\bbasicAuth\s*\(|\bbasic_auth\b|\bbcrypt(js)?\.compare(Sync)?\s*\(|\bargon2\.verify\s*\(|\bunsignCookie\s*\(|(headers?\.get\s*\(\s*|headers?\s*\[\s*)['"](authorization|x-api-key|x-access-key|x-password)['"]|cookies\(\)\.get\(\s*['"][\w-]*(auth|pass|session|token)[\w-]*['"]|\.auth\.(getUser|getSession|signIn\w*)\s*\(|\bonAuthStateChanged\s*\(|\bsignInWith(Popup|Redirect|EmailAndPassword)\s*\(/i;
// Weaker: a password or passphrase setting the server reads. Looked for only
// when none of the above is there, so the proof points at the check itself.
const LOCK_SECRET = /process\.env\.[A-Z0-9_]*(PASSWORD|PASSPHRASE|PASSCODE|ACCESS_(TOKEN|CODE)|AUTH_TOKEN)\b|\b[A-Z0-9_]*PASSPHRASE(_HASH)?\b/;
const PUBLIC_PASSWORD = /\b(NEXT_PUBLIC|EXPO_PUBLIC|VITE|PUBLIC|REACT_APP|NUXT_PUBLIC|GATSBY)_[A-Z0-9_]*(PASSWORD|PASSCODE|PIN)\b/;
// A live site that wants a password: Basic auth, or a redirect to sign in
// (the host's own lock, such as Vercel's or Cloudflare Access).
const SIGN_IN_PAGE = /login|log-in|sign-?in|auth|sso|vercel\.com|cloudflareaccess\.com/i;

// Server files that call an AI model.
function aiFiles(repo) {
  return [...repo.src.keys()].filter((f) => repo.kind(f) !== 'client' && (AI_SDK.test(repo.src.get(f)) || AI_HOSTS.test(repo.src.get(f)) || AI_CORE.test(repo.src.get(f))));
}
// A script someone runs by hand (a shebang line, a scripts/ or bin/ folder)
// that answers nobody: no server, no bot, and no other code imports it. Its
// AI calls are the owner's own, so there's no visitor to limit.
const RUN_BY_HAND = /(^|\/)(scripts?|bin)\//;
const ANSWERS = /\.listen\s*\(|createServer\s*\(|\b(Bun|Deno)\.serve\s*\(|(?<!\bprocess)\.(on|command|hears|action)\s*\(|\b(app|router|server|api|bot)\.\w+\s*\(|export\s+(default|async\s+function|const)\b|['"](discord\.js|telegraf|grammy|@slack\/bolt|node-telegram-bot-api|whatsapp-web\.js|twilio)['"]/;
function byHand(repo, f) {
  const text = repo.src.get(f) || '';
  if (repo.kind(f) === 'server' || !(/^#!/.test(text) || RUN_BY_HAND.test(f)) || ANSWERS.test(text)) return false;
  return ![...repo.src.keys()].some((g) => g !== f && repo.imports(g).includes(f));
}
// AI calls other people can set off.
const aiForOthers = (repo) => aiFiles(repo).filter((f) => !byHand(repo, f));
// A request to a model, rather than setting up a client or an agent.
const AI_ASKS = /\.(messages|completions|responses|sessions|images|speech|transcriptions|embeddings|models|chat)\.(create|stream|parse|generate\w*|send)\s*\(|\.(generateContent\w*|invoke|run|chat|complete|generate)\s*\(|\b(generateText|streamText|generateObject|streamObject)\s*\(|\bfetch\s*\(/;
// A file, or one it imports, matches.
const nearby = (repo, f, re) => re.test(repo.src.get(f) || '') || repo.imports(f).some((g) => re.test(repo.src.get(g) || ''));
const middleware = (repo, re) => repo.find(re, { only: /(^|\/)(src\/)?middleware\.[cm]?[jt]s$/ });
// The line that uses a limit, not the one importing it.
const usesOf = (re) => new RegExp(`^(?!\\s*(import\\b|export\\s+\\*|(const|let|var)\\s+[\\w{}\\s,]+=\\s*require\\(|//|\\*)).*(${re.source})`, 'i');
// The first line where the code matches, not only the words inside a string.
function usedAt(repo, f, re) {
  const seen = (repo.bare ||= new Map());
  if (!seen.has(f)) seen.set(f, codeOnly(repo.src.get(f) || '', { strings: false }).split('\n'));
  const i = seen.get(f).findIndex((l) => re.test(l));
  return i < 0 ? null : `${f}:${i + 1}`;
}
// Where the limit on an AI call (or an email) is, as "file:line", or null: in
// the file, in one it imports, or in every file that uses it (the routes in
// front of a shared lib/ai.ts). Code that limits comes before a text that
// only mentions it.
export function limitAt(repo, f, limiter) {
  const uses = usesOf(limiter);
  const near = (g) => [g, ...repo.imports(g)];
  const inCode = (g) => near(g).map((x) => usedAt(repo, x, uses)).find(Boolean);
  const own = inCode(f);
  if (own) return own;
  const users = [...repo.src.keys()].filter((g) => g !== f && repo.imports(g).includes(f));
  const theirs = users.map(inCode);
  if (theirs.length && theirs.every(Boolean)) return theirs[0];
  const g = near(f).find((x) => limiter.test(repo.src.get(x) || ''));
  return g ? theirs.find(Boolean) || repo.where(g, uses) : null;
}

// ---------- uploads ----------

const UPLOAD = /\bmulter\b|\bbusboy\b|\bformidable\b|createUploadthing|uploadthing|\.storage\s*\.from\([^)]*\)\s*\.upload\s*\(|\.upload\s*\(\s*[^,)]+,\s*(file|blob|body|buffer)\b|\buploadBytes(Resumable)?\s*\(|PutObjectCommand|createPresignedPost|createSignedUploadUrl|from\s+['"]@vercel\/blob(\/client)?['"]|\bhandleUpload\s*\(|type\s*=\s*["']file["']|type\s*:\s*["']file["']|launchImageLibraryAsync|DocumentPicker\.getDocumentAsync|cloudinary|@uploadcare|filepond|react-dropzone|useDropzone/;
const SIZE_LIMIT = /max_?(File)?_?Size|maxFileSize|fileSizeLimit|file_size_limit|maximumSizeInBytes|maxSizeBytes|limits\s*:\s*\{[^}]*fileSize|\.size\s*[<>]=?|\bsize\s*>\s*\d|MAX_[A-Z_]*(SIZE|BYTES)|bodySizeLimit|content-length-range|contentLengthRange|maxContentLength|maxBodyLength|maxSize\s*:/i;
const TYPE_LIMIT = /\baccept\s*[=:]\s*["'{]|allowedMimeTypes|allowed_mime_types|allowedContentTypes|acceptedFileTypes|fileFilter|\bmime_?type\b|mimeType|mimetype|file\.type\b|contentType\s*\.startsWith|\b(image|video|audio|pdf|text|blob)\s*:\s*\{\s*maxFileSize|mediaTypes\s*:|MediaTypeOptions/;
const PUBLIC_UPLOAD = /createBucket\([^)]*public\s*:\s*true|ACL\s*:\s*['"]public-read|predefinedAcl\s*:\s*['"]publicRead|\.makePublic\s*\(|allUsers|insert\s+into\s+storage\.buckets[^;]*\btrue\b/i;
// Buckets meant to be seen by anyone: profile pictures, logos, public assets.
const SHAREABLE = /avatar|profile[-_]?(pic|photo|image)|logo|public|assets?|og[-_]?image|cover|banner|thumbnail|static/i;

// ---------- what people post ----------

const REPORT = /report(ed)?[_-]?(post|content|comment|user|message|abuse|reason|review)s?\b|report(Post|User|Content|Comment|Message|Abuse|Review)\b|flag(ged)?[_-]?(post|content|comment)|\b(from|table)\s*\(\s*['"](reports|content_reports|post_reports|flags)['"]|create\s+table\s+(if\s+not\s+exists\s+)?["'`]?(public\.)?["'`]?(reports|content_reports|post_reports|flags)\b|model\s+(Report|Flag)\b|\/api\/reports?\b/i;
const BLOCK = /block(ed)?[_-]?(user|account|member)s?\b|block(User|Account|Member)\b|\b(from|table)\s*\(\s*['"](blocks|blocked_users|user_blocks)['"]|create\s+table\s+(if\s+not\s+exists\s+)?["'`]?(public\.)?["'`]?(blocks|blocked_users|user_blocks)\b|model\s+Block\b|\/api\/block\b|mute(User|d_?users)\b/i;
const MODERATE = /moderations\.create|omni-moderation|text-moderation|\bmoderat(e|ion)\b|perspectiveapi|commentanalyzer\.googleapis|bad-words|leo-profanity|\bobscenity\b|profanity|toxicity|detectModerationLabels|DetectModerationLabels|sightengine|thehive\.ai|webpurify|content[_-]?filter|isFlagged/i;
const REMOVE = /(delete|remove|hide|takedown|take_down)[_-]?(post|comment|content|message|thread|review)s?\b|(delete|remove|hide)(Post|Comment|Content|Message|Thread|Review)\b|\bis_?(hidden|removed)\b|removed_at|hidden_at/i;
const BAN = /\bban(ned|User|Account|_user|_account|ned_at|ned_until)?\b|is_?banned|ban_?duration|suspend(ed|User|_user|Account)\b|\bis_?suspended\b|\.users\.(ban|lock)User/i;

// ---------- the rest ----------

const DELETES_USER = /auth\.admin\.deleteUser\s*\(|\.users\.deleteUser\s*\(|\bdeleteUser\s*\(|\.deleteUser\s*\(|\.user\.delete\s*\(|\bdelete\s+from\s+(auth\.)?users\b|\.from\(\s*['"](users|profiles|accounts)['"]\s*\)\s*\.delete\s*\(|deleteUser\s*:\s*\{\s*enabled\s*:\s*true|\bdelete_?account\b|deleteAccount|delete-account|deleteMyAccount|delete_user/i;
const FEEDBACK = /feedback|canny\.io|featurebase|userback|usersnap|feedbackIntegration|tally\.so|typeform|frill\.co|nolt\.io|upvoty|sleekplan|uservoice|crisp\.chat|intercom|tawk\.to|zendesk|helpscout/i;
const SOURCEMAPS = /withSentryConfig|sentryVitePlugin|sentryWebpackPlugin|sentryEsbuildPlugin|sentryRollupPlugin|@sentry\/(vite|webpack|esbuild|rollup)-plugin|sentry-cli\s+(sourcemaps|releases\s+files|debug-files|upload-dif|upload-dsym)|@sentry\/react-native\/expo|sentry-expo|@sentry\/nuxt|sentrySvelteKit|@sentry\/sveltekit|@sentry\/astro|getsentry\/action-release|upload_symbols_to_sentry|sentry_upload_dif|sentry_debug_files_upload|SentryAndroidGradlePlugin|io\.sentry\.android\.gradle/;
const RESTORE = /restorePurchases|restoreTransactions|Purchases\.restore|AppStore\.sync\s*\(|getAvailablePurchases|restoreCompletedTransactions|queryPurchaseHistory|queryPurchasesAsync|presentPaywall|RevenueCatUI|presentCustomerCenter|getPurchaseHistory/;
const SOCIAL = /provider\s*:\s*['"](google|facebook|github|twitter|discord|x|linkedin|azure)['"]|GoogleSignin|@react-native-google-signin|expo-auth-session\/providers\/(google|facebook)|GoogleAuthProvider|FacebookAuthProvider|GithubAuthProvider|oauth_(google|facebook|github|discord|twitter|linkedin)|signInWithGoogle|signInWithFacebook|google_sign_in|flutter_facebook_auth/;
const APPLE = /expo-apple-authentication|AppleAuthentication|@invertase\/react-native-apple-authentication|ASAuthorizationAppleIDProvider|SignInWithAppleButton|sign_in_with_apple|provider\s*:\s*['"]apple['"]|oauth_apple|OAuthProvider\(\s*['"]apple\.com|signInWithApple|AppleAuthProvider|usesAppleSignIn/;
const REVIEW = /expo-store-review|StoreReview\.requestReview|\brequestReview\s*\(|SKStoreReviewController|AppStore\.requestReview|ReviewManagerFactory|react-native-in-app-review|\bInAppReview\b|in_app_review|requestReviewFlow/;
const VERSIONING = /"autoIncrement"\s*:\s*(true|"(buildNumber|versionCode|version)")|increment_build_number|increment_version_code|latest_testflight_build_number|google_play_track_version_codes|agvtool\s+(new-version|next-version)|--build-number|CFBundleVersion[^\n]*\$\{?\{?\s*(github\.run_number|env\.|BUILD_NUMBER)|versionCode\s*(=\s*)?[^\n]*(System\.getenv|findProperty|providers\.|run_number|BUILD_NUMBER)|(buildNumber|versionCode)\s*:\s*[^\n,]*process\.env/;
// How to bump build numbers, per framework.
const BUMP_HOW = {
  Expo: 'turn on autoIncrement in eas.json',
  Flutter: 'pass --build-number to flutter build in CI, or bump the +number in pubspec.yaml’s version each release',
  native: 'bump them in CI, with fastlane’s increment_build_number or the CI run number',
};

// .env files with real values, which belong in the host and CI, not the repo.
const ENV_FILES = ['.env', '.env.local', '.env.production', '.env.prod', '.env.development', '.env.staging'];
const SECRET_REF = /\$\{\{\s*secrets\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

function committedEnv(ctx, repo) {
  const present = ENV_FILES.filter((f) => repo.exists(f));
  if (!present.length) return [];
  if (repo.exists('.git')) {
    try {
      const out = execFileSync('git', ['-C', ctx.root, 'ls-files', '--', ...present], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      return out ? out.split('\n') : [];
    } catch {}
  }
  // A copy of a GitHub repo holds what was pushed; a zip holds whatever was
  // in the folder, so there .gitignore decides.
  if (ctx.state?.source?.type === 'github') return present;
  const ignore = repo.read('.gitignore');
  return present.filter((f) => !new RegExp(`(^|\\n)\\s*(/?\\.env\\*?|/?\\.env\\.\\*|/?${f.replace(/\./g, '\\.')})\\s*($|\\n)`).test(ignore));
}

export const CODE_CHECKS = {
  'pay-sdk'(ctx) {
    const repo = repoOf(ctx);
    const i = ctx.state?.integrations || {};
    const names = SDK_NAMES(repo, PAY_SDKS);
    for (const [re, name] of PAY_IN_CODE) if (!names.includes(name) && repo.find(re).length) names.push(name);
    if (!names.length && (i.stripe || i.revenuecat || i.paddle || i.polar || i.lemonsqueezy || i.paypal)) names.push('payments');
    return names.length ? pass('pay-sdk', `${listOf(names)} in the code`) : fail('pay-sdk', 'no payments SDK in the code yet');
  },

  'ana-sdk'(ctx) {
    const repo = repoOf(ctx);
    const names = SDK_NAMES(repo, ANALYTICS);
    for (const [re, name] of ANALYTICS_TAGS) if (!names.includes(name) && repo.find(re).length) names.push(name);
    return names.length ? pass('ana-sdk', `${listOf(names)} in the code`) : fail('ana-sdk', 'no analytics in the code yet');
  },

  // A CI workflow that runs on pushes, and, with GitHub connected, has run on one.
  async 'ci-workflow'(ctx) {
    const repo = repoOf(ctx);
    const flows = repo.workflows();
    if (!flows.length) return fail('ci-workflow', 'no CI workflow in .github/workflows yet');
    const gh = flows.filter(([f]) => f.startsWith('.github/'));
    const other = flows.filter(([f]) => !f.startsWith('.github/'));
    const onPushes = gh.filter(([, t]) => onPush(t)).map(([f]) => f);
    if (!onPushes.length && !other.length) return fail('ci-workflow', `${first(gh.map(([f]) => f))} ${gh.length === 1 ? "doesn't" : "don't"} run on push`);
    const where = onPushes[0] || other[0][0];
    if (onPushes.length && ctx.env.GITHUB_TOKEN && ctx.repo) {
      try {
        const r = await json(ctx, `https://api.github.com/repos/${ctx.repo}/actions/runs?event=push&per_page=1`, { authorization: `Bearer ${ctx.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json' });
        if (!r.total_count) return fail('ci-workflow', `${where} hasn't run on a push yet`);
        return pass('ci-workflow', `${where} runs on every push (${count(r.total_count, 'run')} so far)`);
      } catch {}
    }
    return pass('ci-workflow', `${where} runs on every push`);
  },

  'auth-delete'(ctx) {
    const repo = repoOf(ctx);
    const found = repo.find(DELETES_USER, { side: '!client' });
    if (found.length) return pass('auth-delete', `server code deletes the account (${repo.where(found[0], DELETES_USER)})`);
    const client = repo.find(DELETES_USER, { side: 'client' });
    return fail('auth-delete', client.length ? `only the app asks to delete the account (${first(client, 1)}): nothing on the server removes the data` : 'nothing on the server deletes an account');
  },

  'ai-server'(ctx) {
    const repo = repoOf(ctx);
    const exposed = [
      ...repo.find(AI_SDK, { side: 'client' }).map((f) => `${f} calls the AI from the app`),
      ...repo.find(AI_HOSTS, { side: 'client' }).map((f) => `${f} calls the AI from the app`),
      ...repo.find(BROWSER_OK).map((f) => `${f} lets the browser call the AI`),
      ...repo.find(AI_PUBLIC_KEY).map((f) => `${f} puts an AI key in a public variable`),
    ];
    if (exposed.length) return fail('ai-server', [...new Set(exposed)].slice(0, 3).join('; '));
    const calls = aiFiles(repo);
    if (!calls.length) return skip('ai-server', 'no AI calls in the code yet');
    return pass('ai-server', `AI calls run on the server only (${first(calls, 2)})`);
  },

  'ai-limits'(ctx) {
    const repo = repoOf(ctx);
    const calls = aiForOthers(repo);
    if (!calls.length) return skip('ai-limits', aiFiles(repo).length ? 'the only AI calls are in scripts you run yourself' : 'no AI calls in the code yet');
    const mw = middleware(repo, LIMITER);
    const open = calls.filter((f) => !limitAt(repo, f, LIMITER));
    if (!open.length || mw.length) return pass('ai-limits', `AI calls check a limit (${mw[0] || limitAt(repo, calls[0], LIMITER)})`);
    return fail('ai-limits', `no per-person limit found in ${first(open, 2)}`);
  },

  // Each AI call caps its reply, so one request (or a loop of them) can't
  // run up a big bill.
  'ai-cap'(ctx) {
    const repo = repoOf(ctx);
    // A script that sets up a client or an agent and asks it nothing has no reply to cap.
    const calls = aiFiles(repo).filter((f) => AI_ASKS.test(repo.src.get(f)) || !byHand(repo, f));
    if (!calls.length) return skip('ai-cap', 'no AI calls in the code yet');
    const open = calls.filter((f) => !nearby(repo, f, REPLY_CAP));
    if (open.length) return fail('ai-cap', `no reply length cap (max_tokens or maxOutputTokens) in ${first(open, 2)}`);
    const f = calls.find((x) => REPLY_CAP.test(repo.src.get(x) || '')) || repo.imports(calls[0]).find((x) => REPLY_CAP.test(repo.src.get(x) || '')) || calls[0];
    return pass('ai-cap', `AI calls cap the reply length (${repo.where(f, REPLY_CAP)})`);
  },

  // An app just for its owner, on the web: only they can open it, so the
  // address alone doesn't let anyone spend their AI credits or read their data.
  async 'ai-lock'(ctx) {
    const repo = repoOf(ctx);
    const exposed = repo.find(PUBLIC_PASSWORD);
    if (exposed.length) return fail('ai-lock', `the password is in a public variable (${repo.where(exposed[0], PUBLIC_PASSWORD)}), so anyone can read it in the browser`);
    const lib = repo.depsMatching(LOCK_LIBS)[0];
    if (lib) return pass('ai-lock', `${lib} signs you in`);
    for (const re of [LOCK_CODE, LOCK_SECRET]) {
      const code = repo.find(re, { side: '!client' });
      if (code.length) return pass('ai-lock', `${repo.where(code[0], re)} checks who's asking before the app answers`);
    }
    // Python and Ruby code isn't read for a lock, but the live site still answers.
    const lang = lightlyRead(ctx.state?.framework);
    if (lang && !ctx.liveUrl) return skip('ai-lock', `Liftoff can't read this in ${lang} code yet: add the live address, or check it yourself`);
    if (ctx.liveUrl) {
      try {
        const res = await ctx.fetch(ctx.liveUrl, { redirect: 'manual', signal: AbortSignal.timeout(ctx.timeout) });
        const to = res.headers?.get?.('location') || '';
        if (res.status === 401 || res.status === 403) return pass('ai-lock', `the live site asks for a password (it answered ${res.status})`);
        if (res.status >= 300 && res.status < 400 && SIGN_IN_PAGE.test(to)) return pass('ai-lock', 'the live site sends visitors to sign in first');
        if (res.ok) return fail('ai-lock', 'the live site opens for anyone, and nothing in the code asks for a password');
      } catch {}
    }
    return fail('ai-lock', 'nothing in the code asks for a password or sign-in, so anyone with the link could use it');
  },

  'ai-errors'(ctx) {
    const repo = repoOf(ctx);
    const calls = aiFiles(repo);
    if (!calls.length) return skip('ai-errors', 'no AI calls in the code yet');
    const unhandled = calls.filter((f) => !nearby(repo, f, HANDLES));
    const untimed = calls.filter((f) => !nearby(repo, f, TIMED));
    if (!unhandled.length && !untimed.length) return pass('ai-errors', `AI calls handle errors and have a time limit (${first(calls, 2)})`);
    return fail('ai-errors', [unhandled.length && `${first(unhandled, 2)} doesn't catch AI errors`, untimed.length && `${first(untimed, 2)} has no time limit`].filter(Boolean).join('; '));
  },

  async 'up-limits'(ctx) {
    const repo = repoOf(ctx);
    const files = repo.find(UPLOAD);
    const buckets = await storageBuckets(ctx);
    if (buckets?.length && buckets.every((b) => b.file_size_limit && b.allowed_mime_types?.length)) return pass('up-limits', `every storage bucket has a size and file type limit (${count(buckets.length, 'bucket')})`);
    if (!files.length && !buckets?.length) return skip('up-limits', 'no upload code in the app yet');
    const noSize = files.filter((f) => !nearby(repo, f, SIZE_LIMIT));
    const noType = files.filter((f) => !nearby(repo, f, TYPE_LIMIT));
    if (files.length && !noSize.length && !noType.length) return pass('up-limits', `uploads check size and file type (${first(files, 2)})`);
    const open = buckets?.filter((b) => !b.file_size_limit || !b.allowed_mime_types?.length).map((b) => b.id) || [];
    return fail('up-limits', [noSize.length && `${first(noSize, 2)} has no size limit`, noType.length && `${first(noType, 2)} doesn't check the file type`, open.length && `bucket ${first(open, 2)} has no limits`].filter(Boolean).join('; ') || 'uploads have no size or type limit');
  },

  async 'up-private'(ctx) {
    const repo = repoOf(ctx);
    const buckets = await storageBuckets(ctx);
    const files = repo.find(UPLOAD);
    if (!files.length && !buckets?.length) return skip('up-private', 'no upload code in the app yet');
    const openBuckets = (buckets || []).filter((b) => b.public && !SHAREABLE.test(b.id || b.name || '')).map((b) => b.id || b.name);
    if (openBuckets.length) return fail('up-private', `bucket ${first(openBuckets, 2)} is public: anyone with a link can open its files`);
    const lines = [];
    for (const f of repo.find(PUBLIC_UPLOAD)) {
      for (const [n, l] of (repo.src.get(f) || '').split('\n').entries()) if (PUBLIC_UPLOAD.test(l) && !SHAREABLE.test(l.replace(PUBLIC_UPLOAD, ''))) lines.push(`${f}:${n + 1}`);
    }
    if (lines.length) return fail('up-private', `${first(lines, 2)} makes uploads public`);
    return pass('up-private', buckets?.length ? `${count(buckets.length, 'storage bucket')}, none public except shared images` : 'no public buckets or public-read uploads in the code');
  },

  'ugc-report'(ctx) {
    const repo = repoOf(ctx);
    const report = repo.find(REPORT);
    const block = repo.find(BLOCK);
    if (report.length && block.length) return pass('ugc-report', `report (${first(report, 1)}) and block (${first(block, 1)}) are in the code`);
    return fail('ugc-report', !report.length && !block.length ? 'no way to report a post or block a user in the code' : !report.length ? 'blocking is there, but no way to report a post' : 'reporting is there, but no way to block a user');
  },

  'ugc-filter'(ctx) {
    const repo = repoOf(ctx);
    const found = repo.find(MODERATE, { side: '!client' });
    return found.length ? pass('ugc-filter', `posts are checked before they show (${repo.where(found[0], MODERATE)})`) : fail('ugc-filter', 'nothing on the server checks posts before others see them');
  },

  'ugc-remove'(ctx) {
    const repo = repoOf(ctx);
    const remove = repo.find(REMOVE);
    const ban = repo.find(BAN);
    if (remove.length && ban.length) return pass('ugc-remove', `remove (${first(remove, 1)}) and ban (${first(ban, 1)}) are in the code`);
    return fail('ugc-remove', !remove.length && !ban.length ? 'no way to remove posts or ban accounts in the code' : !remove.length ? 'banning is there, but no way to remove a post' : 'removing posts is there, but no way to ban an account');
  },

  'grow-feedback'(ctx) {
    const repo = repoOf(ctx);
    const found = repo.find(FEEDBACK, { side: 'client' });
    const any = found.length ? found : repo.find(FEEDBACK, { only: /\.(html?|[jt]sx|vue|svelte|astro|swift|kt|dart)$/ });
    return any.length ? pass('grow-feedback', `feedback link in ${repo.where(any[0], FEEDBACK)}`) : fail('grow-feedback', 'no feedback link or widget in the app');
  },

  // The growth step writes the launch kit as markdown in launch/.
  'grow-kit'(ctx) {
    const repo = repoOf(ctx);
    const kit = repo.files.filter((f) => /^(launch|marketing|press|docs\/launch|docs\/marketing)\//i.test(f) && /\.(md|mdx|txt)$/i.test(f) && repo.read(f).trim().length >= 200);
    if (!kit.length) return fail('grow-kit', 'no launch kit in launch/ yet');
    const parts = [['Product Hunt', /product[-_ ]?hunt|producthunt|(^|\/)ph[-_.]/i], ['posts', /posts?\b|thread|social|reddit|linkedin|twitter/i], ['press kit', /press/i]];
    const missing = parts.filter(([, re]) => !kit.some((f) => re.test(path.basename(f)) || re.test(repo.read(f).slice(0, 300)))).map(([name]) => name);
    return missing.length ? fail('grow-kit', `the launch kit has no ${listOf(missing)} yet`) : pass('grow-kit', `launch kit drafted (${first(kit, 4)})`);
  },

  'crash-sourcemaps'(ctx) {
    const repo = repoOf(ctx);
    const config = ['app.json', 'app.config.js', 'app.config.ts', 'eas.json'].map((f) => [f, repo.read(f)]);
    const hit = repo.find(SOURCEMAPS)[0] || config.find(([, t]) => SOURCEMAPS.test(t))?.[0] || (repo.scripts.some((s) => SOURCEMAPS.test(s)) && 'package.json') || repo.workflows().find(([, t]) => SOURCEMAPS.test(t))?.[0];
    if (hit) return pass('crash-sourcemaps', `the build uploads source maps to Sentry (${hit})`);
    // A static site with no build step ships its code as written: there's no
    // bundled or minified file for a source map to explain.
    if (ctx.state?.framework === 'Static site' && !repo.scripts.some((s) => BUNDLES.test(s)) && !repo.files.some((f) => BUNDLER_CONFIG.test(f))) {
      return pass('crash-sourcemaps', 'nothing is bundled or minified: the site ships its code as written, so crash reports already point at your own lines');
    }
    return fail('crash-sourcemaps', "the build doesn't upload source maps to Sentry");
  },

  // Keys stay out of the repo, and every secret the workflows use is set in GitHub.
  async 'ci-secrets'(ctx) {
    const repo = repoOf(ctx);
    const env = committedEnv(ctx, repo);
    if (env.length) return fail('ci-secrets', `${listOf(env)} ${env.length === 1 ? 'is' : 'are'} in the repo: move the values to your host and CI`);
    const hits = ctx.root ? (ctx.memo.secrets ||= scanSecrets(ctx.root)) : [];
    if (hits.length) return fail('ci-secrets', `${hits[0].kind} in ${hits[0].file}: keep it in CI secrets instead`);
    const names = new Set();
    for (const [, text] of repo.workflows()) for (const m of text.matchAll(SECRET_REF)) if (m[1] !== 'GITHUB_TOKEN') names.add(m[1]);
    if (!names.size) return pass('ci-secrets', 'no keys in the repo, and the workflows need none');
    if (!ctx.env.GITHUB_TOKEN || !ctx.repo) return pass('ci-secrets', `no keys in the repo; the workflows read ${count(names.size, 'secret')} from GitHub`);
    const auth = { authorization: `Bearer ${ctx.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json' };
    try {
      const [own, org] = await Promise.all([
        json(ctx, `https://api.github.com/repos/${ctx.repo}/actions/secrets?per_page=100`, auth),
        json(ctx, `https://api.github.com/repos/${ctx.repo}/actions/organization-secrets?per_page=100`, auth).catch(() => ({ secrets: [] })),
      ]);
      const set = new Set([...(own.secrets || []), ...(org.secrets || [])].map((s) => s.name));
      // A step that skips itself when the secret is empty (Liftoff's uptime
      // workflow posts to Slack only if SLACK_WEBHOOK_URL is set) can do without it.
      const flows = repo.workflows().map(([, t]) => t).join('\n');
      const optional = (n) => new RegExp(`-z\\s+"?\\$\\{?${n}\\b|(secrets|env)\\.${n}\\s*!=\\s*''|\\$\\{\\{\\s*secrets\\.${n}\\s*\\}\\}\\s*!=\\s*''`).test(flows);
      const missing = [...names].filter((n) => !set.has(n) && !optional(n));
      if (missing.length) return fail('ci-secrets', `the workflows use ${first(missing, 3)}, but GitHub has no secret by that name`);
      const unset = [...names].filter((n) => !set.has(n));
      const needed = names.size - unset.length;
      if (unset.length) return pass('ci-secrets', `no keys in the repo; ${needed === 1 ? 'the 1 secret the workflows need is' : `all ${needed} secrets the workflows need are`} set in GitHub, and ${first(unset, 2)} ${unset.length === 1 ? 'is' : 'are'} optional and not set`);
      return pass('ci-secrets', `no keys in the repo; all ${count(names.size, 'secret')} the workflows use are set in GitHub`);
    } catch {
      return pass('ci-secrets', `no keys in the repo; the workflows read ${count(names.size, 'secret')} from GitHub`);
    }
  },

  // ---------- mobile ----------

  'pay-restore'(ctx) {
    const repo = repoOf(ctx);
    const found = repo.find(RESTORE);
    return found.length ? pass('pay-restore', `restore purchases in ${repo.where(found[0], RESTORE)}`) : fail('pay-restore', 'no Restore Purchases in the app');
  },

  'auth-apple'(ctx) {
    const repo = repoOf(ctx);
    const config = ['app.json', 'app.config.js', 'app.config.ts'].map((f) => repo.read(f)).join('\n');
    const social = repo.find(SOCIAL);
    if (!social.length) return pass('auth-apple', 'no other social sign-in, so Apple doesn\'t require it');
    const apple = repo.find(APPLE).length || APPLE.test(config);
    return apple ? pass('auth-apple', 'Sign in with Apple is next to the other social sign-in') : fail('auth-apple', `${first(social, 1)} offers social sign-in, but there's no Sign in with Apple`);
  },

  'ci-versioning'(ctx) {
    const repo = repoOf(ctx);
    const places = [['eas.json', repo.read('eas.json')], ['app.config.js', repo.read('app.config.js')], ['app.config.ts', repo.read('app.config.ts')], ...repo.files.filter((f) => /(^|\/)(Fastfile|build\.gradle(\.kts)?|codemagic\.ya?ml)$/.test(f)).map((f) => [f, repo.read(f)]), ...repo.workflows()];
    const hit = places.find(([, t]) => VERSIONING.test(t || ''));
    if (hit) return pass('ci-versioning', `build numbers go up on their own (${hit[0]})`);
    return fail('ci-versioning', `build numbers are set by hand: ${BUMP_HOW[String(ctx.state?.framework || '').split(' + ').find((f) => BUMP_HOW[f])] || BUMP_HOW.native}`);
  },

  'grow-review'(ctx) {
    const repo = repoOf(ctx);
    const found = repo.find(REVIEW);
    return found.length ? pass('grow-review', `review prompt in ${repo.where(found[0], REVIEW)}`) : fail('grow-review', 'the app never asks for a store review');
  },
};

// ---------- Supabase storage buckets ----------

// The app's storage buckets, read with the Supabase Management API's SQL
// endpoint, or null when Supabase isn't the database or isn't set up.
async function storageBuckets(ctx) {
  if ((ctx.uses?.database || 'supabase') !== 'supabase' || !ctx.env.SUPABASE_ACCESS_TOKEN) return null;
  return once(ctx.memo, 'buckets', () => supabaseRef(ctx).then((ref) => (ref ? supabaseSql(ctx, 'select id, name, public, file_size_limit, allowed_mime_types from storage.buckets') : null)).catch(() => null));
}

// A query on the app's Supabase project (supabaseRef in lib/check-kit.mjs).
export async function supabaseSql(ctx, query) {
  const ref = await supabaseRef(ctx);
  return json(ctx, `https://api.supabase.com/v1/projects/${ref}/database/query`, { authorization: `Bearer ${ctx.env.SUPABASE_ACCESS_TOKEN}`, 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ query }) });
}

// Exported for the checks that read the code as a fallback.
export { aiFiles, aiForOthers };
