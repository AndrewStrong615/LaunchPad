// One purchase test in a real browser: open the app, sign up as a new user,
// buy Pro on Stripe Checkout with the 4242 test card, and check Pro unlocks.
// Then it waits while Liftoff Cloud cancels the subscription with the user's
// Stripe test key (this process never holds a key), and checks Pro locks again.
//
// The app needs the data-testid attributes the money-path-test skill adds:
// signup-email, signup-password, signup-submit, upgrade-button, and
// pro-active (shown only to Pro users). Same flow as templates/money-path.spec.ts.
import { startGuard } from './guard.mjs';
import { STEPS } from './protocol.mjs';

export const TIMEOUTS = { page: 30000, checkout: 30000, back: 60000, pro: 60000, cancel: 120000, job: 8 * 60000 };

class Stop extends Error {
  constructor(step, message, extra = {}) {
    super(message);
    Object.assign(this, { step, ...extra });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WALLETS = /^https:\/\/(pay\.google\.com|b\.stripecdn\.com\/stripethirdparty-srv\/[^?#]*\/(ApplePay|AmazonPay|GooglePay)[^/]*\.html)/;
const short = (id) => `${id.slice(0, 8)}…${id.slice(-4)}`;
const CHECKOUT_ID = /\/(cs_(?:test|live)_[A-Za-z0-9]+)/;

// The webhook updates the plan on its own time, so reload until Pro shows
// (or goes). Most apps read the plan in the browser after the page loads,
// so each load gets a few seconds to show it before the next reload. Pro
// going is seen as the free plan's Upgrade button back with no Pro badge,
// never as a badge that just hasn't loaded yet.
async function waitForPro(page, active, timeout) {
  const end = Date.now() + timeout;
  const t0 = Date.now();
  const sign = page.getByTestId(active ? 'pro-active' : 'upgrade-button');
  for (let i = 0; ; i++) {
    if (await visible(sign, [3000, 4000, 5000, 6000][Math.min(i, 3)])) {
      if (active || !(await page.getByTestId('pro-active').count().catch(() => 1))) return Math.round((Date.now() - t0) / 1000);
    }
    if (Date.now() > end) return null;
    await page.reload({ waitUntil: 'load', timeout: TIMEOUTS.page }).catch(() => {});
  }
}

async function visible(locator, timeout) {
  return locator.first().waitFor({ state: 'visible', timeout }).then(() => true, () => false);
}

// Stripe's hosted Checkout comes in two builds. The older one has the card
// fields on the page itself (#cardNumber); the newer one draws the whole form
// in a Stripe Elements frame (#payment-numberInput). Either may list several
// payment methods first, with Card folded. Field ids are Stripe's own.
const FIELD = {
  number: '#cardNumber, #payment-numberInput',
  expiry: '#cardExpiry, #payment-expiryInput',
  cvc: '#cardCvc, #payment-cvcInput',
  name: '#billingName, #payment-nameInput',
  zip: '#billingPostalCode, #payment-postalCodeInput',
  email: '#email, #linkAuthentication-emailInput',
  // Saving the card to Link would ask for a phone number.
  link: '#enableStripePass, #payment-linkOptInInput',
  submit: '[data-testid="hosted-payment-submit-button"], [data-testid="payment-form-submit-button"], .SubmitButton, button[type=submit]',
  error: '[role=alert], .FieldError, .Notice, .p-FieldError',
};
const FORM = [FIELD.number, '[data-testid="payment-accordion-wrapper"]', '[data-testid="card-accordion-item-button"]', '[data-testid="hosted-payment-submit-button"]', '[data-testid="payment-form-submit-button"]'].join(', ');

// The frame that holds Checkout's payment form: the page itself, or Stripe's
// Elements frame inside it.
async function checkoutForm(page, timeout) {
  const end = Date.now() + timeout;
  for (;;) {
    for (const f of page.frames()) {
      if (await f.locator(FORM).first().isVisible().catch(() => false)) return f;
    }
    if (Date.now() > end) return null;
    await sleep(250);
  }
}

// Saving the card to Link asks for a phone number, so keep it off. Stripe
// may draw (and tick) the box a moment after the card is in: wait up to
// `wait` ms for it to show, and untick it if it's ticked.
async function linkOff(form, wait = 0) {
  const link = form.locator(FIELD.link).first();
  const end = Date.now() + wait;
  for (;;) {
    if (await link.isChecked({ timeout: 500 }).catch(() => false)) {
      await link.uncheck({ timeout: 3000 }).catch(() => link.click({ force: true, timeout: 3000 }).catch(() => {}));
      return;
    }
    if (Date.now() >= end || ((await link.count().catch(() => 0)) && wait === 0)) return;
    await sleep(500);
  }
}

// The frame where the card number field shows, if any.
async function cardFrame(page) {
  for (const f of page.frames()) if (await f.locator(FIELD.number).first().isVisible().catch(() => false)) return f;
  return null;
}

// Fill Stripe's hosted Checkout with the 4242 card. Returns the frame the form is in.
async function payWithTestCard(page, email) {
  let form = await checkoutForm(page, 20000);
  if (!form) throw new Error('Stripe Checkout showed no payment form');
  let card = form.locator(FIELD.number);
  if (!(await visible(card, 3000))) {
    // Several payment methods are turned on: pick Card. Stripe draws the form
    // in stages, its script may not listen yet when Card shows, and on a slow
    // machine each takes seconds. So: click Card while it's folded, give it
    // time to open, and look for the card fields in every frame.
    const toggle = form.locator('[role=button][data-value="card"], [data-testid="card-accordion-item-button"]');
    const pick = toggle
      .or(form.locator('button:has-text("Card")'))
      .or(form.getByRole('button', { name: /^Card\b/ }))
      .or(form.getByRole('radio', { name: /^Card\b/ }))
      .or(form.getByText('Card', { exact: true }));
    let clicks = 0;
    let lastClick = 0;
    let open = null;
    const end = Date.now() + 45000;
    for (;;) {
      const there = await cardFrame(page);
      if (there) {
        form = there;
        card = form.locator(FIELD.number);
        break;
      }
      if (Date.now() > end) {
        // Say what the browser saw, so a change on Stripe's side is quick to place.
        const where = form === page.mainFrame() ? 'on the page' : `in ${new URL(form.url()).host}'s frame`;
        let fields = 0;
        for (const f of page.frames()) fields += await f.locator(FIELD.number).count().catch(() => 0);
        const state = clicks ? `clicked Card ${clicks} time${clicks === 1 ? '' : 's'}; it shows as ${open === 'true' ? 'open' : open === 'false' ? 'closed' : 'neither open nor closed'}; ${fields ? `${fields} card number field${fields === 1 ? '' : 's'} on the page, none visible` : 'no card number field on the page'}` : 'found no Card option to pick';
        throw new Error(`Stripe Checkout showed no card form (payment form ${where}; ${state})`);
      }
      open = await toggle.first().getAttribute('aria-expanded', { timeout: 500 }).catch(() => null);
      if (open !== 'true' && Date.now() - lastClick > 6000 && (await pick.first().isVisible().catch(() => false))) {
        await pick.first().click({ timeout: 5000 }).catch(() => {});
        clicks++;
        lastClick = Date.now();
      }
      await sleep(1000);
    }
  }
  const emailField = form.locator(FIELD.email).first();
  if (await emailField.isEditable({ timeout: 1000 }).catch(() => false)) {
    if (!(await emailField.inputValue().catch(() => ''))) await emailField.fill(email);
  }
  await card.first().fill('4242 4242 4242 4242');
  await form.locator(FIELD.expiry).first().fill('12 / 34');
  await form.locator(FIELD.cvc).first().fill('123');
  const name = form.locator(FIELD.name).first();
  if (await name.isVisible().catch(() => false)) await name.fill('Liftoff Test');
  const zip = form.locator(FIELD.zip).first();
  if (await zip.isVisible().catch(() => false)) await zip.fill('10001');
  await linkOff(form, 6000);
  return form;
}

// opts: { chromium, url, email, password, allowPrivate, checkoutHost, timeouts,
//         onStep(steps), onWait(sessionId) → Promise<{ cancelled, detail }>, signal }
// Resolves { ok, steps: [{ name, ok, detail, shot? (Buffer) }], sessionId, failedAt?, detail, refused?, blocked }.
export async function runPurchase(opts) {
  const { chromium, url, email, password, allowPrivate = false, checkoutHost = 'checkout.stripe.com', onStep = () => {}, onWait, signal } = opts;
  const T = { ...TIMEOUTS, ...(opts.timeouts || {}) };
  const steps = [];
  const report = () => onStep(steps.map(({ shot, ...s }) => ({ ...s, shot: !!shot })));
  let sessionId = null;
  const guard = await startGuard({ allowPrivate });
  let browser = null;
  let page = null;
  const shoot = async () => (page ? page.screenshot({ type: 'jpeg', quality: 60, timeout: 10000 }).catch(() => null) : null);
  const done = async (name, detail) => {
    steps.push({ name, ok: true, detail, shot: await shoot() });
    report();
  };
  const onCheckout = (u) => {
    try {
      return new URL(u).hostname === checkoutHost;
    } catch {
      return false;
    }
  };

  try {
    if (signal?.aborted) throw new Stop('open', 'Stopped');
    browser = await chromium.launch({
      proxy: { server: guard.url },
      args: ['--disable-dev-shm-usage', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--webrtc-ip-handling-policy=disable_non_proxied_udp'],
    });
    signal?.addEventListener('abort', () => browser?.close().catch(() => {}), { once: true });
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false, viewport: { width: 1280, height: 800 }, locale: 'en-US' });
    context.setDefaultTimeout(T.page);
    // The test pays by card: Checkout's wallet buttons (Google Pay, Apple
    // Pay, Amazon Pay) are frames it never uses, and heavy on a small machine.
    await context.route(WALLETS, (r) => r.abort()).catch(() => {});
    page = await context.newPage();

    // 1. Open the app.
    let res;
    const blockedWhy = () => guard.blocked.length && `Liftoff blocked it (${guard.blocked[0]})`;
    try {
      res = await page.goto(url, { waitUntil: 'load', timeout: T.page });
    } catch (e) {
      throw new Stop('open', `Couldn't open ${url}: ${blockedWhy() || e.message.split('\n')[0]}`);
    }
    if (res && res.status() >= 400) throw new Stop('open', `Couldn't open ${url}: ${blockedWhy() || `it answered ${res.status()}`}`);
    await done('open', `Opened ${new URL(page.url()).host}`);

    // 2. Sign up; a free user sees Upgrade and no Pro.
    const ids = ['signup-email', 'signup-password', 'signup-submit'];
    for (const id of ids) {
      if (!(await visible(page.getByTestId(id), 10000))) throw new Stop('sign-up', `No element with data-testid="${id}" on ${page.url()}. The purchase flow test step adds the test ids the test needs.`);
    }
    await page.getByTestId('signup-email').first().fill(email);
    await page.getByTestId('signup-password').first().fill(password);
    await page.getByTestId('signup-submit').first().click();
    if (!(await visible(page.getByTestId('upgrade-button'), T.page))) throw new Stop('sign-up', `After signing up, no data-testid="upgrade-button" appeared on ${page.url()}. If the app asks new users to confirm their email first, that step needs a test inbox, which Liftoff doesn't have yet.`);
    if (await page.getByTestId('pro-active').count()) throw new Stop('sign-up', 'A brand-new user already shows data-testid="pro-active", so Pro isn\'t locked for free users.');
    await done('sign-up', `Signed up as ${email}; the free plan shows Upgrade`);

    // 3. Upgrade → Stripe Checkout → pay with the test card.
    const popup = page.context().waitForEvent('page', { timeout: T.checkout }).catch(() => null);
    await page.getByTestId('upgrade-button').first().click();
    const reached = await Promise.race([
      // The address is enough: Checkout's own load event can take longer than
      // the timeout (wallet and captcha frames), and the form is waited for next.
      page.waitForURL(onCheckout, { timeout: T.checkout, waitUntil: 'commit' }).then(() => page, () => null),
      popup.then(async (p) => {
        if (!p) return null;
        await p.waitForURL(onCheckout, { timeout: T.checkout, waitUntil: 'commit' }).catch(() => {});
        return onCheckout(p.url()) ? p : null;
      }),
    ]);
    if (!reached) throw new Stop('checkout', `Pressing Upgrade didn't open Stripe Checkout (${checkoutHost}) within ${T.checkout / 1000} seconds; the page stayed on ${page.url()}`);
    page = reached;
    const m = CHECKOUT_ID.exec(new URL(page.url()).pathname);
    if (!m) throw new Stop('checkout', `Couldn't read the Checkout Session id from ${page.url()}`);
    sessionId = m[1];
    if (sessionId.startsWith('cs_live_')) throw new Stop('checkout', 'Upgrade opened a LIVE Stripe Checkout. Liftoff never pays for real: point preview.url at a deploy that uses Stripe test keys.', { refused: true });
    let form;
    try {
      form = await payWithTestCard(page, email);
    } catch (e) {
      throw new Stop('checkout', `Couldn't fill Stripe Checkout: ${e.message.split('\n')[0]}`);
    }
    await linkOff(form);
    const filled = await shoot();
    await form.locator(FIELD.submit).first().click();

    // 4. Back in the app, the webhook unlocks Pro. If Checkout stays put
    // asking for a phone number (Link got ticked after all), untick it and
    // pay once more.
    const said = async (f) => (f ? f.locator(FIELD.error).allInnerTexts().catch(() => []) : []);
    const errors = async () => [...(await said(page.mainFrame())), ...(form === page.mainFrame() ? [] : await said(form))].join(' ').trim();
    for (let attempt = 1; ; attempt++) {
      try {
        await page.waitForURL((u) => !onCheckout(u), { timeout: attempt === 1 ? Math.min(T.back, 20000) : T.back, waitUntil: 'commit' });
        break;
      } catch {
        const text = await errors();
        if (attempt === 1 && /phone|mobile/i.test(text)) {
          await linkOff(form, 3000);
          await form.locator(FIELD.submit).first().click().catch(() => {});
          continue;
        }
        if (attempt === 1 && !text) continue;
        throw new Stop('checkout', `Stripe Checkout didn't send the buyer back to the app within ${T.back / 1000} seconds${text ? `: ${text.slice(0, 200)}` : ''}`);
      }
    }
    steps.push({ name: 'checkout', ok: true, detail: `Paid ${short(sessionId)} with the 4242 test card`, shot: filled });
    report();
    const unlocked = await waitForPro(page, true, T.pro);
    if (unlocked === null) throw new Stop('pro', `Paid, but data-testid="pro-active" didn't appear within ${T.pro / 1000} seconds of returning to ${new URL(page.url()).host}. Check that the webhook marks the user as Pro.`);
    await done('pro', `Pro unlocked ${unlocked ? `${unlocked} s after paying` : 'right away'}`);

    // 5. Liftoff Cloud cancels the subscription in Stripe.
    const answer = await Promise.race([onWait(sessionId), sleep(T.cancel).then(() => null)]);
    if (!answer) throw new Stop('cancel', "Liftoff didn't cancel the test subscription in time");
    if (answer.error) throw new Stop('cancel', answer.error);
    if (!answer.cancelled) {
      steps.push({ name: 'cancel', ok: true, detail: answer.detail || 'One-time purchase: nothing to cancel' });
      report();
      return { ok: true, steps, sessionId, detail: 'Bought, and Pro unlocked', blocked: guard.blocked };
    }
    steps.push({ name: 'cancel', ok: true, detail: answer.detail || 'Cancelled the subscription in Stripe' });
    report();

    // 6. Pro locks again.
    const locked = await waitForPro(page, false, T.pro);
    if (locked === null) {
      const still = await page.getByTestId('pro-active').count().catch(() => 0);
      throw new Stop('locked', `The subscription was cancelled, but after ${T.pro / 1000} seconds ${still ? 'data-testid="pro-active" was still there' : 'the free plan\'s data-testid="upgrade-button" hadn\'t come back'}. Check that customer.subscription.deleted removes Pro.`);
    }
    await done('locked', `Pro locked again ${locked ? `${locked} s after cancelling` : 'right away'}`);
    return { ok: true, steps, sessionId, detail: 'Bought, Pro unlocked, cancelled, Pro locked again', blocked: guard.blocked };
  } catch (e) {
    const step = e instanceof Stop ? e.step : STEPS[steps.length]?.[0] || 'locked';
    const detail = signal?.aborted ? 'Stopped' : e instanceof Stop ? e.message : `The test browser failed: ${String(e.message || e).split('\n')[0]}`;
    steps.push({ name: step, ok: false, detail, shot: await shoot() });
    report();
    return { ok: false, failedAt: step, detail, steps, sessionId, refused: !!e.refused, crashed: !(e instanceof Stop), blocked: guard.blocked };
  } finally {
    await browser?.close().catch(() => {});
    await guard.close();
  }
}
