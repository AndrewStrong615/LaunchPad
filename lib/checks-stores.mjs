// Checks Liftoff proves in the app stores' own consoles: App Store Connect
// (with the connected API key) and the Google Play Console (with the
// connected service account). They only read: a Play edit is opened to read
// the listing and deleted again, never committed.
import crypto from 'node:crypto';
import { bearer, count, dayOf, fail, json, listOf, loads, pass, repoOf, skip } from './check-kit.mjs';
import { googleToken, serviceAccount } from './google.mjs';

const ASC = 'https://api.appstoreconnect.apple.com';
const PLAY = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const readJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// The app's bundle ID and package name: from the settings, else the code.
export function bundleId(ctx) {
  if (ctx.config['ios.bundle']) return ctx.config['ios.bundle'];
  const repo = repoOf(ctx);
  const expo = readJson(repo.read('app.json'))?.expo;
  if (expo?.ios?.bundleIdentifier) return expo.ios.bundleIdentifier;
  const cap = readJson(repo.read('capacitor.config.json'))?.appId;
  if (cap) return cap;
  for (const f of repo.files.filter((x) => /\.pbxproj$/.test(x))) {
    const ids = [...repo.read(f).matchAll(/PRODUCT_BUNDLE_IDENTIFIER = "?([\w.-]+)"?;/g)].map((m) => m[1]).filter((id) => !/tests?$/i.test(id) && !id.includes('$('));
    if (ids.length) return ids[0];
  }
  return (repo.read('app.config.js') + repo.read('app.config.ts')).match(/bundleIdentifier\s*:\s*['"]([\w.-]+)['"]/)?.[1] || null;
}

export function packageName(ctx) {
  if (ctx.config['android.package']) return ctx.config['android.package'];
  const repo = repoOf(ctx);
  const expo = readJson(repo.read('app.json'))?.expo;
  if (expo?.android?.package) return expo.android.package;
  const cap = readJson(repo.read('capacitor.config.json'))?.appId;
  if (cap) return cap;
  for (const f of ['android/app/build.gradle', 'android/app/build.gradle.kts']) {
    const m = repo.read(f).match(/applicationId\s*(?:=\s*)?["']([\w.]+)["']/);
    if (m) return m[1];
  }
  return (repo.read('app.config.js') + repo.read('app.config.ts')).match(/package\s*:\s*['"]([\w.]+)['"]/)?.[1] || null;
}

// ---------- App Store Connect ----------

// A token for the App Store Connect API: a JWT signed with the .p8 key (ES256), good for 20 minutes.
export function ascToken(env, now = Date.now()) {
  const kid = env.APP_STORE_CONNECT_KEY_ID;
  const iss = env.APP_STORE_CONNECT_ISSUER_ID;
  const pem = env.APP_STORE_CONNECT_KEY;
  if (!kid || !iss || !pem) return null;
  const iat = Math.floor(now / 1000);
  const unsigned = `${b64({ alg: 'ES256', kid, typ: 'JWT' })}.${b64({ iss, iat, exp: iat + 1200, aud: 'appstoreconnect-v1' })}`;
  const sig = crypto.sign('sha256', Buffer.from(unsigned), { key: crypto.createPrivateKey(pem), dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${sig.toString('base64url')}`;
}

// The app in App Store Connect: { app, get } or { result } when the check can't go on.
function ascApp(ctx, id) {
  ctx.memo.asc ||= (async () => {
    let token;
    try {
      token = ascToken(ctx.env, ctx.now);
    } catch {
      return { problem: 'fail', detail: "the App Store Connect key can't be read: paste the whole .p8 file again" };
    }
    if (!token) return { problem: 'skip', detail: 'Apple Developer not connected' };
    const bundle = bundleId(ctx);
    if (!bundle) return { problem: 'skip', detail: 'set ios.bundle to the app’s bundle ID' };
    const get = (p) => json(ctx, `${ASC}${p}`, bearer(token));
    const r = await get(`/v1/apps?filter[bundleId]=${encodeURIComponent(bundle)}&limit=1`);
    const app = (r.data || [])[0];
    if (!app) return { problem: 'fail', detail: `App Store Connect has no app with bundle ID ${bundle} yet` };
    return { app, get, bundle };
  })();
  return ctx.memo.asc.then((a) => (a.problem ? { result: a.problem === 'skip' ? skip(id, a.detail) : fail(id, a.detail) } : a));
}

// The newest version being worked on (or the newest one) and its main localization.
function ascVersion(ctx, a) {
  ctx.memo.ascVersion ||= (async () => {
    const r = await a.get(`/v1/apps/${a.app.id}/appStoreVersions?filter[platform]=IOS&limit=10`);
    const list = r.data || [];
    const version = list.find((v) => !['READY_FOR_SALE', 'REPLACED_WITH_NEW_VERSION', 'REMOVED_FROM_SALE', 'DEVELOPER_REMOVED_FROM_SALE'].includes(v.attributes?.appStoreState || v.attributes?.appVersionState)) || list[0] || null;
    if (!version) return { version: null, loc: null };
    const locs = (await a.get(`/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=50`)).data || [];
    return { version, loc: locs.find((l) => /^en/.test(l.attributes?.locale || '')) || locs[0] || null };
  })();
  return ctx.memo.ascVersion;
}

function ascInfo(ctx, a) {
  ctx.memo.ascInfo ||= (async () => {
    const infos = (await a.get(`/v1/apps/${a.app.id}/appInfos`)).data || [];
    const info = infos.find((i) => !['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE', 'REPLACED_WITH_NEW_INFO'].includes(i.attributes?.state || i.attributes?.appStoreState)) || infos[0] || null;
    if (!info) return { info: null, loc: null };
    const locs = (await a.get(`/v1/appInfos/${info.id}/appInfoLocalizations?limit=50`)).data || [];
    return { info, loc: locs.find((l) => /^en/.test(l.attributes?.locale || '')) || locs[0] || null };
  })();
  return ctx.memo.ascInfo;
}

// The age rating answers Apple has asked about for years; newer questions vary.
const AGE_KEYS = ['alcoholTobaccoOrDrugUseOrReferences', 'gamblingSimulated', 'horrorOrFearThemes', 'matureOrSuggestiveThemes', 'medicalOrTreatmentInformation', 'profanityOrCrudeHumor', 'sexualContentOrNudity', 'violenceCartoonOrFantasy', 'violenceRealistic'];
// Screenshot sets that meet Apple's iPhone requirement (6.9", 6.7" or 6.5").
const IPHONE_SETS = /^APP_IPHONE_(69|67|65)$/;
const IPAD_SETS = /^APP_IPAD_PRO_(3GEN_)?129$/;

// ---------- Google Play ----------

// An edit of the app on Google Play, opened once per verify to read from and
// deleted at the end (ctx.cleanup): { get, pkg } or { result }.
function playEdit(ctx, id) {
  ctx.memo.play ||= (async () => {
    const sa = serviceAccount(ctx.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);
    if (!sa) return { problem: 'skip', detail: 'Google Play Console not connected' };
    const pkg = packageName(ctx);
    if (!pkg) return { problem: 'skip', detail: 'set android.package to the app’s package name' };
    const token = await googleToken(ctx, sa, 'https://www.googleapis.com/auth/androidpublisher');
    const res = await ctx.fetch(`${PLAY}/${encodeURIComponent(pkg)}/edits`, { method: 'POST', headers: { ...bearer(token), 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(ctx.timeout) });
    if (res.status === 404) return { problem: 'fail', detail: `Google Play has no app ${pkg} yet` };
    if (res.status === 403) return { problem: 'skip', detail: `the service account can't see ${pkg}: invite it in Play Console → Users and permissions` };
    if (!res.ok) throw new Error(`androidpublisher.googleapis.com answered ${res.status}`);
    const edit = (await res.json()).id;
    const base = `${PLAY}/${encodeURIComponent(pkg)}/edits/${encodeURIComponent(edit)}`;
    (ctx.cleanup ||= []).push(() => ctx.fetch(base, { method: 'DELETE', headers: bearer(token), signal: AbortSignal.timeout(ctx.timeout) }).catch(() => {}));
    return { pkg, get: (p) => json(ctx, `${base}${p}`, bearer(token)) };
  })();
  return ctx.memo.play.then((p) => (p.problem ? { result: p.problem === 'skip' ? skip(id, p.detail) : fail(id, p.detail) } : p));
}

async function playListing(p) {
  const [details, listings] = await Promise.all([p.get('/details').catch(() => ({})), p.get('/listings')]);
  const all = listings.listings || [];
  return all.find((l) => l.language === details.defaultLanguage) || all.find((l) => /^en/.test(l.language || '')) || all[0] || null;
}

export const STORE_CHECKS = {
  async 'beta-ios'(ctx) {
    const a = await ascApp(ctx, 'beta-ios');
    if (a.result) return a.result;
    const builds = (await a.get(`/v1/builds?filter[app]=${a.app.id}&sort=-uploadedDate&limit=5`)).data || [];
    const ok = builds.find((b) => b.attributes?.processingState === 'VALID' && !b.attributes?.expired);
    if (ok) return pass('beta-ios', `build ${ok.attributes.version} uploaded ${dayOf(ok.attributes.uploadedDate)} and ready in TestFlight`);
    const newest = builds[0]?.attributes;
    if (newest?.processingState === 'PROCESSING') return skip('beta-ios', `build ${newest.version} is still processing in App Store Connect`);
    if (newest) return fail('beta-ios', `the newest build (${newest.version}) is ${String(newest.processingState || 'expired').toLowerCase()}`);
    return fail('beta-ios', 'no TestFlight build uploaded yet');
  },

  async 'beta-ios-testers'(ctx) {
    const a = await ascApp(ctx, 'beta-ios-testers');
    if (a.result) return a.result;
    const groups = ((await a.get(`/v1/betaGroups?filter[app]=${a.app.id}&limit=50`)).data || []).filter((g) => g.attributes?.isInternalGroup);
    if (!groups.length) return fail('beta-ios-testers', 'no internal tester group in TestFlight yet');
    for (const g of groups) {
      const testers = (await a.get(`/v1/betaGroups/${g.id}/betaTesters?limit=50`)).data || [];
      if (testers.length) return pass('beta-ios-testers', `${count(testers.length, 'internal tester')} in “${g.attributes?.name || 'TestFlight'}”`);
    }
    return fail('beta-ios-testers', 'the internal tester group has nobody in it yet');
  },

  async 'ios-privacy-url'(ctx) {
    const a = await ascApp(ctx, 'ios-privacy-url');
    if (a.result) return a.result;
    const { loc } = await ascInfo(ctx, a);
    const url = loc?.attributes?.privacyPolicyUrl;
    if (!url) return fail('ios-privacy-url', 'no privacy policy URL in App Store Connect');
    const r = await loads(ctx, url);
    return r.ok ? pass('ios-privacy-url', `privacy policy URL set, and ${url.replace(/^https?:\/\//, '')} loads`) : fail('ios-privacy-url', `the privacy policy URL (${url}) answered ${r.status}`);
  },

  async 'ios-listing'(ctx) {
    const a = await ascApp(ctx, 'ios-listing');
    if (a.result) return a.result;
    const [{ loc: info }, { loc }] = await Promise.all([ascInfo(ctx, a), ascVersion(ctx, a)]);
    const have = { name: info?.attributes?.name, subtitle: info?.attributes?.subtitle, keywords: loc?.attributes?.keywords, description: loc?.attributes?.description };
    const missing = Object.entries(have).filter(([, v]) => !String(v || '').trim()).map(([k]) => k);
    return missing.length ? fail('ios-listing', `the App Store listing has no ${listOf(missing)} yet`) : pass('ios-listing', `name, subtitle, keywords and description are in App Store Connect (${loc.attributes.locale})`);
  },

  async 'ios-screens'(ctx) {
    const a = await ascApp(ctx, 'ios-screens');
    if (a.result) return a.result;
    const { loc } = await ascVersion(ctx, a);
    if (!loc) return fail('ios-screens', 'no App Store version to add screenshots to yet');
    const sets = (await a.get(`/v1/appStoreVersionLocalizations/${loc.id}/appScreenshotSets?include=appScreenshots`)).data || [];
    const shots = (s) => s.relationships?.appScreenshots?.data?.length ?? 1;
    const has = (re) => sets.find((s) => re.test(s.attributes?.screenshotDisplayType || '') && shots(s) > 0);
    const iphone = has(IPHONE_SETS);
    if (!iphone) return fail('ios-screens', 'no 6.9" or 6.5" iPhone screenshots yet');
    const tablet = readJson(repoOf(ctx).read('app.json'))?.expo?.ios?.supportsTablet;
    if (tablet && !has(IPAD_SETS)) return fail('ios-screens', 'the app runs on iPad, but there are no 13" iPad screenshots');
    return pass('ios-screens', `${count(shots(iphone), 'iPhone screenshot')} uploaded (${iphone.attributes.screenshotDisplayType.replace('APP_', '').toLowerCase()})`);
  },

  async 'ios-age'(ctx) {
    const a = await ascApp(ctx, 'ios-age');
    if (a.result) return a.result;
    const { info } = await ascInfo(ctx, a);
    if (!info) return fail('ios-age', 'no app information in App Store Connect yet');
    const d = (await a.get(`/v1/appInfos/${info.id}/ageRatingDeclaration`)).data?.attributes || {};
    const open = AGE_KEYS.filter((k) => d[k] === null || d[k] === undefined);
    return open.length ? fail('ios-age', `${count(open.length, 'age rating question')} not answered yet`) : pass('ios-age', 'the age rating questions are answered');
  },

  async 'beta-android'(ctx) {
    const p = await playEdit(ctx, 'beta-android');
    if (p.result) return p.result;
    const track = await p.get('/tracks/internal').catch((e) => (e.status === 404 ? { releases: [] } : Promise.reject(e)));
    const rel = (track.releases || []).find((r) => ['completed', 'inProgress'].includes(r.status) && (r.versionCodes || []).length);
    return rel ? pass('beta-android', `version ${rel.name || rel.versionCodes.at(-1)} is on the internal testing track`) : fail('beta-android', 'nothing on the internal testing track yet');
  },

  async 'play-listing'(ctx) {
    const p = await playEdit(ctx, 'play-listing');
    if (p.result) return p.result;
    const listing = await playListing(p);
    if (!listing) return fail('play-listing', 'no store listing in Play Console yet');
    const lang = encodeURIComponent(listing.language);
    const [icon, graphic, phone] = await Promise.all(['icon', 'featureGraphic', 'phoneScreenshots'].map((t) => p.get(`/listings/${lang}/${t}`).then((r) => (r.images || []).length).catch(() => 0)));
    const missing = [!icon && 'an icon', !graphic && 'a feature graphic', phone < 2 && (phone ? 'a second phone screenshot' : 'phone screenshots')].filter(Boolean);
    return missing.length ? fail('play-listing', `the Play listing still needs ${listOf(missing)}`) : pass('play-listing', `icon, feature graphic and ${count(phone, 'phone screenshot')} are on Google Play`);
  },

  async 'play-listing-upload'(ctx) {
    const p = await playEdit(ctx, 'play-listing-upload');
    if (p.result) return p.result;
    const l = await playListing(p);
    const missing = [['title', l?.title], ['short description', l?.shortDescription], ['full description', l?.fullDescription]].filter(([, v]) => !String(v || '').trim()).map(([k]) => k);
    return missing.length ? fail('play-listing-upload', `the Play listing has no ${listOf(missing)} yet`) : pass('play-listing-upload', `title and descriptions are in Play Console (${l.language})`);
  },
};
