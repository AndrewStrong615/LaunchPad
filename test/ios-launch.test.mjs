// Phone apps launched as phone apps: an Expo or Flutter app counts as a web
// app only when something deploys its web build (or the owner says so), and
// the privacy manifest check (ios-manifest) finds the APIs Apple asks a
// reason for. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-iosl-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';

const state = await import('../lib/state.mjs');
const { storeScan } = await import('../lib/scan.mjs');
const { profileView } = await import('../lib/profile.mjs');
const { detectProject } = await import('../lib/detect.mjs');
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'liftoff.mjs');

function makeApp(name, files) {
  const dir = path.join(tmp, name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  return dir;
}
const manifestOf = (dir) => storeScan(dir, state.initProject(dir)).find((f) => f.id === 'ios-manifest');

// The Expo starter as `npx create-expo-app` makes it: react-native-web and react-dom included.
const EXPO = {
  'package.json': { name: 'moodnest', scripts: { start: 'expo start', web: 'expo start --web' }, dependencies: { expo: '~54.0.0', 'react-native': '0.81.5', 'react-native-web': '~0.21.0', 'react-dom': '19.1.0', react: '19.1.0' } },
  'app.json': { expo: { name: 'Moodnest', ios: { bundleIdentifier: 'app.moodnest.ios' }, web: { output: 'static' } } },
  'app/index.tsx': "import { Text } from 'react-native';\nexport default () => <Text>Hi</Text>;\n",
};

test('the Expo starter is a phone app, until something deploys its web build', () => {
  const s = state.initProject(makeApp('expo-starter', EXPO));
  assert.deepEqual(s.platforms, ['android', 'ios']);
  assert.ok(!s.steps.hosting, 'no hosting step');
  assert.ok(!s.checklist['host-deploy'], 'no website checks');
  const w = profileView(s).web;
  assert.equal(w.on, false);
  assert.equal(w.suggest, false);
  assert.equal(w.why, 'Nothing in the code deploys it to the web');

  // `expo start --web` runs it locally; exporting it for the web is a deploy sign.
  const exported = state.initProject(makeApp('expo-export', { ...EXPO, 'package.json': { ...EXPO['package.json'], scripts: { 'build:web': 'expo export --platform web' } } }));
  assert.deepEqual(exported.platforms, ['android', 'ios', 'web']);
  assert.equal(profileView(exported).web.why, 'the build:web script builds it for the web');
  assert.equal(profileView(exported).web.source, 'code');
  assert.ok(exported.steps.hosting && exported.checklist['host-deploy']);

  const vercel = state.initProject(makeApp('expo-vercel', { ...EXPO, 'vercel.json': '{}' }));
  assert.ok(vercel.platforms.includes('web'));
  assert.equal(profileView(vercel).web.why, 'vercel.json deploys it to the web');

  const workflow = state.initProject(makeApp('expo-eas', { ...EXPO, '.github/workflows/web.yml': 'jobs:\n  web:\n    steps:\n      - run: npx eas deploy --prod\n' }));
  assert.ok(workflow.platforms.includes('web'));

  // An Expo app without react-native-web can't build for the web, so it isn't asked.
  const bare = { ...EXPO['package.json'], dependencies: { expo: '~54.0.0', 'react-native': '0.81.5' } };
  assert.equal(profileView(state.initProject(makeApp('expo-noweb', { ...EXPO, 'package.json': bare }))).web, null);
});

test('a Flutter app: its web/ folder alone is optional, but a Flutter web-only app is a web app', () => {
  const pub = 'name: sprout\ndependencies:\n  flutter:\n    sdk: flutter\n';
  const phone = state.initProject(makeApp('flutter-phone', { 'pubspec.yaml': pub, 'ios/Runner/Info.plist': '<plist/>', 'android/app/build.gradle': '', 'web/index.html': '<html></html>' }));
  assert.deepEqual(phone.platforms, ['android', 'ios']);
  assert.equal(profileView(phone).web.on, false);

  const hosted = state.initProject(makeApp('flutter-hosted', { 'pubspec.yaml': pub, 'ios/Runner/Info.plist': '<plist/>', 'web/index.html': '<html></html>', 'firebase.json': { hosting: { public: 'build/web' } } }));
  assert.deepEqual(hosted.platforms, ['ios', 'web']);
  assert.equal(profileView(hosted).web.why, 'Firebase Hosting serves it on the web');

  const webOnly = state.initProject(makeApp('flutter-web', { 'pubspec.yaml': pub, 'web/index.html': '<html></html>' }));
  assert.deepEqual(webOnly.platforms, ['web']);
  assert.equal(profileView(webOnly).web, null, 'not a question for a web app');
});

test('the owner says whether it’s on the web too, and Liftoff’s guess comes back on null', () => {
  const dir = makeApp('expo-switch', EXPO);
  let s = state.initProject(dir);
  s = state.setWeb(s, true);
  assert.deepEqual(s.platforms, ['android', 'ios', 'web']);
  assert.ok(s.steps.hosting, 'the deploy step comes in');
  assert.deepEqual({ on: profileView(s).web.on, source: profileView(s).web.source }, { on: true, source: 'you' });
  assert.match(s.log.at(-1).msg, /On the web too: yes \(set by you\)/);

  // A rescan keeps the answer.
  s = state.refreshState(s, detectProject(dir));
  assert.ok(s.platforms.includes('web'));

  s = state.setWeb(s, null);
  assert.deepEqual(s.platforms, ['android', 'ios']);
  assert.equal(profileView(s).web.source, 'scan');

  // A live address is a sign too: suggested, and taking the suggestions records it.
  s.liveUrl = 'https://moodnest.app';
  s = state.tailor(s);
  assert.equal(profileView(s).web.why, 'It has a live web address');
  assert.ok(s.platforms.includes('web'));
  s = state.acceptSuggestions(s);
  assert.equal(s.profile.web, true);

  assert.throws(() => state.setWeb(s, 'yes'), /true, false or null/);
  const site = state.initProject(makeApp('next-site', { 'package.json': { name: 'site', dependencies: { next: '15' } } }));
  assert.throws(() => state.setWeb(site, false), /can also build for the web/);
});

test('the CLI sets it: liftoff profile web yes|no|auto', () => {
  const dir = makeApp('expo-cli', EXPO);
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', env: process.env });
  assert.equal(run('init').status, 0);
  let r = run('profile', 'web', 'yes');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(state.loadState(dir).platforms.includes('web'));
  r = run('profile', 'web', 'auto');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!state.loadState(dir).platforms.includes('web'));
  assert.match(run('profile').stdout, /On the web too/);
});

