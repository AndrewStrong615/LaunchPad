// An app's own name and logo, read from its code, so Liftoff shows the app
// the way its users see it instead of a letter tile and a package name.
//
// Name: what the app calls itself in its Expo, Capacitor, Electron or React
// Native config, its web app manifest, its Next.js metadata, its page title,
// or its iOS and Android app names. Starter names ("Create Next App",
// "Vite + React") and page names ("Home", "Dashboard") don't count.
//
// Logo: the icon the code points at (Expo's icon, manifest icons,
// <link rel="icon">, Next.js metadata, flutter_launcher_icons), else a file
// where apps keep one (app/icon.png, public/apple-touch-icon.png, logo.svg,
// the iOS AppIcon, Android's ic_launcher). Icons that framework starters ship
// (lib/starter-icons.mjs) aren't the app's own, so they're passed over.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { STARTER_ICONS } from './starter-icons.mjs';

export const LOGO_MAX_BYTES = 1024 * 1024;
const TEXT_MAX_BYTES = 256 * 1024;

// ---------- reading files inside the app, safely ----------

// A regular file inside root (not a link out of it), or null.
function fileIn(root, rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) return null;
  const abs = path.resolve(root, rel);
  const back = path.relative(root, abs);
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return null;
  try {
    const st = fs.lstatSync(abs);
    return st.isFile() ? { abs, rel: back.split(path.sep).join('/'), size: st.size } : null;
  } catch {
    return null;
  }
}

function text(root, rel) {
  const f = fileIn(root, rel);
  if (!f || f.size > TEXT_MAX_BYTES) return '';
  try {
    return fs.readFileSync(f.abs, 'utf8');
  } catch {
    return '';
  }
}

