// The helper: answers come from a small model with the guide and what
// the person's page shows, it's free with daily caps, keys never leave the
// server, and only counts and cost are kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { costOf, hideKeys, pageContext } from '../lib/help.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest } from './helpers.mjs';

// The Managed Agents fake, plus messages.create the way the SDK answers it.
function helpClient({ reply = 'Open the [Checks tab](#invoicely/checks) and press **Verify**.', stop = 'end_turn', fail = null } = {}) {
  const client = fakeAnthropic();
  client.asked = [];
  client.messages = {
    create: async (params, opts) => {
      client.asked.push({ params, opts });
      if (fail) throw Object.assign(new Error(fail.message), { status: fail.status, headers: {} });
      return {
        id: 'msg_test', type: 'message', role: 'assistant', model: params.model, stop_reason: stop,
        content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: reply }],
        usage: { input_tokens: 900, cache_creation_input_tokens: 0, cache_read_input_tokens: 4000, output_tokens: 120 },
      };
    },
  };
  return client;
}

async function withApp(me) {
  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  const r = await me.call('POST', '/api/import/zip?name=a.zip', zip, { 'content-type': 'application/zip' });
  assert.equal(r.status, 200, r.text);
  return 'invoicely';
}

const q = (text, where = { view: 'overview' }, more = {}) => ({ messages: [{ role: 'user', text }], where, ...more });