// ---------- privacy manifest ----------

const SWIFT = {
  'Trailmark.xcodeproj/project.pbxproj': '{ PRODUCT_BUNDLE_IDENTIFIER = com.trailmark.app; }\n',
  'Trailmark/TrailmarkApp.swift': 'import SwiftUI\n@main struct TrailmarkApp: App { var body: some Scene { WindowGroup { Text("Hi") } } }\n',
};
const MANIFEST = (...types) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>NSPrivacyAccessedAPITypes</key>\n\t<array>\n${types.map((t) => `\t\t<dict>\n\t\t\t<key>NSPrivacyAccessedAPIType</key>\n\t\t\t<string>NSPrivacyAccessedAPICategory${t}</string>\n\t\t</dict>\n`).join('')}\t</array>\n</dict>\n</plist>\n`;

test('a Swift app: each API Apple asks about needs a reason in PrivacyInfo.xcprivacy', () => {
  let f = manifestOf(makeApp('swift-plain', SWIFT));
  assert.equal(f.ok, true);
  assert.equal(f.detail, 'nothing in the app’s own code needs a privacy manifest reason');

  const prefs = { ...SWIFT, 'Trailmark/Settings/Units.swift': 'import SwiftUI\nstruct Units: View {\n  // UserDefaults in a comment doesn’t count\n  @AppStorage("metric") var metric = true\n  var body: some View { Toggle("Metric", isOn: $metric) }\n}\n' };
  f = manifestOf(makeApp('swift-prefs', prefs));
  assert.equal(f.ok, false);
  assert.equal(f.detail, 'UserDefaults (in Trailmark/Settings/Units.swift:4) needs a reason in a privacy manifest, and the app has none: add an App Privacy file in Xcode');
  assert.equal(f.proof?.[0]?.line, 4, 'points at the line');

  f = manifestOf(makeApp('swift-declared', { ...prefs, 'Trailmark/PrivacyInfo.xcprivacy': MANIFEST('UserDefaults') }));
  assert.equal(f.ok, true, f.detail);
  assert.equal(f.detail, 'the privacy manifest declares UserDefaults');

  const disk = { ...prefs, 'Trailmark/PrivacyInfo.xcprivacy': MANIFEST('UserDefaults'), 'Trailmark/Store/Space.swift': 'import Foundation\nlet values = try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])\n' };
  f = manifestOf(makeApp('swift-disk', disk));
  assert.equal(f.ok, false);
  assert.equal(f.detail, 'the privacy manifest gives no reason for free disk space (in Trailmark/Store/Space.swift:2): add it to PrivacyInfo.xcprivacy');

  // Tests and other platforms' code don't ship in the iPhone app.
  f = manifestOf(makeApp('swift-tests', { ...SWIFT, 'TrailmarkTests/PrefsTests.swift': 'import XCTest\nlet d = UserDefaults(suiteName: "t")\n' }));
  assert.equal(f.ok, true, f.detail);
});

test('React Native 0.74 and later writes its own reasons; older versions need them in app.json', () => {
  let f = manifestOf(makeApp('rn-new', EXPO));
  assert.equal(f.ok, true, f.detail);
  assert.equal(f.detail, 'React Native 0.81 writes the privacy manifest when the pods install');

  const old = { ...EXPO, 'package.json': { name: 'old', dependencies: { expo: '~50.0.0', 'react-native': '0.73.6' } } };
  f = manifestOf(makeApp('rn-old', old));
  assert.equal(f.ok, false);
  assert.equal(f.detail, 'React Native 0.73 doesn’t write the privacy manifest itself, and file dates, UserDefaults and the time since boot aren’t declared: add them under ios.privacyManifests in app.json');

  const declared = { ...old, 'app.json': { expo: { name: 'Old', ios: { privacyManifests: { NSPrivacyAccessedAPITypes: ['FileTimestamp', 'UserDefaults', 'SystemBootTime'].map((t) => ({ NSPrivacyAccessedAPIType: `NSPrivacyAccessedAPICategory${t}`, NSPrivacyAccessedAPITypeReasons: ['CA92.1'] })) } } } } };
  f = manifestOf(makeApp('rn-old-declared', declared));
  assert.equal(f.ok, true, f.detail);
  assert.equal(f.detail, 'the privacy manifest declares file dates, UserDefaults and the time since boot');

  // Merging turned off with expo-build-properties.
  const off = { ...EXPO, 'app.json': { expo: { name: 'Off', plugins: [['expo-build-properties', { ios: { privacyManifestAggregationEnabled: false } }]] } } };
  f = manifestOf(makeApp('rn-off', off));
  assert.equal(f.ok, false);
  assert.match(f.detail, /^merging privacy manifests is turned off, and file dates, UserDefaults and the time since boot aren’t declared/);

  // A local Expo module's own Swift isn't covered by React Native's reasons unless it's one of them.
  f = manifestOf(makeApp('rn-module', { ...EXPO, 'modules/keyboard/ios/KeyboardModule.swift': 'import ExpoModulesCore\nlet modes = UITextInputMode.activeInputModes\n' }));
  assert.equal(f.ok, false);
  assert.match(f.detail, /the active keyboards \(in modules\/keyboard\/ios\/KeyboardModule\.swift:2\)/);
});

test('the privacy manifest check is on every iPhone app’s checklist, and not on a website’s', () => {
  const s = state.initProject(makeApp('swift-list', SWIFT));
  assert.ok(s.checklist['ios-manifest']);
  const site = state.initProject(makeApp('site-list', { 'package.json': { name: 'site', dependencies: { next: '15' } } }));
  assert.ok(!site.checklist['ios-manifest']);
});
