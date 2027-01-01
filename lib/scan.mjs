// Local scans that need no network: secrets in shipped code, the App
// Store rejection pre-scan (purpose strings, export compliance, the privacy
// manifest, external purchase links, account deletion, placeholder text), and what the payment
// webhook does when something fails (lib/money.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { featuresOf } from './profile.mjs';
import { checklistFor } from './catalog.mjs';
import { moneyScan } from './money.mjs';
import { codeLines, fileReader, howChecked } from './evidence.mjs';

const SKIP = new Set(['node_modules', '.git', '.liftoff', 'Pods', '.expo', '.gradle', 'DerivedData', '.turbo', '.vercel', 'coverage']);
const TEXT = /\.(m?[jt]sx?|cjs|json|html?|vue|svelte|astro|swift|kt|java|dart|py|rb|erb|plist|xml|ya?ml|map|txt|md)$/i;
// Build output that ends up on users' devices or in their browser.
const BUILD_DIRS = ['.next/static', 'dist', 'build', 'out', 'web-build', '.output/public'];

export function walk(root, { depth = 7, includeBuild = false, maxBytes = 2_000_000, match = TEXT } = {}) {
  const out = [];
  const visit = (dir, d) => {
    if (d > depth) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (e.isDirectory()) {
        if (!includeBuild && BUILD_DIRS.some((b) => rel === b || rel === b.split('/')[0])) continue;
        visit(abs, d + 1);
      } else if (match.test(e.name)) {
        try {
          if (fs.statSync(abs).size <= maxBytes) out.push(rel);
        } catch {}
      }
    }
  };
  visit(root, 0);
  return out;
}

function read(root, rel) {
  try {
    return fs.readFileSync(path.join(root, rel), 'utf8');
  } catch {
    return '';
  }
}