function json(root, rel) {
  const t = text(root, rel);
  if (!t) return null;
  try {
    const v = JSON.parse(t);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

function dirs(root, rel) {
  try {
    return fs.readdirSync(path.join(root, rel), { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== 'Pods').map((e) => (rel ? `${rel}/${e.name}` : e.name));
  } catch {
    return [];
  }
}

// ---------- the name ----------

// Names that starters and templates come with, and page names a <title>
// often holds, none of which say which app this is.
const NOT_A_NAME = /^(src|source|create next app|next\.?js( app)?|next[ _-]?app|react app|vite( app| project)?|vite \+ .*|vite-project|my[ _-]?(app|project|site|website)|new[ _-]?(app|project)|expo( app)?|svelte ?kit( app)?|astro|nuxt( app)?|remix|t3 app|create t3 app|app|web|website|web ?app|site|frontend|front-end|client|home|index|dashboard|log ?in|sign ?in|sign ?up|untitled.*|document|loading.*|welcome.*|starter|template|demo|example|test|hello,? world!?|a new flutter project\.?)$/i;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', middot: '·', bull: '•', rsquo: '’', lsquo: '‘' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return Number.isFinite(n) && n > 31 && n < 0x10ffff ? String.fromCodePoint(n) : '';
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});

// True for a starter's or folder's name that doesn't say which app this is
// ("my-app", "vite-project", "frontend", "src").
export const placeholderName = (name) => typeof name !== 'string' || !name.trim() || NOT_A_NAME.test(name.trim());

export function titleCase(name) {
  return String(name).split(/[\s._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

// A name fit to show, or null: the part before a tagline ("Acme | Ship
// faster" is Acme), no markup or template placeholders, at most 40 letters.
export function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  let s = decode(raw).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!s || /%[\w.]*%|%s\b|\{\{|\$\{|<%|\$\(|@string\//.test(s)) return null;
  s = s.split(/\s+[|·•—–-]\s+|:\s+/)[0];
  s = s.replace(/[<>{}[\]`"$\\|;=*~^]/g, '').replace(/\s+/g, ' ').trim();
  if (!s || !/[\p{L}\p{N}]/u.test(s) || NOT_A_NAME.test(s)) return null;
  // A package-style name ("acme-shop", "acme_shop") reads better as words.
  if (/^[a-z0-9]+([._-][a-z0-9]+)*$/.test(s)) s = titleCase(s);
  return [...s].slice(0, 40).join('').trim() || null;
}

const MANIFESTS = ['public/manifest.json', 'public/manifest.webmanifest', 'public/site.webmanifest', 'static/manifest.json', 'static/manifest.webmanifest', 'static/site.webmanifest', 'src/manifest.json', 'web/manifest.json', 'manifest.json', 'site.webmanifest', 'manifest.webmanifest'];
const HTML = ['index.html', 'public/index.html', 'src/index.html', 'src/app.html', 'web/index.html', 'www/index.html'];
const LAYOUTS = ['app', 'src/app'].flatMap((d) => ['tsx', 'jsx', 'ts', 'js'].map((x) => `${d}/layout.${x}`));
const CAPACITOR = ['capacitor.config.json', 'capacitor.config.ts', 'capacitor.config.js'];

// The Next.js metadata title: `title: 'Acme'` or `title: { default: 'Acme' }`.
const metadataTitle = (src) => (src.match(/\btitle\s*:\s*(?:\{[^}]*?\bdefault\s*:\s*)?(['"`])([^'"`\n]{1,120})\1/) || [])[2];

function nameOf(root, { pkg, expo, appJson }) {
  const tries = [
    () => expo?.name,
    () => {
      for (const f of CAPACITOR) {
        const t = text(root, f);
        const v = f.endsWith('.json') ? json(root, f)?.appName : (t.match(/\bappName\s*:\s*(['"`])([^'"`\n]+)\1/) || [])[2];
        if (v) return v;
      }
    },
    () => pkg.productName,
    () => pkg.displayName,
    () => (!expo ? appJson?.displayName : null),
    () => {
      for (const f of MANIFESTS) {
        const m = json(root, f);
        if (!m) continue;
        const full = cleanName(m.name);
        const short = cleanName(m.short_name);
        if (full && (full.length <= 30 || !short)) return full;
        if (short) return short;
      }
    },
    () => {
      for (const f of LAYOUTS) {
        const v = metadataTitle(text(root, f));
        if (v) return v;
      }
    },
    () => {
      for (const f of ['nuxt.config.ts', 'nuxt.config.js']) {
        const v = metadataTitle(text(root, f));
        if (v) return v;
      }
    },
    () => {
      for (const f of HTML) {
        const v = (text(root, f).match(/<title[^>]*>([^<]{1,120})<\/title>/i) || [])[1];
        if (cleanName(v)) return v;
      }
    },
    () => {
      for (const d of [...dirs(root, 'ios'), ...dirs(root, '')]) {
        const v = (text(root, `${d}/Info.plist`).match(/<key>CFBundleDisplayName<\/key>\s*<string>([^<]+)<\/string>/) || [])[1];
        if (cleanName(v)) return v;
      }
    },
    () => (text(root, 'android/app/src/main/res/values/strings.xml').match(/<string\s+name="app_name"[^>]*>([^<]+)<\/string>/) || [])[1],
  ];
  for (const t of tries) {
    const name = cleanName(t());
    if (name) return name;
  }
  return null;
}

// ---------- the logo ----------

// What an image is, from its first bytes (never from its name).
export function imageType(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return 'image/x-icon';
  const head = buf.toString('utf8', 0, 4096).replace(/^﻿/, '');
  if (/^\s*(<\?xml[^>]*>\s*)?((<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)\s*)*<svg[\s>]/i.test(head)) return 'image/svg+xml';
  return null;
}

export const LOGO_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/x-icon': 'ico', 'image/svg+xml': 'svg' };

// Files named after a framework or tool are its logo, not the app's.
const TOOL_LOGO = /^(vite|react|next|vercel|nuxt|svelte|vue|astro|remix|expo|flutter|preact|solid|lit|qwik|typescript|angular|tailwind|turbo|nx|file|globe|window)(-logo)?\.svg$/i;

// The logo at rel, read and checked: { path, type, bytes, hash }, or null.
export function logoAt(root, rel) {
  const f = fileIn(root, rel);
  if (!f || f.size === 0 || f.size > LOGO_MAX_BYTES || TOOL_LOGO.test(path.basename(f.rel))) return null;
  let buf;
  try {
    buf = fs.readFileSync(f.abs);
  } catch {
    return null;
  }
  const type = imageType(buf);
  if (!type) return null;
  const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
  if (STARTER_ICONS.has(hash)) return null;
  return { path: f.rel, type, bytes: buf.length, hash };
}

// Where a link in a page points, among the app's files: "/favicon.svg" is
// served from public/ (or static/, or next to the page).
function resolveHref(href, from) {
  if (typeof href !== 'string') return [];
  let h = href.trim().replace(/^%(PUBLIC_URL|BASE_URL|sveltekit\.assets)%/i, '').replace(/[?#].*$/, '');
  if (!h || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(h)) return [];
  try {
    h = decodeURIComponent(h);
  } catch {}
  const dir = path.posix.dirname(from);
  const base = dir === '.' ? '' : `${dir}/`;
  if (h.startsWith('/')) return [`${base}${h.slice(1)}`, `public${h}`, `static${h}`, h.slice(1)];
  return [path.posix.normalize(`${base}${h}`), path.posix.normalize(`public/${h.replace(/^\.\//, '')}`)];
}

const sizeOf = (sizes) => Math.max(0, ...String(sizes || '').split(/\s+/).map((s) => (s === 'any' ? 1024 : Number(s.split(/x/i)[0]) || 0)));

// Icons the app's config and pages point at, best first.
function declared(root, { expo, flutterIcons }) {
  const out = [];
  if (expo) {
    const ios = typeof expo.ios?.icon === 'string' ? expo.ios.icon : expo.ios?.icon?.light;
    for (const p of [expo.icon, ios, expo.android?.icon, expo.web?.favicon]) if (typeof p === 'string') out.push(path.posix.normalize(p.replace(/^\.\//, '')));
  }
  for (const f of flutterIcons) {
    for (const m of text(root, f).matchAll(/^\s*image_path(?:_ios|_android)?\s*:\s*["']?([^"'\n#]+?)["']?\s*$/gm)) out.push(m[1].trim());
  }
  for (const f of MANIFESTS) {
    const icons = json(root, f)?.icons;
    if (!Array.isArray(icons)) continue;
    const ranked = icons.filter((i) => i && typeof i.src === 'string')
      .map((i) => ({ src: i.src, size: sizeOf(i.sizes) + (/\.svg$/i.test(i.src) ? 2048 : 0), masked: /maskable/.test(i.purpose || '') && !/any/.test(i.purpose || '') }))
      .sort((a, b) => a.masked - b.masked || b.size - a.size);
    for (const i of ranked) out.push(...resolveHref(i.src, f));
  }
  for (const f of LAYOUTS) {
    for (const m of text(root, f).matchAll(/\b(?:icon|apple|shortcut)\s*:\s*(['"`])([^'"`\n]+\.(?:png|svg|ico|jpe?g|webp))\1/g)) out.push(...resolveHref(m[2], 'public/x'));
  }
  for (const f of HTML) {
    const links = [...text(root, f).matchAll(/<link\b[^>]*>/gi)].map(([tag]) => {
      const attr = (k) => (tag.match(new RegExp(`\\b${k}\\s*=\\s*(["'])([^"']*)\\1`, 'i')) || [])[2] || '';
      return { rel: attr('rel').toLowerCase(), href: attr('href'), size: sizeOf(attr('sizes')) };
    }).filter((l) => /\b(icon|apple-touch-icon(-precomposed)?|mask-icon)\b/.test(l.rel) && !/mask-icon/.test(l.rel));
    const rank = (l) => (/apple-touch-icon/.test(l.rel) ? 3000 : 0) + (/\.svg$/i.test(l.href) ? 2048 : 0) + l.size;
    for (const l of links.sort((a, b) => rank(b) - rank(a))) out.push(...resolveHref(l.href, f));
  }
  return out;
}

const NEXT_ICONS = ['app', 'src/app'].flatMap((d) => ['icon.svg', 'icon.png', 'icon.jpg', 'icon.jpeg', 'icon.webp', 'apple-icon.png', 'apple-icon.jpg', 'favicon.ico'].map((f) => `${d}/${f}`));
const PUBLIC_DIRS = ['public', 'static', 'src/assets', 'assets', 'web', 'www', 'resources', ''];
const ICON_FILES = ['apple-touch-icon.png', 'apple-touch-icon-precomposed.png', 'icon.svg', 'icon.png', 'app-icon.png', 'favicon.svg', 'android-chrome-512x512.png', 'android-chrome-192x192.png', 'logo.svg', 'logo.png', 'images/icon.png', 'images/logo.svg', 'images/logo.png', 'img/logo.svg', 'img/logo.png', 'icons/icon-512x512.png', 'icons/icon-192x192.png', 'icons/Icon-512.png', 'icons/Icon-192.png', 'favicon.png', 'logo512.png', 'logo192.png', 'favicon.ico'];
// PNG only: new Android Studio projects come with the stock robot as .webp.
const ANDROID = ['android/app/src/main/res', 'app/src/main/res'].flatMap((r) => ['xxxhdpi', 'xxhdpi', 'xhdpi', 'hdpi'].map((d) => `${r}/mipmap-${d}/ic_launcher.png`));

// The biggest picture in each AppIcon set of an iOS project.
function appIcons(root) {
  const sets = [];
  const look = (rel, depth) => {
    for (const d of dirs(root, rel)) {
      if (d.endsWith('/AppIcon.appiconset')) sets.push(d);
      else if (depth > 0) look(d, depth - 1);
    }
  };
  look('ios', 3);
  for (const d of dirs(root, '')) if (d !== 'ios' && d !== 'android' && d !== 'node_modules') look(d, 1);
  return sets.flatMap((set) => {
    const images = json(root, `${set}/Contents.json`)?.images;
    if (!Array.isArray(images)) return [];
    return images.filter((i) => typeof i?.filename === 'string')
      .map((i) => ({ file: `${set}/${i.filename}`, px: (Number(String(i.size || '').split('x')[0]) || 0) * (Number(String(i.scale || '1x').replace('x', '')) || 1) }))
      .sort((a, b) => b.px - a.px)
      .map((i) => i.file);
  });
}

// What the code says the app is called and looks like:
// { name: string|null, logo: { path, type, bytes, hash }|null }.
// pkg, expo and appJson are package.json, app.json's "expo" and app.json,
// already read by lib/detect.mjs.
export function identify(root, { pkg = {}, expo = null, appJson = null, pubspec = '' } = {}) {
  root = path.resolve(root);
  const flutterIcons = ['pubspec.yaml', 'flutter_launcher_icons.yaml'].filter((f) => /image_path/.test(text(root, f)));
  // Flutter's iOS, Android and web icons are Flutter's logo until a launcher
  // icon tool makes them from the app's own picture (which is used first anyway).
  const flutterDefaults = !!pubspec && !flutterIcons.length;
  const platformFolder = (rel) => /^(web|ios|android|macos|windows|linux)\//.test(rel);

  const candidates = [
    ...declared(root, { expo, flutterIcons }),
    ...NEXT_ICONS,
    ...PUBLIC_DIRS.flatMap((d) => ICON_FILES.map((f) => (d ? `${d}/${f}` : f))),
    '.github/logo.svg', '.github/logo.png', 'docs/logo.svg', 'docs/logo.png',
    ...appIcons(root),
    ...ANDROID,
  ];
  const seen = new Set();
  let ico = null;
  for (const rel of candidates) {
    const key = path.posix.normalize(rel);
    if (seen.has(key) || key.startsWith('..')) continue;
    seen.add(key);
    if (flutterDefaults && platformFolder(key)) continue;
    const logo = logoAt(root, key);
    if (!logo) continue;
    // A .ico is usually 16 to 48 pixels: any other picture of the app looks better.
    if (logo.type !== 'image/x-icon') return { name: nameOf(root, { pkg, expo, appJson }), logo };
    ico ||= logo;
  }
  return { name: nameOf(root, { pkg, expo, appJson }), logo: ico };
}

// ---------- serving it ----------

// The logo's bytes for a page to show, checked again as they're read, or null.
export function logoFile(root, logo) {
  if (!logo?.path) return null;
  const f = fileIn(path.resolve(root), logo.path);
  if (!f || f.size === 0 || f.size > LOGO_MAX_BYTES) return null;
  try {
    const body = fs.readFileSync(f.abs);
    const type = imageType(body);
    return type ? { body, type } : null;
  } catch {
    return null;
  }
}

// Headers for a logo that came from someone's code: an SVG opened on its own
// runs no script and loads nothing (CSP sandbox), and nothing sniffs it as a page.
export function logoHeaders(type, length, cache = 'private, max-age=604800') {
  return {
    'content-type': type,
    'content-length': length,
    'cache-control': cache,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'cross-origin-resource-policy': 'same-origin',
  };
}
