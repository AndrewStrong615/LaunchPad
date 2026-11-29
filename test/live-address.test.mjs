// The live address (lib/state.mjs): paths on an app's own site, and proofs
// that don't outlive the address they were made at.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LIVE_CHECKS, addDeploy, liveAddressChanged, newState, onSite } from '../lib/state.mjs';
import { applyVerify } from '../lib/verify.mjs';

test('a path on the site stays under the folder the app lives in', () => {
  assert.equal(onSite('https://greenrow.app', '/privacy'), 'https://greenrow.app/privacy');
  assert.equal(onSite('https://greenrow.app/', '/'), 'https://greenrow.app/');
  assert.equal(onSite('https://me.github.io/greenrow/', '/privacy'), 'https://me.github.io/greenrow/privacy');
  assert.equal(onSite('https://me.github.io/greenrow', '/api/health'), 'https://me.github.io/greenrow/api/health');
  assert.equal(onSite('https://me.github.io/greenrow/', '/'), 'https://me.github.io/greenrow/');
});

test('a new live address, from a deploy or by hand, takes back what was proven at the old one', () => {
  const state = newState();
  state.liveUrl = 'https://me.github.io';
  state.checklist = {
    'host-deploy': { done: false, by: null, at: null, verify: { ok: false, detail: 'https://me.github.io answered 404' } },
    'host-domain': { done: true, by: 'verified', at: '2026-11-29T21:37:34.436Z', verify: { ok: true, detail: 'me.github.io resolves' } },
    'land-legal': { done: true, by: 'claude', at: '2026-11-29T21:00:00.000Z' },
    'sec-keys': { done: true, by: 'verified', at: '2026-11-29T21:00:00.000Z', verify: { ok: true } },
  };
  addDeploy(state, { target: 'github-pages', platform: 'web', url: 'https://me.github.io/greenrow/' });
  assert.equal(state.liveUrl, 'https://me.github.io/greenrow/');
  assert.equal(state.checklist['host-domain'].done, false, 'proven at the old address');
  assert.equal(state.checklist['host-deploy'].verify, undefined, 'the old address’s 404 is gone');
  assert.equal(state.checklist['land-legal'].done, true, 'a tick by hand is for dropHandTicks to judge, not this');
  assert.equal(state.checklist['sec-keys'].done, true, 'checks of the code stay');
  assert.ok(LIVE_CHECKS.includes('mon-uptime'));
  // The same address again changes nothing.
  state.checklist['host-domain'] = { done: true, by: 'verified', at: 'x' };
  assert.deepEqual(liveAddressChanged(state, 'https://me.github.io/greenrow/'), []);
  assert.equal(state.checklist['host-domain'].done, true);
});

test('Verify takes back a site proof an app kept after its live address went', () => {
  // Saved before this fix: the address is gone, the domain check still says proven.
  const state = newState();
  state.checklist = {
    'host-domain': { done: true, by: 'verified', at: '2026-11-29T21:37:34.436Z' },
    'pay-e2e': { done: true, by: 'verified', at: '2026-11-20T00:00:00.000Z' },
  };
  applyVerify(state, [
    { id: 'host-domain', ok: null, detail: 'no live URL recorded yet' },
    { id: 'pay-e2e', ok: null, detail: 'no test purchase in the last 30 days; last proven 2026-11-20' },
  ]);
  assert.equal(state.checklist['host-domain'].done, false);
  assert.equal(state.checklist['pay-e2e'].done, true, 'other proofs still stand for their 30 days');
});
