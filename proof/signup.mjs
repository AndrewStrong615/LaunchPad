// One sign-up test in a real browser: open the app's sign-up page, sign up
// as a new user on the app's own form, and end up signed in. When the app
// asks to confirm the email, the browser waits while Liftoff Cloud confirms
// it in the sign-in service (Supabase), or hands it the test code (Clerk's
// test mode), so no inbox is needed. Then it signs in. This process holds no
// keys: the cloud decides the result from the sign-in service's records.
//
// The form is found by the test ids the purchase flow test adds
// (signup-email, signup-password, signup-submit; signin-* for signing in),
// or else the way a person would find it: an email field, a password field
// and the button that sends them.
import { startGuard } from './guard.mjs';
import { SIGNUP_STEPS } from './protocol.mjs';

export const SIGNUP_TIMEOUTS = { page: 30000, form: 8000, after: 20000, confirm: 120000, job: 5 * 60000 };

class Stop extends Error {
  constructor(step, message, extra = {}) {
    super(message);
    Object.assign(this, { step, ...extra });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

const EMAIL = 'input[type=email], input[name=email], input[name=emailAddress], input[name=identifier], input[autocomplete=email], input[autocomplete=username]:not([type=password]), input#email';
const PASSWORD = 'input[type=password]';
const CODE = 'input[autocomplete=one-time-code], input[name=code], input[name=otp], input[name=token], input[inputmode=numeric][maxlength="1"]';
const NAMES = [
  ['input[name=firstName], input[name=first_name], input[autocomplete=given-name]', 'Liftoff'],
  ['input[name=lastName], input[name=last_name], input[autocomplete=family-name]', 'Test'],
  ['input[name=name], input[name=fullName], input[name=full_name], input[autocomplete=name]', 'Liftoff Test'],
  ['input[name=username], input[name=userName]', null],
];
const TO = {
  signup: /^\s*(sign ?up|create (an |your |new )?account|register|get started|join)\b/i,
  signin: /^\s*(sign ?in|log ?in)\b/i,
};
const SEND = {
  signup: /^\s*(sign ?up|create (an |your |new )?account|register|continue|get started|join|submit|next)\b/i,
  signin: /^\s*(sign ?in|log ?in|continue|submit|next)\b/i,
};
// What an app says after sign-up when the email needs confirming.
const CHECK_EMAIL = /check your (e-?mail|inbox)|confirm (your|the) (e-?mail|address|account)|verify your (e-?mail|address|account)|confirmation (link|e-?mail)|verification (link|code|e-?mail)|we('ve| have)? (just )?sent|sent (you )?(a|an) (link|e-?mail|code)|enter (the )?(code|otp)/i;
const ALERTS = '[role=alert], [aria-live=assertive], [data-sonner-toast], li[role=status], .error, .text-destructive, [class*="error" i]:not(input):not(form):not(body)';
const BAD = /already|invalid|incorrect|wrong|error|failed|too many|not (allowed|confirmed|verified|found)|unconfirmed|disabled|weak|must|required|captcha|try again|rate limit/i;

async function visible(locator, timeout) {
  return locator.first().waitFor({ state: 'visible', timeout }).then(() => true, () => false);
}
const shown = (page, sel) => page.locator(sel).filter({ visible: true });
const bodyText = (page) => page.evaluate(() => document.body?.innerText || '').catch(() => '');

// Who holds a session in this browser: the Supabase client (local storage,
// or cookies from @supabase/ssr), Clerk (its __client_uat cookie turns from
// 0 to a time), or the app itself (data-testid="signed-in").
export async function sessionOf(page) {
  const local = await page.evaluate(() => {
    try {
      return Object.keys(localStorage).some((k) => /^sb-.+-auth-token$/.test(k) && /access_token/.test(localStorage.getItem(k) || ''));
    } catch {
      return false;
    }
  }).catch(() => false);
  if (local) return 'Supabase';
  const cookies = await page.context().cookies().catch(() => []);
  if (cookies.some((c) => /^sb-.+-auth-token(\.\d+)?$/.test(c.name) && c.value)) return 'Supabase';
  if (cookies.some((c) => /^__client_uat(_[\w-]+)?$/.test(c.name) && c.value && c.value !== '0')) return 'Clerk';
  if (await page.getByTestId('signed-in').count().catch(() => 0)) return 'the app';
  return null;
}

async function alertText(page) {
  const said = (await shown(page, ALERTS).allInnerTexts().catch(() => [])).map((t) => clip(t, 200)).filter(Boolean);
  return said.find((t) => BAD.test(t)) || null;
}

// The button that sends the form a field is in.
async function submitOf(page, field, kind) {
  const form = field.locator('xpath=ancestor::form[1]');
  if (await form.count().catch(() => 0)) {
    const typed = form.locator('button[type=submit], input[type=submit]').filter({ visible: true });
    if (await typed.count()) return typed.last();
    const named = form.getByRole('button', { name: SEND[kind] }).filter({ visible: true });
    if (await named.count()) return named.first();
  }
  const named = page.getByRole('button', { name: SEND[kind] }).filter({ visible: true });
  return (await named.count()) ? named.first() : null;
}

// The form for signing up or signing in on this page: { email, how, testIds }.
async function formOn(page, kind, timeout) {
  const id = kind === 'signup' ? 'signup' : 'signin';
  if (await visible(page.getByTestId(`${id}-email`), Math.min(timeout, 1500))) return { email: page.getByTestId(`${id}-email`).first(), testIds: id, how: `data-testid="${id}-*"` };
  const email = shown(page, EMAIL).first();
  if (!(await visible(email, timeout))) return null;
  return { email, testIds: null, how: 'the form on the page' };
}

// Which way a form looks: two password fields or a "Sign up" button mean
// sign-up; a "Sign in" button means sign-in. Test ids say it outright.
async function kindOf(page, form) {
  if (form.testIds) return form.testIds;
  if ((await shown(page, PASSWORD).count()) > 1) return 'signup';
  const button = await submitOf(page, form.email, 'signup');
  const label = button ? clip((await button.innerText().catch(() => '')) || (await button.getAttribute('value').catch(() => '')) || '', 60) : '';
  if (TO.signup.test(label)) return 'signup';
  if (TO.signin.test(label)) return 'signin';
  return null;
}

// Find the form, following a "Sign up" or "Log in" link or tab when the page
// shows the other one (or none) first.
async function reachForm(page, kind, T) {
  let form = null;
  for (let hop = 0; hop < 3; hop++) {
    form = await formOn(page, kind, hop ? T.form : Math.min(T.form, 5000));
    const is = form ? await kindOf(page, form) : null;
    if (form && (is === kind || is === null)) return form;
    const toggle = page.getByRole('link', { name: TO[kind] }).or(page.getByRole('button', { name: TO[kind] })).or(page.getByRole('tab', { name: TO[kind] })).filter({ visible: true }).first();
    if (!(await toggle.count().catch(() => 0))) return form;
    await toggle.click({ timeout: 5000 }).catch(() => {});
    await page.waitForLoadState('load', { timeout: T.page }).catch(() => {});
    await sleep(600);
  }
  return form;
}

// Fill the form and send it. Two-step forms (email, then password) get the
// password once it shows. → the button's words.
async function fillAndSend(page, form, kind, { email, password }) {
  await form.email.fill(email);
  const pw = form.testIds ? page.getByTestId(`${form.testIds}-password`) : shown(page, PASSWORD);
  let send = form.testIds ? page.getByTestId(`${form.testIds}-submit`).first() : await submitOf(page, form.email, kind);
  if (!(await pw.count())) {
    // Email first (Clerk, say): send it and wait for the password field.
    if (send) await send.click({ timeout: 5000 }).catch(() => {});
    else await form.email.press('Enter').catch(() => {});
    if (!(await visible(pw, 8000))) {
      const said = await alertText(page);
      throw new Stop(kind === 'signup' ? 'sign-up' : 'sign-in', said ? `The app said: "${said}"` : `The form on ${page.url()} asks for no password (it may send a link or a code by email instead). Liftoff's sign-up test signs up with a password.`);
    }
    send = form.testIds ? send : await submitOf(page, pw.first(), kind);
  }
  const n = await pw.count();
  for (let i = 0; i < n; i++) await pw.nth(i).fill(password).catch(() => {});
  if (kind === 'signup' && !form.testIds) {
    for (const [sel, value] of NAMES) {
      const f = shown(page, sel);
      for (let i = 0; i < (await f.count()); i++) {
        if (!(await f.nth(i).inputValue().catch(() => 'x'))) await f.nth(i).fill(value || `liftoff${Date.now().toString(36)}`).catch(() => {});
      }
    }
    // A terms box that has to be ticked.
    const boxes = page.locator('input[type=checkbox][required]').or(page.getByRole('checkbox', { name: /agree|terms|privacy/i })).filter({ visible: true });
    for (let i = 0; i < (await boxes.count()); i++) await boxes.nth(i).check({ timeout: 2000 }).catch(() => boxes.nth(i).click({ timeout: 2000 }).catch(() => {}));
  }
  const label = send ? clip(await send.innerText().catch(() => ''), 40) || 'the button' : 'Enter';
  if (send) await send.click({ timeout: 5000 });
  else await pw.last().press('Enter');
  return label;
}

// What happened after sending the sign-up form.
async function afterSignUp(page, before, timeout) {
  const end = Date.now() + timeout;
  // Words the page didn't say before (a form may already promise an email).
  const said = (t) => new Set([...String(t).matchAll(new RegExp(CHECK_EMAIL.source, 'gi'))].map((m) => m[0].toLowerCase()));
  const already = said(before);
  const fresh = (text) => [...said(text)].some((w) => !already.has(w));
  for (;;) {
    const who = await sessionOf(page);
    if (who) return { state: 'signed-in', who };
    if (await shown(page, CODE).count().catch(() => 0)) return { state: 'code' };
    const text = await bodyText(page);
    if (fresh(text)) return { state: 'confirm' };
    const said = await alertText(page);
    if (said) return { state: 'error', said };
    if (Date.now() > end) return { state: 'unknown', text: clip(text, 200) };
    await sleep(500);
  }
}

async function waitSession(page, timeout) {
  const end = Date.now() + timeout;
  for (;;) {
    const who = await sessionOf(page);
    if (who) return { who };
    const said = await alertText(page);
    if (said) return { said };
    if (Date.now() > end) return {};
    await sleep(500);
  }
}

// opts: { chromium, url, signinUrl?, email, password, allowPrivate, timeouts,
//         onStep(steps), onWait(need: 'confirm' | 'code') → Promise<{ confirmed?, code?, detail?, error? }>, signal }
// Resolves { ok, steps: [{ name, ok, detail, shot? }], signedIn, confirmed, failedAt?, detail, outside?, crashed?, blocked }.
export async function runSignup(opts) {
  const { chromium, url, signinUrl, email, password, allowPrivate = false, onStep = () => {}, onWait, signal } = opts;
  const T = { ...SIGNUP_TIMEOUTS, ...(opts.timeouts || {}) };
  const steps = [];
  const report = () => onStep(steps.map(({ shot, ...s }) => ({ ...s, shot: !!shot })));
  const guard = await startGuard({ allowPrivate });
  let browser = null;
  let page = null;
  const shoot = async () => (page ? page.screenshot({ type: 'jpeg', quality: 60, timeout: 10000 }).catch(() => null) : null);
  const done = async (name, detail, shot = true) => {
    steps.push({ name, ok: true, detail, shot: shot ? await shoot() : null });
    report();
  };
  const blockedOn = (u) => {
    const host = new URL(u).hostname;
    return guard.blocked.find((b) => b.startsWith(`${host}:`) || b.startsWith(`[${host}]:`));
  };
  const open = async (u, step) => {
    let res;
    try {
      res = await page.goto(u, { waitUntil: 'load', timeout: T.page });
    } catch (e) {
      throw new Stop(step, `Couldn't open ${u}: ${guard.blocked[0] ? `Liftoff blocked it (${guard.blocked[0]})` : e.message.split('\n')[0]}`);
    }
    if (res && res.status() >= 400) throw new Stop(step, `Couldn't open ${u}: ${res.status() === 403 && blockedOn(u) ? `Liftoff blocked it (${blockedOn(u)})` : `it answered ${res.status()}`}`);
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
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
    page = await context.newPage();

    // 1. Open the sign-up page.
    await open(url, 'open');
    await done('open', `Opened ${new URL(page.url()).host}${new URL(page.url()).pathname.replace(/\/$/, '')}`);

    // 2. Sign up on the app's own form.
    const form = await reachForm(page, 'signup', T);
    if (!form) throw new Stop('sign-up', `No sign-up form on ${page.url()}: Liftoff found no email field there or behind a "Sign up" link. Set signup.path to the page where new people sign up, or add data-testid="signup-email", "signup-password" and "signup-submit".`);
    const before = await bodyText(page);
    const pressed = await fillAndSend(page, form, 'signup', { email, password });
    const out = await afterSignUp(page, before, T.after);
    if (out.state === 'error') throw new Stop('sign-up', `After pressing ${pressed}, the app said: "${out.said}"`);
    if (out.state === 'unknown') {
      throw new Stop('sign-up', `After pressing ${pressed}, the page showed no sign of a new account within ${T.after / 1000} seconds: no session, no "check your email" and no code field${out.text ? `. It shows: "${out.text}"` : ''}`);
    }
    if (out.state === 'signed-in') {
      await done('sign-up', `Signed up as ${email} through ${form.how}, and the new user was signed in straight away (${out.who} holds the session)`);
      steps.push({ name: 'confirm', ok: true, detail: 'Not needed: the app signs new users in straight away', shot: null });
      report();
      return { ok: true, steps, signedIn: out.who, confirmed: false, detail: 'Signed up and signed in straight away', blocked: guard.blocked };
    }
    await done('sign-up', `Signed up as ${email} through ${form.how}; the app asks to confirm the email${out.state === 'code' ? ' with a code' : ''}`);

    // 3. Liftoff Cloud confirms the email, so no inbox is needed.
    const answer = await Promise.race([onWait(out.state), sleep(T.confirm).then(() => null)]);
    if (!answer) throw new Stop('confirm', "Liftoff didn't confirm the email in time", { outside: true });
    if (answer.error) throw new Stop('confirm', answer.error, { outside: true });
    if (out.state === 'code') {
      if (!answer.code) throw new Stop('confirm', answer.detail || "The app asks for a code from the email, and Liftoff can't get one from this sign-in service.", { outside: true });
      const box = shown(page, CODE).first();
      await box.click({ timeout: 5000 }).catch(() => {});
      await page.keyboard.type(answer.code, { delay: 60 });
      let s = await waitSession(page, 4000);
      if (!s.who && !s.said) {
        const send = await submitOf(page, box, 'signup');
        if (send) await send.click({ timeout: 5000 }).catch(() => {});
        s = await waitSession(page, T.after);
      }
      if (!s.who) throw new Stop('confirm', `Typed the test code, but the app ${s.said ? `said: "${s.said}"` : `didn't sign the new user in within ${T.after / 1000} seconds`}`);
      await done('confirm', answer.detail || 'Typed the test code');
      steps.push({ name: 'sign-in', ok: true, detail: `The code signed the new user in (${s.who} holds the session)`, shot: null });
      report();
      return { ok: true, steps, signedIn: s.who, confirmed: true, detail: 'Signed up, confirmed with the test code and signed in', blocked: guard.blocked };
    }
    if (!answer.confirmed) throw new Stop('confirm', answer.detail || "Liftoff couldn't confirm the email", { outside: true });
    steps.push({ name: 'confirm', ok: true, detail: answer.detail || 'Liftoff confirmed the email in the sign-in service', shot: null });
    report();

    // 4. Sign in as the new user.
    await open(signinUrl || url, 'sign-in');
    const again = await reachForm(page, 'signin', T);
    if (!again) throw new Stop('sign-in', `No sign-in form on ${page.url()}: Liftoff found no email field there or behind a "Sign in" link. Set signin.path to the page where people sign in.`);
    const pressedIn = await fillAndSend(page, again, 'signin', { email, password });
    const s = await waitSession(page, T.after);
    if (!s.who) throw new Stop('sign-in', `After pressing ${pressedIn}, the app ${s.said ? `said: "${s.said}"` : `didn't sign the new user in within ${T.after / 1000} seconds`}`);
    await done('sign-in', `Signed in as ${email} (${s.who} holds the session)`);
    return { ok: true, steps, signedIn: s.who, confirmed: true, detail: 'Signed up, confirmed without an inbox, and signed in', blocked: guard.blocked };
  } catch (e) {
    const step = e instanceof Stop ? e.step : SIGNUP_STEPS[steps.length]?.[0] || 'sign-in';
    const detail = signal?.aborted ? 'Stopped' : e instanceof Stop ? e.message : `The test browser failed: ${String(e.message || e).split('\n')[0]}`;
    steps.push({ name: step, ok: false, detail, shot: await shoot() });
    report();
    return { ok: false, failedAt: step, detail, steps, outside: !!e.outside, crashed: !(e instanceof Stop), blocked: guard.blocked };
  } finally {
    await browser?.close().catch(() => {});
    await guard.close();
  }
}
