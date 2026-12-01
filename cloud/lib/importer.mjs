// Bring an app's code in (GitHub repo or zip), read it with the plugin's
// detection, and run the scans that need no accounts: the App Store pre-scan
// and leaked-secret scan. The result is the same state the plugin keeps.
import fs from 'node:fs';
import path from 'node:path';
import { detectProject, slugify } from '../../lib/detect.mjs';
import { cleanName, placeholderName } from '../../lib/identity.mjs';
import { refreshState, setTaskDone, shallowFiles } from '../../lib/state.mjs';
import { applyScan, scanSecrets, storeScan, walk } from '../../lib/scan.mjs';
import { sellsIn } from '../../lib/money.mjs';
import { ArchiveError, codeSize } from './archive.mjs';
import { parseRepoUrl } from './github.mjs';
import { HttpError } from './http.mjs';
import { withGitHub } from './github-auth.mjs';
import { owned } from './code-worker.mjs';
import { workersOf } from './workers.mjs';

// The token Liftoff uses for GitHub (lib/github-auth.mjs), here for the many callers that import it from this file.
export { githubToken } from './github-auth.mjs';

// Scans that run on the imported copy: App Store pre-scan and secrets in code.
export function scanSource(state) {
  const findings = storeScan(state.root, state);
  const hits = scanSecrets(state.root);
  findings.push({
    id: 'sec-keys',
    ok: hits.length === 0,
    detail: hits.length
      ? hits.slice(0, 3).map((h) => `${h.kind} in ${h.file}`).join('; ') + (hits.length > 3 ? ` (+${hits.length - 3} more)` : '')
      : 'no secret keys in client code or build output',
  });
  applyScan(state, findings);
  state.lastScan.sells = readSells(state.root);
  return findings;
}

// What the app's payment code sells (lib/money.mjs): 'orders' (one-time, like
// a shop or a bakery), 'subscriptions', or null when the code doesn't say.
function readSells(root) {
  return sellsIn(root, walk(root));
}

// The same, as the last scan found it. Apps scanned before it was kept are
// read once here.
const sellsRead = new Map();
export function sellsOf(state) {
  if (state.lastScan && 'sells' in state.lastScan) return state.lastScan.sells;
  if (!state.root) return null;
  const key = `${state.root}@${state.source?.importedAt || ''}`;
  if (!sellsRead.has(key)) sellsRead.set(key, readSells(state.root));
  return sellsRead.get(key);
}

// The app's own name and logo from its code (lib/identity.mjs). With no name
// of its own, only a starter's or a folder's ("my-app", "src"), the
// repository or zip file names it.
export function applyIdentity(state, detected) {
  state.logo = detected.logo || null;
  if (detected.title) state.name = detected.title;
  else if (placeholderName(state.name)) {
    const from = state.source?.repo || String(state.source?.filename || '').replace(/\.zip$/i, '');
    if (from) state.name = cleanName(from) || from;
  }
  return state;
}

// Imports and rescans in progress, by `${uid}/${slug}`: one at a time per
// app, and a new app's name is taken from the moment its code is unpacked.
const busy = new Map();
// GitHub imports in progress, by `${uid}/${owner/repo}` (lowercase): a second
// import of the same repository joins the first app instead of making another.
const fetching = new Map();

function oneAtATime(uid, slug, fn) {
  const key = `${uid}/${slug}`;
  const before = busy.get(key) || Promise.resolve();
  const mine = before.catch(() => {}).then(fn);
  const tail = mine.catch(() => {});
  busy.set(key, tail);
  tail.then(() => {
    if (busy.get(key) === tail) busy.delete(key);
  });
  return mine;
}

function uniqueSlug(store, uid, base) {
  const taken = new Set(store.listApps(uid));
  for (const key of busy.keys()) if (key.startsWith(`${uid}/`)) taken.add(key.slice(uid.length + 1));
  let slug = slugify(base).slice(0, 50) || 'app';
  if (!taken.has(slug)) return slug;
  for (let i = 2; ; i++) if (!taken.has(`${slug}-${i}`)) return `${slug}-${i}`;
}

