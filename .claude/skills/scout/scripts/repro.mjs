#!/usr/bin/env node
// Replay a problem twice, each time in a fresh browser, and screenshot it.
// Usage: node repro.mjs <problem.json> <output folder>
//
// {
//   "name": "search-empty", "url": "https://example.com/search", "size": "mobile",
//   "steps": [ {"fill": "#q", "with": ""}, {"click": "text=Search"}, {"press": "Enter"}, {"goto": "https://..."}, {"wait": 2000} ],
//   "problem": {"text": "undefined is not a function"}
// }
//
// "problem" is what shows the fault. Give one or more; all must hold:
//   text / noText        visible words that should not be there / are missing
//   visible / hidden     a selector that is showing / not showing
//   pageError            words in an uncaught script error
//   badStatus            words in a "404 GET https://..." line
//   overflow             true: the page scrolls sideways
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIZES, allowed, botCheck, getRobots, loadPlaywright, settle, sidewaysPx, sleep, watch } from './common.mjs';

const [file, out] = process.argv.slice(2);
if (!file || !out) { console.error('Usage: node repro.mjs <problem.json> <output folder>'); process.exit(2); }
const { name, url, size = 'desktop', steps = [], problem = {} } = JSON.parse(readFileSync(file, 'utf8'));
const KINDS = ['text', 'noText', 'visible', 'hidden', 'pageError', 'badStatus', 'overflow'];
if (!/^[\w-]+$/.test(name ?? '') || !url || !SIZES[size] || !Object.keys(problem).length || Object.keys(problem).some((k) => !KINDS.includes(k))) {
  console.error(`Needs a simple name, a url, a size (${Object.keys(SIZES).join(' or ')}) and a problem using: ${KINDS.join(', ')}`);
  process.exit(2);
}
mkdirSync(out, { recursive: true });

async function once(run) {
  const browser = await loadPlaywright().chromium.launch();
  try {
    const context = await browser.newContext(SIZES[size]);
    const page = await context.newPage();
    const seen = watch(page);
    const robotsFor = new Map();
    const open = async (target) => {
      const { origin } = new URL(target);
      if (!robotsFor.has(origin)) robotsFor.set(origin, await getRobots(context.request, origin));
      const robots = robotsFor.get(origin);
      if (!allowed(robots, target)) throw new Error(`robots.txt disallows ${target}`);
      await sleep(Math.max(3, robots.delay) * 1000);
      const res = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await settle(page);
      if (await botCheck(page, res)) throw new Error('bot check: stop testing this site');
    };
    await open(url);
    for (const s of steps) {
      if (s.goto) await open(s.goto);
      else if (s.click) await page.locator(s.click).first().click({ timeout: 10000 });
      else if (s.fill) await page.locator(s.fill).first().fill(s.with ?? '', { timeout: 10000 });
      else if (s.press) await page.keyboard.press(s.press);
      else if (s.wait) await sleep(s.wait);
      else throw new Error(`Unknown step ${JSON.stringify(s)}`);
      await sleep(500);
    }
    await settle(page);
    const words = await page.evaluate(() => document.body.innerText);
    const showing = (selector) => page.locator(selector).first().isVisible();
    const checks = {
      text: (v) => words.includes(v),
      noText: (v) => !words.includes(v),
      visible: showing,
      hidden: async (v) => !(await showing(v)),
      pageError: (v) => seen.pageErrors.some((e) => e.includes(v)),
      badStatus: (v) => seen.badStatus.some((e) => e.includes(v)),
      overflow: async (v) => (await page.evaluate(sidewaysPx) > 4) === v,
    };
    const held = {};
    for (const [k, v] of Object.entries(problem)) held[k] = await checks[k](v);
    const screenshot = `${name}-run${run}.png`;
    await page.screenshot({ path: join(out, screenshot) });
    return { run, at: new Date().toISOString(), landedOn: page.url(), screenshot, held, setup: seen.setup, seen: Object.values(held).every(Boolean) };
  } catch (e) {
    return { run, seen: false, error: String(e).split('\n')[0] };
  } finally { await browser.close(); }
}

const runs = [await once(1), await once(2)];
// A request our own network blocked could be the cause, so that never counts as confirmed.
const setupProblem = runs.some((r) => r.setup?.length);
const confirmed = runs.every((r) => r.seen) && !setupProblem;
writeFileSync(join(out, `${name}.json`), JSON.stringify({ name, url, size, steps, problem, confirmed, setupProblem, runs }, null, 2));
console.log(confirmed ? 'CONFIRMED twice' : setupProblem ? 'NOT CONFIRMED: our own network blocked something, see "setup"' : 'NOT CONFIRMED');
for (const r of runs) console.log(`  run ${r.run}: ${r.error ?? JSON.stringify(r.held)}`);
process.exit(confirmed ? 0 : 1);
