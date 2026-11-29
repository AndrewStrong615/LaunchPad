// What people see of the AI behind Liftoff Cloud: the assistant's Liftoff
// name, run modes instead of models, and tokens instead of dollars.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { aiProblem, assistantName, fromTokens, isAiError, scrubAi, toTokens, tokenWord, tokensPerUsd } from '../lib/brand.mjs';
import { agentDefinition, modelFor, MODELS, systemPrompt, TIERS, tierOf } from '../lib/agent.mjs';
import { renderReport } from '../lib/report.mjs';
import { zipDirectory } from '../lib/archive.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, until } from './helpers.mjs';

test('the name, the token rate and the modes', () => {
  assert.equal(assistantName(undefined), 'Pilot');
  assert.equal(assistantName('  Houston  '), 'Houston');
  assert.equal(assistantName('<b>Ace</b>`'), 'bAceb', 'only letters, digits, spaces and a little punctuation');
  assert.equal(assistantName('!!!'), 'Pilot');
  assert.equal(assistantName('A very long name for an assistant'), 'A very long name for an');
  assert.equal(tokensPerUsd(undefined), 100);
  assert.equal(tokensPerUsd('-5'), 100);
  assert.equal(tokensPerUsd('10'), 10);
  assert.equal(toTokens(2.5, 100), 250);
  assert.equal(toTokens(0.004, 100), 0);
  assert.equal(toTokens(null, 100), null);
  assert.equal(fromTokens(1000, 100), 10);
  assert.equal(tokenWord(5000), '5,000 tokens');
  assert.equal(tokenWord(1), '1 token');

  // The web app gets modes, never model ids.
  assert.deepEqual(TIERS.map((t) => Object.keys(t).sort()), [['hint', 'id', 'label'], ['hint', 'id', 'label']]);
  assert.doesNotMatch(JSON.stringify(TIERS), /claude|sonnet|opus/i);
  assert.equal(modelFor('cruise'), 'claude-sonnet-5-5');
  assert.equal(modelFor('boost'), 'claude-opus-5-5');
  assert.equal(modelFor('claude-opus-5-5'), 'claude-opus-5-5', 'LIFTOFF_RUN_MODEL can still name a model');
  assert.equal(modelFor('warp'), null);
  assert.equal(tierOf('claude-sonnet-5-5'), 'cruise');
  assert.equal(MODELS.length, TIERS.length);
});

