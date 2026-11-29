// Sign-in page: shows the sign-in options this server has, and the light/dark switch.
(async () => {
  const $ = (id) => document.getElementById(id);
  // Signed out (or never signed in): forget what this tab kept for the last
  // person, like their help chat, run page and run draft, so whoever signs
  // in next in this tab doesn't see it.
  try {
    for (const k of Object.keys(sessionStorage)) if (k.startsWith('lc-')) sessionStorage.removeItem(k);
  } catch {}
  const LABEL = { github: 'GitHub', google: 'Google', apple: 'Apple' };
  const q = new URLSearchParams(location.search);
  const who = LABEL[q.get('with')] || 'GitHub';
  const errors = {
    state: 'That sign-in link expired. Try again.',
    denied: `${who} sign-in was cancelled. Nothing was shared.`,
    failed: `${who} sign-in didn’t finish. Try again.`,
    unverified: 'Google hasn’t confirmed that email address. Use another way in.',
    signups: 'Too many new accounts from this network today. Try again tomorrow.',
  };
  const showError = (text) => {
    $('error').textContent = text;
    $('error').hidden = !text;
  };
  const err = q.get('error');
  if (err) showError(errors[err] || 'Sign-in failed. Try again.');
  // After deleting an account in Account settings.
  const deleted = q.get('deleted');
  if (deleted) {
    $('notice').textContent = deleted === 'github'
      ? 'Your account and everything in it were deleted. To also remove Liftoff Cloud from GitHub, open GitHub Settings, then Applications.'
      : 'Your account and everything in it were deleted.';
    $('notice').hidden = false;
  }

  // The sun and moon, as on every other page.
  const T = window.LiftoffTheme;
  const themeBtn = $('theme');
  const label = () => {
    const text = T && T.resolved() === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
    themeBtn.title = text;
    themeBtn.setAttribute('aria-label', text);
  };
  if (T) {
    label();
    themeBtn.addEventListener('click', () => T.set(T.resolved() === 'dark' ? 'light' : 'dark'));
    addEventListener('liftoff-theme', label);
  } else themeBtn.hidden = true;

  // A JSON post to the sign-in routes; the answer, or the reason it failed.
  const post = async (url, body) => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Sign-in failed. Try again.');
    return data;
  };
  const busy = async (btn, fn) => {
    if (btn) btn.disabled = true;
    showError('');
    try {
      await fn();
    } catch (e) {
      showError(e.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  // The link in a sign-in email: it opens here, and signs in only when the
  // person presses the button (a mail scanner opening it uses nothing up).
  const token = q.get('signin');
  if (token) {
    history.replaceState(null, '', '/login');
    for (const el of document.querySelectorAll('.login-actions > *, #perm, .first-time')) el.hidden = true;
    $('link').hidden = false;
    $('link-go').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      try {
        const r = await post('/auth/email/link', { token });
        location.href = r.next || '/';
      } catch (err) {
        // Used or expired: the way back to a new code takes the button's place.
        $('link-intro').hidden = true;
        $('link-go').hidden = true;
        $('link-back').hidden = false;
        $('link-back').focus();
        throw err;
      }
    }));
    $('link-go').focus();
    return;
  }

  let opts = {};
  try {
    opts = await (await fetch('/login/options')).json();
  } catch {
    $('none').hidden = false;
    return;
  }
  // The ways in besides GitHub that this server has (lib/signin.mjs).
  const others = !!(opts.google || opts.apple || opts.email);
  const shown = {
    'gh-wrap': !!opts.github,
    'best-tag': !!(opts.github && others),
    'gh-best': !!(opts.github && others),
    or: !!(opts.github && (others || opts.dev)),
    google: !!opts.google,
    apple: !!opts.apple,
    email: !!opts.email,
    dev: !!opts.dev,
    perm: !!opts.github,
    'first-time': !!(opts.github && !others),
    'first-time-any': others,
    none: !(opts.github || others || opts.dev),
  };
  const showChoices = () => {
    for (const [id, on] of Object.entries(shown)) $(id).hidden = !on;
    $('code').hidden = true;
  };
  showChoices();
  // On its own, the local sign-in is the main button.
  if (opts.dev && !opts.github && !others) $('dev').querySelector('button').classList.add('primary');
  // The assistant's name, if this server gives it another one.
  if (opts.assistant) for (const el of document.querySelectorAll('[data-ai]')) el.textContent = opts.assistant;

  // Email: a code to type here, or the link in the same email.
  const codeIn = $('code').elements.code;
  const again = $('code-again');
  let asked = '';
  let timer = null;
  // "Send a new code" waits a little between emails (the server says how long).
  const countdown = (secs) => {
    clearInterval(timer);
    const until = Date.now() + Math.max(0, Number(secs) || 0) * 1000;
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      again.disabled = left > 0;
      again.textContent = left <= 0 ? 'Send a new code' : left >= 60 ? `Send a new code in ${Math.ceil(left / 60)} min` : `Send a new code in ${left}s`;
      if (left <= 0) clearInterval(timer);
    };
    tick();
    timer = setInterval(tick, 1000);
  };
  const codeSent = (r, text) => {
    $('code-to').textContent = text;
    codeIn.value = '';
    codeIn.focus();
    countdown(r.again ?? 30);
  };
  $('email').addEventListener('submit', (e) => {
    e.preventDefault();
    const email = e.currentTarget.elements.email.value.trim();
    if (!email) return e.currentTarget.elements.email.focus();
    busy(e.submitter, async () => {
      const r = await post('/auth/email', { email });
      asked = email;
      for (const el of document.querySelectorAll('.login-actions > *, #perm, .first-time')) el.hidden = true;
      $('code').hidden = false;
      codeSent(r, `We sent a code to ${r.to}. It works for 15 minutes.`);
    });
  });
  again.addEventListener('click', async () => {
    again.disabled = true;
    showError('');
    try {
      const r = await post('/auth/email', { email: asked });
      codeSent(r, `We sent a new code to ${r.to}. Earlier codes no longer work.`);
    } catch (e) {
      showError(e.message);
      again.disabled = false;
    }
  });
  const sendCode = (btn) => busy(btn, async () => {
    const r = await post('/auth/email/code', { code: codeIn.value });
    location.href = r.next || '/';
  });
  $('code').addEventListener('submit', (e) => {
    e.preventDefault();
    if (codeIn.value.replace(/\D/g, '').length === 6) sendCode(e.submitter);
    else showError('Enter the 6 digits from the email.');
  });
  // Six digits typed or pasted: sign in without another click.
  codeIn.addEventListener('input', () => {
    const digits = codeIn.value.replace(/\D/g, '').slice(0, 6);
    if (digits.length === 6 && !codeIn.dataset.sent) {
      codeIn.dataset.sent = '1';
      sendCode($('code').querySelector('button[type=submit]')).finally(() => delete codeIn.dataset.sent);
    }
  });
  $('code-back').addEventListener('click', () => {
    clearInterval(timer);
    showError('');
    showChoices();
    $('email').elements.email.focus();
  });
})();
