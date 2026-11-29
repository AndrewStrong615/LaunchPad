// An app's own name and logo, read from its code (lib/identity.mjs), and the
// Flight Board's /api/apps/<slug>/logo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-identity-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';

const { cleanName, identify, imageType, logoFile, logoHeaders, placeholderName } = await import('../lib/identity.mjs');
const { STARTER_ICONS } = await import('../lib/starter-icons.mjs');
const { detectProject } = await import('../lib/detect.mjs');
const state = await import('../lib/state.mjs');
const { startServer } = await import('../lib/server.mjs');

// A real 1x1 PNG; a byte after its end makes another picture with the same look.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const png = (tag = '') => Buffer.concat([PNG, Buffer.from(tag)]);
const ICO = Buffer.from([0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
const short = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);

let n = 0;
function makeApp(files) {
  const dir = path.join(tmp, `app-${++n}`);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  }
  return dir;
}

test('names: what the app calls itself, not a starter or page name', () => {
  assert.equal(cleanName('Acme | Ship invoices faster'), 'Acme');
  assert.equal(cleanName('Acme — invoices'), 'Acme');
  assert.equal(cleanName('Ben &amp; Jerry&#39;s'), 'Ben & Jerry\'s');
  assert.equal(cleanName('acme-shop'), 'Acme Shop');
  for (const starter of ['Create Next App', 'Vite + React + TS', 'React App', 'vite-project', 'my-app', 'Home', 'Dashboard', '%sveltekit.title%', '$(PRODUCT_NAME)', '{{title}}', '   ']) {
    assert.equal(cleanName(starter), null, starter);
  }
  assert.equal(cleanName('<script>x</script>Acme'), 'scriptx/scriptAcme', 'no markup gets through');
  assert.equal([...cleanName('A'.repeat(80))].length, 40);
  assert.ok(placeholderName('src') && placeholderName('My App') && placeholderName('frontend'));
  assert.ok(!placeholderName('Invoicely'));

  // The page title beats the package name; the starter's title doesn't.
  let d = detectProject(makeApp({ 'package.json': { name: 'web', dependencies: { vite: '5' } }, 'index.html': '<html><head><title>Larder · Pantry tracker</title></head></html>' }));
  assert.equal(d.name, 'Larder');
  assert.equal(d.title, 'Larder');
  d = detectProject(makeApp({ 'package.json': { name: 'larder', dependencies: { vite: '5' } }, 'index.html': '<title>Vite + React</title>' }));
  assert.equal(d.name, 'Larder');
  assert.equal(d.title, null, 'only the package name to go on');
  // A manifest's name, or its short name when the full one is long.
  d = detectProject(makeApp({ 'package.json': { name: 'web', dependencies: { next: '15' } }, 'public/manifest.json': { name: 'Larder: the pantry tracker for busy households everywhere', short_name: 'Larder' } }));
  assert.equal(d.name, 'Larder');
  // Next.js metadata.
  d = detectProject(makeApp({ 'package.json': { name: 'web', dependencies: { next: '15' } }, 'app/layout.tsx': "export const metadata = { title: { default: 'Larder', template: '%s | Larder' } };" }));
  assert.equal(d.name, 'Larder');
  d = detectProject(makeApp({ 'package.json': { name: 'larder-web', dependencies: { next: '15' } }, 'app/layout.tsx': 'export const metadata = { title: "Create Next App" };' }));
  assert.equal(d.name, 'Larder Web');
  // Electron's productName, Capacitor's appName.
  assert.equal(detectProject(makeApp({ 'package.json': { name: 'x', productName: 'Larder Desktop', dependencies: { react: '18' } } })).name, 'Larder Desktop');
  assert.equal(detectProject(makeApp({ 'package.json': { name: 'x', dependencies: { '@capacitor/core': '6' } }, 'capacitor.config.ts': "const config = { appId: 'app.larder', appName: 'Larder' };" })).name, 'Larder');
});

