// Clearer sections (30 Nov 2026): wherever an app's name shows up, so does
// what kind of app it is, and every tab and card says in one line what it's
// for and which app it's about. No network, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const js = fs.readFileSync(path.join(ROOT, 'dashboard/board.js'), 'utf8');
const cloud = fs.readFileSync(path.join(ROOT, 'cloud/public/cloud.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'dashboard/board.css'), 'utf8');

// board.js is a browser script: lift the few plain functions out and run them.
const pick = (re) => js.match(re)?.[0] || assert.fail(`not found: ${re}`);
const appKind = new Function(`${pick(/const PLATFORM = \{[^\n]*\n/)}${pick(/function andList[^\n]*\n/)}${pick(/function appKind\(a\) \{[\s\S]*?\n\}\n/)}return appKind;`)();

test('an app reads as an app: its kind in a few words', () => {
  assert.equal(appKind({ framework: 'Next.js', platforms: ['web'] }), 'Next.js web app');
  assert.equal(appKind({ framework: 'Expo', platforms: ['android', 'ios'] }), 'Expo Android and iOS app');
  assert.equal(appKind({ framework: 'Flutter', platforms: ['web', 'ios', 'android'] }), 'Flutter web, iOS and Android app');
  assert.equal(appKind({ framework: 'Static site', platforms: ['web'] }), 'Static site');
  assert.equal(appKind({ framework: 'unknown', platforms: ['web'] }), 'Web app');
  assert.equal(appKind({ framework: null, platforms: [] }), 'Web app');
});

test('the Overview says which app each to-do, change and card is about', () => {
  // To-dos: each group shows the app's tile, name and kind, and opens the app.
  assert.match(js, /h\('span', \{ class: 'kind' \}, appKind\(app\)\)/);
  assert.match(js, /class: 'btn quiet sm icon-only open-app'[^\n]*'aria-label': `Open \$\{app\.name\}`/);
  assert.match(js, /onclick: \(e\) => \{ e\.preventDefault\(\); e\.stopPropagation\(\); go\('app', app\.slug\); \}/, 'opening the app doesn’t fold the group');
  // Recent activity: the app's tile before its name.
  assert.match(js, /class: 'ev-app'[^\n]*avatar\(l\.app, 'xs'\)/);
  // App cards: the kind when there's no live address.
  assert.match(js, /a\.liveUrl \? host\(a\.liveUrl\) : appKind\(a\)\)\),/);
  for (const line of ['What only you can do, like sign-ups and paperwork.', 'The latest changes across your apps.', 'Every app you added. Open one to work on it.']) {
    assert.ok(js.includes(line), line);
  }
});

test('every tab says what it is for, naming the app', () => {
  const tabs = js.match(/function appTabs\(app\) \{[\s\S]*?\n\}/)[0];
  for (const id of ['launch', 'checks', 'live', 'settings']) {
    assert.match(tabs, new RegExp(`id: '${id}'[\\s\\S]*?what: \`[^\`]*\\$\\{n\\}`), `${id} has a line with the app's name`);
  }
  for (const id of ['report', 'plan']) {
    assert.match(cloud, new RegExp(`\\{ id: '${id}'[\\s\\S]{0,260}?what: \`[^\`]*\\$\\{app\\.name\\}`), `${id} has a line with the app's name`);
  }
  // Shown at the top of the open tab, and in each tab's tooltip.
  assert.match(js, /on\.what \? h\('p', \{ class: 'tab-what'/);
  assert.match(js, /title: \[t\.what, t\.hint\]\.filter\(Boolean\)\.join\(' '\)/);
  assert.match(css, /\.tab-panel > \.tab-what \{/);
});

test('the top bar keeps the app and the tab in sight', () => {
  assert.match(js, /class: 'crumb crumb-app'[^\n]*avatar\(app, 'xs'\)/);
  assert.match(js, /h\('b', \{\}, appTabs\(app\)\.find\(\(t\) => t\.id === state\.tab\)\?\.label \|\| 'Launch'\)/);
});

test('cards without a word on what they are for get one line under the title', () => {
  for (const [card, re] of [
    ['Needs you (app)', /what\(`What only you can do for \$\{app\.name\}\. Most urgent first\.`\)/],
    ['Launch steps', /what\(`The setup \$\{app\.name\} needs, in order\.`\)/],
    ['Activity', /what\(`What changed in \$\{app\.name\} lately\.`\)/],
    ['Deployments', /what\(`Where \$\{app\.name\} is live\.`\)/],
    ['Pulse', /what\(`\$\{app\.name\}’s sales, sign-ups and crashes this week\.`\)/],
    ['Accounts this app uses', /what\(`Services \$\{app\.name\} needs\./],
  ]) assert.match(js, re, card);
  assert.match(cloud, /Board\.what\(`Problems the last scan found in \$\{app\.name\}’s code\.`\)/);
  assert.match(cloud, /Board\.what\(`Where to find \$\{app\.name\} at each service\./);
  // The line wraps under the title; the head only wraps when it has one.
  assert.match(css, /\.card-head:has\(> \.what\) \{ flex-wrap: wrap;/);
  assert.match(css, /\.card-head \.what \{ order: 10; flex-basis: 100%;/);
});

test('a row with two buttons puts them under its words on a phone', () => {
  assert.match(css, /\.line:has\(> \.row\) \{ flex-wrap: wrap;/);
  assert.match(css, /\.line:has\(> \.row\) > \.grow \{ min-width: 10em; \}/);
});
