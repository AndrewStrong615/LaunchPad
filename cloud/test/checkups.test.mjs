// Pro's weekly check-ups (lib/checkups.mjs): once a week, when a watched Pro
// app's code changed or a check broke, Pilot looks it over with nobody
// watching, capped, and opens a draft pull request with fixes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from '../lib/store.mjs';
import { fakeAnthropic } from './fake-anthropic.mjs';
import { FIXTURES, signIn, startTest, tarGz, treeEntries, until } from './helpers.mjs';
import { zipDirectory } from '../lib/archive.mjs';

const DAY = 86_400_000;

// GitHub, for one repository: acme/shop. Pull requests opened land in gh.pulls.
function fakeGitHub() {
  const gh = { pulls: [], sha: 'abc1234' };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  gh.fetch = async (url, opts = {}) => {
    const p = new URL(url).pathname;
    if (p === '/repos/acme/shop') return json(200, { owner: { login: 'acme' }, name: 'shop', full_name: 'acme/shop', html_url: 'https://github.com/acme/shop', default_branch: 'main', private: true });
    if (p === '/repos/acme/shop/tarball/main') return new Response(tarGz(treeEntries(path.join(FIXTURES, 'next-saas'), 'acme-shop-x')), { status: 200 });
    if (p === '/repos/acme/shop/commits/main') return json(200, { sha: gh.sha });
    if (p === '/repos/acme/shop/pulls' && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      gh.pulls.push(body);
      return json(201, { number: 40 + gh.pulls.length, html_url: `https://github.com/acme/shop/pull/${40 + gh.pulls.length}`, draft: body.draft });
    }
    return json(404, { message: `fake github: no route ${opts.method || 'GET'} ${p}` });
  };
  return gh;
}

// The live site and Slack.
function fakeWeb() {
  const web = { hooks: [] };
  web.fetch = async (url, opts = {}) => {
    if (new URL(url).host === 'hooks.slack.com') {
      web.hooks.push(JSON.parse(opts.body).text);
      return new Response('ok');
    }
    return new Response('<title>Shop</title>', { status: 200 });
  };
  return web;
}

async function setup(scenario, env = {}) {
  const gh = fakeGitHub();
  const web = fakeWeb();
  const clock = { now: Date.parse('2026-12-01T10:00:00Z') };
  const client = fakeAnthropic(scenario);
  const t = await startTest({ anthropic: client, fetch: gh.fetch, safeFetch: web.fetch, watch: { now: () => clock.now }, env });
  const me = await signIn(t.base);
  assert.equal((await me.post('/api/accounts/github', { values: { GITHUB_TOKEN: `ghp_${'a'.repeat(36)}` } })).status, 200);
  const r = await me.post('/api/import/github', { url: 'acme/shop' });
  assert.equal(r.status, 200, r.text);
  const slug = r.body.slug;
  await me.post(`/api/apps/${slug}/live`, { url: 'https://shop.example' });
  await me.post('/api/me/alerts', { url: 'https://hooks.slack.com/services/T000AAAA/B000BBBB/abcdefghijklmnopqrstuvwx' });
  web.hooks.length = 0;
  const uid = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'dev-user.json'), 'utf8')).uid;
  // On Pro, as Stripe would have it (lib/billing.mjs).
  t.ctx.billing.pro = () => ({ active: true, via: 'pro', until: null, plan: { status: 'active' } });
  const view = async () => (await me.get(`/api/apps/${slug}`)).body.cloud.checkups;
  const record = () => t.ctx.checkups.load(uid, slug);
  // Jump to when the next check-up is due, and look.
  const due = async () => {
    clock.now = Date.parse(record().nextAt) + 1000;
    await t.ctx.checkups.tick();
  };
  // Keep looking (as the schedule would) until the check-up is over.
  const settle = async () => {
    await until(async () => {
      await t.ctx.checkups.tick();
      return !record().current;
    }, 8000);
  };
  return { t, me, gh, web, client, clock, slug, uid, view, record, due, settle };
}