const SECRET_PATTERNS = [
  ['Stripe secret key', /\b(sk|rk)_(live|test)_[A-Za-z0-9]{16,}/],
  ['GitHub token', /\b(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Resend API key', /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/],
  ['secret in a public env var', /\b(NEXT_PUBLIC|EXPO_PUBLIC|VITE|PUBLIC|REACT_APP)_[A-Z0-9_]*(SECRET|SERVICE_ROLE|PRIVATE)[A-Z0-9_]*\b/],
  // AI providers: apps built with AI often paste the key straight into the code.
  ['Anthropic API key', /\bsk-ant-(api|admin)\d{2}-[A-Za-z0-9_-]{20,}/],
  ['OpenRouter API key', /\bsk-or-v1-[A-Za-z0-9]{32,}/],
  ['OpenAI API key', /\bsk-(proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/],
  ['Groq API key', /\bgsk_[A-Za-z0-9]{40,}/],
  ['xAI API key', /\bxai-[A-Za-z0-9]{40,}/],
  ['Replicate API token', /\br8_[A-Za-z0-9]{30,}/],
  ['Hugging Face token', /\bhf_[A-Za-z0-9]{30,}/],
];

// A private key is its header and the key itself: a long run of base64 close
// behind (after a line break, a quote or an old-style Proc-Type line). Code
// that only names the header, like a form checking what was pasted into it or
// a placeholder, holds no key. Where the key starts, or -1.
const KEY_HEADER = /-----BEGIN (RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g;
function privateKeyAt(text) {
  for (const m of text.matchAll(KEY_HEADER)) {
    const body = text.slice(m.index + m[0].length, m.index + m[0].length + 400).split('-----')[0].replaceAll('\\/', '/');
    if ((body.match(/[A-Za-z0-9+/=]{40,}/g) || []).some((run) => new Set(run).size >= 10)) return m.index;
  }
  return -1;
}

// A Google API key (AIza…) is public by design in a Firebase config, but one
// that calls Gemini spends the owner's money, so it counts only in a file that
// talks to Gemini.
const GOOGLE_KEY = /\bAIza[0-9A-Za-z_-]{35}\b/;
const GEMINI = /generativelanguage\.googleapis\.com|GoogleGenerativeAI|GoogleGenAI|@google\/(generative-ai|genai)|google_generative_ai/;

function serviceRoleJwt(text) {
  for (const m of text.matchAll(/eyJ[A-Za-z0-9_-]{10,}\.(eyJ[A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}/g)) {
    try {
      const payload = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
      if (payload.role === 'service_role') return true;
    } catch {}
  }
  return false;
}

// Secrets in source or build output. `.env*` files are skipped (they should be
// git-ignored; `liftoff verify` flags them separately if git tracks them).
// `looked` is how many files were read, for the proof behind the check.
export function secretScan(root) {
  const files = walk(root, { includeBuild: true });
  const hits = [];
  let looked = 0;
  const lineOf = (text, i) => text.slice(0, i).split('\n').length;
  for (const f of files) {
    if (/(^|\/)\.env/.test(f) || /(^|\/)(test|tests|__tests__|e2e)\//.test(f) || /\.(test|spec)\./.test(f)) continue;
    looked++;
    const text = read(root, f);
    for (const [kind, re] of SECRET_PATTERNS) {
      const m = re.exec(text);
      if (m) hits.push({ file: f, kind, line: lineOf(text, m.index) });
    }
    const pk = privateKeyAt(text);
    if (pk >= 0) hits.push({ file: f, kind: 'private key', line: lineOf(text, pk) });
    if (serviceRoleJwt(text)) hits.push({ file: f, kind: 'Supabase service_role key', line: lineOf(text, text.search(/eyJ[A-Za-z0-9_-]{10,}\./)) });
    const g = GOOGLE_KEY.exec(text);
    if (g && GEMINI.test(text)) hits.push({ file: f, kind: 'Google AI (Gemini) API key', line: lineOf(text, g.index) });
  }
  return { hits, looked, kinds: SECRET_PATTERNS.length + 3 };
}
export const scanSecrets = (root) => secretScan(root).hits;

// ---------- App Store pre-scan ----------

// Package (or native API) → Info.plist key it needs.
const PERMISSION_PACKAGES = {
  'expo-camera': ['NSCameraUsageDescription'],
  'react-native-vision-camera': ['NSCameraUsageDescription'],
  'expo-image-picker': ['NSPhotoLibraryUsageDescription', 'NSCameraUsageDescription'],
  'expo-media-library': ['NSPhotoLibraryUsageDescription'],
  'expo-location': ['NSLocationWhenInUseUsageDescription'],
  'react-native-geolocation-service': ['NSLocationWhenInUseUsageDescription'],
  'expo-contacts': ['NSContactsUsageDescription'],
  'expo-calendar': ['NSCalendarsUsageDescription'],
  'expo-av': ['NSMicrophoneUsageDescription'],
  'expo-audio': ['NSMicrophoneUsageDescription'],
  'expo-local-authentication': ['NSFaceIDUsageDescription'],
  'expo-tracking-transparency': ['NSUserTrackingUsageDescription'],
  'react-native-ble-plx': ['NSBluetoothAlwaysUsageDescription'],
  // React Native without Expo.
  'react-native-image-picker': ['NSPhotoLibraryUsageDescription', 'NSCameraUsageDescription'],
  'react-native-image-crop-picker': ['NSPhotoLibraryUsageDescription', 'NSCameraUsageDescription'],
  '@react-native-community/geolocation': ['NSLocationWhenInUseUsageDescription'],
  'react-native-contacts': ['NSContactsUsageDescription'],
  'react-native-biometrics': ['NSFaceIDUsageDescription'],
  '@react-native-voice/voice': ['NSSpeechRecognitionUsageDescription', 'NSMicrophoneUsageDescription'],
};
// Flutter plugins in pubspec.yaml and the Info.plist keys their docs ask for.
const PUB_PERMISSIONS = {
  image_picker: ['NSPhotoLibraryUsageDescription', 'NSCameraUsageDescription'],
  camera: ['NSCameraUsageDescription', 'NSMicrophoneUsageDescription'],
  mobile_scanner: ['NSCameraUsageDescription'],
  geolocator: ['NSLocationWhenInUseUsageDescription'],
  location: ['NSLocationWhenInUseUsageDescription'],
  flutter_contacts: ['NSContactsUsageDescription'],
  contacts_service: ['NSContactsUsageDescription'],
  local_auth: ['NSFaceIDUsageDescription'],
  app_tracking_transparency: ['NSUserTrackingUsageDescription'],
  record: ['NSMicrophoneUsageDescription'],
  speech_to_text: ['NSSpeechRecognitionUsageDescription', 'NSMicrophoneUsageDescription'],
  flutter_blue_plus: ['NSBluetoothAlwaysUsageDescription'],
  device_calendar: ['NSCalendarsUsageDescription'],
  photo_manager: ['NSPhotoLibraryUsageDescription'],
};
// The packages under `dependencies:` in pubspec.yaml.
function pubDeps(text) {
  const block = (String(text).match(/^dependencies:\s*\n((?:[ \t]+.*\n?|\s*\n)*)/m) || [])[1] || '';
  return new Set([...block.matchAll(/^ {2}([a-z][a-z0-9_]*):/gm)].map((m) => m[1]));
}
const PERMISSION_APIS = [
  [/AVCaptureDevice|UIImagePickerController\(\)/, 'NSCameraUsageDescription'],
  // SwiftUI's PhotosPicker and PHPickerViewController run outside the app and need no permission.
  [/\bPHPhotoLibrary\b/, 'NSPhotoLibraryUsageDescription'],
  [/CLLocationManager/, 'NSLocationWhenInUseUsageDescription'],
  [/CNContactStore/, 'NSContactsUsageDescription'],
  [/AVAudioRecorder|requestRecordPermission/, 'NSMicrophoneUsageDescription'],
  [/LAContext/, 'NSFaceIDUsageDescription'],
  [/ATTrackingManager/, 'NSUserTrackingUsageDescription'],
  [/EKEventStore/, 'NSCalendarsUsageDescription'],
];
// Expo config plugin option that sets each key.
const EXPO_PLUGIN_OPTION = {
  NSCameraUsageDescription: /cameraPermission/,
  NSPhotoLibraryUsageDescription: /photosPermission/,
  NSLocationWhenInUseUsageDescription: /locationWhenInUsePermission/,
  NSContactsUsageDescription: /contactsPermission/,
  NSCalendarsUsageDescription: /calendarPermission/,
  NSMicrophoneUsageDescription: /microphonePermission/,
  NSFaceIDUsageDescription: /faceIDPermission/,
  NSUserTrackingUsageDescription: /userTrackingPermission/,
};
const VAGUE = /^(allow \$\(PRODUCT_NAME\) to|this app (needs|uses|requires)|needed|required|access)\b/i;

function plistValue(text, key) {
  const m = text.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`));
  return m ? m[1] : null;
}

// A key Xcode puts in the Info.plist it makes from the build settings
// (GENERATE_INFOPLIST_FILE, the default since Xcode 13): INFOPLIST_KEY_<key> = "…";
function buildSetting(text, key) {
  const m = text.match(new RegExp(`\\bINFOPLIST_KEY_${key}\\s*=\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|([^;\\s]+))\\s*;`));
  return m ? (m[1] ?? m[2]) : null;
}

// ---------- Privacy manifest ----------
// Since May 2024 App Store Connect refuses a build whose code uses an API
// Apple asks a reason for (ITMS-91053) unless a privacy manifest
// (PrivacyInfo.xcprivacy) gives one. Packages bring their own manifests;
// React Native 0.74 and later (Expo SDK 51) merges them, and its own, into the
// app's when the pods install. What's left to check is the app's own native
// code, and older React Native.
const REASON_APIS = [
  ['UserDefaults', 'UserDefaults', /\b(?:NS)?UserDefaults\b|@AppStorage\b/],
  ['FileTimestamp', 'file dates', /FileAttributeKey\.(?:creationDate|modificationDate)\b|\[\s*\.(?:creationDate|modificationDate)\s*\]|\bfileModificationDate\b|\b(?:contentModificationDate|creationDate)Key\b|\bNSFile(?:Creation|Modification)Date\b|\bNSURL(?:ContentModification|Creation)DateKey\b|\b(?:f?getattrlist(?:bulk|at)?|f?stat|fstatat|lstat)\s*\(/],
  ['SystemBootTime', 'the time since boot', /\bsystemUptime\b|\bmach_absolute_time\s*\(/],
  ['DiskSpace', 'free disk space', /\bvolume(?:AvailableCapacity(?:ForImportantUsage|ForOpportunisticUsage)?|TotalCapacity)Key\b|\bsystem(?:Free)?Size\b|\bNSFileSystem(?:Free)?Size\b|\bf?statv?fs\s*\(/],
  ['ActiveKeyboards', 'the active keyboards', /\bactiveInputModes\b/],
];
const REASON_NAME = Object.fromEntries(REASON_APIS.map(([id, name]) => [id, name]));
// What React Native's own code uses (scripts/cocoapods/privacy_manifest_utils.rb).
const RN_CORE = ['FileTimestamp', 'UserDefaults', 'SystemBootTime'];
// Code that doesn't ship in the iPhone app: other platforms' folders, tests,
// Flutter's links to its plugins (they bring their own manifests).
const NOT_IOS = /(^|\/)(android|macos|linux|windows|web|\.symlinks|Carthage|SourcePackages|\.build|build|vendor|[^/]*Tests?)\/|Tests?\.swift$/;
const listOf = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const declaredIn = (text) => new Set([...String(text).matchAll(/NSPrivacyAccessedAPICategory(\w+)/g)].map((m) => m[1]));

function manifestScan(root, deps, appConfigText) {
  const manifests = walk(root, { match: /^PrivacyInfo\.xcprivacy$/ }).filter((f) => !NOT_IOS.test(f));
  const declared = declaredIn([appConfigText, ...manifests.map((f) => read(root, f))].join('\n'));
  const hasManifest = manifests.length > 0 || /privacyManifests/.test(appConfigText);

  // The app's own Swift and Objective-C, and the first line using each API.
  const used = new Map();
  for (const f of walk(root, { match: /\.(swift|mm?|c|cc|cpp)$/ }).filter((x) => !NOT_IOS.test(x))) {
    const lines = read(root, f).split('\n');
    for (const [id, , re] of REASON_APIS) {
      if (used.has(id)) continue;
      const i = lines.findIndex((l) => re.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l));
      if (i >= 0) used.set(id, `${f}:${i + 1}`);
    }
  }

  // React Native: its own uses, merged in for it from 0.74 on unless turned off.
  const rn = deps['react-native'] || deps.expo;
  let merged = false;
  let off = false;
  let rnLabel = null;
  if (rn) {
    const v = String(deps['react-native'] || '').match(/(\d+)\.(\d+)/);
    const sdk = String(deps.expo || '').match(/(\d+)\./);
    rnLabel = v ? `React Native ${v[1]}.${v[2]}` : sdk ? `Expo SDK ${sdk[1]}` : 'React Native';
    const recent = v ? Number(v[1]) > 0 || Number(v[2]) >= 74 : sdk ? Number(sdk[1]) >= 51 : true;
    const props = read(root, 'ios/Podfile.properties.json');
    off = /"apple\.privacyManifestAggregationEnabled"\s*:\s*"false"/.test(props) || /privacyManifestAggregationEnabled["']?\s*:\s*false/.test(appConfigText) || /privacy_file_aggregation_enabled\s*=>\s*false/.test(read(root, 'ios/Podfile'));
    merged = recent && !off;
    if (!merged) for (const id of RN_CORE) if (!used.has(id)) used.set(id, null);
  }
  const covered = (id) => declared.has(id) || (merged && RN_CORE.includes(id));
  const missing = [...used.keys()].filter((id) => !covered(id));
  if (missing.length) {
    const named = listOf(missing.map((id) => (used.get(id) ? `${REASON_NAME[id]} (in ${used.get(id)})` : REASON_NAME[id])));
    const it = missing.length === 1 ? 'it' : 'them';
    const where = deps.expo ? `add ${it} under ios.privacyManifests in app.json` : hasManifest ? `add ${it} to PrivacyInfo.xcprivacy` : 'add an App Privacy file in Xcode';
    if (rn && !merged && missing.some((id) => !used.get(id))) {
      const lead = off ? 'merging privacy manifests is turned off' : `${rnLabel} doesn’t write the privacy manifest itself`;
      return { ok: false, detail: `${lead}, and ${named} ${missing.length === 1 ? 'isn’t' : 'aren’t'} declared: ${where}` };
    }
    if (!hasManifest) return { ok: false, detail: `${named} ${missing.length === 1 ? 'needs' : 'need'} a reason in a privacy manifest, and the app has none: ${where}` };
    return { ok: false, detail: `the privacy manifest gives no reason for ${named}: ${where}` };
  }
  const own = [...used.keys()].filter((id) => declared.has(id)).map((id) => REASON_NAME[id]);
  if (merged) return { ok: true, detail: `${rnLabel} writes the privacy manifest when the pods install${own.length ? `, and ${listOf(own)} ${own.length === 1 ? 'is' : 'are'} declared` : ''}` };
  if (own.length) return { ok: true, detail: `the privacy manifest declares ${listOf(own)}` };
  return { ok: true, detail: 'nothing in the app’s own code needs a privacy manifest reason' };
}

export function storeScan(root, detected = {}) {
  const findings = [];
  const add = (id, ok, detail) => findings.push({ id, ok, detail });
  const pkg = (() => {
    try {
      return JSON.parse(read(root, 'package.json')) || {};
    } catch {
      return {};
    }
  })();
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const appJsonText = read(root, 'app.json');
  let expo = null;
  try {
    expo = JSON.parse(appJsonText)?.expo || null;
  } catch {}
  const files = walk(root);
  const plists = files.filter((f) => /Info\.plist$/.test(f) && !/Pods|Tests/.test(f));
  const plistText = plists.map((f) => read(root, f)).join('\n');
  const infoPlist = expo?.ios?.infoPlist || {};
  const settings = walk(root, { match: /\.pbxproj$/ }).filter((f) => !/Pods/.test(f)).map((f) => read(root, f)).join('\n');
  const valueOf = (key) => infoPlist[key] ?? plistValue(plistText, key) ?? buildSetting(settings, key);
  const sources = files.filter((f) => /\.(m?[jt]sx?|swift|kt|dart)$/.test(f) && !/(^|\/)(test|tests|__tests__|e2e)\//.test(f));
  const sourceText = new Map(sources.map((f) => [f, read(root, f)]));

  // Purpose strings.
  const needed = new Set();
  for (const [p, keys] of Object.entries(PERMISSION_PACKAGES)) if (deps[p]) keys.forEach((k) => needed.add(k));
  const pub = pubDeps(read(root, 'pubspec.yaml'));
  for (const [p, keys] of Object.entries(PUB_PERMISSIONS)) if (pub.has(p)) keys.forEach((k) => needed.add(k));
  for (const [, text] of sourceText) for (const [re, key] of PERMISSION_APIS) if (re.test(text)) needed.add(key);
  const problems = [];
  for (const key of needed) {
    const v = valueOf(key);
    const viaPlugin = EXPO_PLUGIN_OPTION[key]?.test(appJsonText);
    if (!v && !viaPlugin) problems.push(`${key} missing`);
    else if (v && (VAGUE.test(v.trim()) || v.trim().length < 20)) problems.push(`${key} too vague ("${v}"): say what the app does with it`);
  }
  if (needed.size) add('ios-purpose', problems.length === 0, problems.length ? problems.join('; ') : `${needed.size} purpose ${needed.size === 1 ? 'string' : 'strings'} set`);
  else add('ios-purpose', true, 'no permissions used');

  // Export compliance.
  const enc = expo?.ios?.config?.usesNonExemptEncryption ?? infoPlist.ITSAppUsesNonExemptEncryption ?? (/<key>ITSAppUsesNonExemptEncryption<\/key>/.test(plistText) || buildSetting(settings, 'ITSAppUsesNonExemptEncryption') !== null ? true : undefined);
  add('ios-export', enc !== undefined, enc !== undefined ? 'export compliance declared' : 'set ITSAppUsesNonExemptEncryption (false if you only use HTTPS)');

  // Privacy manifest: a reason for each API Apple asks about.
  const manifest = manifestScan(root, deps, [appJsonText, read(root, 'app.config.js'), read(root, 'app.config.ts')].join('\n'));
  add('ios-manifest', manifest.ok, manifest.detail);

  // External purchase links in the iOS app (guideline 3.1.1).
  const ext = [];
  for (const [f, text] of sourceText) {
    if (/\.web\.[jt]sx?$/.test(f) || /(^|\/)(api|server|pages\/api|app\/api)\//.test(f)) continue;
    if (/checkout\.stripe\.com|buy\.stripe\.com|redirectToCheckout/.test(text) && detected.platforms?.includes('ios') && !/Platform\.OS\s*[!=]==?\s*['"]web['"]/.test(text)) ext.push(f);
  }
  add('iap-links', ext.length === 0, ext.length ? `Stripe checkout reachable in the iOS app (${ext.slice(0, 3).join(', ')}): use in-app purchase on iOS` : 'no external purchase links');

  // Account deletion. Sign-in Liftoff found in other ways counts too (a Swift
  // or Flutter app's sign-in screen, Supabase through Swift Package Manager).
  const signIn = detected.steps ? featuresOf(detected).accounts : true;
  const hasAuth = detected.integrations?.supabase || Object.keys(deps).some((d) => /clerk|auth0|next-auth|firebase|supabase/.test(d)) || (detected.steps && signIn);
  if (hasAuth) {
    const del = [...sourceText.values()].some((t) => /delete[\s_-]?account|deleteAccount|deleteUser|delete_user/i.test(t));
    add('ios-delete', del, del ? 'account deletion found in code' : 'app has accounts but no account deletion');
  }

  // Placeholder content.
  const lorem = [...sourceText.entries()].filter(([, t]) => /lorem ipsum/i.test(t)).map(([f]) => f);
  add('placeholder', lorem.length === 0, lorem.length ? `placeholder text in ${lorem.slice(0, 3).join(', ')}` : 'no placeholder text');

  // Review notes, with a demo login when the app has sign-in.
  const notes = read(root, 'store/ios/review-notes.md');
  const login = /password|demo|test account/i.test(notes);
  if (!notes) add('ios-review-notes', false, 'store/ios/review-notes.md missing');
  else if (!signIn) add('ios-review-notes', true, 'review notes written');
  else add('ios-review-notes', login, login ? 'review notes include a demo login' : 'review notes have no demo login');

  // The payment webhook: found, retried on failure, someone told, calls to other services.
  findings.push(...moneyScan(root, files, { provider: detected.payments?.[0] || null }));

  // The lines of code each finding points at, as its proof (lib/evidence.mjs).
  const readCode = fileReader(root);
  return findings.map((f) => {
    const proof = codeLines(f.detail, readCode);
    return proof.length ? { ...f, proof } : f;
  });
}

// Write pre-scan findings into the checklist, the same way verify does:
// passing items are ticked as verified, failing ones are unticked.
export function applyScan(state, findings, at = new Date().toISOString()) {
  // An item added to the catalog since the app was last read still counts, when it fits the app.
  const fit = new Set(checklistFor(state.platforms || [], featuresOf(state)).map((c) => c.id));
  for (const f of findings) {
    if (!state.checklist[f.id] && fit.has(f.id)) state.checklist[f.id] = { done: false, by: null, at: null };
    const cur = state.checklist[f.id];
    if (!cur) continue;
    // Every finding says how it was reached, even with no line to point at.
    const proof = f.proof?.length ? f.proof : f.ok === true || f.ok === false ? [howChecked(f.id, 0, 'Read the app’s code')] : null;
    cur.verify = { ok: f.ok, detail: f.detail, at, ...(proof ? { proof } : {}) };
    if (f.ok) Object.assign(cur, { done: true, by: 'verified', at });
    else Object.assign(cur, { done: false, by: null, at: null });
  }
  state.lastScan = { at, findings };
  return state;
}
