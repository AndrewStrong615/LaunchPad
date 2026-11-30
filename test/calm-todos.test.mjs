// A calmer to-do list (30 Nov 2026): the Overview groups to-dos by app and
// shows paperwork by a short name; a long live address on an app card ends
// in … before the Live badge instead of running under it. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'liftoff-calm-todos-'));
process.env.LIFTOFF_HOME = path.join(tmp, 'home');
process.env.LIFTOFF_SECRET_STORE = 'file';

const state = await import('../lib/state.mjs');
const { PAPERWORK } = await import('../lib/catalog.mjs');
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

function makeApp(name, files) {
  const dir = path.join(tmp, name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  return dir;
}

test('every piece of paperwork has a short name for the Overview', () => {
  for (const w of PAPERWORK) {
    assert.ok(w.short, `${w.key} has a short name`);
    assert.ok(w.short.length <= 40, `${w.key}: "${w.short}" is short`);
    assert.doesNotMatch(w.short, /[.(]/, `${w.key}: one plain phrase`);
  }
});

test('a summary gives paperwork its short name, and says which only matter if the app takes payments', () => {
  const site = state.initProject(makeApp('portfolio', { 'package.json': { name: 'portfolio', dependencies: { next: '15', react: '19' } } }));
  state.addTask(site, 'Write the App Store description');
  const tasks = state.summarize(site, { accounts: [] }).tasks;
  const by = (key) => tasks.find((t) => t.key === key);

  assert.equal(by('domain').short, 'Buy a domain');
  assert.match(by('domain').title, /^Pick and buy a domain/, 'the whole sentence stays as the title');
  assert.equal(by('domain').maybe, undefined);

  const stripe = by('stripe-activate');
  assert.equal(stripe.short, 'If it takes payments: activate your Stripe account');
  assert.equal(stripe.maybe, true);

  const own = tasks.find((t) => t.title === 'Write the App Store description');
  assert.equal(own.short, undefined, 'your own to-dos keep your words');

  // Once the app takes payments, it's plain paperwork again.
  state.setFeature(site, 'payments', true);
  const now = state.summarize(site, { accounts: [] }).tasks.find((t) => t.key === 'stripe-activate');
  assert.equal(now.short, 'Activate your Stripe account');
  assert.equal(now.maybe, undefined);
  assert.equal(now.blocksRelease, true);
});

test('a long live address on an app card ends in … before the badge', () => {
  const css = fs.readFileSync(path.join(ROOT, 'dashboard/board.css'), 'utf8');
  const rule = (sel) => css.match(new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] || '';
  assert.match(rule('.app-card .top .who'), /min-width:\s*0/);
  assert.match(rule('.app-card .top .nm, .app-card .top .sub'), /text-overflow:\s*ellipsis/);
  assert.match(rule('.app-card .top .nm, .app-card .top .sub'), /white-space:\s*nowrap/);
  assert.match(rule('.app-card .top .pill'), /flex:\s*none/, 'the badge never shrinks');

  const js = fs.readFileSync(path.join(ROOT, 'dashboard/board.js'), 'utf8');
  assert.match(js, /h\('div', \{ class: 'who' \}/, 'the name and address sit in a box that can shrink');
  assert.match(js, /class: 'sub', title: a\.liveUrl \? host\(a\.liveUrl\)/, 'the whole address is in the tooltip');
});
