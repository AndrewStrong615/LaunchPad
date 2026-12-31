// Which settings go to the server on Cloudflare: the same names as anywhere
// (cloud/README.md), without what the Worker decides itself.
const PASS = /^(LIFTOFF_|GITHUB_|ANTHROPIC_|PUBLIC_URL$)/;
const WORKERS_OWN = new Set(['LIFTOFF_SETTINGS_CODE', 'LIFTOFF_DATA_DIR', 'LIFTOFF_PROOF_URL', 'LIFTOFF_PROOF_SECRET', 'LIFTOFF_TRACE_URL', 'LIFTOFF_STORE_URL', 'LIFTOFF_STORE_TOKEN']);

export function serverSettings(env) {
  return Object.fromEntries(Object.entries(env).filter(([k, v]) => typeof v === 'string' && v !== '' && PASS.test(k) && !WORKERS_OWN.has(k)));
}

// What the `env` command prints: one NAME=value a line.
export function readEnv(text) {
  return Object.fromEntries([...text.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)=(.*?)\r?$/gm)].map(([, k, v]) => [k, v]));
}
