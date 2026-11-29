// Fixes from the second master test (29 November 2026): Rescan runs Verify,
// so the checks that read the code show a fix as soon as it's rescanned.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { FIXTURES, signIn, startTest } from './helpers.mjs';

const uidOf = (t) => JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;

test('Rescan runs Verify: a launch kit added to the code passes at once', async () => {
  const t = await startTest();
  try {
    const me = await signIn(t.base);
    const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
    const slug = (await me.call('POST', '/api/import/zip?name=invoicely.zip', zip, { 'content-type': 'application/zip' })).body.slug;
    const kit = (app) => app.checklist.find((c) => c.id === 'grow-kit');

    let app = (await me.post(`/api/apps/${slug}/verify`)).body;
    assert.equal(kit(app).verify.ok, false, kit(app).verify.detail);
    const before = app.lastVerifiedAt;

    // The owner adds a launch kit, then presses Rescan.
    const root = t.ctx.store.sourceDir(uidOf(t), slug);
    const text = (what) => `# ${what}\n\n${'Invoicely sends invoices and chases late payers for freelancers. '.repeat(5)}\n`;
    fs.mkdirSync(path.join(root, 'launch'), { recursive: true });
    fs.writeFileSync(path.join(root, 'launch/product-hunt.md'), text('Product Hunt'));
    fs.writeFileSync(path.join(root, 'launch/posts.md'), text('Posts'));
    fs.writeFileSync(path.join(root, 'launch/press-kit.md'), text('Press kit'));
    const r = await me.post(`/api/apps/${slug}/rescan`);
    assert.equal(r.status, 200);
    app = r.body;
    assert.equal(kit(app).verify.ok, true, kit(app).verify.detail);
    assert.equal(kit(app).by, 'verified');
    assert.ok(Date.parse(app.lastVerifiedAt) >= Date.parse(before));
    assert.equal(kit(app).verify.at, app.lastVerifiedAt, 'counted in the Last Verify line');
  } finally {
    await t.stop();
  }
});