test('help is off without a model, and the page loads it either way', async (t) => {
  const srv = await startTest();
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  const r = await me.get('/api/me');
  assert.equal(r.body.help.on, false);
  assert.match(r.body.help.why, /isn't set up on this server yet/);
  assert.doesNotMatch(r.text, /anthropic|claude/i);
  const asked = await me.post('/api/help', q('How does Liftoff work?'));
  assert.equal(asked.status, 503);

  let res = await fetch(`${srv.base}/help.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
  res = await fetch(`${srv.base}/help.css`);
  assert.equal(res.status, 200);
  const page = await (await fetch(`${srv.base}/`, { headers: { cookie: me.cookie } })).text();
  assert.match(page, /<link rel="stylesheet" href="\/help\.css">/);
  assert.match(page, /<script src="\/cloud\.js"><\/script>\n<script src="\/help\.js"><\/script>/);
  // Answers are drawn as text nodes, never as HTML.
  const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'help.js'), 'utf8');
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|outerHTML/);
});

test('a question goes to the small model with the guide, the page it was asked on, and no keys', async (t) => {
  const client = helpClient();
  const srv = await startTest({ anthropic: client });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  const slug = await withApp(me);

  let r = await me.get('/api/me');
  assert.deepEqual(r.body.help, { on: true, perDay: 40, left: 40 });

  r = await me.post('/api/help', {
    messages: [
      { role: 'assistant', text: 'Hi! (a greeting the page showed, dropped since a conversation starts with the person)' },
      { role: 'user', text: 'Why is the webhook check failing? My key is sk_live_51Habcdefghijklmnop and ghp_abcdefghijklmnop1234 too' },
    ],
    where: { view: 'app', slug, tab: 'checks' },
    error: 'Stripe refused sk_test_abcdefghijklmnop',
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.reply, 'Open the [Checks tab](#invoicely/checks) and press **Verify**.');
  assert.equal(r.body.left, 39);

  const { params, opts } = client.asked[0];
  assert.equal(params.model, 'claude-haiku-5-5');
  assert.deepEqual(params.output_config, { effort: 'low' });
  assert.ok(params.max_tokens <= 1500);
  assert.equal(params.thinking, undefined, 'thinking stays adaptive; low effort keeps it short');
  assert.equal(opts.timeout, 30000);
  // The rules and the guide are cached; the page details come after them.
  assert.equal(params.system.length, 2);
  assert.deepEqual(params.system[0].cache_control, { type: 'ephemeral' });
  const rules = params.system[0].text;
  assert.match(rules, /You are the helper in Liftoff Cloud/);
  assert.match(rules, /Pilot is Liftoff's coding agent.*You are not Pilot/, 'the helper and the coding agent are two things');
  assert.match(rules, /Checks tab/);
  assert.match(rules, /1,500 tokens/);
  assert.match(rules, /Liftoff doesn't share which AI model is behind it\. Never name a model or an AI company as yours, and never claim to be a different one\./);
  assert.doesNotMatch(rules, /Claude|Anthropic/, 'help never calls itself Claude');
  assert.doesNotMatch(rules, /\{assistant\}|\{uploadMb\}|\{runTokens\}|\{topUpTokens\}|\{maxRuns\}/);
  assert.doesNotMatch(rules, /Sonnet|Opus|Haiku|\$\d/, 'no model names or prices in the rules');
  const page = params.system[1].text;
  assert.match(page, /the app page of "Invoicely", Checks tab/);
  assert.match(page, /\[Checks\]\(#invoicely\/checks\)/);
  assert.match(page, /Readiness: \d+ of \d+ steps done/);
  assert.match(page, /Steps: .*Deploy and domain/);
  assert.match(page, /Their apps: \[Invoicely\]\(#invoicely\)/);
  assert.match(page, /Payments are off on this server/);
  assert.match(page, /Message on their screen just now: "Stripe refused \[key removed\]"/);
  // Only the person's messages, starting with theirs, and keys never leave.
  assert.equal(params.messages.length, 1);
  assert.equal(params.messages[0].role, 'user');
  assert.doesNotMatch(JSON.stringify(params), /sk_live_51H|ghp_abc|sk_test_abc/);
  assert.match(params.messages[0].content, /\[key removed\] and \[key removed\]/);

  // Someone else's app (or a made-up one) gives no app details.
  r = await me.post('/api/help', q('What now?', { view: 'app', slug: 'someone-else', tab: 'live' }));
  assert.equal(r.status, 200);
  assert.match(client.asked[1].params.system[1].text, /^Page details[^]*Page: the Overview\./);
  r = await me.post('/api/help', q('What now?', { view: 'app', slug: '../../etc' }));
  assert.equal(r.status, 200);
  assert.doesNotMatch(client.asked[2].params.system[1].text, /etc/);

  // A conversation: only its last messages go, ending with the person's question.
  const long = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `message ${i}` }));
  r = await me.post('/api/help', { messages: long.slice(0, 29), where: { view: 'accounts' } });
  assert.equal(r.status, 200);
  const sent = client.asked[3].params.messages;
  assert.ok(sent.length <= 10);
  assert.equal(sent[0].role, 'user');
  assert.equal(sent.at(-1).content, 'message 28');
  assert.match(client.asked[3].params.system[1].text, /Page: the Accounts page/);

  // Nonsense is turned away before it costs anything.
  for (const bad of [{}, { messages: [] }, { messages: [{ role: 'assistant', text: 'hi' }] }, { messages: [{ role: 'user', text: '   ' }] }]) {
    r = await me.post('/api/help', bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal(client.asked.length, 4);
});

test('help is free with a daily cap per person and for the server, and admins see what it cost', async (t) => {
  const clock = { t: Date.parse('2026-11-28T10:00:00Z') };
  const client = helpClient();
  const srv = await startTest({ anthropic: client, env: { LIFTOFF_HELP_PER_DAY: '2', LIFTOFF_HELP_SITE_PER_DAY: '3', LIFTOFF_ADMIN_LOGINS: 'you' }, watch: { now: () => clock.t } });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);

  assert.equal((await me.post('/api/help', q('one'))).body.left, 1);
  assert.equal((await me.post('/api/help', q('two'))).body.left, 0);
  let r = await me.post('/api/help', q('three'));
  assert.equal(r.status, 429);
  assert.match(r.body.error, /today's 2 messages/);
  assert.equal(client.asked.length, 2, 'a capped question never reaches the model');
  assert.equal((await me.get('/api/me')).body.help.left, 0);

  // The day's file has counts and cost, not the questions.
  const file = path.join(srv.dataDir, 'help', '2026-11-28.json');
  let day = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(day.messages, 2);
  assert.equal(day.people, 1);
  assert.equal(day.capped, 1);
  assert.equal(day.output, 240);
  assert.equal(day.cacheRead, 8000);
  assert.ok(Math.abs(day.usd - 2 * costOf('claude-haiku-5-5', { input_tokens: 900, cache_read_input_tokens: 4000, output_tokens: 120 })) < 1e-9);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /one|two|three/);

  r = await me.get('/api/records');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.help.messages, 2);
  assert.equal(r.body.help.engine, 'Lite', 'admins see the engine, not the model');
  assert.doesNotMatch(r.text, /claude|anthropic|haiku|sonnet|opus/i);
  assert.equal(r.body.help.today.messages, 2);
  assert.ok(r.body.help.usd > 0 && r.body.help.usd < 0.01);

  // The next day: everyone starts again, and the day before keeps only its numbers.
  clock.t += 86400000;
  assert.equal((await me.get('/api/me')).body.help.left, 2);
  assert.equal((await me.post('/api/help', q('four'))).status, 200);
  day = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(day.users, undefined);
  assert.equal(day.people, 1);
  assert.equal((await me.get('/api/records')).body.help.messages, 3);
  assert.equal((await me.get('/api/records')).body.help.peopleDays, 2);

  // The whole server's cap.
  srv.ctx.config.help.sitePerDay = 1;
  r = await me.post('/api/help', q('five'));
  assert.equal(r.status, 429);
  assert.match(r.body.error, /busy today/);
});

test('a declined or failed answer says so plainly, and a failure costs no question', async (t) => {
  const client = helpClient({ stop: 'refusal', reply: '' });
  const srv = await startTest({ anthropic: client });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  let r = await me.post('/api/help', q('something odd'));
  assert.equal(r.status, 200);
  assert.match(r.body.reply, /can't help with that one here/);
  assert.equal(r.body.left, 39);

  client.messages.create = async () => { throw Object.assign(new Error('overloaded'), { status: 529, headers: {} }); };
  r = await me.post('/api/help', q('again'));
  assert.equal(r.status, 502);
  assert.match(r.body.error, /busy right now/);
  assert.equal((await me.get('/api/me')).body.help.left, 39);

  client.messages.create = async () => { throw Object.assign(new Error('bad key'), { status: 401, headers: {} }); };
  r = await me.post('/api/help', q('again'));
  assert.equal(r.status, 502, 'never a 401, which would sign the person out');
  assert.match(r.body.error, /couldn't answer/);

  // LIFTOFF_HELP=0 turns it off.
  srv.ctx.config.help.on = false;
  assert.equal((await me.get('/api/me')).body.help.on, false);
  assert.equal((await me.post('/api/help', q('hi'))).status, 503);
});

test('page details: what a person sees, in a few lines', () => {
  const app = {
    name: 'Greenrow', slug: 'greenrow', framework: 'Next.js', platforms: ['web'], features: { payments: true, accounts: true, database: false },
    profile: { confirmedAt: null }, liveUrl: null, stepsDone: 1, stepsTotal: 3, checksDone: 2, checksTotal: 5, openTasks: 1, blockingTasks: 1,
    nextAction: { title: 'Connect Stripe', why: 'Payments need it.', do: 'Add a test key on Accounts.' },
    steps: [{ id: 'hosting', label: 'Deploy and domain', status: 'done' }, { id: 'payments', label: 'Payments', status: 'todo', waitingOn: ['auth'] }, { id: 'auth', label: 'Sign-in', status: 'blocked', note: 'needs a Clerk key' }],
    checklist: [{ id: 'https', title: 'HTTPS', done: true }, { id: 'pay-webhook', title: 'Webhook rejects unsigned requests', fail: 'Webhook accepts unsigned requests', done: false, verify: { ok: false, detail: 'got 200 for an unsigned POST' } }, { id: 'legal', title: 'Privacy and terms pages', done: false }],
    tasks: [{ id: 'ab12cd34', title: 'Create a Stripe account', done: false, blocksRelease: true }],
    accounts: [{ label: 'Stripe', connected: true, mode: 'test' }, { label: 'Vercel', connected: false }],
    cloud: {
      source: { type: 'github', fullName: 'me/greenrow', private: true },
      run: { status: 'budget', createdAt: '2026-11-28T09:00:00Z', tokens: 1500, pending: 0, pr: null },
      pass: { enabled: true, unlocked: false, price: { usd: 149, tokens: 5000 }, pro: { usd: 29 }, done: null },
      watch: { watching: false, why: 'Add the live address first.' },
      report: { now: { certified: false, missing: ['The live site answers'] }, latest: null },
      proof: { applies: true, latest: null, blocker: 'Connect a Stripe test key first.' },
    },
  };
  const s = pageContext({ where: { view: 'app', tab: 'plan' }, app, apps: [{ name: 'Greenrow', slug: 'greenrow', checksDone: 2, checksTotal: 5 }], account: { github: 'signed in', payments: true, alerts: false }, now: Date.parse('2026-11-28T12:00:00Z') });
  assert.match(s, /the app page of "Greenrow", Plan tab/);
  assert.match(s, /\[Launch\]\(#greenrow\) \[Checks\]\(#greenrow\/checks\)/);
  assert.match(s, /Do this next: Connect Stripe\. Payments need it\. Add a test key on Accounts\.\n/);
  assert.match(s, /Next\.js, web, from GitHub me\/greenrow \(private\)/);
  assert.match(s, /payments, accounts \(only what the code shows; the owner hasn’t answered Liftoff’s suggestions yet\)/);
  assert.match(s, /Payments: to do, waits on Sign-in/);
  assert.match(s, /Sign-in: blocked \(needs a Clerk key\)/);
  assert.match(s, /Checks Verify says don't pass: Webhook accepts unsigned requests: got 200/);
  assert.match(s, /Checks not done yet: Privacy and terms pages/);
  assert.match(s, /Needs you: \[ab12cd34\] "Create a Stripe account" \(blocks release\)/);
  assert.match(s, /Stripe connected \(test key\), Vercel not connected/);
  assert.match(s, /Latest run: paused at its token budget, started 3 hours ago, used 1,500 tokens/);
  assert.match(s, /Launch Pass: not bought\. \$149 for this app, includes 5,000 tokens\. Pro is \$29 a month\./);
  assert.match(s, /Watching: off \(Add the live address first\.\)/);
  assert.match(s, /not certifiable yet \(The live site answers\)/);
  assert.match(s, /Purchase test: not run yet; can't start yet: Connect a Stripe test key first\./);
  assert.match(s, /Alerts: no alert channel set/);
  // Payments off: what's free, and whether this person can start runs.
  const off = (pilot) => pageContext({ where: { view: 'app', tab: 'plan' }, app: { ...app, cloud: { ...app.cloud, pass: { enabled: false } } }, account: { payments: false, pilot } });
  assert.match(off('closed'), /Payments are off on this server: the purchase test, reports and watching are free\. Runs aren't open to this person yet/);
  assert.doesNotMatch(off('closed'), /everything is free|so runs/);
  assert.match(off('beta'), /Runs are in a free beta/);
  assert.match(off('open'), /Runs are free for this person/);
  assert.equal(hideKeys('rk_live_abcdefghij and whsec_abcdefghijklmnop'), '[key removed] and [key removed]');
  assert.equal(hideKeys('-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----'), '[key removed]');
});