test('a Pro app gets a weekly check-up when its code changed, with nobody watching, and a pull request comes back', async (t) => {
  let s;
  const seen = {};
  const scenario = async (session, tools) => {
    seen.brief = session.params.initial_events[0].content[0].text;
    seen.budget = session.params.budget;
    const branch = seen.brief.match(/Create the branch (\S+?) from it/)[1];
    seen.answer = await tools.custom('ask_user', { question: 'Which plan should the new page link to?', options: ['Pro', 'Free'] });
    seen.approval = await tools.ask('bash', { command: 'vercel env rm STRIPE_SECRET_KEY production' });
    seen.pr = await tools.custom('open_pull_request', { branch, title: 'Weekly check-up fixes', body: 'Put the terms link back' });
    tools.end('180');
  };
  s = await setup(scenario);
  t.after(() => s.t.stop());

  // On by default on Pro. The first one is scheduled within the week.
  let v = await s.view();
  assert.equal(v.offer, 'pro');
  assert.equal(v.on, true);
  await s.t.ctx.checkups.tick();
  const first = s.record();
  assert.ok(Date.parse(first.nextAt) >= s.clock.now && Date.parse(first.nextAt) < s.clock.now + 7 * DAY);
  assert.equal(first.commit, 'abc1234');

  // Nothing changed and nothing broke: the week is skipped, and nothing runs.
  await s.due();
  assert.equal(s.record().history[0].skipped, true);
  assert.equal(s.record().history[0].note, 'Nothing changed and nothing broke');
  assert.equal(s.client.calls.filter((c) => c[0] === 'sessions.create').length, 0);
  assert.equal(Date.parse(s.record().nextAt), s.clock.now + 7 * DAY);

  // New code arrives (the daily check fetches it), then the check-up is due.
  s.t.ctx.store.updateApp(s.uid, s.slug, (st) => {
    st.source.commit = 'def5678';
  });
  await s.due();
  const cur = s.record().current;
  assert.ok(cur?.runId);
  assert.equal(cur.changed, true);
  await s.settle();

  // The brief: a check-up of what changed, capped, nobody to ask.
  assert.match(seen.brief, /^Weekly check-up of /);
  assert.match(seen.brief, /code changed since the last check-up \(abc1234 to def5678\)/);
  assert.match(seen.brief, /don't use ask_user/);
  assert.match(seen.brief, /Create the branch liftoff\/checkup-/);
  assert.deepEqual(seen.budget, { type: 'limit', max_list_cost: { amount: '300', currency: 'USD' } });
  // Answered for nobody: the question got the safe choice, the approval was declined.
  assert.match(seen.answer.text, /Nobody is watching this weekly check-up/);
  assert.equal(seen.approval, 'deny');
  assert.equal(seen.pr.isError, false);
  assert.equal(s.gh.pulls[0].draft, true);

  // What the owner sees, and hears.
  const last = s.record().history[0];
  assert.equal(last.note, 'Opened a pull request with fixes');
  assert.deepEqual(last.pr, { number: 41, url: 'https://github.com/acme/shop/pull/41' });
  assert.equal(last.cost, 1.8);
  assert.equal(s.record().commit, 'def5678');
  v = await s.view();
  assert.equal(v.history[0].pr.number, 41);
  assert.equal(v.history[0].cost, undefined, 'people never see what it cost');
  assert.equal(s.web.hooks.length, 1);
  assert.match(s.web.hooks[0], /Pilot’s weekly check-up of .+ found something to fix\. Review the pull request: <?https:\/\/github\.com\/acme\/shop\/pull\/41/);

  // The run record says it was a check-up; the admin page counts it.
  const rec = JSON.parse(fs.readFileSync(path.join(s.t.dataDir, 'records', 'runs', `${cur.runId}.json`), 'utf8'));
  assert.equal(rec.checkup, true);
  const admin = s.t.ctx.checkups.review();
  assert.deepEqual([admin.apps, admin.ran, admin.skipped, admin.prs, admin.cost, admin.perApp], [1, 1, 1, 1, 1.8, 1.8]);

  // Turned off: nothing more runs.
  assert.equal((await s.me.post(`/api/apps/${s.slug}/watch/checkups`, { on: false })).status, 200);
  v = await s.view();
  assert.equal(v.on, false);
  assert.equal(v.nextAt, null);
  s.t.ctx.store.updateApp(s.uid, s.slug, (st) => {
    st.source.commit = 'aaa9999';
  });
  s.clock.now += 30 * DAY;
  await s.t.ctx.checkups.tick();
  assert.equal(s.client.calls.filter((c) => c[0] === 'sessions.create').length, 1);
});

test('a check-up for what broke stops at its cap, and runs are paid by Pro, not the Launch Pass', async (t) => {
  const seen = {};
  const s = await setup(async (session, tools) => {
    seen.brief = session.params.initial_events[0].content[0].text;
    await tools.budget('300');
  });
  t.after(() => s.t.stop());
  await s.t.ctx.checkups.tick();
  // Something broke since the last one (watching opened an incident).
  const w = s.t.ctx.watch.load(s.uid, s.slug);
  w.incidents.unshift({ id: 'i_1', key: 'land-legal', kind: 'check', title: 'Privacy and terms pages: stopped passing', detail: '/terms answered 404', openedAt: new Date(s.clock.now).toISOString(), closedAt: null });
  writeJson(s.t.ctx.watch.file(s.uid, s.slug), w);
  await s.due();
  await s.settle();
  assert.match(seen.brief, /These broke/);
  assert.match(seen.brief, /Privacy and terms pages: stopped passing: \/terms answered 404/);
  assert.doesNotMatch(seen.brief, /code changed/);
  const last = s.record().history[0];
  assert.equal(last.note, 'Stopped at its limit before it finished');
  assert.equal(last.capped, true);
  assert.equal(last.status, 'stopped');
  assert.equal(s.web.hooks.length, 0, 'no pull request, no alert');

  // The pass's Claude time leaves check-ups out.
  const run = s.t.ctx.runs.list(s.uid, s.slug)[0];
  assert.equal(run.checkup.changed, false);
  s.t.ctx.billing.pass = () => ({ at: new Date().toISOString(), usd: 149, claudeUsd: 50 });
  assert.equal(s.t.ctx.billing.claudeTime(s.uid, s.slug).spent, 0);
});

test('who gets check-ups: Pro apps from GitHub; free logins only when they turn them on; never with LIFTOFF_CHECKUPS=0', async (t) => {
  const s = await setup(async (session, tools) => tools.end());
  t.after(() => s.t.stop());

  // Not on Pro: not offered, and can't be turned on.
  s.t.ctx.billing.pro = () => ({ active: true, via: 'pass', until: new Date(Date.now() + DAY).toISOString(), plan: null });
  let v = await s.view();
  assert.equal(v.offer, null);
  assert.equal(v.why, 'not-pro');
  assert.equal((await s.me.post(`/api/apps/${s.slug}/watch/checkups`, { on: true })).status, 409);

  // A free login: offered, off until turned on.
  s.t.ctx.billing.pro = () => ({ active: true, via: 'free', until: null, plan: null });
  v = await s.view();
  assert.deepEqual([v.offer, v.on], ['free', false]);
  await s.t.ctx.checkups.tick();
  assert.equal(s.record().nextAt, null, 'nothing scheduled while off');
  assert.equal((await s.me.post(`/api/apps/${s.slug}/watch/checkups`, { on: true })).status, 200);
  assert.equal((await s.view()).on, true);

  // An app from a zip: no pull request to open, so no check-ups.
  const z = await s.me.call('POST', '/api/import/zip?name=billbird.zip', zipDirectory(path.join(FIXTURES, 'next-saas')), { 'content-type': 'application/zip' });
  await s.me.post(`/api/apps/${z.body.slug}/live`, { url: 'https://billbird.example' });
  s.t.ctx.billing.pro = () => ({ active: true, via: 'pro', until: null, plan: null });
  assert.equal((await s.me.get(`/api/apps/${z.body.slug}`)).body.cloud.checkups.why, 'not-github');

  // Turned off on the server.
  s.t.ctx.config.checkups.on = false;
  v = await s.view();
  assert.deepEqual([v.offer, v.why], [null, 'off']);
  assert.equal(s.t.ctx.checkups.review().on, false);
});