test('logos: the icon the code points at, never a starter icon', () => {
  // Manifest icons: the biggest, served from public/.
  let dir = makeApp({
    'package.json': { name: 'larder', dependencies: { next: '15' } },
    'public/manifest.json': { icons: [{ src: '/icons/192.png', sizes: '192x192' }, { src: '/icons/512.png', sizes: '512x512' }, { src: '/icons/mask.png', sizes: '1024x1024', purpose: 'maskable' }] },
    'public/icons/192.png': png('192'),
    'public/icons/512.png': png('512'),
    'public/icons/mask.png': png('mask'),
    'public/favicon.ico': ICO,
  });
  let d = detectProject(dir);
  assert.deepEqual(d.logo, { path: 'public/icons/512.png', type: 'image/png', bytes: PNG.length + 3, hash: short(png('512')) });

  // <link rel="icon">: the apple-touch-icon before a favicon; %PUBLIC_URL% and Vite's / resolve to public/.
  dir = makeApp({
    'package.json': { name: 'larder', dependencies: { vite: '5' } },
    'index.html': '<link rel="icon" type="image/svg+xml" href="/brand.svg"><link rel="apple-touch-icon" href="%PUBLIC_URL%/touch.png">',
    'public/brand.svg': SVG,
    'public/touch.png': png('touch'),
  });
  assert.equal(detectProject(dir).logo.path, 'public/touch.png');
  fs.rmSync(path.join(dir, 'public/touch.png'));
  assert.deepEqual(detectProject(dir).logo, { path: 'public/brand.svg', type: 'image/svg+xml', bytes: SVG.length, hash: short(Buffer.from(SVG)) });

  // A favicon.ico only when there's nothing better; Next.js's app/icon.png before it.
  dir = makeApp({ 'package.json': { name: 'larder', dependencies: { next: '15' } }, 'app/favicon.ico': ICO });
  assert.equal(detectProject(dir).logo.type, 'image/x-icon');
  fs.writeFileSync(path.join(dir, 'app/icon.png'), png('next'));
  assert.equal(detectProject(dir).logo.path, 'app/icon.png');

  // Starter icons are passed over: vite.svg by name, any other by its bytes.
  dir = makeApp({ 'package.json': { name: 'larder', dependencies: { vite: '5' } }, 'index.html': '<link rel="icon" href="/vite.svg">', 'public/vite.svg': SVG, 'public/logo.png': png('starter') });
  STARTER_ICONS.add(short(png('starter')));
  try {
    assert.equal(detectProject(dir).logo, null);
  } finally {
    STARTER_ICONS.delete(short(png('starter')));
  }
  assert.equal(detectProject(dir).logo.path, 'public/logo.png');

  // Expo: app.json's icon.
  dir = makeApp({ 'package.json': { name: 'mise', dependencies: { expo: '52' } }, 'app.json': { expo: { name: 'Mise', icon: './assets/images/app-icon.png' } }, 'assets/images/app-icon.png': png('expo') });
  d = detectProject(dir);
  assert.equal(d.name, 'Mise');
  assert.equal(d.logo.path, 'assets/images/app-icon.png');

  // Flutter: its platform icons are Flutter's logo until a launcher icon tool replaces them.
  const flutter = { 'pubspec.yaml': 'name: quill_notes\n', 'web/manifest.json': { name: 'quill_notes', icons: [{ src: 'icons/Icon-512.png', sizes: '512x512' }] }, 'web/icons/Icon-512.png': png('flutter') };
  dir = makeApp(flutter);
  d = detectProject(dir);
  assert.equal(d.logo, null);
  assert.equal(d.name, 'Quill Notes');
  dir = makeApp({ ...flutter, 'pubspec.yaml': 'name: quill_notes\nflutter_launcher_icons:\n  image_path: "assets/icon/quill.png"\n', 'assets/icon/quill.png': png('quill') });
  assert.equal(detectProject(dir).logo.path, 'assets/icon/quill.png');

  // iOS: the biggest picture in the AppIcon set.
  dir = makeApp({
    'Package.swift': '// swift',
    'Larder/Assets.xcassets/AppIcon.appiconset/Contents.json': { images: [{ filename: 'small.png', size: '20x20', scale: '2x' }, { filename: 'big.png', size: '1024x1024', scale: '1x' }] },
    'Larder/Assets.xcassets/AppIcon.appiconset/small.png': png('s'),
    'Larder/Assets.xcassets/AppIcon.appiconset/big.png': png('b'),
  });
  assert.equal(detectProject(dir).logo.path, 'Larder/Assets.xcassets/AppIcon.appiconset/big.png');

  // A monorepo: the first app's logo, under its folder.
  dir = makeApp({ 'package.json': { name: 'larder', workspaces: ['apps/*'] }, 'apps/web/package.json': { name: 'web', dependencies: { next: '15' } }, 'apps/web/public/apple-touch-icon.png': png('mono') });
  assert.equal(detectProject(dir).logo.path, 'apps/web/public/apple-touch-icon.png');
});

