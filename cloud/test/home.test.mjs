// The launch page at /: what someone who isn't signed in sees, and that it
// never offers more than this server does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CHECKLIST } from '../../lib/catalog.mjs';
import { AREAS, SHOWN, offerOf, renderHome } from '../lib/home.mjs';
import { sampleReport } from '../lib/sample.mjs';
import { loadConfig } from '../lib/config.mjs';
import { signIn, startTest } from './helpers.mjs';

const html = (offer, { env = {}, signin } = {}) => renderHome({ config: loadConfig({ LIFTOFF_DEV_LOGIN: '1', ...env }), offer, signin });
const PAID = { paid: true, extras: false, pilot: 'paid' };

test('/ is the launch page signed out and the app signed in', async () => {
  const t = await startTest();
  try {
    const r = await fetch(`${t.base}/`, { redirect: 'manual' });
    const page = await r.text();
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store', 'the same address is the app once signed in');
    assert.match(page, /Is it ready for strangers\?/);
    assert.match(page, /href="\/login">Scan your app free/);
    assert.match(page, /href="\/sample"/);
    assert.doesNotMatch(page, /noindex| style=|<script>/, 'made to be found, and the security policy allows nothing inline');
    for (const [, src] of page.matchAll(/(?:src|href)="(\/[a-z.]*\.(?:css|js|svg))"/g)) assert.equal((await fetch(t.base + src)).status, 200, src);
    const og = await fetch(`${t.base}/og.png`);
    assert.equal(og.headers.get('content-type'), 'image/png');
    assert.equal(og.headers.get('cross-origin-resource-policy'), 'cross-origin');

    const me = await signIn(t.base);
    assert.match((await me.get('/')).text, /cloud\.js/);
  } finally {
    await t.stop();
  }
});

test('links on the page stay on it; an app link goes to sign-in', () => {
  const here = /HERE = (\[.*?\])/.exec(fs.readFileSync(new URL('../public/home.js', import.meta.url), 'utf8'))[1];
  const page = html(PAID);
  const used = [...new Set([...page.matchAll(/href="(#[a-z]+)"/g)].map((m) => m[1]))];
  assert.deepEqual(used.filter((h) => !here.includes(`'${h}'`)), []);
  for (const h of used) assert.ok(page.includes(`id="${h.slice(1)}"`), h);
});

test('what it says about the checks comes from the catalog and the sample report', () => {
  assert.deepEqual([...new Set(CHECKLIST.map((c) => c.category))].filter((c) => !AREAS.some(([cats]) => cats.includes(c))), [], 'a new category: add it to AREAS in lib/home.mjs');
  assert.ok(html(PAID).includes(`${CHECKLIST.length} checks.`));
  const found = sampleReport().findings.map((f) => f.id);
  assert.deepEqual(Object.keys(SHOWN).filter((id) => !found.includes(id)), [], 'the sample no longer fails this check: take it out of SHOWN');
});

test('it only offers what a visitor can do today', () => {
  const offer = (enabled, g) => offerOf({ billing: { enabled }, guard: { liveMoney: false, pilot: 'open', ...g } });
  assert.deepEqual(offer(true, { liveMoney: true, pilot: 'paid' }), PAID);

  const paid = html(PAID);
  assert.match(paid, /\$99<\/b>.*\$9<\/b>.*\$29<\/b>/s);
  assert.doesNotMatch(paid, /Not on sale yet|Payments aren’t on yet|Done for you/);

  const off = html(offer(false, { pilot: 'closed' }));
  assert.match(off, /Not on sale yet/);
  assert.match(off, /watching are free too\. Pilot’s runs open once payments are on/);
  assert.doesNotMatch(off, /or have Pilot fix it/);
  assert.match(html(offer(true, { pilot: 'closed' })), /The free scan and checks work today\. Pilot’s runs open/, 'a test key: nothing extra is free');
  assert.match(html(offer(false, { pilot: 'beta' })), /runs are in a free beta/);

  const env = { LIFTOFF_PASS_USD: '79', LIFTOFF_WATCH_USD: '0', LIFTOFF_DONE_USD: '499' };
  const own = html(PAID, { env });
  assert.match(own, /\$79<\/b>/);
  assert.doesNotMatch(own, /<h3>Watch<\/h3>|Everything in Watch/);
  assert.match(own, /Done for you, \$499/);
  assert.match(html(PAID, { signin: { google: true, email: true } }), /Sign in with Google or an email code and upload a zip/);
  assert.doesNotMatch(paid, /Rather not\?/, 'GitHub is the only way in');
  assert.doesNotMatch(html(PAID, { env: { LIFTOFF_LEGAL_EMAIL: 'me@example.com' } }), /me@example\.com/, 'the contact address stays on the legal pages');
});
