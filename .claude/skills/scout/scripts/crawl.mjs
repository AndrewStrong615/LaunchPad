#!/usr/bin/env node
// Look at an app's public pages one at a time, on desktop and at 375px. Only loads
// pages: it never clicks, types or submits.
// Usage: node crawl.mjs <url> <output folder> [--pages 8]     (--pages 1 is the quick look)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIZES, allowed, botCheck, getRobots, loadPlaywright, settle, sidewaysPx, sleep, watch } from './common.mjs';

const [url, out, ...rest] = process.argv.slice(2);
if (!url || !out) { console.error('Usage: node crawl.mjs <url> <output folder> [--pages 8]'); process.exit(2); }
const limit = rest[0] === '--pages' ? Number(rest[1]) : 8;
if (!Number.isInteger(limit) || limit < 1) { console.error('--pages needs a whole number, 1 or more'); process.exit(2); }

const observe = () => {
  const visible = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const tag = (e) => e.outerHTML.slice(0, 140);
  const all = (s) => [...document.querySelectorAll(s)];
  const named = (e) => (e.innerText || e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.title || e.querySelector('img[alt]:not([alt=""]),svg title') || e.value);
  const width = document.documentElement.clientWidth;
  return {
    title: document.title,
    textLength: document.body.innerText.length,
    lang: document.documentElement.lang,
    h1: all('h1').filter(visible).map((e) => e.innerText.slice(0, 100)),
    hasViewportMeta: !!document.querySelector('meta[name=viewport]'),
    stickingOut: all('body *').filter((e) => visible(e) && e.getBoundingClientRect().right > width + 4).slice(0, 5).map(tag),
    brokenImages: all('img').filter((i) => i.complete && !i.naturalWidth && i.currentSrc).map((i) => i.currentSrc.slice(0, 200)),
    imagesWithoutAlt: all('img:not([alt])').length,
    unnamedControls: all('button,a[href]').filter((e) => visible(e) && !named(e)).slice(0, 5).map(tag),
    unlabelledInputs: all('input:not([type=hidden]):not([type=submit]),textarea,select').filter((e) => visible(e) && !e.labels?.length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.title).slice(0, 5).map(tag),
    deadAnchors: all('a[href^="#"]').map((a) => a.getAttribute('href')).filter((h) => h.length > 1 && !h.startsWith('#/') && !document.getElementById(decodeURIComponent(h.slice(1)))),
    controls: all('button,input,select,textarea,[role=button]').filter(visible).slice(0, 40).map(tag),
    links: all('a[href]').map((a) => ({ href: a.href, text: (a.innerText || '').trim().slice(0, 60) })),
    timing: (() => { const n = performance.getEntriesByType('navigation')[0]; return n && { domReadyMs: Math.round(n.domContentLoadedEventEnd), loadMs: Math.round(n.loadEventEnd) }; })(),
  };
};

// Links that act rather than show a page.
const SKIP = /(log-?out|sign-?out|delete|remove|unsubscribe|checkout|cancel)|\.(zip|dmg|exe|pdf|mp4|mp3|apk)$/i;

mkdirSync(out, { recursive: true });
const browser = await loadPlaywright().chromium.launch();
const report = { url, checkedAt: new Date().toISOString(), pages: [], skippedByRobots: [], external: [], stopped: null };
try {
  const contexts = {};
  for (const [size, options] of Object.entries(SIZES)) contexts[size] = await browser.newContext(options);
  const start = new URL(url);
  let origin = start.origin;
  let robots = await getRobots(contexts.desktop.request, origin);
  let pause = Math.max(3, robots.delay) * 1000;
  const queue = [start.href], known = new Set(queue), external = new Map();
  while (queue.length && report.pages.length < limit && !report.stopped) {
    const target = queue.shift();
    if (!allowed(robots, target)) { report.skippedByRobots.push(target); continue; }
    const entry = { url: target };
    report.pages.push(entry);
    for (const [size, context] of Object.entries(contexts)) {
      await sleep(pause);
      const page = await context.newPage();
      const seen = watch(page);
      try {
        const res = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await settle(page);
        if (await botCheck(page, res)) { report.stopped = `bot check at ${target}`; break; }
        const landed = new URL(page.url());
        if (report.pages.length === 1 && landed.origin !== origin) {
          // e.g. example.com to www.example.com: the new site's own rules apply.
          origin = landed.origin;
          robots = await getRobots(context.request, origin);
          pause = Math.max(3, robots.delay) * 1000;
          if (!allowed(robots, landed.href)) { report.stopped = `robots.txt at ${origin} disallows ${landed.pathname}`; break; }
        }
        const { links, ...seenOnPage } = await page.evaluate(observe);
        const shot = `page${report.pages.length}-${size}.png`;
        await page.screenshot({ path: join(out, shot) });
        entry[size] = { status: res?.status(), landedOn: page.url(), screenshot: shot, overflowPx: await page.evaluate(sidewaysPx), ...seenOnPage, ...seen };
        for (const { href, text } of links) {
          const u = new URL(href);
          u.hash = '';
          if (!/^https?:$/.test(u.protocol)) { if (u.protocol === 'mailto:') external.set(href, text); continue; }
          if (u.origin !== origin) { external.set(u.href, text); continue; }
          if (known.has(u.href) || SKIP.test(u.pathname)) continue;
          known.add(u.href);
          queue.push(u.href);
        }
      } catch (e) {
        entry[size] = { error: String(e).split('\n')[0], ...seen };
      } finally { await page.close(); }
    }
  }
  report.notVisited = queue;
  report.external = [...external].map(([href, text]) => ({ href, text }));
} catch (e) {
  report.stopped = String(e).split('\n')[0];
} finally { await browser.close(); }
writeFileSync(join(out, 'crawl.json'), JSON.stringify(report, null, 2));

for (const p of report.pages) for (const size of Object.keys(SIZES)) {
  const r = p[size];
  if (!r) continue;
  const flags = r.error ? [r.error] : [
    r.status >= 400 && `status ${r.status}`, r.overflowPx > 4 && `${r.overflowPx}px sideways scroll`,
    ...['pageErrors', 'console', 'failed', 'badStatus', 'brokenImages', 'deadAnchors', 'unnamedControls', 'unlabelledInputs', 'setup']
      .map((k) => r[k].length && `${k}: ${r[k].length}`), `load ${r.timing?.loadMs}ms`].filter(Boolean);
  console.log(`${size.padEnd(7)} ${p.url}  ${flags.join(', ')}`);
}
if (report.stopped) console.log(`STOPPED: ${report.stopped}`);
console.log(`Details: ${join(out, 'crawl.json')}`);
