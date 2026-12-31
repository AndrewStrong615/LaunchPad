#!/usr/bin/env node
// Liftoff Cloud: the Liftoff plugin as a web app. Start with `npm start` in cloud/
// (settings in cloud/README.md).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './lib/config.mjs';
import { makeKeys } from './lib/crypto.mjs';
import { Store } from './lib/store.mjs';
import { GitHub } from './lib/github.mjs';
import { createSafeFetch } from './lib/safe-fetch.mjs';
import { RunManager } from './lib/runs.mjs';
import { ProofRunner } from './lib/proof.mjs';
import { SignupRunner } from './lib/signup-proof.mjs';
import { Billing } from './lib/billing.mjs';
import { Records } from './lib/records.mjs';
import { Playbook } from './lib/playbook.mjs';
import { Outcomes } from './lib/outcomes.mjs';
import { Checkups } from './lib/checkups.mjs';
import { DoneForYou } from './lib/done.mjs';
import { Watcher } from './lib/watch.mjs';
import { Copies } from './lib/copies.mjs';
import { PullChecks } from './lib/prs.mjs';
import { Digests } from './lib/digest.mjs';
import { KeyLog } from './lib/keylog.mjs';
import { Connect } from './lib/connect.mjs';
import { Alerts } from './lib/alerts.mjs';
import { Help } from './lib/help.mjs';
import { Feedback } from './lib/feedback.mjs';
import { News } from './lib/news.mjs';
import { Guard } from './lib/guard.mjs';
import { SignIn } from './lib/signin.mjs';
import { createApp } from './lib/app.mjs';
import { CodeWorkers } from './lib/workers.mjs';
import { provision } from './lib/provision.mjs';
import { modelFor } from './lib/agent.mjs';
import { toTokens, tokenWord } from './lib/brand.mjs';
import { legalMissing } from './lib/legal.mjs';
import { sweepHandTicks } from './lib/tools.mjs';
import { Tracer } from './lib/trace.mjs';

// Everything the routes need. Tests pass fakes for `anthropic`, `fetch`
// (GitHub, and Liftoff's own Stripe account), `safeFetch` (the services
// verify reaches), `proof` options and `watch` options (lib/watch.mjs).
export async function buildContext(config, { anthropic, fetch, safeFetch, proof, watch, traceToken } = {}) {
  const store = new Store(config.dataDir, makeKeys(config.secret));
  fs.rmSync(path.join(config.dataDir, 'tmp'), { recursive: true, force: true });
  let client = anthropic;
  if (client === undefined && config.anthropic.configured) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    client = new Anthropic();
  }
  const ctx = {
    config,
    store,
    github: new GitHub(config, fetch || globalThis.fetch),
    safeFetch: safeFetch || createSafeFetch({ allowPrivate: config.allowPrivateFetch }),
    anthropic: client || null,
    // Threads for reading code (lib/workers.mjs).
    workers: new CodeWorkers(config.workers),
  };
  // Pilot's runs as traces, on Cloudflare only (lib/trace.mjs).
  ctx.trace = new Tracer(config, { token: traceToken });
  ctx.records = new Records(ctx);
  ctx.playbook = new Playbook(ctx);
  ctx.outcomes = new Outcomes(ctx);
  ctx.runs = new RunManager(ctx);
  ctx.proof = new ProofRunner(ctx, proof);
  ctx.signupTest = new SignupRunner(ctx, ctx.proof, proof);
  ctx.billing = new Billing(ctx, fetch || globalThis.fetch);
  ctx.watch = new Watcher(ctx, watch);
  ctx.copies = new Copies(ctx, { now: watch?.now });
  ctx.prs = new PullChecks(ctx, { now: watch?.now });
  ctx.digest = new Digests(ctx, { now: watch?.now });
  ctx.checkups = new Checkups(ctx, { now: watch?.now });
  ctx.done = new DoneForYou(ctx, { now: watch?.now });
  ctx.keylog = new KeyLog(ctx);
  ctx.connect = new Connect(ctx);
  ctx.alerts = new Alerts(ctx);
  ctx.help = new Help(ctx, { now: watch?.now });
  ctx.feedback = new Feedback(ctx, { now: watch?.now });
  ctx.news = new News(ctx, { now: watch?.now });
  ctx.guard = new Guard(ctx, { now: watch?.now });
  ctx.signin = new SignIn(ctx, fetch || globalThis.fetch, { now: watch?.now });
  ctx.watch.on((uid, slug, ev) => ctx.alerts.incident(uid, slug, ev));
  return ctx;
}

