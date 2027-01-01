// Small things the 2027-01-01 launch audit found.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startTest, signIn } from './helpers.mjs';
import { validateSetting } from '../lib/tools.mjs';
import { legalConfig, renderLegal } from '../lib/legal.mjs';
import { loadConfig } from '../lib/config.mjs';

test('a setting has to be one Liftoff knows, not a name every object has', () => {
  for (const key of ['__proto__', 'constructor', 'toString', 'nope']) assert.throws(() => validateSetting(key, 'x'), (e) => e.status === 400 && /Unknown setting/.test(e.message), key);
  assert.equal(validateSetting('github.repo', 'me/app'), 'me/app');
});

test('an address that can’t be decoded is a bad request, not a server error', async (t) => {
  const s = await startTest();
  t.after(() => s.stop());
  const me = await signIn(s.base);
  assert.equal((await me.get('/api/%E0%A4%A')).status, 400);
});

test('the privacy policy says what the Helper sends, when it’s on', () => {
  const page = (env) => renderLegal('privacy', { ...loadConfig(env), legal: legalConfig(env) });
  assert.match(page({}), /The Helper\.<\/b> What you write in the Helper chat goes to Anthropic/);
  assert.match(page({}), /answers in the Helper chat/);
  assert.doesNotMatch(page({ LIFTOFF_HELP: '0' }), /Helper/);
});
