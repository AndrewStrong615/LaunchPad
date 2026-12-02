// iOS apps, from the 2 December 2026 check of a SwiftUI app, a Flutter app
// and an Expo app: permission prompts set in Xcode's build settings count,
// SwiftUI's photo picker needs no permission, Flutter plugins need theirs,
// a Swift app's account deletion and StoreKit purchases are seen, and a phone
// app isn't failed for alerts about a website or a webhook it doesn't have.
// No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-ios-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';
for (const k of ['STRIPE_SECRET_KEY', 'SENTRY_AUTH_TOKEN', 'GITHUB_TOKEN']) delete process.env[k];

const state = await import('../lib/state.mjs');
const { storeScan, walk } = await import('../lib/scan.mjs');
const { runVerify } = await import('../lib/verify.mjs');
const { featuresOf } = await import('../lib/profile.mjs');
const { paperworkFor } = await import('../lib/catalog.mjs');

function makeApp(name, files) {
  const dir = path.join(tmp, name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  return dir;
}
const byId = (list) => Object.fromEntries(list.map((x) => [x.id, x]));

// A SwiftUI app the way Xcode 16 makes it: no Info.plist file, its keys in the build settings.
const SWIFT = {
  'Trailmark.xcodeproj/project.pbxproj': `// !$*UTF8*$!
{
	objects = {
		A5000001 /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				GENERATE_INFOPLIST_FILE = YES;
				INFOPLIST_KEY_NSLocationWhenInUseUsageDescription = "Trailmark records your route on the map while you hike.";
				INFOPLIST_KEY_ITSAppUsesNonExemptEncryption = NO;
				PRODUCT_BUNDLE_IDENTIFIER = com.trailmark.app;
			};
			name = Release;
		};
	};
}
`,
  'Trailmark/Location/LocationTracker.swift': 'import CoreLocation\nfinal class LocationTracker: NSObject {\n  private let manager = CLLocationManager()\n  func start() { manager.requestWhenInUseAuthorization() }\n}\n',
  'Trailmark/Views/HikeLogView.swift': 'import SwiftUI\nimport PhotosUI\nstruct HikeLogView: View {\n  @State private var photo: PhotosPickerItem?\n  var body: some View { PhotosPicker("Add photo", selection: $photo, matching: .images) }\n}\n',
  'Trailmark/Auth/SignInView.swift': 'import SwiftUI\nimport AuthenticationServices\nstruct SignInView: View {\n  var body: some View { SignInWithAppleButton(.signIn) { _ in } onCompletion: { _ in } }\n}\n',
  'Trailmark/Views/SettingsView.swift': 'import SwiftUI\nstruct SettingsView: View {\n  var body: some View { Button("Delete Account", role: .destructive) { Task { await deleteAccount() } } }\n  func deleteAccount() async {}\n}\n',
  'Trailmark/Store/StoreManager.swift': 'import StoreKit\n@MainActor final class StoreManager: ObservableObject {\n  @Published var products: [Product] = []\n  func load() async { products = (try? await Product.products(for: ["pro.monthly"])) ?? [] }\n  func restore() async { try? await AppStore.sync() }\n}\n',
};

test('a SwiftUI app: purpose strings and export compliance in the build settings count, and PhotosPicker needs no permission', () => {
  const dir = makeApp('trailmark', SWIFT);
  const s = state.initProject(dir);
  assert.equal(s.framework, 'Swift');
  const f = byId(storeScan(dir, s));
  assert.equal(f['ios-purpose'].ok, true, f['ios-purpose'].detail);
  assert.equal(f['ios-purpose'].detail, '1 purpose string set');
  assert.equal(f['ios-export'].ok, true, f['ios-export'].detail);

  // A key that's missing everywhere still fails.
  const bare = makeApp('trailmark-bare', { ...SWIFT, 'Trailmark.xcodeproj/project.pbxproj': SWIFT['Trailmark.xcodeproj/project.pbxproj'].replace(/\t+INFOPLIST_KEY_[^\n]+\n/g, '') });
  const g = byId(storeScan(bare, state.initProject(bare)));
  assert.equal(g['ios-purpose'].ok, false);
  assert.equal(g['ios-purpose'].detail, 'NSLocationWhenInUseUsageDescription missing');
  assert.equal(g['ios-export'].ok, false);

  // The photo library itself (not the picker) still needs its string.
  const lib = makeApp('trailmark-library', { ...SWIFT, 'Trailmark/Views/Saver.swift': 'import Photos\nfunc ask() { PHPhotoLibrary.requestAuthorization { _ in } }\n' });
  assert.match(byId(storeScan(lib, state.initProject(lib)))['ios-purpose'].detail, /NSPhotoLibraryUsageDescription missing/);
});

test('a SwiftUI app: its sign-in screen brings the account deletion check, and StoreKit counts as taking payments', () => {
  const dir = makeApp('trailmark-2', SWIFT);
  const s = state.initProject(dir);
  const features = featuresOf(s);
  assert.equal(features.accounts, true);
  assert.equal(features.payments, true);
  assert.equal(s.profile.detected.payments.how, 'hint');
  assert.match(s.profile.detected.payments.why, /^in-app purchase code is in Trailmark\/Store\/StoreManager\.swift$/);
  assert.ok(paperworkFor(s.platforms, features, []).some((w) => w.key === 'apple-paid-apps'), 'the Paid Apps Agreement is on Needs you');
  assert.ok(s.checklist['pay-restore'], 'restore purchases is checked');

  const f = byId(storeScan(dir, s));
  assert.equal(f['ios-delete'].ok, true, f['ios-delete'].detail);

  // import StoreKit only for the review prompt isn't payments.
  const review = makeApp('trailmark-review', { 'Trailmark.xcodeproj/project.pbxproj': SWIFT['Trailmark.xcodeproj/project.pbxproj'], 'Trailmark/ContentView.swift': 'import SwiftUI\nimport StoreKit\nstruct ContentView: View {\n  @Environment(\\.requestReview) private var requestReview\n  var body: some View { Button("Rate") { requestReview() } }\n}\n' });
  assert.equal(featuresOf(state.initProject(review)).payments, false);
});

test('a Flutter app: image_picker needs the photo library and camera strings in ios/Runner/Info.plist', () => {
  const plist = (extra = '') => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleDisplayName</key>\n\t<string>Sprout</string>\n${extra}</dict>\n</plist>\n`;
  const app = {
    'pubspec.yaml': 'name: sprout\nversion: 1.0.0+1\n\ndependencies:\n  flutter:\n    sdk: flutter\n  image_picker: ^1.2.0\n\ndev_dependencies:\n  camera: ^0.11.0\n',
    'lib/main.dart': "import 'package:image_picker/image_picker.dart';\nFuture<void> pick() async { await ImagePicker().pickImage(source: ImageSource.camera); }\n",
    'ios/Runner.xcodeproj/project.pbxproj': '{ PRODUCT_BUNDLE_IDENTIFIER = garden.sprout.app; INFOPLIST_FILE = Runner/Info.plist; }\n',
    'ios/Runner/Info.plist': plist(),
  };
  const dir = makeApp('sprout', app);
  const f = byId(storeScan(dir, state.initProject(dir)));
  assert.equal(f['ios-purpose'].ok, false);
  // camera is only a dev dependency here, so its microphone string isn't asked for.
  assert.equal(f['ios-purpose'].detail, 'NSPhotoLibraryUsageDescription missing; NSCameraUsageDescription missing');

  const good = makeApp('sprout-good', { ...app, 'ios/Runner/Info.plist': plist('\t<key>NSPhotoLibraryUsageDescription</key>\n\t<string>Sprout adds photos of your plants to their diary.</string>\n\t<key>NSCameraUsageDescription</key>\n\t<string>Sprout takes photos of your plants for their diary.</string>\n') });
  const g = byId(storeScan(good, state.initProject(good)));
  assert.equal(g['ios-purpose'].ok, true, g['ios-purpose'].detail);
});

test('a phone app with no website: no failing site or webhook alerts it can’t have', async () => {
  const dir = makeApp('moodnest', {
    'package.json': { name: 'moodnest', dependencies: { expo: '~54.0.0', 'react-native': '0.81.5', 'react-native-purchases': '^9.6.5' } },
    'app.json': { expo: { name: 'Moodnest', ios: { bundleIdentifier: 'app.moodnest.ios' } } },
    'app/paywall.tsx': "import Purchases from 'react-native-purchases';\nexport const restore = () => Purchases.restorePurchases();\n",
  });
  const s = state.initProject(dir);
  assert.deepEqual(s.platforms, ['android', 'ios']);
  const by = byId(await runVerify(s, { env: {}, files: walk(dir), only: ['pay-alerts', 'mon-alerts'], fetch: async () => new Response('', { status: 404 }) }));
  assert.equal(by['pay-alerts'].ok, null);
  assert.match(by['pay-alerts'].detail, /App Store and Google Play purchases/);
  assert.equal(by['mon-alerts'].ok, null);
  assert.equal(by['mon-alerts'].detail, 'set sentry.org and sentry.project to check crash alerts');

  // With Sentry's crash alerts, it passes; with none, it says so, not "the site".
  const sentry = (rules) => async (url) => (/\/alert-rules\/|\/rules\//.test(String(url)) ? Response.json(rules) : new Response('', { status: 404 }));
  const env = { SENTRY_AUTH_TOKEN: 'sntrys_x' };
  const s2 = { ...s, config: { 'sentry.org': 'me', 'sentry.project': 'moodnest' } };
  let r = byId(await runVerify(s2, { env, files: walk(dir), only: ['mon-alerts'], fetch: sentry([{ id: '1' }]) }));
  assert.equal(r['mon-alerts'].ok, true, r['mon-alerts'].detail);
  assert.equal(r['mon-alerts'].detail, 'Sentry has 1 alert rule for crashes');
  r = byId(await runVerify(s2, { env, files: walk(dir), only: ['mon-alerts'], fetch: sentry([]) }));
  assert.equal(r['mon-alerts'].ok, false);
  assert.equal(r['mon-alerts'].detail, 'Sentry has no alert rules for crashes');

  // A web app still needs its downtime alert.
  const web = makeApp('moodnest-web', { 'package.json': { name: 'site', dependencies: { next: '15' } } });
  const w = byId(await runVerify(state.initProject(web), { env: {}, files: walk(web), only: ['mon-alerts'], fetch: async () => new Response('', { status: 404 }) }));
  assert.equal(w['mon-alerts'].ok, false);
  assert.match(w['mon-alerts'].detail, /when the site goes down/);
});
