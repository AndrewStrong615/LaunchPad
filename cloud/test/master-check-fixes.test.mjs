// Fixes from the master check of the live site (Nov 30): a run waiting on its
// person holds nothing against the day's AI limit, the sandbox's account name
// stays out of the run log, Pilot knows where the GitHub fix is and that a new
// sign-in only reaches new runs, and the Accounts page offers it too.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { SYSTEM_PROMPT } from '../lib/agent.mjs';
import { scrubSandbox } from '../lib/brand.mjs';
import { listUserAccounts } from '../lib/accounts.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, until } from './helpers.mjs';

const cents = (b) => b?.max_list_cost?.amount;

async function setup(env, scenario) {
  const client = fakeAnthropic(scenario);
  const t = await startTest({ anthropic: client, env });
  const me = await signIn(t.base);
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  const apps = [];
  for (const name of ['alpha', 'bravo']) {
    const r = await me.call('POST', `/api/import/zip?name=${name}.zip`, zip, { 'content-type': 'application/zip' });
    assert.equal(r.status, 200, r.text);
    apps.push(r.body.slug);
  }
  const run = (slug, id) => me.get(`/api/apps/${slug}/runs/${id}`).then((r) => r.body);
  const updates = () => client.calls.filter((c) => c[0] === 'sessions.update').map((c) => c[2].budget);
  return { t, me, apps, run, updates, client };
}

test('a run waiting on its person holds nothing against the day, and answering asks the day again', async (t) => {
  const which = {};
  const s = await setup({ LIFTOFF_AI_DAILY_USD: '20', LIFTOFF_ADMIN_LOGINS: 'you' }, async (session, tools) => {
    if (session.params.metadata.liftoff_app === which.alpha) {
      await tools.custom('ask_user', { question: 'GitHub refused the workflow file. What now?', options: ['Skip CI', 'I’ll add it by hand'] });
      return tools.end('100');
    }
    // bravo works until it's stopped.
    await tools.waitFor((e) => e.type === 'user.interrupt', 20000).catch(() => {});
  });
  [which.alpha] = s.apps;
  t.after(() => s.t.stop());
  const [alpha, bravo] = s.apps;

  let r = await s.me.post(`/api/apps/${alpha}/runs`, { steps: ['hosting'] });
  assert.equal(r.body.budgetTokens, 1500);
  const waiting = r.body.id;
  const asked = await until(async () => { const x = await s.run(alpha, waiting); return x.status === 'needs-you' && x; });
  let g = (await s.me.get('/api/records')).body.guard.today;
  assert.equal(g.held, 0, 'waiting on its person, it holds nothing');

  // So the next run gets the whole budget, not what a waiting run left over.
  r = await s.me.post(`/api/apps/${bravo}/runs`, { steps: ['hosting'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.budgetTokens, 1500);
  g = (await s.me.get('/api/records')).body.guard.today;
  assert.equal(g.left, 5);

  // Answering: the waiting run may work again, held to what the day has left.
  const before = s.updates().length;
  r = await s.me.post(`/api/apps/${alpha}/runs/${waiting}/answer`, { eventId: asked.pending[0].id, text: 'Skip CI' });
  assert.equal(r.status, 200, r.text);
  assert.equal(s.updates().length, before + 1);
  assert.equal(cents(s.updates().at(-1)), '500');
  assert.equal(r.body.budgetTokens, 500);
  await until(async () => (await s.run(alpha, waiting)).status === 'finished');
});

test('the sandbox’s own account name stays out of the run log', async (t) => {
  assert.equal(scrubSandbox('-rw-r--r-- 1 claude ubuntu 791 Nov 29 22:20 /mnt/session/outputs/ci.yml'), '-rw-r--r-- 1 pilot ubuntu 791 Nov 29 22:20 /mnt/session/outputs/ci.yml');
  assert.equal(scrubSandbox('drwxr-xr-x 2 claude claude 4096 .'), 'drwxr-xr-x 2 pilot pilot 4096 .');
  assert.equal(scrubSandbox('claude@sandbox:/home/claude/app$'), 'pilot@sandbox:/home/pilot/app$');
  // The person's own names stay as they are.
  assert.equal(scrubSandbox('On branch claude/project-thread-jzpdz3'), 'On branch claude/project-thread-jzpdz3');
  assert.equal(scrubSandbox('AndrewStrong615/CLAUDE_OS'), 'AndrewStrong615/CLAUDE_OS');

  const s = await setup({}, async (session, tools) => {
    const use = tools.emit({ type: 'agent.tool_use', name: 'bash', input: { command: 'ls -la /mnt/session/outputs' }, evaluated_permission: 'allow' });
    tools.emit({ type: 'agent.tool_result', tool_use_id: use.id, content: [{ type: 'text', text: '-rw-r--r-- 1 claude ubuntu 791 Nov 29 22:20 ci.yml' }] });
    tools.emit({ type: 'agent.message', content: [{ type: 'text', text: 'Saved to /home/claude/ci.yml' }] });
    tools.end('10');
  });
  t.after(() => s.t.stop());
  const r = await s.me.post(`/api/apps/${s.apps[0]}/runs`, { steps: ['hosting'] });
  const run = await until(async () => { const x = await s.run(s.apps[0], r.body.id); return x.status === 'finished' && x; });
  const log = JSON.stringify(run.events);
  assert.match(log, /1 pilot ubuntu 791/);
  assert.match(log, /\/home\/pilot\/ci\.yml/);
  assert.doesNotMatch(log, /\bclaude\b/i);
});

test('Pilot knows where the GitHub fix is, and that only a new run gets it', () => {
  assert.match(SYSTEM_PROMPT, /Account settings, under Connections: "Sign in again" \(not the Accounts page\)/);
  assert.match(SYSTEM_PROMPT, /this run keeps the GitHub access it began with, so don't ask the user to retry here/);
});

test('the Accounts page offers Sign in again when GitHub lacks the workflow permission', async (t) => {
  const s = await setup({}, async (session, tools) => tools.end('1'));
  t.after(() => s.t.stop());
  const uid = fs.readdirSync(path.join(s.t.dataDir, 'users'))[0];
  const store = s.t.ctx.store;
  const setScope = (scope) => store.saveSecrets(uid, { ...store.getSecrets(uid), github: store.encrypt('gho_old'), githubScope: scope });
  setScope('read:user,repo');
  let gh = listUserAccounts(store, uid).find((a) => a.id === 'github');
  assert.equal(gh.workflow, false);
  assert.match(gh.note, /Sign in again so \{assistant\} can add CI workflows/);
  const view = (await s.me.get('/api/accounts')).body.find((a) => a.id === 'github');
  assert.match(view.note, /Sign in again so Pilot can add CI workflows/, 'the assistant’s name filled in');

  setScope('read:user,repo,workflow');
  gh = listUserAccounts(store, uid).find((a) => a.id === 'github');
  assert.equal(gh.workflow, true);
  assert.equal(gh.note, 'Uses your GitHub sign-in');
});