test("logos: only real pictures inside the app's own folder", () => {
  const outside = makeApp({ 'secret.png': png('outside') });
  const dir = makeApp({
    'package.json': { name: 'larder', dependencies: { vite: '5' } },
    // Not a picture, whatever it's called.
    'public/logo.png': 'not a png',
    'public/manifest.json': { icons: [{ src: '../../../etc/passwd' }, { src: 'https://cdn.example.com/x.png' }, { src: '/../outside.png' }] },
  });
  fs.symlinkSync(path.join(outside, 'secret.png'), path.join(dir, 'public', 'icon.png'));
  assert.equal(identify(dir, { pkg: { name: 'larder' } }).logo, null);
  assert.equal(logoFile(dir, { path: '../app-1/package.json' }), null);
  assert.equal(logoFile(dir, { path: 'public/icon.png' }), null, 'a link out of the app');

  fs.writeFileSync(path.join(dir, 'public/logo.svg'), `<?xml version="1.0"?>\n<!-- hi -->\n${SVG.replace('<rect', '<script>alert(1)</script><rect')}`);
  assert.equal(imageType(fs.readFileSync(path.join(dir, 'public/logo.svg'))), 'image/svg+xml');
  assert.equal(identify(dir, { pkg: {} }).logo.path, 'public/logo.svg');
  // An SVG opened on its own can't run its script.
  assert.match(logoHeaders('image/svg+xml', 10)['content-security-policy'], /sandbox/);
  assert.equal(logoHeaders('image/svg+xml', 10)['x-content-type-options'], 'nosniff');
});

test('a name the app gives itself wins on each scan; its logo comes and goes with the code', () => {
  const dir = makeApp({ 'package.json': { name: 'larder', dependencies: { vite: '5' } } });
  let s = state.refreshState(null, detectProject(dir));
  assert.equal(s.name, 'Larder');
  assert.equal(s.logo, null);
  assert.equal(state.summarize(s, { accounts: [] }).logo, null);
  fs.writeFileSync(path.join(dir, 'index.html'), '<title>Larder Pro</title><link rel="icon" href="/l.png">');
  fs.mkdirSync(path.join(dir, 'public'));
  fs.writeFileSync(path.join(dir, 'public/l.png'), png('pro'));
  s = state.refreshState(s, detectProject(dir));
  assert.equal(s.name, 'Larder Pro');
  assert.deepEqual(state.summarize(s, { accounts: [] }).logo, { type: 'image/png', hash: short(png('pro')) });
  fs.writeFileSync(path.join(dir, 'index.html'), '<title>Vite App</title>');
  fs.rmSync(path.join(dir, 'public/l.png'));
  s = state.refreshState(s, detectProject(dir));
  assert.equal(s.name, 'Larder Pro', 'no name of its own now: the last one sticks');
  assert.equal(s.logo, null);
});

test('the Flight Board serves the logo', async () => {
  const dir = makeApp({ 'package.json': { name: 'larder', dependencies: { vite: '5' } }, 'public/favicon.svg': SVG });
  state.initProject(dir);
  const { server, url: u } = await startServer({ port: 0 });
  // Node 18's fetch doesn't fall back from ::1 to 127.0.0.1 for "localhost".
  const url = u.replace('localhost', '127.0.0.1');
  try {
    const apps = await (await fetch(`${url}/api/apps`)).json();
    const app = apps.find((a) => a.slug === 'larder');
    assert.deepEqual(app.logo, { type: 'image/svg+xml', hash: short(Buffer.from(SVG)) });
    const res = await fetch(`${url}/api/apps/larder/logo`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/svg+xml');
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
    assert.equal(await res.text(), SVG);
    fs.rmSync(path.join(dir, 'public/favicon.svg'));
    assert.equal((await fetch(`${url}/api/apps/larder/logo`)).status, 404);
  } finally {
    server.close();
  }
});
