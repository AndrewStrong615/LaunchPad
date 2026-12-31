// Which settings go to the server on Cloudflare: the same names as on Render
// (cloud/README.md), without what the Worker decides itself. Shared by
// worker.mjs and move-data.mjs.
const PASS = /^(LIFTOFF_|GITHUB_|ANTHROPIC_|PUBLIC_URL$)/;
const WORKERS_OWN = new Set(['LIFTOFF_MOVE', 'LIFTOFF_DATA_DIR', 'LIFTOFF_PROOF_URL', 'LIFTOFF_PROOF_SECRET', 'LIFTOFF_TRACE_URL', 'LIFTOFF_STORE_URL', 'LIFTOFF_STORE_TOKEN']);

export function serverSettings(env) {
  return Object.fromEntries(Object.entries(env).filter(([k, v]) => typeof v === 'string' && v !== '' && PASS.test(k) && !WORKERS_OWN.has(k)));
}

// What move-data.mjs sends from Render: all but the secret both sides hold.
export function settingsToMove(env) {
  const { LIFTOFF_CLOUD_SECRET, ...rest } = serverSettings(env);
  return rest;
}
