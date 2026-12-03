// One look at a page of the app's live site, for Pilot: open it in a real
// browser (through the same network guard as the purchase test), wait for
// it to settle, and report what a visitor would see. That's a screenshot,
// the page's title and text, the browser console's errors, and requests
// that failed or answered with an error. Pilot's sandbox can't open the live
// site, so this is how it sees a blank page, a missing environment variable
// or a CORS error after a deploy.
import { startGuard } from './guard.mjs';

export const LOOK_TIMEOUTS = { page: 20000, settle: 5000, total: 40000 };
// Small enough to keep the screenshot cheap for the model to read
// (about 900 tokens on a computer, 450 on a phone), big enough to read.
export const DEVICES = {
  computer: { viewport: { width: 1024, height: 640 } },
  phone: { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' },
};
const MAX_ITEMS = 15;
const MAX_TEXT = 1500;
const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// opts: { chromium, url, device ('computer' | 'phone'), allowPrivate, timeouts, signal }
// → { ok, status, url, title, text, console, failed, blocked, shot (Buffer), ms, detail? }
export async function runLook(opts) {
  const { chromium, url, device = 'computer', allowPrivate = false, signal } = opts;
  const T = { ...LOOK_TIMEOUTS, ...(opts.timeouts || {}) };
  const t0 = Date.now();
  const guard = await startGuard({ allowPrivate });
  const logs = [];
  const failed = [];
  let browser = null;
  try {
    if (signal?.aborted) throw new Error('Stopped');
    browser = await chromium.launch({
      proxy: { server: guard.url },
      args: ['--disable-dev-shm-usage', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--webrtc-ip-handling-policy=disable_non_proxied_udp'],
    });
    signal?.addEventListener('abort', () => browser?.close().catch(() => {}), { once: true });
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false, locale: 'en-US', ...(DEVICES[device] || DEVICES.computer) });
    context.setDefaultTimeout(T.page);
    const page = await context.newPage();
    const note = (list, item) => {
      if (list.length < MAX_ITEMS && !list.some((x) => x === item)) list.push(item);
    };
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') note(logs, `${m.type()}: ${clip(m.text(), 300)}${m.location()?.url ? ` (${clip(m.location().url.split('?')[0], 120)}${m.location().lineNumber ? `:${m.location().lineNumber}` : ''})` : ''}`);
    });
    page.on('pageerror', (e) => note(logs, `uncaught: ${clip(e.message, 300)}`));
    page.on('requestfailed', (r) => note(failed, `${r.method()} ${clip(r.url().split('?')[0], 200)}: ${clip(r.failure()?.errorText || 'failed', 100)}`));
    page.on('response', (r) => {
      if (r.status() >= 400) note(failed, `${r.request().method()} ${clip(r.url().split('?')[0], 200)}: ${r.status()}`);
    });

    let res = null;
    let detail;
    try {
      res = await page.goto(url, { waitUntil: 'load', timeout: T.page });
    } catch (e) {
      detail = `Couldn't open ${url}: ${guard.blocked[0] ? `Liftoff blocked it (${guard.blocked[0]})` : e.message.split('\n')[0]}`;
    }
    // The guard answers a refused plain-http request itself.
    const host = new URL(url).hostname;
    const refused = guard.blocked.find((b) => b.startsWith(`${host}:`) || b.startsWith(`[${host}]:`));
    if (!detail && refused && res?.status() === 403) detail = `Couldn't open ${url}: Liftoff blocked it (${refused})`;
    if (!detail) {
      // Apps that draw themselves in the browser need a moment after "load".
      await page.waitForLoadState('networkidle', { timeout: T.settle }).catch(() => {});
      await sleep(800);
    }
    const title = await page.title().catch(() => '');
    const text = clip(await page.evaluate(() => document.body?.innerText || '').catch(() => ''), MAX_TEXT);
    const shot = await page.screenshot({ type: 'jpeg', quality: 55, timeout: 10000 }).catch(() => null);
    return {
      ok: !detail,
      ...(detail ? { detail } : {}),
      status: res ? res.status() : null,
      url: page.url(),
      title: clip(title, 200),
      text,
      console: logs,
      failed,
      blocked: guard.blocked.slice(0, 5),
      shot,
      ms: Date.now() - t0,
    };
  } finally {
    await browser?.close().catch(() => {});
    await guard.close();
  }
}
