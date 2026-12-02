// iPhone apps in Liftoff Cloud: the Expo starter imports as a phone app,
// "On the web too" is set from the app page or by Pilot, and an iPhone app's
// report asks for its App Store checks, not a website. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { signIn, startTest, tmpDir } from './helpers.mjs';

function zipOf(name, files) {
  const dir = path.join(tmpDir('lc-ios-'), name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return zipDirectory(dir);
}

const EXPO = {
  'package.json': { name: 'moodnest', dependencies: { expo: '~54.0.0', 'react-native': '0.81.5', 'react-native-web': '~0.21.0', 'react-dom': '19.1.0' } },
  'app.json': { expo: { name: 'Moodnest', ios: { bundleIdentifier: 'app.moodnest.ios' } } },
  'app/index.tsx': "import { Text } from 'react-native';\nexport default () => <Text>Hi</Text>;\n",
};
const ids = (xs) => xs.map((x) => x.id);

test('the Expo starter is a phone app; the owner and Pilot can say it’s on the web too', async (t) => {
  const srv = await startTest({});
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  const r0 = await me.call('POST', '/api/import/zip?name=moodnest.zip', zipOf('moodnest', EXPO), { 'content-type': 'application/zip' });
  assert.equal(r0.status, 200, r0.text);
  const slug = r0.body.slug;
  let app = (await me.get(`/api/apps/${slug}`)).body;
  assert.deepEqual(app.platforms, ['android', 'ios']);
  assert.deepEqual([app.profile.web.on, app.profile.web.source], [false, 'scan']);
  assert.ok(!ids(app.steps).includes('hosting'));
  assert.ok(ids(app.checklist).includes('ios-manifest'), 'the privacy manifest check');
  assert.equal(app.checklist.find((c) => c.id === 'ios-manifest').verify?.ok, true);
  // Its report asks for App Store checks, and doesn't say iPhone apps can't be certified.
  assert.doesNotMatch(app.cloud.report.now.missing.join('\n'), /certifies web/);
  assert.ok(!app.cloud.report.now.missing.some((m) => /Production deploy/.test(m)));

  let r = await me.post(`/api/apps/${slug}/profile`, { web: true });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.platforms, ['android', 'ios', 'web']);
  assert.deepEqual([r.body.profile.web.on, r.body.profile.web.source], [true, 'you']);
  assert.ok(ids(r.body.steps).includes('hosting'));
  assert.equal((await me.post(`/api/apps/${slug}/profile`, { web: 'yes' })).status, 400);
  r = await me.post(`/api/apps/${slug}/profile`, { web: null });
  assert.deepEqual(r.body.platforms, ['android', 'ios'], 'back to the guess');

  // Pilot: liftoff_plan says so, and liftoff_profile changes it.
  const { runTool } = await import('../lib/tools.mjs');
  const run = { uid: JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'dev-user.json'), 'utf8')).uid, slug };
  const plan = JSON.parse((await runTool(srv.ctx, run, 'liftoff_plan', {})).text);
  assert.equal(plan.profile.alsoOnWeb, false);
  assert.equal(plan.profile.alsoOnWebFrom, 'a guess: Nothing in the code deploys it to the web');
  const out = JSON.parse((await runTool(srv.ctx, run, 'liftoff_profile', { web: true })).text);
  assert.equal(out.web, true);
  assert.ok(out.steps.some((s) => s.startsWith('hosting')));

  // A web app has no such question.
  const site = await me.call('POST', '/api/import/zip?name=site.zip', zipOf('site', { 'package.json': { name: 'site', dependencies: { next: '15' } } }), { 'content-type': 'application/zip' });
  assert.equal((await me.post(`/api/apps/${site.body.slug}/profile`, { web: true })).status, 400);
});
