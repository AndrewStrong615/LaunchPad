// Persistent state.
//
//   ~/.liftoff/accounts.json     which accounts are connected (no secrets)
//   ~/.liftoff/credentials.env   the secrets themselves, mode 600
//   ~/.liftoff/projects.json     every app Liftoff knows about on this machine
//   <app>/.liftoff/state.json    one app's steps, tasks, checklist and deploys
//
// Set LIFTOFF_HOME to move the shared folder (the tests do this).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { detectProject, lightlyRead } from './detect.mjs';
import { sellsIn } from './money.mjs';
import { walk } from './scan.mjs';
import { ACCOUNTS, CHECKLIST, PAPERWORK_KEYS, PAPERWORK_SHORT, STEPS, STEP_STATUSES, accountsFor, autoCheck, checklistFor, needsFor, paperworkFor, stepsFor, usesOf } from './catalog.mjs';
import { AUDIENCES, FEATURES, FEATURE_IDS, audienceOf, detectFeatures, featuresOf, knownFeatures, profileView, resolveProfile, webOf } from './profile.mjs';
import { readPurpose } from './purpose.mjs';

export function homeDir() {
  return process.env.LIFTOFF_HOME || path.join(os.homedir(), '.liftoff');
}

function ensureDir(dir, mode = 0o700) {
  fs.mkdirSync(dir, { recursive: true, mode });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data, mode = 0o644) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  fs.renameSync(tmp, file);
}

const now = () => new Date().toISOString();

// ---------- accounts (connected once, reused by every app) ----------

const credFile = () => path.join(homeDir(), 'credentials.env');
const accountsFile = () => path.join(homeDir(), 'accounts.json');

