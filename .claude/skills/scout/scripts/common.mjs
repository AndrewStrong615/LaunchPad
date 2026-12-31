// Shared helpers for scout: robots.txt rules, polite page opening, page observations.
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

export function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright'); } catch {}
  const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
  return require(`${root}/playwright`);
}

export const SIZES = {
  desktop: { viewport: { width: 1280, height: 800 } },
  mobile: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true },
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseRobots(text) {
  const groups = [];
  let group = null, inAgents = false;
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, '').match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!m) continue;
    const key = m[1].toLowerCase(), value = m[2];
    if (key === 'user-agent') {
      if (!inAgents) groups.push(group = { agents: [], rules: [], delay: 0 });
      group.agents.push(value.toLowerCase());
      inAgents = true;
      continue;
    }
    if (!['allow', 'disallow', 'crawl-delay'].includes(key)) continue;
    inAgents = false;
    if (!group) continue;
    if (key === 'crawl-delay') group.delay = Number(value) || 0;
    else if (value) group.rules.push({ allow: key === 'allow', path: value });
  }
  // Scout acts for a person, so a Claude-User group wins. Otherwise any group that
  // names Claude or Anthropic counts, and only then the general one.
  const named = (names) => groups.filter((g) => g.agents.some((a) => names.includes(a)));
  let chosen = named(['claude-user']);
  if (!chosen.length) chosen = named(['claudebot', 'claude-web', 'anthropic-ai', 'claude-searchbot']);
  if (!chosen.length) chosen = named(['*']);
  return { rules: chosen.flatMap((g) => g.rules), delay: Math.max(0, ...chosen.map((g) => g.delay)) };
}

export function allowed(robots, url) {
  const u = new URL(url), path = u.pathname + u.search;
  let best = { length: -1, allow: true };
  for (const { allow, path: rule } of robots.rules) {
    const end = rule.endsWith('$');
    const body = (end ? rule.slice(0, -1) : rule)
      .split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    if (!new RegExp(`^${body}${end ? '$' : ''}`).test(path)) continue;
    if (rule.length > best.length || (rule.length === best.length && allow)) best = { length: rule.length, allow };
  }
  return best.allow;
}

export async function getRobots(request, origin) {
  const res = await request.get(`${origin}/robots.txt`, { timeout: 20000 });
  if (res.status() >= 500) throw new Error(`robots.txt answered ${res.status()}; skip this site for now`);
  // A 4xx means the site has no robots.txt, which allows everything.
  return parseRobots(res.ok() && !/<html/i.test(await res.text()) ? await res.text() : '');
}

// Errors that come from our own network rather than the site.
export const OUR_FAULT = /ERR_(TUNNEL|PROXY|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK_CHANGED|CERT|ABORTED|TIMED_OUT)/;

export function watch(page) {
  const seen = { console: [], pageErrors: [], failed: [], badStatus: [], setup: [] };
  page.on('console', (m) => m.type() === 'error' && seen.console.push(m.text().slice(0, 300)));
  page.on('pageerror', (e) => seen.pageErrors.push(String(e).slice(0, 300)));
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  page.on('requestfailed', (r) => {
    const why = r.failure()?.errorText ?? '';
    (OUR_FAULT.test(why) ? seen.setup : seen.failed).push(`${why} ${r.method()} ${r.url().slice(0, 200)}`);
  });
  page.on('response', (r) => r.status() >= 400 && seen.badStatus.push(`${r.status()} ${r.request().method()} ${r.url().slice(0, 200)}`));
  return seen;
}

export async function botCheck(page, response) {
  if (response?.headers()['cf-mitigated']) return true;
  return /just a moment|attention required|verify you are human|are you a robot/i.test(await page.title());
}

export async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
  await sleep(1000);
}

// Runs in the page. Pixels a visitor can scroll sideways. innerWidth is no use here: a phone
// zooms out to fit wide content, which makes innerWidth grow with it.
export const sidewaysPx = () => {
  const root = document.documentElement;
  const cut = [root, document.body].some((e) => /hidden|clip/.test(getComputedStyle(e).overflowX));
  return cut ? 0 : Math.max(0, root.scrollWidth - root.clientWidth);
};
