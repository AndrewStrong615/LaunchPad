// "Does this apply?" (30 Nov 2026): the launch plan's card asks, for each
// thing an app can do, whether it applies, with a Yes or No, and what's left
// out says it doesn't apply. Nothing is picked for the owner: Liftoff only
// marks its suggestion. No network, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const js = fs.readFileSync(path.join(ROOT, 'dashboard/board.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'dashboard/board.css'), 'utf8');
const cloud = fs.readFileSync(path.join(ROOT, 'cloud/public/cloud.js'), 'utf8');
const fn = (name) => js.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\n`))?.[0] || assert.fail(`no ${name}`);

test('each thing the app can do is a question with a Yes and a No', () => {
  const card = fn('featureSwitches');
  assert.match(card, /`Does this apply to \$\{app\.name\}\?`/);
  assert.match(card, /'Yes adds its launch steps and checks\. No leaves them out\.'/);
  // Two plain buttons, only your own answer pressed, read out as whether it applies.
  assert.match(card, /const picked = f\.source === 'you' && !!f\.on === on;/);
  assert.match(card, /'aria-pressed': String\(picked\)/);
  assert.match(card, /on \? 'yes, it applies' : 'no, it doesn’t apply'/);
  assert.match(card, /on \? 'Yes' : 'No'/);
  assert.doesNotMatch(card, /role: 'switch'/, 'no switches left to guess at');
  // Each row is labelled by its name.
  assert.match(card, /role: 'group', 'aria-labelledby': id\(f\)/);
});

test('an answer is sent as it is, and a tap on your own answer does nothing', () => {
  const set = fn('setFeature');
  assert.match(set, /JSON\.stringify\(\{ feature: f\.id, on \}\)/);
  assert.match(set, /on \? 'applies' : 'doesn’t apply'/, 'the toast says whether it applies');
  assert.match(fn('featureSwitches'), /picked \? null : setFeature\(app, f, on, e\.currentTarget\)/);
  assert.match(js, /const toggleFeature = \(app, f, btn\) => setFeature\(app, f, !f\.on, btn\);/, 'Add on a left-out step still turns its feature on');
});

test('what is left out says it doesn’t apply, naming the app', () => {
  assert.match(fn('leftOutSteps'), /`Doesn’t apply to \$\{app\.name\}`/);
  assert.match(fn('leftOutSteps'), /`Steps for things \$\{app\.name\} doesn’t do\. Add any it will need\.`/);
  assert.match(fn('leftOutChecks'), /n === 1 \? 'doesn’t' : 'don’t'\} apply/);
  assert.match(fn('leftOutChecks'), /'Change what applies'/);
  assert.match(fn('profileCard'), /'What applies'/);
  assert.doesNotMatch(js, /Not part of this launch|Turn on anything/);
  assert.doesNotMatch(cloud, /Turn on anything it will need/);
});

test('Yes is inked, No is plain, and what applies stands out', () => {
  assert.match(css, /\.yn-btn\.yes\.on \{ background: var\(--primary\); color: var\(--primary-ink\);/);
  assert.match(css, /\.yn-btn\.no\.on \{ background: var\(--btn\); color: var\(--ink\);/);
  assert.match(css, /\.feat\.on \{ border-color: var\(--line-strong\);/);
  assert.match(css, /\.feats \{ display: grid; grid-template-columns: repeat\(auto-fill, minmax\(min\(330px, 100%\), 1fr\)\);/);
});

test('nothing is picked for you: Liftoff marks its suggestion, and Use suggestions takes them all', () => {
  const card = fn('featureSwitches');
  assert.match(card, /const sug = f\.source !== 'you' && !!f\.suggest === on;/);
  assert.match(card, /\(sug \? ' sug' : ''\)/);
  assert.match(card, /sug \? ' \(suggested\)' : ''/, 'read out as the suggestion');
  // The note says what Liftoff suggests, and why.
  assert.match(fn('featureNote'), /`Suggested: \$\{f\.suggest \? 'Yes' : 'No'\}\. \$\{why\}`/);
  // Who it's for: Liftoff's guess is a suggestion too, never picked.
  const who = fn('audienceChoice');
  assert.match(who, /const on = a\.source === 'you' && a\.value === o\.id;/);
  assert.match(who, /`Suggested: \$\{guess\.label\}\. /);
  // The card's button takes every suggestion you haven't answered.
  const prof = fn('profileCard');
  assert.match(prof, /'Use suggestions'/);
  assert.match(prof, /'Liftoff suggests an answer for each\. Until you answer, the plan covers only what it found in the code\.'/);
  assert.match(fn('useSuggestions'), /JSON\.stringify\(\{ accept: true \}\)/);
  // A dashed outline marks the suggestion.
  assert.match(css, /\.yn-btn\.sug \{ border-color: var\(--accent\);/);
  assert.match(css, /\.who-opt\.sug \{ border-style: dashed;/);
  // The welcome doesn't confirm for you while suggestions wait for an answer.
  assert.match(cloud, /!app\.profile\.confirmedAt && !Board\.unanswered\(app\.profile\)/);
  assert.match(cloud, /It suggests an answer for each\. Pick Yes or No\./);
});
