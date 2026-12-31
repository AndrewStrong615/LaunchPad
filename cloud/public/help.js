// The helper, at the foot of every Liftoff Cloud page: a bar that
// opens a small chat. Tell it what you did and it's ticked off; ask it to
// change something in Liftoff and it does, with Undo; or ask how anything
// works. It never changes code itself and never checks an app: it hands code
// work to Pilot, the coding agent, once the person presses Start on the card.
// It has its own name and a grey mark so nobody takes it for Pilot, which is
// always blue and does the work in runs. The server knows what the page shows
// and does the doing (lib/help.mjs, lib/help-actions.mjs); this sends only
// where the person is, the conversation so far, and the last error they saw.
//
// It sits outside the Flight Board's own render (board.js patches #main and
// the sidebar), in its own root on <body>, and reads Board.state for where
// the person is. Answers are drawn with h(), never as HTML, and only links to
// this app's own places (or https pages) become links.
(() => {
  const Board = window.Board;
  if (!Board) return;
  const { h, icon, state, morph } = Board;

  Object.assign(Board.ICONS, {
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.8"/><path d="M12 17.2h.01"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    newChat: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  });
  if (!Board.ICONS.send) Board.ICONS.send = '<path d="m4 12 16-8-6 16-2-7z"/>';

  const KEEP = 'lc-help';
  const H = { me: null, open: false, msgs: [], busy: false, fail: null, left: null, lastError: null };
  // Who the kept chat belongs to. The sign-in page clears it (login.js); this
  // also catches someone else signing in without passing it.
  const whoOf = (me) => (me?.user?.login ? `${me.user.via || ''}:${String(me.user.login).toLowerCase()}` : null);
  let keptFor = null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEEP) || 'null');
    if (saved && Array.isArray(saved.msgs)) {
      Object.assign(H, { msgs: saved.msgs.slice(-20), open: !!saved.open });
      keptFor = saved.who || null;
    }
  } catch {}
  const keep = () => {
    try { sessionStorage.setItem(KEEP, JSON.stringify({ who: whoOf(H.me), msgs: H.msgs.slice(-20), open: H.open })); } catch {}
  };
  const NAME = 'Helper';
  // The coding agent's name, for pointing people to it.
  const name = () => H.me?.assistant?.name || 'Pilot';
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const phone = () => matchMedia('(max-width: 640px)').matches;

  // ---------- where the person is ----------

  const TABS = ['launch', 'checks', 'report', 'live', 'plan', 'settings'];
  function where() {
    const view = state.view || 'overview';
    if (view === 'app') {
      const hash = decodeURIComponent(location.hash.slice(1));
      const tab = hash.includes('/') ? hash.split('/')[1] : state.tab || 'launch';
      return { view, slug: state.selected, tab: TABS.includes(tab) ? tab : 'launch' };
    }
    if (view === 'run') {
      // The run page keeps its app in the tab's session (cloud.js, 'lc-run').
      let slug = null;
      try { slug = JSON.parse(sessionStorage.getItem('lc-run') || 'null')?.slug || null; } catch {}
      return { view, slug };
    }
    return { view };
  }
  const appHere = () => {
    const w = where();
    return w.slug ? state.apps.find((a) => a.slug === w.slug) : null;
  };

  // The last error toast, so "I'm stuck" can come with what went wrong.
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) {
      if (n.nodeType === 1 && n.classList.contains('toast') && n.classList.contains('bad')) {
        H.lastError = { text: n.textContent.trim().slice(0, 300), at: Date.now() };
        if (H.open) paint();
      }
    }
  }).observe(document.body, { childList: true });
  // The message's first sentence is enough to ask with: the whole message goes
  // along with the question anyway (send() adds it).
  const firstLine = (text) => { const one = clip(text.split(/(?<=[.!?])\s/)[0], 160); return /[.!?…]$/.test(one) ? one : `${one}.`; };
  const recentError = () => (H.lastError && Date.now() - H.lastError.at < 10 * 60000 ? H.lastError.text : '');

  // For Send feedback (cloud.js): where the person is, and what went wrong last.
  Board.where = where;
  Board.lastError = recentError;

  // The first open to-do, to tick off by saying so.
  const didIt = (app, named) => {
    const t = app?.tasks?.find((x) => !x.done);
    const what = t && clip(t.short || t.title, 34);
    return t ? [{ label: `I did “${what}”`, ask: `I did “${clip(t.title.replace(/\.$/, ''), 200)}”${named ? ` for ${app.name}` : ''}. Tick it off.` }] : [];
  };
  // Three things to say that fit the page.
  function suggestions() {
    const w = where();
    const app = appHere();
    const out = [];
    const err = recentError();
    if (err) out.push({ label: `Help with “${clip(err, 44)}”`, ask: `I got this message: “${firstLine(err)}” What does it mean and what should I do?` });
    if (app && w.view === 'app') {
      out.push({ label: 'What should I do next?', ask: `What should I do next on ${app.name}?` });
      out.push(...didIt(app));
      const failing = (app.checklist || []).find((c) => !c.done && c.verify?.ok === false);
      if (failing) out.push({ label: `Why is “${clip(failing.fail || failing.title, 34)}” failing?`, ask: `Why is “${failing.fail || failing.title}” failing, and how do I fix it?` });
      if (!app.liveUrl) out.push({ label: 'How do I add my live site?', ask: 'My app is already live. How do I tell Liftoff its address?' });
      out.push({ label: 'How do I get Launch certified?', ask: `What does ${app.name} still need to be Launch certified?` });
    } else if (w.view === 'run') {
      out.push({ label: `What do I do when ${name()} asks something?`, ask: `${name()} asked me a question in this run. What do I do?` },
        { label: 'Why did my run pause?', ask: 'Why would a run pause, and how do I continue it?' },
        { label: 'What happens when it ends?', ask: 'What happens when this run ends? How do the changes reach my app?' });
    } else if (w.view === 'accounts') {
      out.push({ label: 'Which Stripe key should I use?', ask: 'Which Stripe key should I connect, and where do I find it?' },
        { label: 'How are my keys kept safe?', ask: 'How does Liftoff keep my keys safe?' },
        { label: 'Add a service you don’t list', ask: 'How do I add a service Liftoff doesn’t list?' });
    } else if (w.view === 'add') {
      out.push({ label: 'Can I add a private repo?', ask: 'Can I add a private GitHub repository? How?' },
        { label: 'What does the scan check?', ask: 'What does the scan look at when I add an app?' },
        { label: 'GitHub or a zip?', ask: 'Should I add my app from GitHub or as a zip? What changes?' });
    } else if (w.view === 'settings') {
      out.push({ label: 'Get alerts in Slack', ask: 'How do I get alerts in Slack or Discord when my site breaks?' },
        { label: 'What are Cruise and Boost?', ask: 'What is the difference between Cruise and Boost?' },
        { label: 'See the tour again', ask: 'How do I see the welcome tour again?' });
    } else {
      out.push(...didIt(state.apps.find((a) => a.tasks?.some((t) => !t.done)), true));
      out.push({ label: 'How does Liftoff work?', ask: 'How does Liftoff work, in short?' },
        { label: 'What’s free and what isn’t?', ask: 'What is free in Liftoff, and what needs the Launch Pass?' },
        state.apps.length ? { label: 'Which app needs me first?', ask: 'Which of my apps needs me first, and why?' } : { label: 'How do I add my app?', ask: 'How do I add my first app?' });
    }
    return out.slice(0, 3);
  }
  const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

  // ---------- answers: a small, safe slice of Markdown ----------

  const PAGES = /^\/(privacy|terms|refunds|results)$/;
  const HASH = /^#[A-Za-z0-9!_.~%/-]{0,120}$/;
  function go(hash) {
    if (hash !== (location.hash || '#')) history.pushState(null, '', hash);
    // Board reads the address on popstate: the same path as Back and Forward.
    const moved = () => dispatchEvent(new PopStateEvent('popstate', { state: null }));
    moved();
    // An app page without tabs reads #<app>/<tab> as an app that isn't there: open the app instead.
    const tabbed = /^#([^!/][^/]*)\/[a-z]+$/.exec(hash);
    if (tabbed && state.view !== 'app') {
      history.replaceState(null, '', `#${tabbed[1]}`);
      moved();
    }
    if (phone()) setOpen(false);
  }
  function link(text, href) {
    if (HASH.test(href)) return h('a', { href, class: 'hp-link', onclick: (e) => { e.preventDefault(); go(e.currentTarget.getAttribute('href')); } }, text);
    if (PAGES.test(href) || /^https:\/\/[^\s<>"']+$/.test(href)) return h('a', { href, class: 'hp-link', target: '_blank', rel: 'noopener noreferrer' }, text, icon('external'));
    return text;
  }
  function inline(s) {
    const out = [];
    const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
    let at = 0;
    for (let m; (m = re.exec(s));) {
      if (m.index > at) out.push(s.slice(at, m.index));
      if (m[1]) out.push(h('b', {}, m[1]));
      else if (m[2]) out.push(h('code', {}, m[2]));
      else out.push(link(m[3], m[4]));
      at = re.lastIndex;
    }
    if (at < s.length) out.push(s.slice(at));
    return out;
  }
  function rich(text) {
    const blocks = [];
    let list = null;
    for (const raw of String(text).split('\n')) {
      const line = raw.trimEnd();
      const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
      const num = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (bullet || num) {
        const tag = bullet ? 'ul' : 'ol';
        if (!list || list.tag !== tag) blocks.push(list = { tag, items: [] });
        list.items.push((bullet || num)[1]);
        continue;
      }
      list = null;
      if (!line.trim()) { blocks.push(null); continue; }
      const last = blocks.at(-1);
      if (last && last.tag === 'p') last.lines.push(line.replace(/^#+\s*/, ''));
      else blocks.push({ tag: 'p', lines: [line.replace(/^#+\s*/, '')] });
    }
    return blocks.filter(Boolean).map((b) => (b.tag === 'p'
      ? h('p', {}, b.lines.flatMap((l, i) => (i ? [h('br'), ...inline(l)] : inline(l))))
      : h(b.tag, {}, b.items.map((it) => h('li', {}, inline(it))))));
  }

  // ---------- asking ----------

  async function ask(text) {
    const q = String(text || '').trim().slice(0, 1500);
    if (!q || H.busy) return;
    H.msgs.push({ role: 'user', text: q, at: Date.now() });
    H.fail = null;
    keep();
    await send();
  }
  async function send() {
    H.busy = true;
    paint({ scroll: true });
    const w = where();
    const err = recentError();
    let res;
    let body = {};
    try {
      res = await fetch('/api/help', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: H.msgs.map(({ role, text, actions }) => ({ role, text, ...(actions?.length ? { actions: actions.map(({ label, state: s }) => ({ label, state: s })) } : {}) })), where: w, error: err }),
      });
      body = await res.json().catch(() => ({}));
    } catch {
      res = null;
    }
    H.busy = false;
    if (res?.status === 401) { location.href = '/login'; return; }
    if (res?.ok && body.reply) {
      const actions = Array.isArray(body.actions) ? body.actions : [];
      H.msgs.push({ role: 'assistant', text: body.reply, at: Date.now(), ...(actions.length ? { actions } : {}) });
      settle(actions);
      if (typeof body.left === 'number') H.left = body.left;
      // The error was asked about; don't offer it again.
      if (err && H.lastError?.text === err) H.lastError = null;
    } else {
      H.fail = { text: res ? body.error || 'The helper couldn’t answer just now.' : 'You’re offline. Check your connection and try again.', retry: !res || res.status >= 500 };
      if (res?.status === 429 && /today/.test(body.error || '')) H.left = 0;
    }
    keep();
    paint({ scroll: true });
  }
  // What a done card changed shows on the page behind the chat: its theme or
  // the page it opened at once, the rest with a quiet refresh.
  function settle(cards) {
    const done = cards.filter((c) => c.state === 'done');
    if (!done.length) return;
    for (const c of done) if (c.theme) window.LiftoffTheme?.set(c.theme);
    const to = done.findLast((c) => c.open);
    if (to && HASH.test(to.open)) go(to.open);
    // Pilot has a job now: its run is the thing to look at.
    const run = done.findLast((c) => c.run);
    if (run && Board.openPilot) { setOpen(false); Board.openPilot.run(run.run); }
    if (done.some((c) => !c.open)) Board.refresh();
  }
  // Undo, or the yes to a card that asks. The server does it again from its
  // own list, with no AI in between.
  async function press(card, act, after) {
    if (card.busy) return;
    card.busy = true;
    card.fail = null;
    paint();
    try {
      const { card: out } = await Board.api('/api/help/do', { method: 'POST', body: JSON.stringify(act) });
      delete card.button;
      Object.assign(card, after(out));
      settle([out]);
    } catch (e) {
      card.fail = e.message;
    }
    delete card.busy;
    keep();
    paint();
  }
  const undo = (card) => press(card, card.undo, () => ({ state: 'undone', undo: null }));
  const yes = (card) => press(card, { tool: card.tool, input: card.input }, (out) => out);
  function decline(card) {
    card.state = 'declined';
    keep();
    paint();
  }

  function retry() {
    if (H.busy || H.msgs.at(-1)?.role !== 'user') return;
    H.fail = null;
    send();
  }
  function fresh() {
    H.msgs = [];
    H.fail = null;
    keep();
    paint();
    els.input.focus();
  }

  // ---------- the widget ----------

  let els = null;
  function build() {
    const input = h('textarea', { class: 'hp-input', rows: '1', maxlength: '1500', 'aria-label': 'Your message', placeholder: 'Say what you did, or ask…' });
    const sendBtn = h('button', { class: 'send hp-send', type: 'submit', 'aria-label': 'Send', disabled: true }, icon('send'));
    const grow = () => {
      input.style.setProperty('height', 'auto');
      input.style.setProperty('height', `${Math.min(input.scrollHeight, 120)}px`);
      sendBtn.disabled = !input.value.trim() || H.busy || H.left === 0;
    };
    input.addEventListener('input', grow);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    const form = h('form', { class: 'hp-compose' }, h('div', { class: 'hp-box' }, input, sendBtn));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = input.value;
      if (!q.trim() || H.busy || H.left === 0) return;
      input.value = '';
      grow();
      ask(q);
    });
    const body = h('div', { class: 'hp-body', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation with the helper', tabindex: '-1' });
    const sub = h('div', { class: 'hp-sub' });
    const newBtn = h('button', { class: 'hp-icon', type: 'button', title: 'New chat', 'aria-label': 'Start a new chat' }, icon('newChat'));
    newBtn.addEventListener('click', fresh);
    const closeBtn = h('button', { class: 'hp-icon', type: 'button', title: 'Close', 'aria-label': 'Close chat' }, icon('close'));
    closeBtn.addEventListener('click', () => setOpen(false));
    const title = h('h2', { id: 'hp-title' });
    const mark = h('span', { class: 'hp-mark', 'aria-hidden': 'true' }, icon('help'));
    const hand = h('div', { class: 'hp-hand' });
    const foot = h('span', {});
    // It answers by itself; this is the way to a person.
    const feedback = h('button', { class: 'linkish', type: 'button' }, 'Send feedback to a person');
    feedback.addEventListener('click', () => { setOpen(false); Board.openFeedback?.(); });
    const panel = h('section', { class: 'hp-panel', id: 'hp-panel', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'hp-title' },
      h('header', { class: 'hp-head' }, mark, h('div', { class: 'hp-titles' }, title, sub), newBtn, closeBtn),
      body,
      hand,
      form,
      h('div', { class: 'hp-foot' }, foot, ' ', feedback));
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
    });
    // The bar: a pill at the foot of the page that opens the chat. On a
    // page with its own message box (a run) it folds to a round button.
    const barText = h('span', { class: 'hp-bar-tx' });
    const fab = h('button', { class: 'hp-fab', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'hp-panel' },
      h('span', { class: 'hp-mark', 'aria-hidden': 'true' }, icon('help')), barText, h('span', { class: 'hp-bar-go', 'aria-hidden': 'true' }, icon('send')),
      h('span', { class: 'hp-fab-i on' }, icon('help')), h('span', { class: 'hp-fab-i off' }, icon('close')));
    fab.addEventListener('click', () => setOpen(!H.open));
    const root = h('div', { class: 'hp-root' }, panel, fab);
    document.body.append(root);
    els = { root, panel, body, input, sendBtn, form, foot, fab, title, sub, hand, newBtn, grow, barText };
  }

  function setOpen(open) {
    H.open = open;
    keep();
    paint({ scroll: open });
    if (open) {
      // On a phone the keyboard would cover the answer, so focus waits for a tap.
      if (matchMedia('(pointer: fine)').matches) setTimeout(() => els.input.focus({ preventScroll: true }), reduced() ? 0 : 120);
      else els.body.focus({ preventScroll: true });
    } else if (els.panel.contains(document.activeElement)) els.fab.focus();
  }

  // The way from asking to doing: what Pilot is, and the button that opens it.
  function handoff() {
    const w = where();
    const app = appHere();
    const mark = h('span', { class: 'pilot-mark', 'aria-hidden': 'true' }, name()[0]);
    if (w.view === 'run') return [mark, h('span', { class: 'hp-hand-tx' }, `To change your code, message ${name()} in the run.`)];
    if (w.view !== 'app' || !app || !Board.openPilot) return [mark, h('span', { class: 'hp-hand-tx' }, `${name()}, the coding agent, changes your code. Open an app to run it.`)];
    const run = Board.openPilot.label(app);
    return [mark, h('span', { class: 'hp-hand-tx' }, `${name()}, the coding agent, changes your code.`),
      h('button', { class: 'btn sm', type: 'button', onclick: () => { setOpen(false); Board.openPilot(appHere()); } }, run)];
  }

  function msgRow(m, i) {
    const you = m.role === 'user';
    return h('div', { class: `hp-msg ${you ? 'you' : 'help'}`, key: `m${i}` },
      h('div', { class: 'hp-bubble' + (you ? '' : ' rich') }, you ? m.text : rich(m.text)));
  }
  // What an answer did, or wants a yes for: one card each, under it.
  function cardRow(c, key) {
    const asks = c.state === 'ask';
    const sub = c.fail || { undone: 'Undone', declined: 'Not done' }[c.state];
    return h('div', { class: `hp-act ${c.state}${asks && c.detail ? ' long' : ''}`, key },
      h('span', { class: 'hp-act-i', 'aria-hidden': 'true' }, icon(asks ? 'help' : c.state === 'done' ? 'check' : 'undo')),
      h('div', { class: 'hp-act-tx' }, h('span', {}, c.label), asks && c.detail ? h('span', { class: 'small' }, c.detail) : null, sub ? h('span', { class: c.fail ? 'bad' : 'small', role: c.fail ? 'alert' : null }, sub) : null),
      asks ? h('div', { class: 'hp-act-b' },
        h('button', { class: 'btn sm', type: 'button', disabled: !!c.busy, onclick: () => decline(c) }, 'No'),
        h('button', { class: 'btn sm primary', type: 'button', disabled: !!c.busy, onclick: () => yes(c) }, c.tool === 'start_run' ? h('span', { class: 'pilot-mark', 'aria-hidden': 'true' }, name()[0]) : null, c.button || 'Confirm'))
        : c.state === 'done' && c.undo ? h('button', { class: 'linkish', type: 'button', disabled: !!c.busy, 'aria-label': `Undo: ${c.label}`, onclick: () => undo(c) }, 'Undo') : null);
  }

  function paint({ scroll = false } = {}) {
    if (!els) return;
    const on = !!H.me?.help?.on;
    els.root.classList.toggle('on', on);
    els.root.classList.toggle('open', on && H.open);
    els.fab.setAttribute('aria-expanded', String(on && H.open));
    els.fab.setAttribute('aria-label', H.open ? 'Close chat' : 'Ask the helper');
    els.fab.title = H.open ? 'Close chat' : `${NAME}: does things in Liftoff for you`;
    els.barText.textContent = 'Ask the helper';
    els.title.textContent = NAME;
    els.sub.textContent = `Does things in Liftoff. ${name()} does the code.`;
    morph(els.hand, handoff());
    els.newBtn.hidden = !H.msgs.length;
    els.input.placeholder = H.left === 0 ? 'No more messages today' : 'Say what you did, or ask…';
    els.input.disabled = H.left === 0;
    els.grow();
    els.foot.textContent = H.left === 0 ? 'That’s today’s messages. They come back at midnight UTC.'
      : H.left !== null && H.left <= 10 ? `Free. ${H.left} message${H.left === 1 ? '' : 's'} left today.`
        : 'Free. Uses no tokens.';
    soon();
    if (!on || !H.open) return;

    const rows = [];
    if (!H.msgs.length) {
      rows.push(h('div', { class: 'hp-msg help', key: 'hello' },
        h('div', { class: 'hp-bubble rich' }, h('p', {}, `Tell me what you got done and I’ll tick it off, or what to change in Liftoff and I’ll do it. For work on your code, I can start ${name()}. Stuck on something? Ask me that too.`))));
      rows.push(h('div', { class: 'hp-chips', key: 'chips' }, suggestions().map((s) => h('button', { class: 'chip hp-chip', type: 'button', onclick: () => ask(s.ask) }, s.label))));
    }
    H.msgs.forEach((m, i) => rows.push(msgRow(m, i), ...(m.actions || []).map((c, j) => cardRow(c, `m${i}a${j}`))));
    if (H.msgs.length && !H.busy && !H.fail && recentError() && H.msgs.at(-1)?.role === 'assistant') {
      const s = suggestions()[0];
      if (s) rows.push(h('div', { class: 'hp-chips', key: 'err-chip' }, h('button', { class: 'chip hp-chip', type: 'button', onclick: () => ask(s.ask) }, s.label)));
    }
    if (H.busy) rows.push(h('div', { class: 'hp-msg help', key: 'typing' }, h('div', { class: 'hp-bubble typing', 'aria-label': `${NAME} is writing` }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')))));
    if (H.fail) rows.push(h('div', { class: 'hp-fail', key: 'fail', role: 'alert' }, h('span', {}, H.fail.text),
      H.fail.retry ? h('button', { class: 'btn sm', type: 'button', onclick: retry }, 'Try again') : null));
    const near = els.body.scrollHeight - els.body.scrollTop - els.body.clientHeight < 80;
    morph(els.body, rows);
    if (scroll || near) els.body.scrollTo({ top: els.body.scrollHeight, behavior: reduced() || scroll === 'jump' ? 'auto' : 'smooth' });
  }

  // ---------- start ----------

  async function load() {
    try {
      const res = await fetch('/api/me', { headers: { 'content-type': 'application/json' } });
      if (!res.ok) return;
      H.me = await res.json();
      // A chat kept for someone else (or from before chats said whose they
      // were) is dropped before it's ever shown.
      if ((H.msgs.length || H.open) && keptFor !== whoOf(H.me)) {
        Object.assign(H, { msgs: [], open: false });
        try { sessionStorage.removeItem(KEEP); } catch {}
      }
      if (H.left === null && typeof H.me.help?.left === 'number') H.left = H.me.help.left;
    } catch {}
    paint({ scroll: 'jump' });
  }
  // Keep the button off a run's message box: where that box reaches the
  // corner (a narrow window, or a phone scrolled to the bottom), lift the
  // button (and the panel) just above it.
  let frame = 0;
  function place() {
    frame = 0;
    if (!els) return;
    const box = document.querySelector('.composer-box');
    els.root.classList.toggle('compact', !!box);
    const fab = els.fab.getBoundingClientRect();
    let lift = 0;
    if (box && fab.width) {
      const r = box.getBoundingClientRect();
      const base = innerHeight - parseFloat(getComputedStyle(els.fab).bottom || '20');
      if (r.right > fab.left - 8 && r.top < base + 8 && r.bottom > base - fab.height - 8) lift = Math.ceil(base - r.top + 10);
    }
    els.root.style.setProperty('--hp-lift', `${Math.max(0, lift)}px`);
  }
  function soon() { if (!frame) frame = requestAnimationFrame(place); }
  addEventListener('scroll', soon, { passive: true });
  addEventListener('resize', soon, { passive: true });
  document.addEventListener('scroll', soon, { passive: true, capture: true });
  // The box rises in when a view opens: measure again once it lands.
  document.addEventListener('animationend', soon, true);
  // The run thread grows without a scroll (new messages, a taller box).
  if (window.ResizeObserver) new ResizeObserver(soon).observe(document.body);
  build();
  load();
  // The page around it changes as people move (Board swaps #main's children
  // for a new view): keep the suggestions current.
  let here = '';
  const moved = () => {
    const now = JSON.stringify(where());
    if (now !== here) {
      here = now;
      paint();
    }
  };
  const main = document.getElementById('main');
  // (subtree too: a run thread adds messages inside it, which moves its box)
  if (main) new MutationObserver(() => { moved(); soon(); }).observe(main, { childList: true, subtree: true });
  addEventListener('popstate', () => setTimeout(moved, 0));

  document.addEventListener('keydown', (e) => {
    // "?" opens help from anywhere that isn't a text field.
    if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') && !document.activeElement?.isContentEditable && H.me?.help?.on && !H.open) {
      e.preventDefault();
      setOpen(true);
    }
  });
})();