function sameGithubApp(store, uid, fullName) {
  const pending = fetching.get(`${uid}/${fullName.toLowerCase()}`);
  if (pending) return pending;
  return store.listApps(uid).find((slug) => {
    const s = store.loadApp(uid, slug);
    return s?.source?.type === 'github' && s.source.fullName.toLowerCase() === fullName.toLowerCase();
  });
}

// Everything reading the code at `root` does to the app's state (or a new
// one): what detection finds, the steps and checks that fit, its own name
// and logo, and the scans. `source`, for a new copy of the code: where it
// came from. A plain function of plain data, so it runs on a worker thread
// (lib/code-worker.mjs).
export function readApp(existing, root, slug, source = null) {
  const detected = detectProject(root);
  const state = refreshState(existing, detected, shallowFiles(root));
  state.root = root;
  state.size = codeSize(root);
  state.slug = slug;
  if (source) {
    if (source.type === 'github') state.config['github.repo'] ||= source.fullName;
    state.source = { ...source, importedAt: new Date().toISOString() };
  }
  applyIdentity(state, detected);
  scanSource(state);
  const where = source?.type === 'github' ? `${source.fullName}@${source.ref}` : source?.filename;
  state.log.push({ at: new Date().toISOString(), msg: source ? `${existing ? 'Rescanned' : 'Imported'} ${where}: ${state.framework}, ${state.platforms.join(', ')}` : 'Rescanned the uploaded code' });
  return state;
}

// Read the app's code on a worker thread and save what it found. The save
// waits for nothing else to have changed the app meanwhile (a tick, an
// answer, a run's step): if something did, the code is read again into the
// newer state. After three tries it's read here, where nothing can come between.
async function readAndSave(ctx, uid, slug, source = null) {
  const { store } = ctx;
  const root = store.sourceDir(uid, slug);
  for (let tries = 0; tries < 3; tries++) {
    const before = store.rawApp(uid, slug);
    const state = await workersOf(ctx).run('read', { state: before ? JSON.parse(before) : null, root, slug, source });
    if (store.rawApp(uid, slug) === before) return store.saveApp(uid, state);
  }
  return store.saveApp(uid, readApp(store.loadApp(uid, slug), root, slug, source));
}

// Unpack the code on a worker thread into a new folder: how many files, and
// the name detection gives the app.
async function unpack(ctx, kind, bytes, dest) {
  const { config } = ctx;
  const data = owned(bytes);
  try {
    return await workersOf(ctx).run('unpack', { kind, bytes: data, dest, limits: { maxBytes: config.maxSourceBytes, maxFiles: config.maxSourceFiles } }, { transfer: [data.buffer] });
  } catch (e) {
    if (e instanceof ArchiveError) throw new HttpError(400, e.message);
    throw e;
  }
}

// Move freshly unpacked code into place and build or refresh the app's state.
async function finish(ctx, uid, tmpSrc, unpacked, source, slug = null) {
  const { store } = ctx;
  if (!unpacked.files) throw new HttpError(400, 'No files found. Leave node_modules and build output out, but include the app itself.');
  // With no package name to go on, detection names the app after its folder
  // ("src"); a starter's name ("my-app") says no more.
  const fallbackName = source.repo || String(source.filename || 'app').replace(/\.zip$/i, '');
  slug ||= (source.type === 'github' && sameGithubApp(store, uid, source.fullName)) || uniqueSlug(store, uid, placeholderName(unpacked.slug) ? fallbackName : unpacked.slug);
  const repoKey = source.type === 'github' ? `${uid}/${source.fullName.toLowerCase()}` : null;
  if (repoKey && !fetching.has(repoKey)) fetching.set(repoKey, slug);
  try {
    return await oneAtATime(uid, slug, async () => {
      const dest = store.sourceDir(uid, slug);
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      const old = fs.existsSync(dest) ? `${dest}.old-${Date.now()}` : null;
      if (old) fs.renameSync(dest, old);
      fs.renameSync(tmpSrc, dest);
      if (old) await fs.promises.rm(old, { recursive: true, force: true }).catch(() => {});
      return readAndSave(ctx, uid, slug, source);
    });
  } finally {
    if (repoKey && fetching.get(repoKey) === slug) fetching.delete(repoKey);
  }
}

