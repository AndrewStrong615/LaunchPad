// Celebrations (public/moments.js + moments.css): the page loads them, they
// stay inside the CSP (no style text, no user text as HTML), and they respect
// a device that asks for less motion and a person who turned them off.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { signIn, startTest } from './helpers.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8');

test('the app page loads the celebrations after board.js and before cloud.js', async (t) => {
  const srv = await startTest();
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  let res = await fetch(`${srv.base}/moments.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
  res = await fetch(`${srv.base}/moments.css`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/css/);
  const page = await (await fetch(`${srv.base}/`, { headers: { cookie: me.cookie } })).text();
  assert.match(page, /<link rel="stylesheet" href="\/moments\.css">/);
  assert.match(page, /<script src="\/board\.js"><\/script>\n<script src="\/moments\.js"><\/script>\n<script src="\/cloud\.js"><\/script>/);
});

test('celebrations stay inside the CSP and respect less motion and the off switch', () => {
  const js = read('moments.js');
  // Styles go through the CSSOM or classes, never style text (style-src 'self').
  assert.doesNotMatch(js, /setAttribute\(\s*['"]style|cssText|style=/);
  // The only HTML it writes is its own fixed SVG drawings, never a name or text it was given.
  assert.equal((js.match(/innerHTML/g) || []).length, 1);
  assert.match(js, /wrap\.innerHTML = `<svg class="\$\{cls\}" viewBox="\$\{viewBox\}" aria-hidden="true" focusable="false">\$\{markup\}<\/svg>`/);
  for (const call of js.match(/svg\([^)]*\)/g).filter((c) => !c.startsWith('svg(markup'))) {
    assert.match(call, /^svg\((ROCKET|FLAME|'[^'$`]*'), '[a-z-]+', '[0-9 ]+'\)$/, call);
  }
  // Less motion: no confetti, no flight; and the switch in Account settings.
  assert.match(js, /prefers-reduced-motion: reduce/);
  assert.match(js, /localStorage\.getItem\(KEY\) !== 'off'/);
  const css = read('moments.css');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /\.mo-rocket, \.mo-flame[^{]*\{ animation: none !important; \}/);
  // Every moment is a labelled dialog that Esc closes.
  assert.match(js, /role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': id/);
  assert.match(js, /e\.key === 'Escape'/);
});

test('with celebrations off, the page still says what happened in a toast', () => {
  const js = read('cloud.js');
  // Back from Stripe: the moment, or the toast it replaces.
  assert.match(js, /whenLoaded\(\(\) => celebratePaid\(kind, appOf\(backSlug\)\) \|\| toast\(said\)\)/);
  assert.match(js, /whenLoaded\(\(\) => celebratePaid\('pro', appOf\(backSlug\)\) \|\| toast\(said\)\)/);
  // A report that's certified: the lift-off, or the toast.
  assert.match(js, /if \(made\?\.certified && !was && celebrateCertified\(appOf\(app\.slug\), made\)\) return;\n\s+toast\(made\?\.certified \? 'Launch certified/);
});
