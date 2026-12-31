#!/usr/bin/env node
// Copies Liftoff to its Cloudflare version and starts it there: the data
// folder (accounts, apps, code, runs, connected keys, purchases) and the
// server's settings, so no key has to be typed again. Run it where they are,
// which is Render's shell (see "Moving from Render" in README.md):
//
//   node cloudflare/move-data.mjs https://liftoff.<you>.workers.dev          a test copy
//   node cloudflare/move-data.mjs https://liftoff.<you>.workers.dev --live   the real move
//
// Here it only reads. There it replaces an earlier test copy, and refuses
// once Liftoff is live. The Worker lets it in because both sides hold the
// same LIFTOFF_CLOUD_SECRET; the secret itself isn't sent. Settings are named
// here, never shown.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Persister, Remote } from './persist.mjs';
import { settingsToMove } from './settings.mjs';

const args = process.argv.slice(2);
const live = args.includes('--live');
const to = (args.find((a) => !a.startsWith('--')) || '').replace(/\/+$/, '');
const secret = process.env.LIFTOFF_CLOUD_SECRET || '';
const dir = path.resolve(process.env.LIFTOFF_DATA_DIR || '/var/data');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stop = (why) => {
  console.error(why);
  process.exit(1);
};
const answers = async (url) => {
  const res = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
  return !!res?.ok && (await res.json().catch(() => null))?.ok === true;
};

if (!/^https:\/\/[^/]+$|^http:\/\/localhost(:\d+)?$/.test(to)) stop('Give the address of the Cloudflare version: node cloudflare/move-data.mjs https://liftoff.<you>.workers.dev');
if (secret.length < 32) stop('LIFTOFF_CLOUD_SECRET isn’t set here. Run this in the Liftoff service’s own shell.');
if (!fs.existsSync(path.join(dir, 'users'))) stop(`No Liftoff data in ${dir}.`);
// What people change here after it's copied would be lost.
if (live && process.env.PUBLIC_URL && (await answers(process.env.PUBLIC_URL.replace(/\/+$/, '')))) stop(`${process.env.PUBLIC_URL} is still open. Turn on maintenance mode for this service first, then run this again.`);

const remote = new Remote({ url: `${to}/_move`, token: crypto.createHmac('sha256', secret).update('liftoff-move').digest('hex') });
const post = (at, body) => remote.call('POST', at, { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const WHY = {
  403: 'The Cloudflare version has a different LIFTOFF_CLOUD_SECRET. It must be the same one.',
  409: 'Liftoff is already live on Cloudflare, so nothing was copied over it.',
  503: 'The Cloudflare version has no LIFTOFF_CLOUD_SECRET yet. Add it there first.',
};
await post('/stage', { stage: 'move' }).catch((e) => stop(WHY[e.status] || e.message));

const before = await (await remote.call('GET', '/totals')).json();
if (before.files) {
  console.log(`Clearing ${before.files} file(s) from an earlier copy…`);
  for (let page = await remote.page(''); page.files.length; page = await remote.page('')) await remote.commit(page.files.map((f) => ({ op: 'del', path: f.path })));
}

const settings = settingsToMove(process.env);
await post('/settings', settings);
console.log(`Sent ${Object.keys(settings).length} settings: ${Object.keys(settings).sort().join(', ')}`);

const saver = new Persister({ dir, remote });
saver.markAll();
console.log(`Copying ${saver.list().length} files from ${dir}…`);
await saver.flush();
// The server here is still running: send what it wrote meanwhile.
for (let round = 0; round < 5 && saver.sweep().length; round++) await saver.flush();

// Count both sides: one per file, and one per app's code.
const here = saver.list().length;
const after = await (await remote.call('GET', '/totals')).json();
saver.close();
if (after.files !== here) stop(`Something is missing: ${here} here, ${after.files} there. Run this again.`);
console.log(`Copied ${after.files} files, ${(after.bytes / 1048576).toFixed(1)} MB. Starting Liftoff there…`);

await post('/stage', { stage: live ? 'live' : 'test' });
for (const until = Date.now() + 4 * 60_000; !(await answers(to)); await sleep(3000)) {
  if (Date.now() > until) stop('Everything is copied, but Liftoff didn’t start there. Its log is in Cloudflare: Workers & Pages → liftoff → Observability.');
}
console.log(live ? `Done. Liftoff is live at ${to}. Now suspend this service, and point the domain at Cloudflare.` : `Done. The test copy is running at ${to}. Nothing changed here.`);
process.exit(0);
