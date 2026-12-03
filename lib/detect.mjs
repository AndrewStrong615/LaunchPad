// Reads a project directory and works out what kind of app it is:
// which platforms it ships to, which framework it uses, and which
// launch integrations are already wired up.
import fs from 'node:fs';
import path from 'node:path';
import { identify } from './identity.mjs';

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function exists(dir, rel) {
  return fs.existsSync(path.join(dir, rel));
}

function listDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

export function slugify(name) {
  return String(name || 'app')
    .toLowerCase()
    .replace(/^@[^/]+\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'app';
}

function titleCase(slug) {
  return slug
    .split('-')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

const WEB_FRAMEWORKS = [
  ['next', 'Next.js'],
  ['nuxt', 'Nuxt'],
  ['@sveltejs/kit', 'SvelteKit'],
  ['astro', 'Astro'],
  ['@remix-run/react', 'Remix'],
  ['vite', 'Vite'],
  ['react-scripts', 'Create React App'],
  ['vue', 'Vue'],
  ['react', 'React'],
];

// Node apps that run their own web server, for apps with no front-end
// framework above: they serve pages or an API themselves, so they're web apps,
// not static sites. Only apps with something that starts them count, so a
// library that depends on Express isn't mistaken for an app.
const NODE_SERVERS = [
  ['@nestjs/core', 'NestJS'],
  ['@adonisjs/core', 'AdonisJS'],
  ['fastify', 'Fastify'],
  ['hono', 'Hono'],
  ['koa', 'Koa'],
  ['@hapi/hapi', 'hapi'],
  ['express', 'Express'],
];

// What deploys an Expo, React Native or Flutter app's web build. The Expo
// starter ships react-native-web and `flutter create` makes a web/ folder, so
// those alone don't make a phone app a website: a host's config, or a script
// or workflow that builds or deploys for the web, does.
const WEB_DEPLOY_FILES = [['vercel.json', 'vercel.json'], ['.vercel', 'Vercel'], ['netlify.toml', 'netlify.toml'], ['.netlify', 'Netlify'], ['wrangler.toml', 'wrangler.toml'], ['wrangler.json', 'wrangler.json'], ['wrangler.jsonc', 'wrangler.jsonc']];
const WEB_BUILD = /\beas\s+deploy\b|\bexpo\s+export:web\b|\bexpo\s+export\b[^\n&|;]*(?:--platform|-p)[\s=]+(?:web|all)\b|\bexpo\s+build:web\b|\bflutter\s+build\s+web\b/;
function webDeploy(root, pkg) {
  for (const [f, label] of WEB_DEPLOY_FILES) if (exists(root, f)) return `${label} deploys it to the web`;
  if (readJson(path.join(root, 'firebase.json'))?.hosting) return 'Firebase Hosting serves it on the web';
  const script = Object.entries(pkg.scripts || {}).find(([, cmd]) => WEB_BUILD.test(String(cmd)));
  if (script) return `the ${script[0]} script builds it for the web`;
  const dir = path.join(root, '.github/workflows');
  for (const f of listDir(dir).filter((x) => /\.ya?ml$/.test(x))) if (WEB_BUILD.test(readText(path.join(dir, f)))) return `.github/workflows/${f} builds it for the web`;
  for (const f of ['codemagic.yaml', 'Makefile']) if (WEB_BUILD.test(readText(path.join(root, f)))) return `${f} builds it for the web`;
  return null;
}

// Python and Ruby apps: the libraries in requirements.txt, pyproject.toml,
// Pipfile or the Gemfile, lower-cased (lib/profile.mjs reads them too).
// Liftoff reads these apps' code less closely than JavaScript's.
export function pythonPackages(root) {
  const names = new Set();
  const add = (n) => n && names.add(n.toLowerCase().replace(/_/g, '-'));
  for (const f of ['requirements.txt', 'requirements/base.txt', 'requirements/production.txt', 'requirements/prod.txt']) {
    for (const line of readText(path.join(root, f)).split('\n')) add((line.match(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/) || [])[1]);
  }
  const toml = readText(path.join(root, 'pyproject.toml'));
  const list = toml.match(/^\s*dependencies\s*=\s*\[([\s\S]*?)\]\s*$/m);
  if (list) for (const m of list[1].matchAll(/["']\s*([A-Za-z0-9][A-Za-z0-9._-]*)/g)) add(m[1]);
  // Poetry's [tool.poetry.dependencies] and the Pipfile's [packages]: name = "…"
  for (const [text, head] of [[toml, 'tool\\.poetry\\.dependencies'], [readText(path.join(root, 'Pipfile')), 'packages']]) {
    const sec = text.match(new RegExp(`^\\[${head}\\]\\s*$([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, 'm'));
    if (sec) for (const m of sec[1].matchAll(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/gm)) if (m[1] !== 'python') add(m[1]);
  }
  return names;
}
export function rubyGems(root) {
  const names = new Set();
  for (const m of readText(path.join(root, 'Gemfile')).matchAll(/^\s*gem\s+['"]([^'"]+)['"]/gm)) names.add(m[1].toLowerCase());
  return names;
}
const PYTHON_FRAMEWORKS = [['django', 'Django'], ['flask', 'Flask'], ['fastapi', 'FastAPI'], ['starlette', 'Starlette'], ['streamlit', 'Streamlit']];
const RUBY_FRAMEWORKS = [['rails', 'Rails'], ['sinatra', 'Sinatra'], ['hanami', 'Hanami']];
// Frameworks whose code Liftoff's code checks barely read.
export const LIGHTLY_READ = { Python: new Set(['Python', ...PYTHON_FRAMEWORKS.map(([, l]) => l)]), Ruby: new Set(['Ruby', ...RUBY_FRAMEWORKS.map(([, l]) => l)]) };
export const lightlyRead = (framework) => Object.keys(LIGHTLY_READ).find((lang) => String(framework || '').split(' + ').some((f) => LIGHTLY_READ[lang].has(f))) || null;

function nodeServer(root, pkg, has) {
  const scripts = pkg.scripts || {};
  if (!scripts.start && !scripts.dev && !pkg.main) return null;
  for (const [dep, label] of NODE_SERVERS) if (has(dep)) return label;
  // Plain node:http: the file `npm start` runs (or "main") creates the server.
  const entry = (String(scripts.start || '').match(/\bnode\s+(?:-\S+\s+)*([\w./-]+\.[cm]?[jt]s)\b/) || [])[1] || pkg.main;
  if (typeof entry !== 'string') return null;
  const file = path.resolve(root, entry);
  if (path.relative(root, file).startsWith('..')) return null;
  return /\bcreateServer\s*\(/.test(readText(file)) ? 'Node.js' : null;
}

// "module RailsBlog … class Application" in config/application.rb → "rails-blog"
function railsName(root) {
  const m = readText(path.join(root, 'config/application.rb')).match(/^module\s+([A-Z]\w*)\s*$[\s\S]*?class\s+Application\b/m);
  return m ? m[1].replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase() : null;
}

// The AI app builder the code came from, when it left a mark: Lovable's
// component tagger or project link, Bolt's .bolt folder, v0's chat link,
// Replit's .replit file, Cursor's or Windsurf's rules. The first one wins: a
// Lovable app later edited in Cursor still syncs and deploys through Lovable.
export const BUILDERS = { lovable: 'Lovable', bolt: 'Bolt', v0: 'v0', replit: 'Replit', cursor: 'Cursor', windsurf: 'Windsurf' };
function builderOf(root, has) {
  const readme = readText(path.join(root, 'README.md')).slice(0, 20_000);
  if (has('lovable-tagger') || /\blovable\.dev\/projects\//.test(readme)) return 'lovable';
  if (exists(root, '.bolt')) return 'bolt';
  if (/\bv0\.(dev|app)\/chat\b/.test(readme)) return 'v0';
  if (exists(root, '.replit')) return 'replit';
  if (exists(root, '.cursor') || exists(root, '.cursorrules')) return 'cursor';
  if (exists(root, '.windsurf') || exists(root, '.windsurfrules')) return 'windsurf';
  return null;
}

// Sign-in through supabase-js alone, with no @supabase/ssr, the way Lovable
// and Bolt apps do it: the code calls supabase.auth.signIn… or signUp. Reads
// at most a few hundred source files in the usual folders.
const CODE_DIRS = ['src', 'app', 'pages', 'components', 'lib', 'hooks', 'utils', 'services'];
const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|vue|svelte)$/;
const SKIP_DIR = new Set(['node_modules', 'dist', 'build', '.next', '.git', 'coverage', 'public']);
function callsSupabaseSignIn(root) {
  let left = 400;
  const look = (dir) => {
    for (const name of listDir(dir)) {
      if (left <= 0) return false;
      const full = path.join(dir, name);
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP_DIR.has(name) && look(full)) return true;
      } else if (CODE_FILE.test(name) && st.size < 300_000) {
        left--;
        if (/\.auth\s*\.\s*(signIn\w*|signUp)\s*\(/.test(readText(full))) return true;
      }
    }
    return false;
  };
  return CODE_DIRS.some((d) => exists(root, d) && look(path.join(root, d)));
}

function detectOne(root) {
  const pkg = readJson(path.join(root, 'package.json')) || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const has = (name) => Object.prototype.hasOwnProperty.call(deps, name);
  const appJson = readJson(path.join(root, 'app.json'));
  const expoConfig = appJson?.expo;
  const pubspec = readText(path.join(root, 'pubspec.yaml'));

  const platforms = new Set();
  let framework = null;
  // Phone apps that could also build for the web: { why } when something
  // deploys the web build, else { why: null } (the owner can still say yes).
  let web = null;

  if (has('@capacitor/core')) {
    framework = 'Capacitor';
    platforms.add('web');
    if (has('@capacitor/ios') || exists(root, 'ios')) platforms.add('ios');
    if (has('@capacitor/android') || exists(root, 'android')) platforms.add('android');
  } else if (has('expo') || expoConfig || exists(root, 'app.config.js') || exists(root, 'app.config.ts')) {
    framework = 'Expo';
    platforms.add('ios').add('android');
    if (has('react-native-web') || has('react-dom')) web = { why: webDeploy(root, pkg) };
  } else if (has('react-native')) {
    framework = 'React Native';
    platforms.add('ios').add('android');
    if (has('react-native-web')) web = { why: webDeploy(root, pkg) };
  } else if (pubspec) {
    framework = 'Flutter';
    if (exists(root, 'ios')) platforms.add('ios');
    if (exists(root, 'android')) platforms.add('android');
    // A Flutter app for the web alone is a web app; next to iOS or Android, its web/ folder is optional.
    if (exists(root, 'web')) {
      if (platforms.size) web = { why: webDeploy(root, pkg) };
      else platforms.add('web');
    }
  }
  if (web?.why) platforms.add('web');

  if (!framework) {
    for (const [dep, label] of WEB_FRAMEWORKS) {
      if (has(dep)) {
        framework = label;
        platforms.add('web');
        break;
      }
    }
  }
  if (!framework) {
    framework = nodeServer(root, pkg, has);
    if (framework) platforms.add('web');
  }
  const py = pythonPackages(root);
  const gems = rubyGems(root);
  if (!framework && (py.size || exists(root, 'manage.py'))) {
    framework = (PYTHON_FRAMEWORKS.find(([n]) => py.has(n)) || [null, exists(root, 'manage.py') ? 'Django' : 'Python'])[1];
    platforms.add('web');
  }
  if (!framework && gems.size) {
    framework = (RUBY_FRAMEWORKS.find(([n]) => gems.has(n)) || [null, 'Ruby'])[1];
    platforms.add('web');
  }
  const lib = (...names) => names.some((n) => py.has(n) || gems.has(n));

  const iosDir = exists(root, 'ios') ? path.join(root, 'ios') : root;
  if (
    listDir(iosDir).some((f) => f.endsWith('.xcodeproj') || f.endsWith('.xcworkspace')) ||
    exists(root, 'Package.swift')
  ) {
    platforms.add('ios');
    framework ||= 'Swift';
  }
  if (exists(root, 'android/build.gradle') || exists(root, 'android/build.gradle.kts') || exists(root, 'app/build.gradle') || exists(root, 'app/build.gradle.kts')) {
    platforms.add('android');
    framework ||= 'Android (Gradle)';
  }
  if (!platforms.size && (exists(root, 'index.html') || exists(root, 'public/index.html'))) {
    platforms.add('web');
    framework ||= 'Static site';
  }

  const rawName =
    expoConfig?.name ||
    (pubspec.match(/^name:\s*(\S+)/m) || [])[1] ||
    pkg.name ||
    (readText(path.join(root, 'pyproject.toml')).match(/^\[(?:project|tool\.poetry)\][^[]*?^name\s*=\s*["']([^"']+)["']/m) || [])[1] ||
    railsName(root) ||
    path.basename(root);
  const slug = slugify(rawName);
  // The name and logo the app gives itself (lib/identity.mjs), when it has them.
  const own = identify(root, { pkg, expo: expoConfig, appJson, pubspec });
  const name = own.name || (/[A-Z\s]/.test(rawName) && !rawName.startsWith('@') ? rawName : titleCase(slug));

  const workflows = listDir(path.join(root, '.github/workflows'));
  const dep = (prefix) => Object.keys(deps).some((d) => d.startsWith(prefix));
  const firebaseJson = readJson(path.join(root, 'firebase.json'));
  // Example env files name the database host even when the code only uses a
  // plain Postgres client (pg, postgres.js, Drizzle, Prisma).
  const envExample = ['.env.example', '.env.sample', '.env.local.example', '.env.template'].map((f) => readText(path.join(root, f))).join('\n');
  const integrations = {
    stripe: has('stripe') || has('@stripe/stripe-js') || has('@stripe/stripe-react-native') || lib('stripe', 'dj-stripe'),
    revenuecat: has('react-native-purchases') || has('@revenuecat/purchases-js') || /purchases_flutter/.test(pubspec),
    supabase: has('@supabase/supabase-js') || /supabase_flutter/.test(pubspec) || lib('supabase'),
    posthog: Object.keys(deps).some((d) => d.startsWith('posthog')) || /posthog/.test(pubspec) || lib('posthog', 'posthog-ruby'),
    sentry: Object.keys(deps).some((d) => d.startsWith('@sentry/')) || /sentry/.test(pubspec) || lib('sentry-sdk', 'sentry-ruby', 'sentry-rails', 'sentry-raven'),
    vercel: exists(root, 'vercel.json') || exists(root, '.vercel'),
    cloudflare: exists(root, 'wrangler.toml') || exists(root, 'wrangler.json') || exists(root, 'wrangler.jsonc'),
    githubActions: workflows.some((f) => /\.ya?ml$/.test(f)),
    eas: exists(root, 'eas.json'),
    fastlane: exists(root, 'fastlane') || exists(root, 'ios/fastlane'),
    lemonsqueezy: has('@lemonsqueezy/lemonsqueezy.js'),
    paddle: has('@paddle/paddle-js') || has('@paddle/paddle-node-sdk'),
    polar: dep('@polar-sh/') || lib('polar-sdk'),
    // The App Store's and Google Play's own billing, without a service in between.
    storeIap: has('expo-iap') || has('react-native-iap') || has('expo-in-app-purchases') || /^\s+in_app_purchase:/m.test(pubspec),
    paypal: dep('@paypal/') || has('paypal-rest-sdk') || lib('paypalrestsdk', 'paypal-server-sdk', 'paypal-checkout-serversdk', 'paypal-sdk-rest', 'paypal-checkout-sdk'),
    firebase: has('firebase') || has('firebase-admin') || has('@react-native-firebase/app') || /firebase_core/.test(pubspec) || exists(root, 'firebase.json'),
    firebaseHosting: !!firebaseJson?.hosting,
    neon: dep('@neondatabase/') || /\.neon\.tech\b/.test(envExample),
    netlify: exists(root, 'netlify.toml') || exists(root, '.netlify') || dep('@netlify/'),
    clerk: dep('@clerk/'),
    auth0: Object.keys(deps).some((d) => d.startsWith('@auth0/') || d === 'react-native-auth0'),
    betterAuth: has('better-auth'),
    nextAuth: has('next-auth') || has('@auth/core'),
    firebaseAuth: has('@react-native-firebase/auth') || /firebase_auth/.test(pubspec) || (has('firebase') && exists(root, 'firebase.json')),
    supabaseAuth: has('@supabase/auth-helpers-nextjs') || has('@supabase/ssr') || /supabase_flutter/.test(pubspec) || (has('@supabase/supabase-js') && callsSupabaseSignIn(root)),
    resend: has('resend') || lib('resend'),
    postmark: has('postmark') || lib('postmark', 'postmark-rails'),
    sendgrid: has('@sendgrid/mail') || lib('sendgrid', 'sendgrid-ruby'),
  };

  const auth = ['clerk', 'auth0', 'betterAuth', 'nextAuth', 'firebaseAuth', 'supabaseAuth'].find((k) => integrations[k]) || null;
  const payments = ['stripe', 'revenuecat', 'lemonsqueezy', 'paddle', 'polar', 'paypal'].filter((k) => integrations[k]);

  return {
    root,
    name,
    // title: a name the app gives itself, not one made from a package or folder name.
    title: own.name,
    logo: own.logo,
    slug,
    framework: framework || 'Unknown',
    platforms: [...platforms].sort(),
    // Set for a phone app that can also build for the web (see webDeploy).
    web,
    integrations,
    auth,
    payments,
    packageManager: packageManager(root),
    builder: builderOf(root, has),
  };
}

function packageManager(root) {
  if (exists(root, 'bun.lockb') || exists(root, 'bun.lock')) return 'bun';
  if (exists(root, 'pnpm-lock.yaml')) return 'pnpm';
  if (exists(root, 'yarn.lock')) return 'yarn';
  if (exists(root, 'package-lock.json')) return 'npm';
  if (exists(root, 'pubspec.lock')) return 'pub';
  if (exists(root, 'Gemfile')) return 'bundler';
  if (exists(root, 'poetry.lock')) return 'poetry';
  if (exists(root, 'uv.lock')) return 'uv';
  if (exists(root, 'Pipfile')) return 'pipenv';
  if (exists(root, 'requirements.txt') || exists(root, 'pyproject.toml')) return 'pip';
  return null;
}

// Workspace folders of a monorepo (package.json workspaces, pnpm-workspace.yaml,
// or the usual apps/* and packages/* layout) that look like apps.
function workspaceApps(root) {
  const pkg = readJson(path.join(root, 'package.json')) || {};
  let globs = Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces?.packages || [];
  const pnpm = readText(path.join(root, 'pnpm-workspace.yaml'));
  for (const m of pnpm.matchAll(/^\s*-\s*['"]?([^'"\n]+)['"]?\s*$/gm)) globs.push(m[1]);
  if (!globs.length && (exists(root, 'apps') || exists(root, 'turbo.json'))) globs = ['apps/*'];
  const dirs = new Set();
  for (const g of globs) {
    if (g.startsWith('!')) continue;
    const base = g.replace(/\/\*+$/, '');
    if (g.endsWith('*')) for (const d of listDir(path.join(root, base))) dirs.add(path.join(base, d));
    else dirs.add(base);
  }
  return [...dirs].filter((d) => exists(root, path.join(d, 'package.json')) || exists(root, path.join(d, 'pubspec.yaml')));
}

// A repo with nothing at its root but an app in each of a few folders
// (backend/ with requirements.txt, mobile/ with an Expo package.json), and
// no workspace file to say so.
const APP_FILES = ['package.json', 'pubspec.yaml', 'requirements.txt', 'pyproject.toml', 'Pipfile', 'Gemfile', 'manage.py', 'app.json'];
const NOT_APPS = new Set(['node_modules', 'docs', 'doc', 'scripts', 'test', 'tests', 'e2e', 'examples', 'example', 'vendor', 'dist', 'build', 'out', 'coverage', 'tmp']);
const subdirs = (dir) => listDir(dir)
  .filter((d) => !d.startsWith('.') && !NOT_APPS.has(d.toLowerCase()))
  .filter((d) => fs.statSync(path.join(dir, d), { throwIfNoEntry: false })?.isDirectory())
  .sort();
function folderApps(root) {
  const here = subdirs(root).filter((d) => APP_FILES.some((f) => exists(root, path.join(d, f))));
  if (here.length) return here.slice(0, 8);
  // The same, one folder further down: everything under Source/ or src/
  // (Source/backend, Source/mobile).
  for (const wrap of subdirs(root).slice(0, 4)) {
    const inner = subdirs(path.join(root, wrap)).filter((d) => APP_FILES.some((f) => exists(root, path.join(wrap, d, f))));
    if (inner.length) return inner.slice(0, 8).map((d) => path.join(wrap, d));
  }
  return [];
}

const ANY = (objs, key) => objs.some((o) => o.integrations[key]);

export function detectProject(dir) {
  const root = path.resolve(dir);
  const top = detectOne(root);
  let dirs = workspaceApps(root);
  // Nothing at the root and no workspace file: look one folder down.
  const byFolder = !dirs.length && top.framework === 'Unknown';
  if (byFolder) dirs = folderApps(root);
  const parts = dirs.map((rel) => ({ path: rel, ...detectOne(path.join(root, rel)) })).filter((a) => a.framework !== 'Unknown');
  if (!parts.length) return { ...top, apps: [] };
  // A monorepo: one launch for the whole product, platforms and integrations merged.
  const all = [top, ...parts];
  const integrations = Object.fromEntries(Object.keys(top.integrations).map((k) => [k, ANY(all, k)]));
  integrations.githubActions = top.integrations.githubActions;
  const platforms = [...new Set(all.flatMap((a) => a.platforms))].sort();
  const pkgName = (readJson(path.join(root, 'package.json')) || {}).name;
  // The product's name and logo: the repo's own, else the first app's that has one.
  const titled = top.title ? top : parts.find((a) => a.title);
  const pictured = parts.find((a) => a.logo);
  return {
    ...top,
    // Folders found that way are named for what they do (backend, mobile), not the product.
    name: titled ? titled.title : pkgName || byFolder ? top.name : parts[0].name,
    title: titled?.title || null,
    logo: top.logo || (pictured ? { ...pictured.logo, path: path.posix.join(pictured.path.split(path.sep).join('/'), pictured.logo.path) } : null),
    framework: [...new Set(parts.map((a) => a.framework))].join(' + '),
    platforms,
    // A web app of its own (a Next.js folder) settles it; otherwise a phone app's web build may.
    web: all.some((a) => a.platforms.includes('web') && !a.web) ? null : all.find((a) => a.web?.why)?.web || all.find((a) => a.web)?.web || null,
    integrations,
    auth: all.map((a) => a.auth).find(Boolean) || null,
    payments: [...new Set(all.flatMap((a) => a.payments))],
    builder: all.map((a) => a.builder).find(Boolean) || null,
    apps: parts.map((a) => ({ path: a.path, framework: a.framework, platforms: a.platforms })),
  };
}
