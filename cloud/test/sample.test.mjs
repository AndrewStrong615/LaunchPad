// The sample launch report at /sample: open to anyone, plainly a made-up
// app, and the same report a real app gets.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SAMPLE_COVERS, renderSample, sampleReport } from '../lib/sample.mjs';
import { renderReport } from '../lib/report.mjs';
import { startTest } from './helpers.mjs';

const read = (f) => fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');

test('anyone can open the sample without signing in, and the sign-in page links to it', async () => {
  const t = await startTest();
  try {
    const r = await fetch(`${t.base}/sample`, { redirect: 'manual' });
    const html = await r.text();
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.equal(r.headers.get('x-robots-tag'), null);
    assert.doesNotMatch(html, /noindex/, 'made to be found and shared');
    assert.doesNotMatch(html, /<script| style=/i, 'no scripts or inline styles (CSP)');
    assert.match(html, /This is a sample\.<\/b> Greenrow is a made-up app, not a real customer/);
    assert.match(html, /Scan your app for free/);
    assert.doesNotMatch(html, /come with the Launch Pass/, 'payments are off, so reports are open to everyone');
    assert.match(await (await fetch(`${t.base}/login`)).text(), /href="\/sample"/);
  } finally {
    await t.stop();
  }
  assert.match(renderSample({ passOnly: true }), /come with the Launch Pass/);
});

test('the sample is what a real report says, plus the reasons only an owner sees', () => {
  const { report, findings } = sampleReport();
  assert.deepEqual(report.checks.map((c) => c.id).filter((id) => !SAMPLE_COVERS.has(id)), [], 'new in the catalog: say in lib/sample.mjs what it found');
  assert.deepEqual([...SAMPLE_COVERS].filter((id) => !report.checks.some((c) => c.id === id)), [], 'no longer checked for this app: take it out of lib/sample.mjs');
  assert.equal(report.certified, false);
  assert.equal(report.missing.length, 2);
  assert.equal(findings.length, report.counts.failed);
  assert.ok(findings[0].required, 'what blocks the launch comes first');

  // The same report drawn as a real one keeps the reasons and the open database to itself.
  const real = renderReport(report);
  assert.doesNotMatch(real, /sample|What needs fixing|rows of profiles/i);
  assert.match(real, /noindex/);
  const html = renderSample();
  assert.match(html, /The database is open to strangers/);
  assert.match(html, /38 rows of profiles/);
  assert.doesNotMatch(html, /<a [^>]*greenrow\.example/, 'the made-up address is no link');

  // The picture of the same app on the sign-in page shows the same score.
  assert.ok(read('login.html').includes(`<b>${report.score}%</b>`), 'login.html');
  assert.ok(read('cloud.css').includes(`.show-ring { --p: ${report.score};`), 'cloud.css');
});
