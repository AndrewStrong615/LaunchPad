// Shorter lists and reports (1 Dec 2026): a long report section shows its
// first rows and folds the rest, the Checks tab opens one category and folds
// what passed, the Overview opens the first few apps' to-dos, Accounts puts
// the services your apps use first, and admin setup folds away. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renderReport } from '../lib/report.mjs';

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const AT = '2026-12-01T10:00:00.000Z';

function report(checks) {
  return {
    id: 'rp_AAAAAAAAAAAAAAAAAAAA', createdAt: AT, certified: false, score: 20, missing: ['x'], purchase: null,
    app: { name: 'Test Shop', framework: 'Node.js', platforms: ['web'], liveUrl: null },
    counts: { proven: checks.filter((c) => c.status === 'proven').length, total: checks.length },
    checks,
  };
}
const many = (n, status, extra = {}) => Array.from({ length: n }, (_, i) => ({ id: `${status}-${i}`, title: `${status} check ${i + 1}`, status, required: false, at: AT, detail: status === 'proven' ? 'it passed' : null, ...extra }));
// The rows of one section: what's shown, and what folds under "Show N more".
function sectionOf(html, title) {
  const at = html.indexOf(`<h2>${title}`);
  assert.ok(at >= 0, `${title} is on the page`);
  const end = html.indexOf('</section>', at);
  const body = html.slice(at, end);
  const [shown, folded = ''] = body.split('<details class="more">');
  const count = (s) => (s.match(/<li /g) || []).length;
  return { body, shown: count(shown), folded: count(folded), more: (body.match(/<span class="show">([^<]*)<\/span>/) || [])[1] };
}

test('a long report section shows five rows and folds the rest under "Show N more"', () => {
  const html = renderReport(report([...many(8, 'proven'), ...many(12, 'failed'), ...many(3, 'unproven'), ...many(6, 'reported', { by: 'you' })]));
  const proven = sectionOf(html, 'Proven by Liftoff');
  assert.deepEqual([proven.shown, proven.folded, proven.more], [5, 3, 'Show 3 more']);
  const failed = sectionOf(html, 'Didn&#39;t pass');
  assert.deepEqual([failed.shown, failed.folded, failed.more], [5, 7, 'Show 7 more']);
  // A short list, and one only a row over, show in full: "Show 1 more" saves nothing.
  assert.deepEqual([sectionOf(html, 'Not proven yet').shown, sectionOf(html, 'Not proven yet').folded], [3, 0]);
  assert.deepEqual([sectionOf(html, 'Reported, not proven').shown, sectionOf(html, 'Reported, not proven').folded], [6, 0]);
  // Every check is still on the page, folded or not, and the page has no script or inline style.
  for (let i = 1; i <= 12; i++) assert.match(html, new RegExp(`failed check ${i}<`));
  assert.doesNotMatch(html, /<script|style=/);
  assert.match(html, /<span class="hide">Show fewer<\/span>/);
});

test('report rows say a date only when it isn’t the report’s own', () => {
  const html = renderReport(report([
    ...many(1, 'proven'),
    { id: 'old', title: 'Older proof', status: 'proven', required: true, at: '2026-11-20T09:00:00.000Z', detail: 'it passed' },
    ...many(1, 'failed'),
    { id: 'old-fail', title: 'Failed before', status: 'failed', required: false, at: '2026-11-25T09:00:00.000Z' },
    { id: 'req', title: 'Required, not proven', status: 'unproven', required: true, at: null },
  ]));
  assert.doesNotMatch(html, /checked 2026-12-01|didn’t pass on 2026-12-01/, 'the report’s date is at the top');
  assert.match(html, /it passed · checked 2026-11-20/);
  assert.match(html, /didn’t pass on 2026-11-25/);
  assert.doesNotMatch(html, /not proven yet<\/div>/, 'the heading already says it');
  // Required ones come first in what didn't pass, as in the other lists.
  assert.ok(html.indexOf('Older proof') < html.indexOf('proven check 1'));
});

test('the Checks tab opens one category and folds what passed', () => {
  const js = read('dashboard/board.js');
  const cats = js.slice(js.indexOf('function checkCats'), js.indexOf('// Python and Ruby apps'));
  assert.match(cats, /const lead = cats\.find\(\(cat\) => failing\.has\(cat\)\) \|\| cats\.find/, 'the first failing category, else the first not complete');
  assert.match(cats, /: cat === lead;/, 'only that one opens by itself');
  assert.match(cats, /`\$\{done\} \$\{word\}`/, '"3 passed" stands for the checks that passed');
  assert.match(cats, /fold && state\.open\[passedKey\] \? passed\.map/, 'they show when asked');
  assert.match(cats, /sort\(\(a, b\) => \(b\.verify\?\.ok === false\) - \(a\.verify\?\.ok === false\)\)/, 'what didn’t pass comes first');
});

test('Home shows one to-do up next and four more; the rest are a tap away', () => {
  const js = read('dashboard/board.js');
  // Most urgent first across every app: what blocks release, then paperwork that takes days.
  assert.match(js, /all\.sort\(\(x, y\) => byUrgency\(x\.t, y\.t\) \|\| y\.app\.blockingTasks - x\.app\.blockingTasks\);/);
  assert.match(js, /upNext\(todos\),[\s\S]{0,240}alsoNeeds\(todos\.slice\(1\)\)/, 'the first is Up next, the rest Also needs you');
  assert.match(js, /const TODOS_SHOWN = 4;/);
  assert.match(js, /todos\.length > TODOS_SHOWN \? moreButton\('todo-more', todos\.length - TODOS_SHOWN\) : null/);
  // On a phone an app card is its name and one line: how ready, what blocks, what's left.
  assert.match(js, /h\('span', \{ class: 'ready-sm' \}, `\$\{pct\(a\)\}% ready`\)/);
  assert.match(read('dashboard/board.css'), /@media \(max-width: 560px\) \{\n  \.app-card \.mid \{ display: none; \}/);
});

test('Accounts lists what your apps use first and folds every other service', () => {
  const js = read('dashboard/board.js');
  assert.match(js, /'Your apps use'/);
  assert.match(js, /class: 'more-services'/);
  const css = read('dashboard/board.css');
  assert.match(css, /\.acct-rows > \.line \{ flex-wrap: wrap;/, 'buttons go under the name in a narrow column');
  assert.match(css, /\.acct-rows > \.line > \.grow \{ flex: 1 1 160px; \}/);
});

test('long lists elsewhere show a few rows first', () => {
  const js = read('cloud/public/cloud.js');
  assert.match(js, /const KEYLOG_SHOWN = 5;/, 'key use');
  assert.match(js, /b\.items\.length > 3 \? Board\.moreButton\('buys-more'/, 'purchases');
  assert.match(js, /past\.length > 5 \? Board\.moreButton\('runs-more'/, 'earlier runs');
  assert.match(js, /const REC_ROWS = 8;/, 'run records tables');
  // Admin setup reads once: each card is one line until opened.
  for (const id of ['legal', 'signin', 'connect']) assert.match(js, new RegExp(`foldCard\\('${id}'`));
  assert.match(read('dashboard/board.js'), /moreButton, PLATFORM/, 'board.js shares Show more');
});