// Where secrets live. "keychain" uses the macOS Keychain (`security`) or the
// Linux Secret Service (`secret-tool`); "file" uses credentials.env (mode 600).
// Default: the keychain when one is available, else the file.
function hasCmd(cmd) {
  try {
    execFileSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function secretStore() {
  const forced = process.env.LIFTOFF_SECRET_STORE;
  if (forced === 'file' || forced === 'keychain') return forced;
  if (process.platform === 'darwin' && hasCmd('security')) return 'keychain';
  if (process.platform === 'linux' && process.env.DBUS_SESSION_BUS_ADDRESS && hasCmd('secret-tool')) return 'keychain';
  return 'file';
}

const SERVICE = 'liftoff';
const keychain = {
  get(key) {
    try {
      if (process.platform === 'darwin') {
        return execFileSync('security', ['find-generic-password', '-s', SERVICE, '-a', key, '-w'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().replace(/\n$/, '');
      }
      return execFileSync('secret-tool', ['lookup', 'service', SERVICE, 'account', key], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    } catch {
      return null;
    }
  },
  set(key, value) {
    if (process.platform === 'darwin') {
      // Fed through stdin so the secret never shows up in the process list.
      const q = (v) => `"${String(v).replace(/(["\\])/g, '\\$1')}"`;
      execFileSync('security', ['-i'], { input: `add-generic-password -U -s ${SERVICE} -a ${key} -w ${q(value)}\n`, stdio: ['pipe', 'ignore', 'pipe'] });
    } else {
      execFileSync('secret-tool', ['store', '--label', `liftoff ${key}`, 'service', SERVICE, 'account', key], { input: value, stdio: ['pipe', 'ignore', 'pipe'] });
    }
  },
  del(key) {
    try {
      if (process.platform === 'darwin') execFileSync('security', ['delete-generic-password', '-s', SERVICE, '-a', key], { stdio: 'ignore' });
      else execFileSync('secret-tool', ['clear', 'service', SERVICE, 'account', key], { stdio: 'ignore' });
    } catch {}
  },
};

function readCredentialFile() {
  const out = {};
  let text = '';
  try {
    text = fs.readFileSync(credFile(), 'utf8');
  } catch {
    return out;
  }
  for (const line of text.split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = JSON.parse(m[2]);
  }
  return out;
}

// Every stored secret, from the file and the keychain.
export function readCredentials() {
  const out = readCredentialFile();
  const meta = readJson(accountsFile(), {});
  for (const [id, m] of Object.entries(meta)) {
    if (m.store !== 'keychain' || !ACCOUNTS[id]) continue;
    for (const k of ACCOUNTS[id].env) {
      const v = keychain.get(k);
      if (v !== null) out[k] = v;
    }
  }
  return out;
}

function writeCredentials(creds) {
  ensureDir(homeDir());
  const body = Object.entries(creds)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join('\n');
  fs.writeFileSync(credFile(), body + '\n', { mode: 0o600 });
  fs.chmodSync(credFile(), 0o600);
}

export function connectAccount(id, values) {
  const def = ACCOUNTS[id];
  if (!def) throw new Error(`Unknown account "${id}". Known: ${Object.keys(ACCOUNTS).join(', ')}`);
  const missing = def.env.filter((k) => !values[k]);
  if (missing.length) throw new Error(`Missing ${missing.join(', ')} for ${def.label}`);
  const store = secretStore();
  const creds = readCredentialFile();
  if (store === 'keychain') {
    for (const k of def.env) {
      keychain.set(k, values[k]);
      delete creds[k];
    }
  } else {
    for (const k of def.env) creds[k] = values[k];
  }
  writeCredentials(creds);
  const meta = readJson(accountsFile(), {});
  meta[id] = { connectedAt: now(), store };
  writeJson(accountsFile(), meta);
  return listAccounts().find((a) => a.id === id);
}

export function disconnectAccount(id) {
  const def = ACCOUNTS[id];
  if (!def) throw new Error(`Unknown account "${id}"`);
  const creds = readCredentialFile();
  for (const k of def.env) {
    delete creds[k];
    keychain.del(k);
  }
  writeCredentials(creds);
  const meta = readJson(accountsFile(), {});
  delete meta[id];
  writeJson(accountsFile(), meta);
}

export function listAccounts() {
  const creds = readCredentials();
  const meta = readJson(accountsFile(), {});
  return Object.entries(ACCOUNTS).map(([id, def]) => {
    const connected = def.env.every((k) => creds[k] || process.env[k]);
    return { id, label: def.label, note: def.note, url: def.url, env: def.env, connected, connectedAt: meta[id]?.connectedAt || null, store: meta[id]?.store || (connected ? 'file' : null) };
  });
}

// Environment for `liftoff exec`. With `only` (account ids), just those
// accounts' keys are added, so a command can't read keys it doesn't need.
export function credentialEnv(only = null) {
  const creds = readCredentials();
  if (only) {
    const unknown = only.filter((id) => !ACCOUNTS[id]);
    if (unknown.length) throw new Error(`Unknown account(s): ${unknown.join(', ')}`);
    const allowed = new Set(only.flatMap((id) => ACCOUNTS[id].env));
    for (const k of Object.keys(creds)) if (!allowed.has(k)) delete creds[k];
  }
  return { ...process.env, ...creds };
}

// Move secrets from credentials.env into the keychain.
export function migrateToKeychain() {
  if (secretStore() !== 'keychain') throw new Error('No keychain found on this machine (macOS Keychain or Linux secret-tool).');
  const creds = readCredentialFile();
  const meta = readJson(accountsFile(), {});
  const moved = [];
  for (const [id, def] of Object.entries(ACCOUNTS)) {
    if (!def.env.every((k) => creds[k])) continue;
    for (const k of def.env) {
      keychain.set(k, creds[k]);
      delete creds[k];
    }
    meta[id] = { ...(meta[id] || { connectedAt: now() }), store: 'keychain' };
    moved.push(id);
  }
  writeCredentials(creds);
  writeJson(accountsFile(), meta);
  return moved;
}

// ---------- project registry ----------

const projectsFile = () => path.join(homeDir(), 'projects.json');

export function listProjects() {
  return readJson(projectsFile(), []).filter((p) => fs.existsSync(stateFile(p.root)));
}

function registerProject(slug, root) {
  const all = readJson(projectsFile(), []).filter((p) => p.root !== root);
  all.push({ slug, root });
  writeJson(projectsFile(), all);
}

export function findProject(slugOrRoot) {
  const projects = listProjects();
  return projects.find((p) => p.slug === slugOrRoot) || projects.find((p) => p.root === path.resolve(slugOrRoot)) || null;
}

// ---------- per-app state ----------

export const stateFile = (root) => path.join(root, '.liftoff', 'state.json');

export function loadState(root) {
  const state = readJson(stateFile(path.resolve(root)), null);
  if (!state) throw new Error(`No Liftoff state in ${root}. Run \`liftoff init\` there first.`);
  return state;
}

export function saveState(state) {
  state.updatedAt = now();
  writeJson(stateFile(state.root), state);
  return state;
}

export function shallowFiles(root, depth = 4) {
  const out = [];
  const skip = new Set(['node_modules', '.git', '.liftoff', 'build', 'dist', '.next', 'Pods', '.expo']);
  const walk = (dir, d) => {
    if (d > depth) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (skip.has(e.name)) continue;
      const rel = path.relative(root, path.join(dir, e.name));
      if (e.isDirectory()) walk(path.join(dir, e.name), d + 1);
      else out.push(rel);
    }
  };
  walk(root, 0);
  return out;
}

// Create or refresh an app's state from what's in the repo. Keeps any
// progress already recorded; only adds steps and checklist items that are new.
export function initProject(dir) {
  const detected = detectProject(dir);
  let state;
  try {
    state = loadState(detected.root);
  } catch {
    state = null;
  }
  state = refreshState(state, detected, shallowFiles(detected.root));
  saveState(state);
  registerProject(state.slug, state.root);
  return state;
}

export const newState = () => ({ version: 1, createdAt: now(), steps: {}, tasks: [], checklist: {}, deploys: [], liveUrl: null, log: [] });

// The storage-free part of init: merge what detection found into a state
// (or a new one), work out what the app does, add the steps and checklist
// items that fit it, tick what the repo proves, and add day-one paperwork.
// Liftoff Cloud calls this with its own storage.
export function refreshState(state, detected, files = []) {
  state ||= newState();
  state.config ||= {};
  state.changes ||= {};
  Object.assign(state, {
    root: detected.root,
    // A name the app gives itself wins on every scan; otherwise the first name sticks.
    name: detected.title || state.name || detected.name,
    // The app's own logo in its code (lib/identity.mjs), or null.
    logo: detected.logo || null,
    slug: state.slug || detected.slug,
    framework: detected.framework,
    platforms: detected.platforms.length ? detected.platforms : state.platforms || ['web'],
    // A phone app that can also build for the web ({ why } or null); tailor adds 'web' when it's on.
    web: detected.web || null,
    integrations: detected.integrations,
    auth: detected.auth,
    payments: detected.payments,
    packageManager: detected.packageManager,
    // The AI app builder the code came from (lib/detect.mjs BUILDERS), or null.
    builder: detected.builder || null,
    apps: detected.apps,
  });
  // What the payment code sells: one-time orders don't need sign-in or a paywall.
  const found = detectFeatures(detected, files);
  state.profile = { ...(state.profile || {}), detected: found, sells: detected.root ? sellsIn(detected.root, walk(detected.root)) : null };
  // Who it's for (just its owner, or other people) and whether it's a chat with an AI.
  state.profile.purpose = readPurpose(detected, files, found);
  return tailor(state, files);
}

// Make the state fit what the app does now: add the steps and checklist
// items that apply, tick what the repo proves, and keep the paperwork on the
// task list in step. Steps and items that stop applying keep their progress
// (hidden), in case the owner turns that part back on.
export function tailor(state, files = []) {
  // A phone app is on the web too only when webOf says so.
  const web = webOf(state);
  if (web) state.platforms = [...state.platforms.filter((p) => p !== 'web'), ...(web.on ? ['web'] : [])].sort();
  const features = featuresOf(state);
  for (const step of stepsFor(state.platforms, features)) {
    state.steps[step.id] ||= { status: 'todo', provider: null, note: null, updatedAt: null };
  }

  for (const item of checklistFor(state.platforms, features)) {
    const cur = state.checklist[item.id];
    if (item.auto && autoCheck(item.auto, { integrations: state.integrations || {} }, files)) {
      if (!cur?.done) state.checklist[item.id] = { done: true, by: 'auto', at: now() };
    } else if (!cur) {
      state.checklist[item.id] = { done: false, by: null, at: null };
    }
  }

  return syncPaperwork(state, features);
}

const IF_PAID = 'If the app will take payments, ';
// A to-do as lists show it: paperwork gets a short name (`short`), and a
// heads-up that only matters if the app takes payments says so (`maybe`).
function taskView(t) {
  const short = t.key && PAPERWORK_SHORT[t.key];
  if (!short) return t;
  const maybe = t.title.startsWith(IF_PAID);
  return { ...t, short: maybe ? `If it takes payments: ${short[0].toLowerCase()}${short.slice(1)}` : short, ...(maybe ? { maybe } : {}) };
}

// The payment services paperwork is for. Store billing (expo-iap and the
// like) counts as one, so an app that only sells through the stores isn't
// asked to activate Stripe.
const payingThrough = (state) => [...(state.payments || []), ...(state.integrations?.storeIap ? ['store'] : [])];

// Paperwork with long lead times goes on the task list on day one, once.
// Open paperwork that no longer applies comes off; finished paperwork stays.
function syncPaperwork(state, features = featuresOf(state)) {
  const paperwork = paperworkFor(state.platforms, features, payingThrough(state));
  const fit = new Set(paperwork.map((w) => w.key));
  state.tasks = state.tasks.filter((t) => t.done || !PAPERWORK_KEYS.has(t.key) || fit.has(t.key));
  // Payments kept in but not built: payment paperwork is a heads-up, not a
  // blocker, so a site that never takes money isn't held up by Stripe.
  const maybePaid = features.payments && !knownFeatures(state).payments;
  for (const w of paperwork) {
    const maybe = w.payments && maybePaid;
    const fields = {
      title: maybe ? `${IF_PAID}${w.title[0].toLowerCase()}${w.title.slice(1)}` : w.title,
      blocksRelease: w.blocks && !maybe,
      startNow: !w.notice && !maybe,
    };
    const t = state.tasks.find((x) => x.key === w.key);
    if (t) {
      if (!t.done) Object.assign(t, fields);
      continue;
    }
    Object.assign(addTask(state, fields.title, { key: w.key, leadTime: w.days, url: w.url }), fields);
  }
  return state;
}

// ---------- what the app does (lib/profile.mjs) ----------

// The owner's answer: `on` true or false, kept as their word (a rescan won't
// change it), or null to go back to Liftoff's suggestion.
export function setFeature(state, id, on) {
  const f = FEATURES.find((x) => x.id === id);
  if (!f) throw new Error(`Unknown feature "${id}". Known: ${FEATURE_IDS.join(', ')}`);
  if (on !== true && on !== false && on !== null) throw new Error('on is true, false, or null for what the scan found');
  state.profile ||= {};
  const set = { ...(state.profile.set || {}) };
  delete set[id];
  if (on !== null) set[id] = on;
  state.profile.set = set;
  const now_ = featuresOf(state)[id];
  state.log.push({ at: now(), msg: `${f.label}: ${now_ ? 'yes' : 'no'}${id in set ? ' (set by you)' : ' (as the scan found)'}` });
  return tailor(state);
}

// The owner takes Liftoff's suggestion for everything they haven't answered
// yet, who it's for included, and says the card is right. Starting a run or
// going on from the welcome only confirms: suggestions need this, or a Yes.
export function acceptSuggestions(state) {
  const r = resolveProfile(state);
  state.profile ||= {};
  const set = { ...(state.profile.set || {}) };
  const took = FEATURE_IDS.filter((id) => r[id].source !== 'you');
  for (const id of took) set[id] = !!r[id].suggest;
  state.profile.set = set;
  const web = webOf(state);
  if (web && web.source !== 'you') state.profile.web = web.suggest;
  if (took.length) state.log.push({ at: now(), msg: `Took Liftoff's suggestions: ${took.map((id) => `${FEATURES.find((f) => f.id === id).label} ${set[id] ? 'yes' : 'no'}`).join(', ')}` });
  confirmProfile(state);
  return tailor(state);
}

// Who the app is for: 'personal' (just its owner), 'customers' (other
// people), or null to go back to Liftoff's guess. Just you leaves out
// payments, sign-in and email the code doesn't have, and the landing page,
// analytics and store listing; it adds a check that only you can open it.
export function setAudience(state, value) {
  if (value !== null && !AUDIENCES[value]) throw new Error(`audience is ${Object.keys(AUDIENCES).join(' or ')}, or null for Liftoff's guess`);
  state.profile ||= {};
  if (value === null) delete state.profile.audience;
  else state.profile.audience = value;
  const a = audienceOf(state);
  state.log.push({ at: now(), msg: `Who it's for: ${{ personal: 'just the owner', customers: 'other people' }[a.value] || 'not sure yet'}${value === null ? ' (Liftoff’s guess)' : ' (set by you)'}` });
  return tailor(state);
}

// Whether a phone app that can also build for the web (Expo, React Native,
// Flutter) launches there too: true, false, or null for Liftoff's reading of
// the code. Yes brings the deploy step and the website checks.
export function setWeb(state, value) {
  if (value !== null && typeof value !== 'boolean') throw new Error('web is true, false or null for Liftoff’s guess');
  if (!state.web) throw new Error(`${state.name || 'This app'} isn’t an app that can also build for the web`);
  state.profile ||= {};
  if (value === null) delete state.profile.web;
  else state.profile.web = value;
  const w = webOf(state);
  state.log.push({ at: now(), msg: `On the web too: ${w.on ? 'yes' : 'no'}${value === null ? ' (Liftoff’s guess)' : ' (set by you)'}` });
  return tailor(state);
}

// The owner looked at what Liftoff found and says it's right, including
// its guess of who the app is for.
export function confirmProfile(state) {
  state.profile ||= {};
  if (!state.profile.confirmedAt) state.log.push({ at: now(), msg: 'Confirmed what the app does' });
  state.profile.confirmedAt = now();
  const a = audienceOf(state);
  if (a.source === 'scan') state.profile.audience = a.value;
  return state;
}

// Steps whose needs are not finished yet.
export function waitingOn(state, id, features = featuresOf(state)) {
  const step = STEPS.find((s) => s.id === id);
  if (!step) return [];
  return needsFor(step, state.platforms, features).filter((n) => !['done', 'skipped'].includes(state.steps[n]?.status));
}

// The steps that can run now, in order.
export function nextSteps(state, features = featuresOf(state)) {
  return stepsFor(state.platforms, features)
    .filter((s) => !['done', 'skipped'].includes(state.steps[s.id]?.status) && waitingOn(state, s.id, features).length === 0)
    .map((s) => s.id);
}

// "uses AI models, takes file uploads or shows what people post"
const orList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}`);

// What the platforms would bring that this app's features leave out:
// steps with what they're for ("takes payments"), and checks by category.
export function leftOutFor(state, features = featuresOf(state)) {
  const fit = new Set(stepsFor(state.platforms, features).map((s) => s.id));
  const steps = stepsFor(state.platforms)
    .filter((s) => !fit.has(s.id))
    .map((s) => ({
      id: s.id,
      label: s.label,
      features: s.features || [],
      for: s.subscriptions && features.payments ? 'sells subscriptions'
        : s.audience === 'customers' && features.personal && (!s.features || s.features.some((id) => features[id])) ? 'is for other people'
        : orList((s.features || []).map((id) => FEATURES.find((f) => f.id === id)?.does).filter(Boolean)),
      // Left out by what the payment code sells, not by a switch the owner can flip.
      ...(s.subscriptions && features.payments ? { byCode: true } : {}),
      // Left out because the app is just for its owner: "Who is it for?" brings it back.
      ...(s.audience === 'customers' && features.personal ? { byAudience: true } : {}),
      ...(state.steps[s.id] && state.steps[s.id].status !== 'todo' ? { status: state.steps[s.id].status } : {}),
    }));
  const fitChecks = new Set(checklistFor(state.platforms, features).map((c) => c.id));
  const checks = {};
  for (const c of checklistFor(state.platforms)) if (!fitChecks.has(c.id)) checks[c.category] = (checks[c.category] || 0) + 1;
  return { steps, checks: Object.entries(checks).map(([category, count]) => ({ category, count })) };
}

// Why a step or checklist item isn't part of this app's launch.
function notHere(state, kind, id, defs) {
  const def = defs.find((x) => x.id === id);
  if (!def) return `${kind} "${id}" doesn't exist`;
  const does = (def.features || []).map((fid) => FEATURES.find((f) => f.id === fid)?.does);
  if (def.subscriptions && featuresOf(state).orders) return `${kind} "${id}" doesn't apply: this app sells one-time orders, not subscriptions.`;
  if (def.audience === 'customers' && featuresOf(state).personal) return `${kind} "${id}" doesn't apply: this app is just for its owner. If other people will use it, change "Who is it for?" under "What this app does" (liftoff profile audience customers).`;
  if (def.audience === 'personal' && !featuresOf(state).personal) return `${kind} "${id}" only applies to an app just for its owner.`;
  return def.features && !def.features.some((fid) => featuresOf(state)[fid])
    ? `${kind} "${id}" doesn't apply: this app isn't set as one that ${does.join(' or ')}. If it does, turn that on under "What this app does" (liftoff profile).`
    : `${kind} "${id}" doesn't apply to this app.`;
}

const STALE_MS = 2 * 60 * 60 * 1000;
export function isStale(step, at = Date.now()) {
  return step?.status === 'running' && step.updatedAt && at - Date.parse(step.updatedAt) > STALE_MS;
}

export function setStep(state, id, status, { provider, note, force = false } = {}) {
  const fit = stepsFor(state.platforms, featuresOf(state)).map((s) => s.id);
  if (!state.steps[id] || !fit.includes(id)) throw new Error(`${notHere(state, 'Step', id, STEPS)} Steps: ${fit.join(', ')}`);
  if (!STEP_STATUSES.includes(status)) throw new Error(`Status must be one of ${STEP_STATUSES.join(', ')}`);
  if ((status === 'done' || status === 'running') && !force) {
    const waiting = waitingOn(state, id);
    if (waiting.length) throw new Error(`"${id}" needs ${waiting.join(', ')} first. Finish or skip those, or pass --force.`);
  }
  const step = state.steps[id];
  step.status = status;
  if (provider !== undefined) step.provider = provider;
  if (note !== undefined) step.note = note;
  step.updatedAt = now();
  state.log.push({ at: now(), msg: `${id} → ${status}${note ? `: ${note}` : ''}` });
  // A payments step under way means the app takes payments: its paperwork blocks now.
  return syncPaperwork(state);
}

export function addTask(state, title, { blocksRelease = false, owner = 'you', key, leadTime, url } = {}) {
  const task = { id: crypto.randomBytes(4).toString('hex'), title, blocksRelease, owner, done: false, createdAt: now(), doneAt: null };
  if (key) task.key = key;
  if (leadTime) task.leadTime = leadTime;
  if (url) task.url = url;
  state.tasks.push(task);
  return task;
}

export function setTaskDone(state, id, done = true) {
  const task = state.tasks.find((t) => t.id === id || t.id.startsWith(id));
  if (!task) throw new Error(`No task "${id}"`);
  task.done = done;
  task.doneAt = done ? now() : null;
  return task;
}

export function removeTask(state, id) {
  const before = state.tasks.length;
  state.tasks = state.tasks.filter((t) => t.id !== id);
  if (state.tasks.length === before) throw new Error(`No task "${id}"`);
}

export function setCheck(state, id, done = true, by = 'claude') {
  const fit = checklistFor(state.platforms, featuresOf(state)).some((c) => c.id === id);
  if (!state.checklist[id] || !fit) throw new Error(notHere(state, 'Checklist item', id, CHECKLIST));
  state.checklist[id] = { done, by: done ? by : null, at: done ? now() : null };
  return state.checklist[id];
}

export function addDeploy(state, { target, platform, version, url, status = 'live' }) {
  const deploy = { target, platform, version: version || null, url: url || null, status, at: now() };
  state.deploys = state.deploys.filter((d) => d.target !== target);
  state.deploys.push(deploy);
  if (url && platform === 'web' && status === 'live') {
    const before = state.liveUrl;
    state.liveUrl = url;
    liveAddressChanged(state, before);
  }
  return deploy;
}

// ---------- the live address ----------

// A path on the app's own site. An app can live under a path (a GitHub Pages
// project site is at https://me.github.io/my-app/), so "/privacy" there is
// /my-app/privacy, not the host's /privacy.
export function onSite(liveUrl, p = '/') {
  const u = new URL(liveUrl);
  const base = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;
  return new URL(base + String(p).replace(/^\/+/, ''), u.origin).href;
}

// Checks Liftoff proves by visiting the live address.
export const LIVE_CHECKS = ['host-deploy', 'host-domain', 'host-https', 'land-page', 'land-og', 'land-legal', 'mon-uptime'];

// A proof of one address says nothing about another: when the live address
// changes or goes, what Verify found there is taken back, so the app, the
// launch report and "Do this next" don't keep showing the old site's results.
// Returns the ids that had been proven.
export function liveAddressChanged(state, before) {
  if ((before || null) === (state.liveUrl || null)) return [];
  const back = [];
  for (const id of LIVE_CHECKS) {
    const cur = state.checklist?.[id];
    if (!cur) continue;
    if (cur.done && cur.by === 'verified') {
      Object.assign(cur, { done: false, by: null, at: null });
      back.push(id);
    }
    delete cur.verify;
  }
  // Pulse's "Site" was the old address answering, too.
  if (state.pulse?.latest?.uptime) delete state.pulse.latest.uptime;
  return back;
}

// ---------- what each step changed (for undo) ----------

// kind: "file" (path in the repo) or "resource" (e.g. "stripe:product:prod_123",
// "vercel:project:greenrow", "github:secret:STRIPE_SECRET_KEY").
export function recordChange(state, stepId, kind, value) {
  if (!state.steps[stepId]) throw new Error(`Step "${stepId}" doesn't apply to this app`);
  if (!['file', 'resource'].includes(kind)) throw new Error('kind must be file or resource');
  state.changes ||= {};
  const list = (state.changes[stepId] ||= []);
  if (!list.some((c) => c.kind === kind && c.value === value)) list.push({ kind, value, at: now() });
  return list;
}

// What undoing a step involves. The CLI only resets the record; Claude reverts
// the files and, with the user's yes, deletes the resources it lists.
export function undoPlan(state, stepId) {
  if (!state.steps[stepId]) throw new Error(`Step "${stepId}" doesn't apply to this app`);
  const changes = state.changes?.[stepId] || [];
  const dependents = Object.keys(state.steps).filter(
    (id) => waitingOnIds(state, id).includes(stepId) && ['done', 'running'].includes(state.steps[id].status),
  );
  return {
    step: stepId,
    files: changes.filter((c) => c.kind === 'file').map((c) => c.value),
    resources: changes.filter((c) => c.kind === 'resource').map((c) => c.value),
    dependents,
  };
}

function waitingOnIds(state, id) {
  const step = STEPS.find((s) => s.id === id);
  return step ? needsFor(step, state.platforms, featuresOf(state)) : [];
}

export function resetStep(state, stepId) {
  setStep(state, stepId, 'todo', { note: 'undone', force: true });
  delete state.changes?.[stepId];
  return state;
}

// ---------- per-app settings that checks and Pulse read ----------

export const CONFIG_KEYS = {
  'github.repo': 'owner/name of the GitHub repo (default: read from git remote)',
  'sentry.org': 'Sentry organization slug',
  'sentry.project': 'Sentry project slug',
  'posthog.host': 'PostHog host, e.g. https://us.posthog.com',
  'posthog.project': 'PostHog project id (number)',
  'supabase.ref': 'Supabase project ref (default: the one in the app’s Supabase URL, or the only project the key can see)',
  'revenuecat.project': 'RevenueCat project id',
  'email.domain': 'Domain email is sent from',
  'email.dkim': 'DKIM selector your email service gave you (the part before ._domainkey), if it is not resend or s1',
  'firebase.project': 'Firebase project id (default: the one in the connected service account)',
  'neon.project': 'Neon project id (default: the only project the key can see)',
  'health.path': 'Health check path (default /api/health)',
  'preview.url': 'Preview or staging URL in Stripe test mode, where the purchase flow test runs',
  'signup.path': 'Path where a new user signs up (default /), where the purchase test and the sign-up test start',
  'signin.path': 'Path where people sign in (default: signup.path), where the sign-up test signs in after confirming the email',
  'vercel.project': 'Vercel project name or id (default: the one serving the live address)',
  'netlify.site': 'Netlify site name or id (default: the one serving the live address)',
  'ios.bundle': 'iOS bundle ID (default: read from the code)',
  'android.package': 'Android package name (default: read from the code)',
};

export function setConfig(state, key, value) {
  if (!Object.hasOwn(CONFIG_KEYS, key)) throw new Error(`Unknown setting "${key}". Known: ${Object.keys(CONFIG_KEYS).join(', ')}`);
  state.config ||= {};
  if (value === null || value === '') delete state.config[key];
  else state.config[key] = String(value);
  return state.config;
}

// Everything the Flight Board shows for one app. `accounts` defaults to the
// accounts connected on this machine; Liftoff Cloud passes the signed-in user's.
export function summarize(state, { accounts = listAccounts(), custom = [] } = {}) {
  const features = featuresOf(state);
  const steps = stepsFor(state.platforms, features).map((s) => ({
    id: s.id,
    label: s.label,
    skill: s.skill,
    ...(state.steps[s.id] || { status: 'todo' }),
    waitingOn: waitingOn(state, s.id, features),
    stale: !!isStale(state.steps[s.id]),
  }));
  const items = checklistFor(state.platforms, features).map((c) => ({ ...c, ...(state.checklist[c.id] || { done: false }) }));
  // Open paperwork that stopped applying (an app read before Liftoff knew it
  // was just for its owner) leaves at the next change; it isn't shown meanwhile.
  const paper = new Set(paperworkFor(state.platforms, features, payingThrough(state)).map((w) => w.key));
  const tasks = state.tasks.filter((t) => t.done || !PAPERWORK_KEYS.has(t.key) || paper.has(t.key));
  const openTasks = tasks.filter((t) => !t.done);
  const blocking = openTasks.filter((t) => t.blocksRelease);
  const stepsDone = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const checksDone = items.filter((i) => i.done).length;
  const uses = usesOf(state, { custom });
  const needed = accountsFor(state.platforms, features, uses);
  // The steps and checks this app's platforms have that don't fit what it
  // does. The Flight Board keeps them in sight, one tap from added back.
  const leftOut = leftOutFor(state, features);
  return {
    name: state.name,
    slug: state.slug,
    // Served at /api/apps/<slug>/logo by both servers; hash changes with the picture.
    logo: state.logo ? { type: state.logo.type, hash: state.logo.hash } : null,
    root: state.root,
    framework: state.framework,
    platforms: state.platforms,
    features,
    profile: profileView(state),
    auth: state.auth || null,
    payments: state.payments || [],
    packageManager: state.packageManager || null,
    // 'Python' or 'Ruby': the code checks read these apps' code only lightly.
    codeRead: lightlyRead(state.framework),
    apps: state.apps || [],
    liveUrl: state.liveUrl,
    lastVerifiedAt: state.lastVerifiedAt || null,
    deploys: state.deploys,
    steps,
    stepsDone,
    stepsTotal: steps.length,
    checklist: items,
    checksDone,
    checksTotal: items.length,
    leftOut: leftOut.steps,
    checksLeftOut: leftOut.checks,
    tasks: [...tasks].sort((a, b) => a.done - b.done || b.blocksRelease - a.blocksRelease).map(taskView),
    openTasks: openTasks.length,
    blockingTasks: blocking.length,
    readyForRelease: blocking.length === 0 && stepsDone === steps.length,
    nextSteps: nextSteps(state, features),
    config: state.config || {},
    pulse: state.pulse?.latest || null,
    uses,
    accounts: needed.map((id) => accounts.find((a) => a.id === id)).filter(Boolean),
    log: state.log.slice(-20),
    updatedAt: state.updatedAt,
  };
}
