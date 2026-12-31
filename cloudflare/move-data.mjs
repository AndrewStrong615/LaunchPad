#!/usr/bin/env node
// Copies Liftoff's data folder to the Cloudflare version: accounts, apps,
// code, runs, connected keys (still encrypted) and purchases. Run it where
// the data is, which is Render's shell, with the Worker set to
// LIFTOFF_MOVE=1 (see "Moving from Render" in README.md):
//
//   node cloudflare/move-data.mjs https://liftoff.<you>.workers.dev
//
// It reads the data folder and never changes it, so it can be run again. The
// Worker lets it in because both sides hold the same LIFTOFF_CLOUD_SECRET;
// the secret itself isn't sent. Everything that was there is replaced.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Persister, Remote } from './persist.mjs';

const to = process.argv[2];
const secret = process.env.LIFTOFF_CLOUD_SECRET || '';
const dir = path.resolve(process.env.LIFTOFF_DATA_DIR || '/var/data');
const stop = (why) => {
  console.error(why);
  process.exit(1);
};
if (!/^https:\/\/[^/]+\/?$/.test(to || '') && !/^http:\/\/localhost(:\d+)?\/?$/.test(to || '')) stop('Give the address of the Cloudflare version: node cloudflare/move-data.mjs https://liftoff.<you>.workers.dev');
if (secret.length < 32) stop('LIFTOFF_CLOUD_SECRET isn’t set here. Run this in the Liftoff service’s own shell.');
if (!fs.existsSync(path.join(dir, 'users'))) stop(`No Liftoff data in ${dir}.`);

const remote = new Remote({ url: `${to.replace(/\/+$/, '')}/_move`, token: crypto.createHmac('sha256', secret).update('liftoff-move').digest('hex') });
const before = await (await remote.call('GET', '/totals').catch((e) => stop(e.status === 403 ? 'The Cloudflare version has a different LIFTOFF_CLOUD_SECRET. It must be the same one.' : e.status === 503 || e.status === 404 ? 'The Cloudflare version isn’t waiting for data. Set LIFTOFF_MOVE=1 on it first.' : e.status === 409 ? 'Its server is still stopping. Try again in a minute.' : e.message))).json();
if (before.files) {
  console.log(`Clearing ${before.files} file(s) from an earlier copy…`);
  for (let page = await remote.page(''); page.files.length; page = await remote.page('')) await remote.commit(page.files.map((f) => ({ op: 'del', path: f.path })));
}

const saver = new Persister({ dir, remote });
saver.markAll();
console.log(`Copying ${saver.dirty.size} item(s) from ${dir}…`);
await saver.flush();

// Count both sides: one file per file, and one per app's code.
const here = saver.list().length;
const after = await (await remote.call('GET', '/totals')).json();
saver.close();
if (after.files !== here) stop(`Something is missing: ${here} here, ${after.files} there. Is Liftoff still running and changing files? Run this again.`);
console.log(`Done: ${after.files} files, ${(after.bytes / 1048576).toFixed(1)} MB. Now remove LIFTOFF_MOVE from the Worker to start Liftoff there.`);