// `isPrivate`: what a rescan knows about the repository already. A public one
// still downloads without a token if GitHub turns every token down.
// Liftoff's own "Review and merge Liftoff's pull request #N" tasks: done once
// GitHub says the pull request merged, gone once it was closed without
// merging. Looked up whenever the code is fetched again.
const PR_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/;
const PR_TASK = /^Review and merge Liftoff's pull request #\d+$/;
async function closedPulls(github, token, state) {
  const open = (state?.tasks || []).filter((t) => !t.done && !t.key && PR_TASK.test(t.title) && PR_URL.test(t.url || '')).slice(0, 10);
  const out = [];
  for (const t of open) {
    const [, owner, repo, n] = PR_URL.exec(t.url);
    const pr = await github.api(token, `/repos/${owner}/${repo}/pulls/${n}`).catch(() => null);
    if (pr?.state === 'closed') out.push({ id: t.id, number: n, merged: !!pr.merged_at });
  }
  return out;
}
export function settlePullTasks(state, closed) {
  for (const x of closed) {
    const t = state.tasks.find((y) => y.id === x.id && !y.done);
    if (!t) continue;
    if (x.merged) setTaskDone(state, t.id);
    else state.tasks = state.tasks.filter((y) => y !== t);
    state.log.push({ at: new Date().toISOString(), msg: `Pull request #${x.number} was ${x.merged ? 'merged: reviewing it is done' : 'closed without merging: its review task is gone'}` });
  }
  return state;
}

export async function importFromGitHub(ctx, uid, { url, ref, slug = null, by = 'you', isPrivate = null }) {
  const { store, github, config } = ctx;
  const parsed = parseRepoUrl(url);
  if (!parsed) throw new HttpError(400, 'Paste a GitHub repository link, like https://github.com/you/app.');
  const { info, branch, tarball, commit, closed } = await withGitHub(ctx, uid, async (token) => {
    try {
      const info = await github.getRepo(token, parsed.owner, parsed.repo);
      const branch = String(ref || parsed.ref || info.default_branch || 'main').trim();
      if (!/^[\w./-]{1,200}$/.test(branch) || branch.includes('..')) throw new HttpError(400, 'That branch name looks wrong.');
      const tarball = await github.downloadTarball(token, info.owner.login, info.name, branch, config.maxSourceBytes);
      const commit = await github.latestCommit(token, info.owner.login, info.name, branch);
      const closed = slug ? await closedPulls(github, token, store.loadApp(uid, slug)) : [];
      return { info, branch, tarball, commit, closed };
    } finally {
      // The key-use log (lib/keylog.mjs), when a token went with the requests.
      if (token) ctx.keylog?.github(uid, { detail: `Downloaded the code of ${parsed.owner}/${parsed.repo}`, by });
    }
  }, { anonymous: isPrivate !== true });
  if (closed.length) store.updateApp(uid, slug, (s) => settlePullTasks(s, closed));
  const tmp = store.tmpDir();
  try {
    const src = path.join(tmp, 'src');
    const unpacked = await unpack(ctx, 'tar', tarball, src);
    return await finish(ctx, uid, src, unpacked, {
      type: 'github',
      owner: info.owner.login,
      repo: info.name,
      fullName: info.full_name,
      url: info.html_url,
      ref: branch,
      defaultBranch: info.default_branch,
      private: !!info.private,
      commit,
    }, slug);
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

export async function importFromZip(ctx, uid, buffer, filename, slug = null) {
  const tmp = ctx.store.tmpDir();
  try {
    const name = String(filename || 'app.zip').replace(/[^\w .()-]/g, '').slice(0, 120) || 'app.zip';
    const src = path.join(tmp, 'src');
    const unpacked = await unpack(ctx, 'zip', buffer, src);
    return await finish(ctx, uid, src, unpacked, { type: 'upload', filename: name, bytes: unpacked.bytes }, slug);
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// Rescan: fetch the code again (GitHub) or re-read the stored copy (upload).
export async function rescan(ctx, uid, slug, { by = 'you' } = {}) {
  const state = ctx.store.loadApp(uid, slug);
  if (!state) throw new HttpError(404, 'No such app');
  if (state.source?.type === 'github') return importFromGitHub(ctx, uid, { url: state.source.fullName, ref: state.source.ref, slug, by, isPrivate: state.source.private });
  return oneAtATime(uid, slug, () => readAndSave(ctx, uid, slug));
}
