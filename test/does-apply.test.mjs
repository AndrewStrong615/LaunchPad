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

test('your answer is inked the same for Yes and No, and what applies stands out', () => {
  assert.match(css, /\.yn-btn\.on \{ background: var\(--primary\); color: var\(--primary-ink\);/);
  // One look for an answer: no separate style for a Yes or a No.
  assert.doesNotMatch(css, /\.yn-btn\.(yes|no)\.on/);
  assert.match(css, /\.who-opt\.on \{ background: var\(--primary\);/);
  assert.match(css, /\.feat\.on \{ border-color: var\(--line-strong\);/);
  assert.match(css, /\.feats \{ display: grid; grid-template-columns: repeat\(auto-fill, minmax\(min\(330px, 100%\), 1fr\)\);/);
});

test('nothing is picked for you: Liftoff marks its suggestion, and Use suggestions takes them all', () => {
  const card = fn('featureSwitches');
  assert.match(card, /const sug = f\.source !== 'you' && !!f\.suggest === on;/);
  assert.match(card, /\(sug \? ' sug' : ''\)/);
  assert.match(card, /sug \? ' \(suggested\)' : ''/, 'read out as the suggestion');
  // The note says what Liftoff suggests, and why.
  assert.match(fn('featureNote'), /`Suggested: \$\{f\.suggest \? 'Yes' : 'No'\}\. \$\{why\}\$\{f\.source === 'suggest' \? '\. Left out until you say Yes' : ''\}`/);
  // Who it's for: Liftoff's guess is a suggestion too, never picked.
  const who = fn('audienceChoice');
  assert.match(who, /const on = a\.source === 'you' && a\.value === o\.id;/);
  assert.match(who, /`Suggested: \$\{guess\.label\}\. /);
  // The card's button takes every suggestion you haven't answered.
  const prof = fn('profileCard');
  assert.match(prof, /'Use suggestions'/);
  assert.match(prof, /'Liftoff suggests an answer for each\. Until you answer, the plan has what the code shows or needs, and the other suggestions wait for you\.'/);
  assert.match(fn('useSuggestions'), /JSON\.stringify\(\{ accept: true \}\)/);
  // A dashed outline and a light tint mark the suggestion, the same for Yes, No and who it's for.
  assert.match(css, /\.yn-btn \{[^}]*border: 1px dashed transparent;/);
  assert.match(css, /\.yn-btn\.sug \{ border-color: color-mix\(in srgb, var\(--accent-deep\) 55%, transparent\); background: var\(--accent-soft\);/);
  assert.match(css, /\.who-opt\.sug \{ border-style: dashed; border-color: color-mix\(in srgb, var\(--accent-deep\) 55%, transparent\); background: var\(--accent-soft\);/);
  // The header says "Confirmed by you" only when no suggestion is left.
  assert.match(prof, /left \? \(asking \? 'Suggested from the code' : left === 1 \? '1 answer is still a suggestion' : `\$\{left\} answers are still suggestions`\) : asking \? 'All answered by you' : 'Confirmed by you'/);
  // Its box has its own class: .who is the app card's name and the sidebar's account button.
  assert.match(who, /h\('div', \{ class: 'who-box' \}/);
  assert.match(css, /\n\.who-box \{ display: flex;/);
  assert.doesNotMatch(css, /\n\.who \{/);
  // The welcome doesn't confirm for you while suggestions wait for an answer.
  assert.match(cloud, /!app\.profile\.confirmedAt && !Board\.unanswered\(app\.profile\)/);
  assert.match(cloud, /It suggests an answer for each\. Pick Yes or No\./);
});