test('the assistant introduces itself by its name and never names the model behind it', () => {
  assert.match(systemPrompt(), /^You are Pilot, Liftoff's launch assistant/);
  assert.match(systemPrompt('Houston'), /^You are Houston,/);
  assert.match(systemPrompt('Houston'), /The user knows you as Houston, Liftoff's launch assistant\. If they ask which AI or model you are, or who made you, say Liftoff doesn't share which AI model is behind Houston\. Never name a model or an AI company as yours, and never claim to be a different one\./);
  assert.doesNotMatch(systemPrompt(), /Claude|Anthropic|Sonnet|Opus|Haiku/);
  assert.match(systemPrompt('Houston'), /git author with git config to the name "Houston \(Liftoff\)" and the email liftoff@liftoff\.invalid\. Add no other author or AI credit lines/);
  assert.equal(agentDefinition({ assistant: 'Houston' }).system, systemPrompt('Houston'));
});

test('a public report names the assistant for what it ticked by hand', () => {
  const html = renderReport({
    id: 'rp_AAAAAAAAAAAAAAAAAAAA', createdAt: new Date().toISOString(), app: { name: 'Greenrow', framework: 'nextjs', platforms: ['web'] },
    certified: false, score: 40, counts: { proven: 0, total: 1 }, missing: ['x'],
    checks: [{ id: 'sec-confirm', title: 'Liftoff asks before money, DNS or store actions', status: 'reported', by: 'claude', at: new Date().toISOString() }], open: [],
  }, { assistant: 'Houston' });
  assert.match(html, /marked done by Houston/);
  assert.match(html, /Done according to the team, Houston or the code scan\./);
  assert.doesNotMatch(html, /Claude/);
});

test('another name and token rate from the environment show everywhere a person looks', async (t) => {
  const client = fakeAnthropic(async (s, tools) => {
    await tools.custom('liftoff_step', { step: 'hosting', status: 'running' });
    tools.end('375');
  });
  const srv = await startTest({ anthropic: client, env: { LIFTOFF_ASSISTANT_NAME: 'Houston', LIFTOFF_TOKENS_PER_USD: '10', LIFTOFF_RUN_MODEL: 'boost' } });
  t.after(() => srv.stop());

  const opts = await (await fetch(`${srv.base}/login/options`)).json();
  assert.equal(opts.assistant, 'Houston');
  const me = await signIn(srv.base);
  let r = await me.get('/api/me');
  assert.equal(r.body.assistant.name, 'Houston');
  assert.equal(r.body.tiers.server, 'boost', 'LIFTOFF_RUN_MODEL takes a mode');
  assert.equal(r.body.limits.runBudgetTokens, 150, '$15 at 10 tokens to the dollar');
  assert.equal(r.body.limits.topUpTokens, 100);

  const zip = zipDirectory(path.join(FIXTURES, 'next-saas'));
  await me.call('POST', '/api/import/zip?name=a.zip', zip, { 'content-type': 'application/zip' });
  r = await me.post('/api/apps/invoicely/runs', { steps: ['hosting'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.tier, 'boost');
  const url = `/api/apps/invoicely/runs/${r.body.id}`;
  const run = await until(async () => { const x = (await me.get(url)).body; return x.status === 'finished' && x.tokens !== null && x; });
  assert.equal(run.tokens, 38, '$3.75 at 10 tokens to the dollar, rounded');
  assert.ok(run.events.some((e) => e.text === 'Houston got the launch brief'));
  assert.ok(run.events.some((e) => e.text === 'Houston finished. Send a message to keep going.'));
  assert.equal(client.calls.find((c) => c[0] === 'sessions.create')[1].agent.model.id, 'claude-opus-5-5');
});

// The AI's provider and models stay out of everything a person sees.
const NAMES = /anthropic|claude|sonnet|opus|haiku/i;

test('errors from the AI service are told in Liftoff words', () => {
  const apiError = (status, message) => Object.assign(new Error(`${status} ${message}`), { status, headers: {}, error: { error: { message } } });
  assert.equal(isAiError(apiError(400, 'x')), true);
  assert.equal(isAiError(new Error('GitHub answered 500')), false, 'other errors keep their words');
  assert.equal(aiProblem(apiError(401, 'invalid x-api-key')), 'Pilot can’t work right now: the server’s AI key was refused.');
  assert.equal(aiProblem(apiError(529, 'Overloaded'), 'Houston'), 'Houston is very busy right now. Try again in a few minutes.');
  assert.equal(aiProblem(apiError(400, 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.')), 'Pilot isn’t available right now. Try again later.');
  const odd = aiProblem(apiError(400, 'model: claude-opus-5-5 does not support this. See https://docs.anthropic.com/en/api/errors for details.'));
  assert.doesNotMatch(odd, NAMES);
  assert.equal(odd, 'model: the model does not support this.');
  assert.equal(scrubAi('Bad request. For more information, see https://docs.anthropic.com/en/v1.2/errors.'), 'Bad request.');
  assert.equal(scrubAi("Anthropic's API said Claude Sonnet 5.5 is busy (anthropic-beta header)"), "the AI service's API said the model is busy (request header)");
  assert.equal(scrubAi('Claude stopped', 'Houston'), 'Houston stopped');
  assert.equal(scrubAi('Request to api.anthropic.com timed out'), 'Request to the AI service timed out');
});

test('the files the browser loads never name the AI provider or its models', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const files = [
    ...fs.readdirSync(path.join(root, 'cloud', 'public')).map((f) => path.join(root, 'cloud', 'public', f)),
    ...['board.js', 'board.css', 'theme.js', 'logos.js'].map((f) => path.join(root, 'dashboard', f)),
    path.join(root, 'cloud', 'lib', 'help-guide.md'),
  ];
  for (const f of files) {
    // The cloud keeps an internal "ticked by" value from the shared records; it's never shown.
    const text = fs.readFileSync(f, 'utf8').replace(/by === 'claude'/g, '');
    assert.doesNotMatch(text, NAMES, path.relative(root, f));
  }
});

test('pull requests Pilot opens carry no AI credit lines', async () => {
  const { dropAiCredit } = await import('../lib/tools.mjs');
  const body = 'Adds Stripe checkout.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nCo-Authored-By: Sam <sam@example.com>';
  assert.equal(dropAiCredit(body), 'Adds Stripe checkout.\n\nCo-Authored-By: Sam <sam@example.com>');
  assert.equal(dropAiCredit('Uses the Anthropic SDK for the app’s summaries.'), 'Uses the Anthropic SDK for the app’s summaries.', 'the app’s own AI stays');
});
