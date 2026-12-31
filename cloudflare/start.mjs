#!/usr/bin/env node
// Starts Liftoff Cloud inside its Cloudflare container: puts the saved data
// back on the disk, then runs the same server Render runs, saving every
// change as it happens (persist.mjs).
import fs from 'node:fs';
import { Persister, Remote } from './persist.mjs';

const { LIFTOFF_STORE_URL: url, LIFTOFF_STORE_TOKEN: token } = process.env;
if (!url || !token) throw new Error('cloudflare/start.mjs runs inside the container worker.mjs starts');
// Nothing else needs these, and nothing should pass them on.
delete process.env.LIFTOFF_STORE_URL;
delete process.env.LIFTOFF_STORE_TOKEN;
const dir = (process.env.LIFTOFF_DATA_DIR ||= '/var/data');
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

const saver = new Persister({ dir, remote: new Remote({ url, token }), onLost: () => process.exit(1) });
const { files, ms } = await saver.restore();
console.log(`[liftoff-cloud] Put back ${files} saved file(s) in ${ms} ms`);
saver.track();

const { loadConfig } = await import('../cloud/lib/config.mjs');
const { startCloud } = await import('../cloud/server.mjs');
const config = loadConfig();
const { stop, resumed } = await startCloud(config, { wrap: (handler) => saver.guard(handler), traceToken: token });
await saver.flush();
console.log(`[liftoff-cloud] On ${config.publicUrl}, listening on ${config.port}${resumed ? `, following ${resumed} run(s)` : ''}`);

setInterval(() => {
  const missed = saver.sweep();
  if (missed.length) console.warn(`[liftoff-cloud] Saved ${missed.length} file(s) written in a way persist.mjs doesn't see, like ${missed[0]}`);
}, 10 * 60_000).unref();

process.on('unhandledRejection', (e) => console.error('[liftoff-cloud] unhandled rejection, still running:', e?.stack || e));
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, async () => {
    await stop().catch((e) => console.error('[liftoff-cloud] stopping:', e.message));
    await saver.flush({ tries: 6 }).catch(() => {});
    process.exit(0);
  });
}
