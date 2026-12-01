// Who an app is for, read from its code: just its owner (a personal AI
// assistant, a tool for yourself) or other people (customers, users, the
// public). A personal app gets a short launch: no payments, sign-in or email
// unless the code has them, and no landing page, analytics or store listing.
// It's a guess from signals in the code and the README, each with a reason
// the owner sees; what the owner picks wins (lib/profile.mjs audienceOf).
import fs from 'node:fs';
import path from 'node:path';
import { pythonPackages, rubyGems } from './detect.mjs';

function readText(file, max = 8000) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(max);
      const n = fs.readSync(fd, buf, 0, max, 0);
      return buf.toString('utf8', 0, n);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const SKIP = /(^|\/)(node_modules|\.git|\.next|dist|build|out|Pods|test|tests|__tests__|e2e|fixtures|vendor)\//;
const SOURCE = /\.(m?[jt]sx?|vue|svelte|astro|dart|py|rb|erb|html?)$/i;

// ---------- signals ----------

// Words owners use for an app that's only theirs.
const PERSONAL_WORDS = /\b(my (own |personal )?(ai |voice |chat )?(assistant|bot|chatbot|companion|helper|dashboard|tool|notes|journal|tracker|playground)|personal (ai|assistant|use|project|tool|app|dashboard|bot|chatbot)|for (myself|personal use|my own use)|just for me|(just |only )?for my own\b|i (made|built|use) (it |this )?(for|to help) (me|myself)\b|built (it |this )?for me\b|self[- ]hosted|runs? (only )?locally|local[- ]only|for fun|hobby (project|app)|side project|toy project|learning project|practice project|school project|class project|homework|always[- ]on (linux |home )?(box|machine|computer|pc|mac|server)|runs? on (one|a|your) (own )?(always[- ]on )?(linux |home |spare )?(box|machine|computer|pc|mac|laptop|raspberry pi)|on your (own )?(mac|pc|laptop|computer|home server)|(on|with) your (claude|chatgpt|openai|anthropic|gemini) (plan|subscription|account))\b/i;
// Words a product's README or home page uses for the people it serves.
const CUSTOMER_WORDS = /\b(pricing|sign up|get started|start (for )?free|free trial|subscribe|our (customers|users)|for (teams|businesses|small businesses|creators)|waitlist|book a demo|testimonials|per month|\/mo\b|join (the )?(beta|waitlist))/i;
// Names people give their own assistant or experiment.
const PERSONAL_NAME = /(^|[-_ ])(jarvis|friday|edith|karen|personal|playground|sandbox|scratch|practice|homework|learning|experiments?|dotfiles|test-?app)([-_ ]|$)|^my[-_ ]?/i;
// Libraries for a program that runs on your own computer: a voice
// assistant, a desktop app, a local model.
const LOCAL_LIBS = /^(speechrecognition|pyttsx3|pyaudio|pywhatkit|pyautogui|pynput|vosk|openai-whisper|sounddevice|electron|@tauri-apps\/(api|cli)|ollama|llama-cpp-python|gpt4all)$/i;
// One shared password keeps the app private (not a user's own sign-in).
const ONE_PASSWORD = /\b(APP|ACCESS|SITE|ADMIN|BASIC_AUTH|DASHBOARD|OWNER|MASTER|PERSONAL|LOGIN|CHAT)_(PASSWORD|PASS|PASSCODE|PIN)\b|\b[A-Z0-9_]*PASSPHRASE(_HASH)?\b|^\s*(PASSWORD|PASSCODE|ACCESS_CODE)\s*=/m;
// Reached only over your own private network (Tailscale), or bound to this machine.
const PRIVATE_NET = /\.ts\.net\b|\btailscale\b|^\s*HOST\s*=\s*(127\.0\.0\.1|localhost)\s*$/im;
const ANALYTICS = /^(posthog-(js|node|react-native)|@posthog\/.+|@vercel\/analytics|plausible-tracker|next-plausible|react-ga4?|mixpanel(-browser|-react-native)?|@amplitude\/.+|@segment\/.+|@react-native-firebase\/analytics|@aptabase\/.+|@openpanel\/.+|@umami\/.+|fathom-client)$/;
const LEGAL = /(^|\/)(privacy|privacy-policy|terms|tos|terms-of-service|legal)(\/|\.(m?[jt]sx?|vue|svelte|astro|html?|mdx?|erb)$)/i;
const LAUNCH_KIT = /(^|\/)(launch\/|press-?kit|product-?hunt)/i;
const SIGN_UP = /(^|\/)(sign-?up|register|onboarding|waitlist)(\/|\.(m?[jt]sx?|vue|svelte|astro|html?|py|rb|erb|dart)$)/i;
// A chat with the AI (as opposed to an AI feature inside another app).
const CHAT_PATH = /(^|\/)(chat|chats|conversations?|assistant)(\/|\.(m?[jt]sx?|vue|svelte|astro|dart|py|rb|html?)$)/i;
// A conversation, not a single call: the chat UI hook, a route that passes
// the whole message list on, or a history it keeps adding to.
const CHAT_CODE = /\buse(Chat|Assistant)\s*\(|\{\s*messages\s*\}\s*=\s*await\s+req(uest)?\.json\(\)|\b(history|conversation|chat_history|chatHistory|messages)\.(append|push)\s*\(\s*\{\s*["']?role\b|\bstartChat\s*\(|\bChatSession\b/;
// Pages a home page might be in.
const HOME = ['app/page.tsx', 'app/page.jsx', 'src/app/page.tsx', 'pages/index.tsx', 'pages/index.jsx', 'pages/index.js', 'src/pages/index.astro', 'src/routes/+page.svelte', 'index.html', 'public/index.html', 'templates/index.html', 'app/index.tsx'];

// Package names across the app and its workspace folders.
function packages(root, apps = []) {
  const names = new Set();
  for (const dir of [root, ...apps.map((a) => path.join(root, a.path))]) {
    const pkg = readJson(path.join(dir, 'package.json')) || {};
    for (const k of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })) names.add(k);
    for (const n of [...pythonPackages(dir), ...rubyGems(dir)]) names.add(n);
  }
  return names;
}

// The README, package descriptions and the home page: what the owner says
// the app is.
function ownWords(root, apps = []) {
  const dirs = [root, ...apps.map((a) => path.join(root, a.path))];
  const readme = dirs.map((d) => ['README.md', 'readme.md', 'README', 'README.txt'].map((f) => readText(path.join(d, f), 4000)).join('\n')).join('\n');
  const about = dirs.map((d) => {
    const pkg = readJson(path.join(d, 'package.json')) || {};
    return [pkg.description, ...(Array.isArray(pkg.keywords) ? pkg.keywords : [])].filter((x) => typeof x === 'string').join(' ');
  }).join(' ');
  const home = dirs.flatMap((d) => HOME.map((f) => readText(path.join(d, f), 6000))).join('\n');
  return { readme, about, home };
}

function envExamples(root, apps = []) {
  return [root, ...apps.map((a) => path.join(root, a.path))]
    .flatMap((d) => ['.env.example', '.env.sample', '.env.local.example', '.env.template'].map((f) => readText(path.join(d, f), 4000)))
    .join('\n');
}

// Whether the AI the app calls is something you chat with.
function isChat(root, paths) {
  if (paths.some((p) => CHAT_PATH.test(p))) return true;
  let read = 0;
  for (const f of paths) {
    if (!SOURCE.test(f) || read >= 300) continue;
    read++;
    if (CHAT_CODE.test(readText(path.join(root, f), 60_000))) return true;
  }
  return false;
}

// "a and b", for two reasons at most.
const both = (xs) => xs.slice(0, 2).join(', and ');

// { audience: { value: 'personal' | 'customers' | null, why }, chat }
// `features` is what lib/profile.mjs detectFeatures found ({ id: { how, why } }).
export function readPurpose(detected, files = [], features = {}) {
  const root = detected.root;
  if (!root) return { audience: { value: null, why: null }, chat: false };
  const apps = detected.apps || [];
  const paths = files.map((f) => f.split(path.sep).join('/')).filter((f) => !SKIP.test(f));
  const names = packages(root, apps);
  const words = ownWords(root, apps);
  const env = envExamples(root, apps);
  const has = (id) => !!features[id];
  const found = (id) => features[id]?.how === 'found';
  const ai = has('ai');
  const chat = ai && isChat(root, paths);

  // [weight, reason], strongest first within each side.
  const personal = [];
  const customers = [];
  if (PERSONAL_WORDS.test(`${words.readme}\n${words.about}`)) personal.push([2, 'its README says it’s for you']);
  if (chat && !has('payments') && !has('accounts')) personal.push([1, 'it’s an AI chat with no sign-in or payments']);
  if ([detected.slug, detected.name, path.basename(root)].some((n) => PERSONAL_NAME.test(String(n || '')))) personal.push([1, `its name (${detected.name || detected.slug})`]);
  if ([...names].some((n) => LOCAL_LIBS.test(n))) personal.push([1, 'it runs on your own computer']);
  if (ONE_PASSWORD.test(env)) personal.push([1, 'one password locks it']);
  if (PRIVATE_NET.test(`${env}\n${words.readme}`)) personal.push([1, 'it’s only reachable on your own network']);

  if (has('payments')) customers.push([3, features.payments.how === 'found' ? 'it takes payments' : 'it has a pricing or checkout page']);
  if (paths.some((p) => LEGAL.test(p))) customers.push([2, 'it has a privacy or terms page']);
  if (paths.some((p) => LAUNCH_KIT.test(p))) customers.push([2, 'it has launch posts']);
  // A chat library says so; a page named chat or feed only hints at it.
  if (has('community')) customers.push([found('community') ? 2 : 1, 'people post for others']);
  if ([...names].some((n) => ANALYTICS.test(n)) || detected.integrations?.posthog) customers.push([1, 'it tracks visitors']);
  if (paths.some((p) => SIGN_UP.test(p))) customers.push([1, 'it has a sign-up page']);
  else if (found('accounts') && !ONE_PASSWORD.test(env)) customers.push([1, 'people sign in']);
  if (CUSTOMER_WORDS.test(`${words.readme}\n${words.about}\n${words.home}`)) customers.push([1, 'its pages talk to customers']);
  const eas = readText(path.join(root, 'eas.json'));
  if (/"submit"\s*:/.test(eas) || detected.integrations?.fastlane) customers.push([1, 'it’s set up for the app stores']);

  const score = (xs) => xs.reduce((t, [w]) => t + w, 0);
  const p = score(personal);
  const c = score(customers);
  const why = (xs) => {
    const s = both([...xs].sort((a, b) => b[0] - a[0]).map(([, r]) => r));
    return s ? s[0].toUpperCase() + s.slice(1) : null;
  };
  if (p >= 2 && p > c) return { audience: { value: 'personal', why: why(personal) }, chat };
  if (c >= 2 && c > p) return { audience: { value: 'customers', why: why(customers) }, chat };
  return { audience: { value: null, why: null }, chat };
}