// `deps.wrap` wraps the request handler: on Cloudflare, cloudflare/start.mjs
// uses it to answer only once a change is saved.
export async function startCloud(config = loadConfig(), deps = {}) {
  const ctx = await buildContext(config, deps);
  if (ctx.anthropic && config.anthropic.configured) {
    try {
      await provision(ctx.anthropic, config, { log: (m) => console.log(`[liftoff-cloud] ${m}`) });
    } catch (e) {
      console.error(`[liftoff-cloud] Couldn't set up the Claude agent: ${e.message}`);
    }
  }
  const app = createApp(ctx);
  const server = http.createServer(deps.wrap ? deps.wrap(app) : app);
  server.requestTimeout = 10 * 60 * 1000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  // Liftoff's own legal pages show placeholders until these are set.
  const missing = legalMissing(config);
  if (config.billing.secretKey && missing.length) console.warn(`[liftoff-cloud] Payments are on, but /privacy, /terms and /refunds still show placeholders. Set ${missing.map((m) => m.env).join(', ')}.`);
  // Checks Liftoff proves can't be ticked by hand any more; take back old ticks.
  const taken = sweepHandTicks(ctx);
  if (taken) console.log(`[liftoff-cloud] Took back ${taken} tick(s) by hand on checks Liftoff proves itself`);
  const resumed = ctx.runs.resumeAll();
  // Runs that were going hold their budgets against today's AI limit (lib/guard.mjs).
  ctx.guard.seed();
  if (deps.watch?.autostart !== false) {
    ctx.watch.start();
    ctx.checkups.start();
    ctx.done.start();
  }
  const stop = async () => {
    server.close();
    await ctx.watch.stop();
    await ctx.checkups.stop();
    await ctx.done.stop();
    await ctx.runs.close();
    await ctx.trace.flush();
    await ctx.workers.close();
  };
  return { server, ctx, stop, resumed, url: `http://localhost:${server.address().port}` };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const config = loadConfig();
  const { ctx, stop, resumed } = await startCloud(config);
  const ready = ctx.runs.readiness();
  console.log(`Liftoff Cloud on ${config.publicUrl} (listening on ${config.host}:${config.port})`);
  const others = ['google', 'apple', 'email'].filter((id) => ctx.signin.on(id));
  console.log(`  sign-in: ${ctx.github.oauthEnabled ? 'GitHub' : 'GitHub not set up'}${others.length ? ` + ${others.join(', ')}` : ''}${config.devLogin ? ' + local dev login' : ''}`);
  console.log(`  purchase test: ${ctx.proof.enabled ? `test browser at ${config.proof.url}` : config.proof.problem || 'off (set LIFTOFF_PROOF_URL and LIFTOFF_PROOF_SECRET)'}`);
  const pay = config.billing;
  console.log(`  Launch Pass: ${ctx.billing.enabled ? `$${pay.passUsd} with $${pay.claudeUsd} of Claude time, shown as ${tokenWord(toTokens(pay.claudeUsd, config.tokensPerUsd))} (Stripe ${/^(sk|rk)_live_/.test(pay.secretKey) ? 'live' : 'test'} mode${pay.webhookSecret ? '' : ', no webhook secret'})` : 'off, everything is free (set LIFTOFF_STRIPE_SECRET_KEY)'}`);
  if (ctx.billing.enabled) console.log(`  monthly plans: ${pay.watchUsd ? `Watch $${pay.watchUsd}, ` : 'Watch not offered, '}Pro $${pay.proUsd}`);
  console.log(`  watching: ${config.watch.on ? `live sites every ${config.watch.uptimeMinutes} min, every check again every ${config.watch.dailyHours} h` : 'off (LIFTOFF_WATCH=0)'}`);
  console.log(`  assistant: ${config.assistant}, ${config.tokensPerUsd} tokens to the dollar of Claude time`);
  const help = ctx.help.view(null);
  console.log(`  help: ${help.on ? `${config.help.model}, free, ${help.perDay} messages a day each, ${config.help.sitePerDay} for the whole server` : help.why}`);
  const g = ctx.guard.review(1);
  console.log(`  AI limits: ${config.guard.off ? 'off (LIFTOFF_AI=0)' : `$${g.dailyUsd} a day for the server, $${g.personUsd} a day of free runs each${g.paused ? ', paused by an admin' : ''}${g.locked ? ', runs only for admins and LIFTOFF_FREE_LOGINS until payments are live' : ''}`}`);
  console.log(`  cloud runs: ${ready.ok ? `ready on ${ctx.runs.defaultModel()}${config.engines?.lite?.on ? ', with Lite for light work' : ''}${resumed ? `, following ${resumed} run(s)` : ''}` : ready.why}`);
  if (config.runModel && !modelFor(config.runModel)) console.log(`  LIFTOFF_RUN_MODEL=${config.runModel} isn't one of the modes or models runs can use, so runs default to ${ctx.runs.defaultModel()}`);
  // A stray failure in background work (a run being followed, a watch check)
  // is logged with its stack for Render's logs, instead of stopping the
  // server: until it's back, every page answers 502.
  process.on('unhandledRejection', (e) => console.error('[liftoff-cloud] unhandled rejection, still running:', e?.stack || e));
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.once(sig, async () => {
      await stop();
      process.exit(0);
    });
  }
}
