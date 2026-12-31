// Which settings reach the server (settings.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readEnv, serverSettings } from '../settings.mjs';

test('only the server’s own settings go to the server', () => {
  assert.deepEqual(serverSettings({ PUBLIC_URL: 'https://x', LIFTOFF_WATCH: '', LIFTOFF_SETTINGS_CODE: 'x', LIFTOFF_DATA_DIR: '/x', LIFTOFF_PROOF_URL: 'x:1', GITHUB_CLIENT_ID: 'id', OFF_LIFTOFF_STRIPE_SECRET_KEY: 'sk', PATH: '/bin', DATA: {} }), { PUBLIC_URL: 'https://x', GITHUB_CLIENT_ID: 'id' });
});

test('settings are read as `env` prints them', () => {
  assert.deepEqual(readEnv('GITHUB_CLIENT_ID=id\nLIFTOFF_SIGNIN_EMAIL_FROM=Liftoff <hi@x.app>\r\nA=b=c==\nnot a setting\nLIFTOFF_WATCH=\n'), { GITHUB_CLIENT_ID: 'id', LIFTOFF_SIGNIN_EMAIL_FROM: 'Liftoff <hi@x.app>', A: 'b=c==', LIFTOFF_WATCH: '' });
});
