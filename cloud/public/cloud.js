// Liftoff Cloud screens on top of the shared Flight Board front end
// (board.js): adding apps, connecting accounts, account settings, and runs
// where the assistant does the launch steps in the cloud. A run reads like a
// messages thread: the assistant's bubbles on the left, yours on the right,
// tool work folded into one line, and its questions and approvals as cards
// right where it asked.
//
// The assistant goes by its Liftoff name (Pilot unless the server sets
// another), runs come in modes (Cruise, Boost) rather than models, and what
// runs use is shown in tokens. The server sends all three (lib/brand.mjs);
// only the admin run records page shows dollars.
//
// Board patches the page in place on every refresh, so handlers read values
// from the event (e.currentTarget, form elements) or from C, never from an
// element captured when the view was built.
(() => {
  const Board = window.Board;
  const { h, icon, api, go, render, repaint, refresh, toast, state, ago } = Board;

  Object.assign(Board.ICONS, {
    terminal: '<path d="m5 7 5 5-5 5M12 19h7"/>',
    feedback: '<path d="M20 4H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3v4l5-4h8a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1z"/><path d="M8 9h8M8 12.5h5"/>',
    news: '<path d="M4 10v4a1 1 0 0 0 1 1h3l8 4V5L8 9H5a1 1 0 0 0-1 1z"/><path d="M19.5 9.5a4 4 0 0 1 0 5M8 15v4h3v-2.5"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 7 8.5 6 8.5-6"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>',
    github: '<path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5L20 16M20 20v-4h-4"/>',
    send: '<path d="m4 12 16-8-6 16-2-7z"/>',
    arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    play: '<path d="M8 5.6v12.8a1 1 0 0 0 1.5.86l10.2-6.4a1 1 0 0 0 0-1.72L9.5 4.74A1 1 0 0 0 8 5.6z"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5M5 20h14"/>',
    pr: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-4M13 4l-2 2 2 2"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
    pencil: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
    shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z"/><path d="m9 12 2 2 4-4"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="m10 17 5-5-5-5M15 12H4"/>',
    devices: '<rect x="2" y="5" width="14" height="10" rx="1.5"/><path d="M6 19h6M9 15v4"/><rect x="17" y="9" width="5" height="10" rx="1.2"/>',
    lock: '<rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  });

  const LIVE = new Set(['starting', 'running', 'needs-you']);
  const OPEN = new Set([...LIVE, 'budget']);
  const RUN_WORD = { starting: 'Starting', running: 'Working', 'needs-you': 'Needs you', finished: 'Finished', stopped: 'Stopped', budget: 'Paused at budget', failed: 'Failed' };
  const RUN_TONE = { starting: 'run', running: 'run', 'needs-you': 'warn', finished: 'good', stopped: '', budget: 'warn', failed: 'bad' };
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Cloud-only state.
  const C = { me: null, slug: null, run: null, runs: null, pick: {}, pickNote: null, stick: true, busy: false, repos: null, note: '', draft: '', loading: false, tier: null, engine: null, open: {}, sent: null, zipName: '', autoScroll: 0, reportShown: {}, frameH: {} };
  const ai = () => C.me?.assistant?.name || 'Pilot';
  const tiers = () => C.me?.tiers?.choices || [];
  const tierLabel = (id) => tiers().find((t) => t.id === id)?.label || id;
  const strongest = () => C.me?.tiers?.strongest || null;
  try {
    const saved = JSON.parse(sessionStorage.getItem('lc-run') || 'null');
    if (saved) Object.assign(C, { slug: saved.slug, runId: saved.runId });
  } catch {}
  const remember = () => {
    try { sessionStorage.setItem('lc-run', JSON.stringify({ slug: C.slug, runId: C.run?.id || null })); } catch {}
  };

  const appOf = (slug) => state.apps.find((a) => a.slug === slug);
  // A readiness check's title is its goal ("No secret keys in the client
  // bundle"), so a check that didn't pass is named by what's wrong.
  const problemTitle = (item, id) => (item ? item.fail || `Not passing: ${item.title}` : id);
  const stepLabel = (app, id) => app?.steps.find((s) => s.id === id)?.label || id;
  const runPill = (status, sm) => h('span', { class: `pill ${RUN_TONE[status] || ''}${sm ? ' sm' : ''}` }, status === 'running' || status === 'starting' ? h('span', { class: 'd' }) : null, RUN_WORD[status] || status);
  // Dollars only on the admin run records page; everyone else sees tokens.
  const usd = (n) => (n === null || n === undefined ? '–' : `$${Number(n).toFixed(2)}`);
  const num = (n) => Number(n || 0).toLocaleString('en-US');
  const tok = (n) => (n === null || n === undefined ? '–' : `${num(n)} ${Number(n) === 1 ? 'token' : 'tokens'}`);
  // What "Add … and continue" adds to a run paused at its budget.
  const topUp = () => C.me?.limits?.topUpTokens || 1000;
  const clock = (iso) => {
    const d = new Date(iso);
    const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? `Today ${t}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${t}`;
  };

  async function post(path, body) {
    return api(path, { method: 'POST', body: JSON.stringify(body || {}) });
  }

  async function busy(btn, fn) {
    if (C.busy) return;
    C.busy = true;
    if (btn) {
      btn.disabled = true;
      btn.setAttribute('data-busy', '');
    }
    try {
      return await fn();
    } catch (e) {
      toast(e.message, { bad: true });
      // GitHub turned a token down: fetch the account again so the sign-in notice shows.
      if (e.action) refresh(true).catch(() => {});
    } finally {
      C.busy = false;
      if (btn) {
        btn.disabled = false;
        btn.removeAttribute('data-busy');
      }
    }
  }

  // ---------- celebrations (moments.js) ----------
  // Three big moments: something bought, an app Launch certified, and hello
  // (a new account's welcome tour, a new app's tile). Each returns false when
  // celebrations are off on this device, so the caller says it with a toast.
  const moments = () => window.LiftoffMoments || null;
  const party = () => !!moments()?.enabled();
  const tint = (app) => (app?.slug ? Board.colorFor(app.slug) : undefined);
  function celebratePaid(kind, app, force) {
    const M = moments();
    if (!M || (!force && !M.enabled())) return false;
    const name = app?.name || 'Your app';
    const said = {
      pass: [`Launch Pass active`, `${name} is cleared for launch. Runs with ${ai()}, the purchase test and reports are open.`],
      done: ['Done for you is on', `${ai()} takes ${name} the whole way. Press “Let ${ai()} do every step” to start.`],
      pro: ['Pro is on', `Liftoff keeps watching ${name}: uptime every few minutes and every check once a day.`],
      watch: ['Watch is on', `Liftoff checks ${name} again every day, leaked keys included, and tells you when something breaks.`],
    }[kind === 'pro' && planWord(app?.cloud?.watch?.pro) === 'Watch' ? 'watch' : kind] || [];
    return M.pass({ kind, name, color: tint(app), title: said[0], text: said[1], force, ...(kind === 'pro' && said[0] === 'Watch is on' ? { plan: 'Watch' } : {}) });
  }
  function celebrateCertified(app, report, force) {
    const M = moments();
    if (!M || (!force && !M.enabled())) return false;
    return M.certified({
      name: app?.name || 'Your app', score: report?.score ?? null, color: tint(app), force,
      text: 'Every required check ran on Liftoff’s server and passed. The report and your badge say so now.',
    });
  }
  // A new app's tile lands on the page it opens on.
  function celebrateArrival(app) {
    if (!party()) return;
    requestAnimationFrame(() => moments().arrive(document.querySelector('.hero .avatar'), { color: tint(app) }));
  }
  // Plays once the apps have loaded (back from Stripe, the page is new).
  function whenLoaded(fn) {
    let tries = 0;
    const wait = () => (state.lastSync || ++tries > 50 ? fn() : setTimeout(wait, 100));
    setTimeout(wait, 350);
  }

  // After each render: numbers new on screen count up, the welcome and new-app
  // tiles land, and a payment Stripe was still confirming gets its moment
  // once the pass (or Pro) turns on.
  let shownPanel = null;
  function afterMoments() {
    const M = moments();
    if (!M) return;
    const main = document.getElementById('main');
    const panel = document.getElementById('tab-panel');
    if (main?.classList.contains('entering')) M.countUp(main);
    else if (panel && panel !== shownPanel) M.countUp(panel);
    shownPanel = panel;
    if (state.view === 'welcome') {
      const ob = C.ob;
      const mark = ob.hello && !ob.helloPlayed && ob.step === 0 && document.querySelector('.ob-step.hello .ob-mark .mark');
      if (mark) {
        ob.helloPlayed = true;
        M.arrive(mark, { big: true, delay: 160 });
      }
      const tile = ob.arrived && document.querySelector('.ob-result .avatar');
      if (tile) {
        M.arrive(tile, { color: Board.colorFor(ob.arrived), delay: 220 });
        M.countUp(document.querySelector('.ob-result'));
        ob.arrived = null;
      }
    }
    const w = C.waitPaid;
    if (w && state.lastSync) {
      const a = appOf(w.slug);
      const paid = w.kind === 'pro' ? a?.cloud?.watch?.pro?.via === 'pro' : !!a?.cloud?.pass?.pass;
      if (paid || !a || Date.now() > w.until) {
        C.waitPaid = null;
        const kind = w.kind === 'pass' && a?.cloud?.done ? 'done' : w.kind;
        if (paid && !celebratePaid(kind, a)) toast(kind === 'pro' ? `${planWord(a.cloud.watch.pro)} is on. Liftoff keeps watching this app.` : 'Launch Pass active. Runs, the purchase test and reports are open for this app.');
      }
    }
  }

  // The assistant's avatar: a plain disc with its initial, ringed while it works.
  const orb = (status, lg) => h('span', {
    class: 'orb' + (lg ? ' lg' : '') + (status === 'running' || status === 'starting' ? ' thinking' : status === 'needs-you' ? ' waiting' : ''),
    'aria-hidden': 'true',
  }, ai().charAt(0).toUpperCase());

  // Pilot's letter in its blue, for the buttons that start it, so they never
  // look like the helper (help.js), which is grey and only hands code work over.
  const pilotMark = () => h('span', { class: 'pilot-mark', 'aria-hidden': 'true' }, ai().charAt(0).toUpperCase());
  const pilotDoes = () => `${ai()} is the coding agent: it does launch steps on a copy of your code`;
  const openRunOf = (app) => (app.cloud?.run && OPEN.has(app.cloud.run.status) ? app.cloud.run : null);

  // The assistant writes light Markdown: paragraphs, lists, `code`, **bold** and links.
  // Built as DOM nodes, never as HTML.
  function inline(text) {
    const out = [];
    const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push(text.slice(last, m.index));
      if (m[1]) out.push(h('code', {}, m[1].slice(1, -1)));
      else if (m[2]) out.push(h('strong', {}, m[2].slice(2, -2)));
      else out.push(h('a', { href: m[3], target: '_blank', rel: 'noopener noreferrer' }, m[3]));
      last = re.lastIndex;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }
  function rich(text) {
    const out = [];
    for (const block of String(text || '').replace(/\r/g, '').split(/\n{2,}/)) {
      let para = [];
      let list = null;
      const endPara = () => {
        if (para.length) out.push(h('p', {}, para.map((l, i) => [i ? h('br') : null, inline(l)])));
        para = [];
      };
      const endList = () => {
        if (list) out.push(list);
        list = null;
      };
      for (const line of block.split('\n')) {
        const m = line.match(/^\s*([-*•]|\d+[.)])\s+(.*)$/);
        if (m) {
          endPara();
          const ordered = /\d/.test(m[1]);
          if (!list || (list.tagName === 'OL') !== ordered) {
            endList();
            list = h(ordered ? 'ol' : 'ul');
          }
          list.append(h('li', {}, inline(m[2])));
        } else {
          endList();
          if (line.trim()) para.push(line.replace(/^#{1,4}\s+/, ''));
        }
      }
      endPara();
      endList();
    }
    return out;
  }

  // ---------- adding an app ----------

  // The link box takes what the server does: a full link, owner/repo or a
  // git@ address, so it's a text box, not type=url.
  const repoField = () => h('input', { class: 'in', name: 'url', type: 'text', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', placeholder: 'https://github.com/you/your-app or you/your-app', 'aria-label': 'GitHub repository link', required: true });

  // Both resolve to the imported app ({ slug, name, … }) once its scan is done.
  // An import says whether it updated an app that was already here, or added
  // one with the same name as another (lib/importer.mjs keeps one app per repo).
  const importRepo = (url, ref) => post('/api/import/github', { url, ref: ref || undefined });
  function importedSaid(app, before) {
    if (before.has(app.slug)) return `${app.name} was already here, so Liftoff fetched its code again and rescanned it.`;
    const twin = state.apps.find((a) => a.slug !== app.slug && a.name === app.name);
    return twin ? `Imported. You already had an app called ${app.name}, so the sidebar shows where each one came from.` : `Imported ${app.name}`;
  }
  async function importZip(f) {
    const res = await fetch(`/api/import/zip?name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'content-type': 'application/zip' }, body: f });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) {
      location.href = '/login';
      return null;
    }
    if (!res.ok) throw new Error(body.error || res.statusText);
    return body;
  }

  // Your GitHub repositories, fetched once per page load.
  const canListRepos = () => !!C.me?.github.token;
  function loadRepos() {
    if (!canListRepos() || C.repos || C.reposLoading || C.reposFailed) return;
    C.reposLoading = true;
    api('/api/github/repos').then((r) => { C.repos = r || []; repaint(); }).catch((e) => {
      C.reposFailed = true;
      // GitHub turned the token down: fetch the account again so the sign-in notice shows now.
      if (e.action) refresh(true).catch(() => {});
      repaint();
    }).finally(() => { C.reposLoading = false; });
  }

  function addForms() {
    const signedIn = canListRepos();
    loadRepos();
    const repoPick = signedIn && C.repos
      ? (C.repos.length
        ? h('label', { class: 'field' }, h('span', {}, 'Your repositories'),
          h('select', { class: 'in', 'aria-label': 'Your repositories', onchange: (e) => { e.currentTarget.form.elements.url.value = e.currentTarget.value; } },
            h('option', { value: '' }, 'Pick one of your repositories…'),
            C.repos.map((r) => h('option', { value: r.url }, `${r.fullName}${r.private ? ' (private)' : ''}`))))
        : h('div', { class: 'small' }, 'No repositories found on your GitHub account.'))
      // The list didn't load: say so, rather than the picker just not being there.
      : signedIn && C.reposFailed ? h('div', { class: 'small' }, 'Couldn’t list your repositories from GitHub just now. Paste the repository’s link below instead.')
        : null;

    const ghForm = h('form', { onsubmit: (e) => {
      e.preventDefault();
      const f = e.currentTarget.elements;
      busy(e.submitter, async () => {
        toast('Downloading and scanning the code…');
        const before = new Set(state.apps.map((a) => a.slug));
        const app = await importRepo(f.url.value.trim(), f.ref.value.trim());
        await refresh(true);
        toast(importedSaid(app, before));
        go('app', app.slug);
        if (!before.has(app.slug)) celebrateArrival(app);
      });
    } },
    repoPick,
    h('label', { class: 'field' }, h('span', {}, 'Repository link'), repoField()),
    h('label', { class: 'field' }, h('span', {}, 'Branch ', h('span', { class: 'hint' }, '(optional, default branch if empty)')), h('input', { class: 'in', name: 'ref', type: 'text', placeholder: 'main', 'aria-label': 'Branch (optional)' })),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'submit' }, icon('github'), 'Import'),
      C.me && !signedIn ? h('span', { class: 'small' }, C.me.github.problem
        ? 'Public repos still import. Sign in to GitHub again (at the top of the page) to pick from your repositories and import private ones.'
        : canConnectGitHub() ? 'Public repos work as is. Connect GitHub to pick yours and import private ones.'
          : 'Public repos work as is. For private ones, sign in with GitHub or connect a GitHub token on Accounts.') : null,
      C.me && !signedIn && !C.me.github.problem && canConnectGitHub() ? connectGitHubBtn('#!add', 'btn quiet') : null));

    const upload = (f) => {
      if (!f) return;
      if (!/\.zip$/i.test(f.name)) return toast('Choose a .zip file', { bad: true });
      C.zipName = f.name;
      repaint();
      busy(null, async () => {
        toast('Uploading and scanning…');
        const before = new Set(state.apps.map((a) => a.slug));
        const body = await importZip(f);
        if (!body) return;
        C.zipName = '';
        await refresh(true);
        toast(importedSaid(body, before));
        go('app', body.slug);
        if (!before.has(body.slug)) celebrateArrival(body);
      });
    };
    const drop = h('label', {
      class: 'drop',
      ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); },
      ondragleave: (e) => e.currentTarget.classList.remove('over'),
      ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); upload(e.dataTransfer.files[0]); },
    },
    h('span', { class: 'drop-icon' }, icon('upload')),
    h('span', { class: 'drop-title' }, C.zipName || 'Choose a .zip of your app, or drop it here'),
    h('span', { class: 'small' }, `Up to ${C.me?.limits.uploadMb || 50} MB. Leave out node_modules and build output.`),
    h('input', { type: 'file', accept: '.zip,application/zip', 'aria-label': 'Zip of your app', onchange: (e) => upload(e.currentTarget.files[0]) }));

    return h('div', { class: 'cols add-cols' },
      h('section', { class: 'card spot' },
        h('div', { class: 'card-head' }, h('span', { class: 'head-tile' }, icon('github')), h('h2', {}, 'From GitHub')),
        h('div', { class: 'card-pad' }, ghForm)),
      h('section', { class: 'card spot' },
        h('div', { class: 'card-head' }, h('span', { class: 'head-tile' }, icon('upload')), h('h2', {}, 'Upload a zip')),
        h('div', { class: 'card-pad' }, drop,
          h('p', { class: 'small' }, `${ai()} hands back your changes as a patch and an updated zip.`))));
  }

  function addView() {
    return [
      h('div', { class: 'page-head' }, h('div', {},
        h('h1', {}, 'Add an app'),
        h('p', {}, 'Liftoff reads the code, works out the stack and platforms, and runs the App Store pre-scan and a leaked-key scan. Nothing runs until you start a run.'))),
      addForms(),
    ];
  }

  // ---------- first run: the welcome tour ----------
  // Four short steps for a new account: what Liftoff does, add an app (and see
  // what the free scan found), connect the services it uses, and what's free
  // versus the Launch Pass. It opens by itself once, for an account with no
  // apps; finishing or skipping it is saved to the account (prefs.onboarded),
  // and Account settings can start it again. It covers the whole window, so
  // the sidebar and top bar step aside while it's open (body.ob-on).

  const OB_STEPS = ['Welcome', 'Add your app', 'Connect services', 'Free and paid'];
  // hello: the welcome screen plays its arrival (a new account, or Start tour).
  // arrived: the app just added, whose tile lands on the result screen.
  const obFresh = () => ({ step: 0, slug: null, src: 'github', q: '', importing: null, hello: false, helloPlayed: false, arrived: null });
  C.ob = obFresh();
  try {
    const saved = JSON.parse(sessionStorage.getItem('lc-welcome') || 'null');
    if (saved) Object.assign(C.ob, { step: Math.min(Math.max(saved.step | 0, 0), OB_STEPS.length - 1), slug: saved.slug || null });
  } catch {}
  const obSave = () => {
    try { sessionStorage.setItem('lc-welcome', JSON.stringify({ step: C.ob.step, slug: C.ob.slug })); } catch {}
  };
  // Each step is its own history entry, so the browser's Back goes to the
  // step before (popstate below), not out of the tour.
  function obGo(step) {
    if (step !== C.ob.step) history.pushState({ ob: step }, '', '#!welcome');
    if (step !== 0) C.ob.hello = false;
    C.ob.step = step;
    obSave();
    render();
    window.scrollTo(0, 0);
  }
  function obPopped(saved) {
    if (state.view !== 'welcome') return;
    C.ob.step = Math.min(Math.max(saved?.ob | 0, 0), OB_STEPS.length - 1);
    obSave();
  }
  // Back, Forward, or an address typed in: the admin pages read their own data.
  function popped(saved) {
    obPopped(saved);
    const load = { records: loadRecords, feedback: loadFeedback, news: loadNews }[state.view];
    if (load) load().then(repaint);
  }
  function obStart(hello) {
    C.ob = obFresh();
    C.ob.hello = hello === true && party();
    obSave();
    go('welcome');
  }
  // Finished or skipped: don't open it by itself again.
  function obDone(slug) {
    try { sessionStorage.removeItem('lc-welcome'); } catch {}
    C.ob = obFresh();
    if (C.me && !C.me.prefs?.onboarded) {
      C.me.prefs = { ...C.me.prefs, onboarded: true };
      savePrefs({ onboarded: true });
    }
    if (slug && appOf(slug)) go('app', slug);
    else go('overview');
  }

  const firstName = () => {
    const u = C.me?.user;
    if (!u || u.via === 'local') return null;
    // An email address is no name to greet someone by.
    const name = u.name || (String(u.login || '').includes('@') ? '' : u.login) || '';
    return name.trim().split(/\s+/)[0] || null;
  };
  const pctOf = (a) => {
    const total = a.stepsTotal + a.checksTotal;
    return total ? Math.round(((a.stepsDone + a.checksDone) / total) * 100) : 0;
  };

  function obTop() {
    const at = C.ob.step;
    return h('header', { class: 'ob-top' },
      h('div', { class: 'brand' }, h('span', { class: 'mark' }, icon('up')), h('span', {}, 'Liftoff Cloud')),
      h('ol', { class: 'ob-steps', 'aria-label': `Setup, step ${at + 1} of ${OB_STEPS.length}` }, OB_STEPS.map((label, i) => h('li', {
        key: label, class: i < at ? 'done' : i === at ? 'on' : '', 'aria-current': i === at ? 'step' : false,
      }, h('span', { class: 'n', 'aria-hidden': 'true' }, i < at ? icon('check') : String(i + 1)), h('span', { class: 't' }, label, i < at ? h('span', { class: 'sr' }, ', done') : null)))),
      h('div', { class: 'ob-end' },
        Board.themeButton(),
        h('button', { class: 'btn quiet', type: 'button', title: 'Close the tour. You can start it again from Account settings.', onclick: () => obDone(C.ob.slug) }, 'Finish later')));
  }

  const obHead = (title, text) => h('div', { class: 'ob-head' }, h('h1', {}, title), text ? h('p', {}, text) : null);
  const obActs = (...kids) => h('div', { class: 'ob-acts' }, kids);
  const obNext = (label, onclick) => h('button', { class: 'btn primary big', type: 'button', onclick }, label, icon('arrow'));
  const obBack = (step) => h('button', { class: 'btn quiet big', type: 'button', onclick: () => obGo(step) }, 'Back');

  // 1. What Liftoff does.
  function obHello() {
    const name = firstName();
    const how = (ic, kicker, title, text, tag) => h('li', { class: 'card spot ob-how-card', key: kicker },
      h('div', { class: 'ob-how-top' }, h('span', { class: 'head-tile' }, icon(ic)), h('span', { class: 'kicker' }, kicker), tag ? h('span', { class: 'pill sm' }, tag) : null),
      h('h3', {}, title),
      h('p', {}, text));
    return [
      h('div', { class: 'ob-hero' },
        h('span', { class: 'ob-mark', 'aria-hidden': 'true' }, h('span', { class: 'mark' }, icon('up'))),
        h('h1', {}, name ? `Welcome, ${name}` : 'Welcome to Liftoff Cloud'),
        h('p', {}, 'Liftoff takes the app you built to one real people can sign up for and pay for. Here’s how it works. Setting up takes about two minutes.')),
      h('ol', { class: 'ob-how' },
        how('search', 'Scan', 'See what’s left', 'Liftoff reads your code and lists what stands between it and launch: payments, hosting, sign-in, store rules and leaked keys.', 'Free'),
        how('rocket', 'Set up', 'Get it done with you', `${ai()}, Liftoff’s coding agent, does the steps in a private cloud sandbox, asks before anything that costs money or goes live, and hands back a pull request.`),
        how('shield', 'Prove', 'Know it works', 'Real checks against your live services, a test purchase in Liftoff’s own browser, and a launch report you can share.')),
      obActs(
        obNext(state.apps.length ? 'Pick an app' : 'Add your first app', () => obGo(1)),
        h('button', { class: 'btn quiet big', type: 'button', onclick: () => obDone() }, 'Look around first')),
    ];
  }

  // 2. Add an app, then see what the free scan found.
  function obImport(name, run) {
    if (C.busy) return;
    C.ob.importing = name || 'your app';
    render();
    const before = new Set(state.apps.map((a) => a.slug));
    busy(null, async () => {
      try {
        const app = await run();
        if (!app) return;
        await refresh(true);
        C.ob.slug = app.slug;
        if (!before.has(app.slug)) C.ob.arrived = app.slug;
        obSave();
      } finally {
        C.ob.importing = null;
        render();
      }
    });
  }

  function obLinkForm(title) {
    return h('form', { class: 'ob-link', onsubmit: (e) => {
      e.preventDefault();
      const f = e.currentTarget.elements;
      const url = f.url.value.trim();
      const name = url.replace(/\.git$/, '').replace(/\/+$/, '').split('/').pop();
      obImport(name, () => importRepo(url, f.ref.value.trim()));
    } },
    title ? h('div', { class: 'ob-or small' }, title) : null,
    h('div', { class: 'ob-link-row' },
      repoField(),
      h('input', { class: 'in ref', name: 'ref', type: 'text', placeholder: 'Branch (optional)', 'aria-label': 'Branch (optional)' }),
      h('button', { class: 'btn primary', type: 'submit', 'aria-label': 'Import this repository' }, 'Import')));
  }

  function obRepos() {
    loadRepos();
    const ob = C.ob;
    if (!canListRepos() || C.reposFailed) {
      return h('section', { class: 'card ob-panel', key: 'link' }, h('div', { class: 'card-pad' },
        obLinkForm(),
        canConnectGitHub() && !C.reposFailed
          ? h('div', { class: 'ob-connect' }, h('p', { class: 'small' }, 'Public repositories import as they are. Connect GitHub to pick yours, import private ones and get pull requests.'), connectGitHubBtn('#!welcome'))
          : h('p', { class: 'small' }, C.reposFailed ? 'Couldn’t list your repositories just now. Paste a link instead.' : 'Public repositories import as they are. For a private one, sign in with GitHub or add a GitHub token under Accounts first.')));
    }
    if (!C.repos) {
      return h('section', { class: 'card ob-panel', key: 'loading', 'aria-busy': 'true' },
        h('div', { class: 'repo-list' }, [0, 1, 2, 3].map((i) => h('div', { class: 'repo-row sk', key: `sk${i}` }, h('span', { class: 'sk-tile' }), h('span', { class: 'sk-line' }), h('span', { class: 'sk-btn' })))));
    }
    const q = ob.q.trim().toLowerCase();
    const hits = C.repos.filter((r) => !q || r.fullName.toLowerCase().includes(q) || (r.description || '').toLowerCase().includes(q));
    const shown = hits.slice(0, 6);
    return h('section', { class: 'card ob-panel', key: 'repos' },
      h('label', { class: 'repo-search' }, icon('search'),
        h('input', { type: 'search', value: ob.q, placeholder: `Search ${Board.plural(C.repos.length, 'repository', 'repositories')}`, 'aria-label': 'Search your repositories', oninput: (e) => { ob.q = e.currentTarget.value; repaint(); } })),
      h('div', { class: 'repo-list rows' }, shown.length
        ? shown.map((r) => h('div', { class: 'repo-row', key: r.fullName },
          h('span', { class: 'tile' }, icon(r.private ? 'lock' : 'github')),
          h('div', { class: 'grow' },
            h('div', { class: 'name' }, h('span', { class: 'own' }, `${r.owner}/`), h('b', {}, r.repo), r.private ? h('span', { class: 'pill sm' }, 'Private') : null),
            h('div', { class: 'small' }, [r.pushedAt ? `Updated ${ago(r.pushedAt)}` : null, r.description].filter(Boolean).join(' · '))),
          h('button', { class: 'btn', type: 'button', 'aria-label': `Import ${r.fullName}`, onclick: () => obImport(r.repo, () => importRepo(r.url)) }, 'Import')))
        : h('div', { class: 'empty-row' }, q ? `No repository matches “${ob.q.trim()}”.` : 'No repositories on your GitHub account yet.')),
      hits.length > shown.length ? h('div', { class: 'repo-more small' }, `Showing ${shown.length} of ${hits.length}. Search to find the rest.`) : null,
      h('div', { class: 'ob-link-wrap' }, obLinkForm('Or paste a link to any public repository')));
  }

  function obZip() {
    const pick = (f) => {
      if (!f) return;
      if (!/\.zip$/i.test(f.name)) return toast('Choose a .zip file', { bad: true });
      obImport(f.name.replace(/\.zip$/i, ''), () => importZip(f));
    };
    return h('section', { class: 'card ob-panel', key: 'zip' }, h('div', { class: 'card-pad' },
      h('label', {
        class: 'drop',
        ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); },
        ondragleave: (e) => e.currentTarget.classList.remove('over'),
        ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); pick(e.dataTransfer.files[0]); },
      },
      h('span', { class: 'drop-icon' }, icon('upload')),
      h('span', { class: 'drop-title' }, 'Choose a .zip of your app, or drop it here'),
      h('span', { class: 'small' }, `Up to ${C.me?.limits.uploadMb || 50} MB. Leave out node_modules and build output.`),
      h('input', { type: 'file', accept: '.zip,application/zip', 'aria-label': 'Zip of your app', onchange: (e) => pick(e.currentTarget.files[0]) })),
      h('p', { class: 'small' }, 'Changes come back as a patch and an updated zip, since there’s no repository to open a pull request on.')));
  }

  function obScanning(name) {
    return [
      obHead(`Reading ${name}…`, 'Usually under a minute. Liftoff copies the code into a private folder and scans it there.'),
      h('section', { class: 'card ob-panel ob-scan', role: 'status' },
        h('ul', { class: 'scan-lines' }, ['Copying the code', 'Working out the stack and platforms', 'Running the App Store pre-scan', 'Looking for leaked keys', 'Running the security checks'].map((t) => h('li', { key: t }, h('span', { class: 'st', 'aria-hidden': 'true' }), t)))),
    ];
  }

  function obScanned(app) {
    const failing = app.cloud?.scan?.failing || [];
    const p = pctOf(app);
    const num = (n, label, alert) => h('div', { class: 'ob-num' + (alert ? ' alert' : '') }, h('b', {}, String(n)), h('span', {}, label));
    return [
      obHead(`${app.name} is in`, 'Here’s what the free scan found. All of it is on the app’s page too.'),
      h('section', { class: 'card ob-panel ob-result' },
        h('div', { class: 'ob-result-top' },
          Board.avatar(app, true),
          h('div', { class: 'grow' },
            h('div', { class: 'nm' }, app.name),
            h('div', { class: 'small' }, [`${app.platforms.map((x) => Board.PLATFORM[x] || x).join(', ')} app`, app.framework].filter(Boolean).join(' · '))),
          h('div', { class: 'ring', style: { '--p': p }, title: 'Release readiness' }, h('b', {}, `${p}%`))),
        h('div', { class: 'ob-nums' },
          num(app.stepsTotal - app.stepsDone, 'launch steps to go'),
          num(app.blockingTasks, 'blocking release', app.blockingTasks > 0),
          num(failing.length, 'found in your code', failing.length > 0)),
        failing.length
          ? h('ul', { class: 'ob-found' }, failing.slice(0, 3).map((f) => {
            const item = app.checklist.find((c) => c.id === f.id);
            return h('li', { key: f.id }, icon('x'), h('div', {}, h('b', {}, problemTitle(item, f.id)), f.detail ? h('div', { class: 'small' }, f.detail) : null));
          }), failing.length > 3 ? h('li', { class: 'more small', key: 'more' }, `and ${failing.length - 3} more`) : null)
          : h('div', { class: 'empty-row' }, icon('checkCircle'), 'Nothing in the code needs fixing first.'),
        // What the app does: the steps, to-dos and checks above follow it.
        app.profile ? h('div', { class: 'ob-does' },
          h('div', { class: 'ob-does-head' }, h('b', {}, `What ${app.name} does`), h('span', { class: 'pill sm' }, app.profile.sizeLabel)),
          h('p', { class: 'small' }, `Liftoff read this from the code${app.profile.looksLike ? `: it looks like ${app.profile.looksLike}` : ''}. It suggests an answer for each. Pick Yes or No.`),
          Board.audienceChoice(app),
          Board.featureSwitches(app)) : null),
      obActs(
        obNext('Continue', () => {
          // Going on from here means what the app does looks right, once
          // every suggestion has an answer. Until then the Launch tab asks.
          if (app.profile && !app.profile.confirmedAt && !Board.unanswered(app.profile)) post(`/api/apps/${encodeURIComponent(app.slug)}/profile`, { confirm: true }).catch(() => {});
          obGo(2);
        }),
        h('button', { class: 'btn quiet big', type: 'button', onclick: () => { C.ob.slug = null; obSave(); render(); } }, 'Use a different app')),
    ];
  }

  function obAdd(app) {
    const ob = C.ob;
    if (ob.importing) return obScanning(ob.importing);
    if (app) return obScanned(app);
    const tab = (id, ic, label) => h('button', { class: 'seg-btn' + (ob.src === id ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': String(ob.src === id), onclick: () => { ob.src = id; render(); } }, icon(ic), label);
    return [
      obHead('Add your app', 'Pick a repository or upload a zip. Liftoff reads the code, works out the stack, and checks it for store problems and leaked keys. Nothing in your code changes until you start a run.'),
      h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Where your code is' }, tab('github', 'github', 'GitHub'), tab('zip', 'upload', 'Upload a zip')),
      ob.src === 'zip' ? obZip() : obRepos(),
      state.apps.length ? h('div', { class: 'ob-have' }, h('span', { class: 'small' }, 'Or carry on with one you already added'),
        h('div', { class: 'row' }, state.apps.slice(0, 4).map((a) => h('button', { class: 'chip', key: a.slug, type: 'button', onclick: () => { ob.slug = a.slug; obGo(2); } }, Board.avatar(a), h('span', {}, a.name))))) : null,
      obActs(obBack(0)),
    ];
  }

  // 3. The services this app's steps use.
  function obKeys(app) {
    const list = app.accounts || [];
    const done = list.filter((a) => a.connected).length;
    return [
      obHead(`Connect what ${app.name} uses`, 'Add a key once and every app you add can use it. Keys are encrypted on the server, and the cloud sandbox only ever sees a placeholder that turns into the real key on its way to that service.'),
      h('section', { class: 'card ob-panel' },
        h('div', { class: 'card-head' }, h('h2', {}, 'Services for this app'), h('span', { class: 'count' }, `${done}/${list.length}`), h('span', { class: 'end sub' }, 'All optional for now')),
        h('div', { class: 'card-body rows' }, list.length ? list.map((a) => h('div', { class: 'line', key: a.id },
          Board.serviceTile(a),
          h('div', { class: 'grow' }, h('div', { class: 'name' }, a.label), h('div', { class: 'small' }, a.connected && !a.via ? `Connected ${a.connectedAt ? ago(a.connectedAt) : ''}`.trim() : a.note)),
          accountAction(a))) : h('div', { class: 'empty-row' }, icon('checkCircle'), 'This app doesn’t need any service keys.'))),
      h('p', { class: 'ob-note small' }, icon('clock'), `No keys handy? Skip this. ${ai()} asks for one when a step needs it, and they all live under Accounts.`),
      h('p', { class: 'ob-note small' }, icon('plus'), `Using something that isn’t listed? `, h('button', { class: 'link', type: 'button', onclick: () => customDialog() }, 'Add your own service'), ` and ${ai()} follows its docs.`),
      obActs(obNext('Continue', () => obGo(3)), obBack(1)),
    ];
  }

  // 4. Free, Watch and the Launch Pass.
  function obPlans(app) {
    const p = app.cloud?.pass;
    // The price shows wherever someone would pay it: not on a free account or an app that has its pass.
    const priced = !!p?.enabled && !p.free && !p.pass && !!p.price?.usd;
    // Watch, the small monthly plan, when this server offers it.
    const watchUsd = p?.enabled ? p.watch?.usd : p?.off?.watchUsd;
    const watchPriced = !!p?.enabled && !p.free && !!watchUsd;
    const list = (items) => h('ul', { class: 'pass-list' }, items.map((x) => h('li', { key: x }, icon('check'), h('span', {}, x))));
    // Payments off: what's true of runs today (lib/guard.mjs pilotFor).
    const runs = C.me?.pilot?.you;
    const status = !p?.enabled && runs === 'closed' ? h('span', { class: 'small' }, `Not on sale yet. Runs with ${ai()} open once payments are on. The purchase test and reports are free until then.`)
      : !p?.enabled && runs === 'beta' ? h('span', { class: 'small' }, `Not on sale yet. Runs with ${ai()} are in a free beta, with a small share for each person. The purchase test and reports are free too.`)
      : !p || !p.enabled ? h('span', { class: 'pill good' }, icon('check'), 'Free for now')
      : p.free ? h('span', { class: 'pill good' }, icon('check'), 'Included with your account')
        : p.pass ? h('span', { class: 'pill good' }, icon('check'), `Active for ${app.name}`)
          : h('span', { class: 'small' }, `Get it on ${app.name}’s page when you’re ready to launch.`);
    return [
      obHead('What’s free, and what you pay for', `Everything that shows where your app stands is free, for every app.${watchUsd ? ` Watch keeps checking it every day${watchPriced ? ` for ${usd0(watchUsd)} a month` : ''}.` : ''} The Launch Pass is for launch day: ${priced ? `${usd0(p.price.usd)}, paid once per app` : 'one payment per app'}.`),
      h('div', { class: `ob-plans${watchUsd ? ' n3' : ''}` },
        h('section', { class: 'card ob-plan' },
          h('div', { class: 'plan-top' }, h('h2', {}, 'Free'), h('span', { class: 'pill sm' }, 'Every app')),
          h('p', { class: 'small' }, watchUsd ? 'See exactly what’s left, as often as you like.' : 'See exactly what’s left, and keep an eye on it after launch.'),
          list(['The scan: stack, platforms, store rules and leaked keys', 'A launch score and the list of what’s left', 'Verify: real checks against your live services', 'Pulse: sign-ups, revenue and crashes in one place']),
          h('div', { class: 'plan-foot' }, h('span', { class: 'pill good' }, icon('check'), 'On now'))),
        watchUsd ? h('section', { class: 'card ob-plan' },
          h('div', { class: 'plan-top' }, h('h2', {}, 'Watch'), watchPriced ? h('span', { class: 'plan-price' }, h('b', {}, usd0(watchUsd)), h('span', {}, ' a month')) : h('span', { class: 'pill sm' }, 'Monthly')),
          h('p', { class: 'small' }, 'Apps change every week. Liftoff keeps checking yours.'),
          list(['Every check again each day, leaked keys included', 'The live site every few minutes', 'Alerts in Slack or Discord when something breaks', 'Cancel any time']),
          h('div', { class: 'plan-foot' }, !p?.enabled ? h('span', { class: 'pill good' }, icon('check'), 'Free for now')
            : p.free ? h('span', { class: 'pill good' }, icon('check'), 'Included with your account')
              : h('span', { class: 'small' }, 'Start it on the Plan tab once the app is live.'))) : null,
        h('section', { class: 'card ob-plan pass' },
          h('div', { class: 'plan-top' }, h('h2', {}, 'Launch Pass'), priced ? h('span', { class: 'plan-price' }, h('b', {}, usd0(p.price.usd)), h('span', {}, watchUsd ? ' once' : ' once, for this app')) : h('span', { class: 'pill sm' }, 'Per app')),
          h('p', { class: 'small' }, `${ai()} does the launch with you, then Liftoff proves it works.`),
          list([`${ai()} does the launch steps in a private cloud sandbox`, 'Changes come back as a pull request, or a patch for zips',
            ...(p?.includes ? p.includes.slice(1) : ['A real test purchase in Liftoff’s own browser, with screenshots', 'A launch report and the “Launch certified” badge']),
            p?.enabled && p.price?.tokens ? passTokens(p.price) : null].filter(Boolean)),
          p?.later ? h('p', { class: 'small pass-later' }, p.later) : null,
          h('div', { class: 'plan-foot' }, status),
          priced ? agree('Buying it, you agree to') : null)),
      obActs(obNext(`Open ${app.name}`, () => obDone(app.slug)), obBack(2)),
    ];
  }

  function welcomeView() {
    const ob = C.ob;
    const app = ob.slug ? appOf(ob.slug) : null;
    if (state.lastSync) {
      // The app was deleted since: pick again.
      if (ob.slug && !app) { ob.slug = null; obSave(); }
      if (ob.step > 1 && !ob.slug) ob.step = 1;
    }
    const body = ob.step === 0 ? obHello()
      : ob.step === 1 ? obAdd(app)
        : !app ? h('div', { class: 'ob-head' }, h('p', {}, 'Loading…'))
          : ob.step === 2 ? obKeys(app) : obPlans(app);
    return [obTop(), h('div', { class: 'ob-step' + (ob.hello && ob.step === 0 ? ' hello' : ''), key: `step-${ob.step}-${ob.importing ? 'scan' : app ? 'app' : 'pick'}` }, body)];
  }

  function tourCard() {
    return h('section', { class: 'card narrow' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Getting started')),
      h('div', { class: 'card-body rows' },
        h('div', { class: 'line' },
          h('span', { class: 'tile' }, icon('rocket')),
          h('div', { class: 'grow' }, h('div', { class: 'name' }, 'Welcome tour'), h('div', { class: 'small' }, 'Add an app, connect the services it uses, and see what’s free, in four short steps.')),
          h('button', { class: 'btn', type: 'button', onclick: () => obStart(true) }, 'Start tour'))));
  }

  // ---------- accounts ----------

  function keyDialog(a) {
    const mark = Board.logo(a.id);
    const big = (f) => f === 'APP_STORE_CONNECT_KEY' || f.endsWith('_JSON');
    const dlg = h('dialog', { class: 'modal', 'aria-label': `Connect ${a.label}` });
    // A key that can't be right is said here: a toast would sit behind the dialog.
    const err = h('div', { class: 'note-box bad', role: 'alert', hidden: true });
    const form = h('form', { onsubmit: (e) => {
      e.preventDefault();
      const values = Object.fromEntries(a.fields.map((f) => [f, String(new FormData(e.currentTarget).get(f) || '')]));
      err.hidden = true;
      busy(e.submitter, async () => {
        try {
          state.accounts = await post(`/api/accounts/${a.id}`, { values });
        } catch (x) {
          err.textContent = x.message;
          err.hidden = false;
          return;
        }
        dlg.close();
        toast(`${a.label} connected`);
        await refresh(true);
      });
    } },
    h('div', { class: 'modal-head' }, mark ? h('span', { class: 'head-tile brand' }, mark) : h('span', { class: 'head-tile' }, icon('key')), h('div', {}, h('h2', {}, `Connect ${a.label}`),
      h('p', { class: 'small' }, `Stored encrypted on the server. ${ai()} never sees the real value: its sandbox gets a placeholder that becomes the key only on the way to `, a.label, '.'))),
    a.fields.map((f) => h('label', { class: 'field' }, h('span', {}, f),
      big(f) ? h('textarea', { name: f, class: 'in', required: true, spellcheck: 'false', placeholder: a.hints?.[f] || '' })
        : h('input', { name: f, type: /ACCOUNT_ID|KEY_ID|ISSUER_ID/.test(f) ? 'text' : 'password', autocomplete: 'off', spellcheck: 'false', required: true, placeholder: a.hints?.[f] || '' }))),
    err,
    a.connect ? h('p', { class: 'small one-click' }, h('span', {}, `Or skip the key: sign in on ${a.label} and approve Liftoff.`), h('a', { class: 'btn', href: connectHref(a) }, icon('external'), `Connect with ${a.label}`)) : null,
    a.safer ? h('p', { class: 'small safer' }, icon('shield'), h('span', {}, a.safer)) : null,
    a.url ? h('p', { class: 'small' }, h('a', { href: a.url, target: '_blank', rel: 'noopener' }, `Get a key from ${a.label}`, ' ', icon('external'))) : null,
    h('div', { class: 'acts' }, h('button', { class: 'btn quiet', type: 'button', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Save')));
    dlg.append(form);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  // A service Liftoff doesn't list: a name, what it's for, its docs, where its
  // API answers, and the key. Given `a`, it changes that service (a new key,
  // or how the key is sent); the name stays.
  const CATEGORY_CHOICES = [['payments', 'Payments'], ['auth', 'Sign-in'], ['database', 'Database'], ['hosting', 'Hosting'], ['email', 'Email'], ['analytics', 'Analytics'], ['crashes', 'Crash tracking'], ['other', 'Something else']];
  const SCHEME_CHOICES = [['bearer', 'Bearer token (Authorization: Bearer …)'], ['header', 'A header of its own, like X-API-Key'], ['basic', 'Basic auth, with the key as the password'], ['basic-key', 'Basic auth, with the key as the username'], ['query', 'In the address, like ?api_key=…']];
  const envName = (name) => `${String(name || 'SERVICE').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'SERVICE'}_API_KEY`;

  function customDialog(a = null) {
    const auth = a?.auth || { scheme: 'bearer' };
    const dlg = h('dialog', { class: 'modal wide', 'aria-label': a ? `Change ${a.label}` : 'Add a service Liftoff doesn’t list' });
    const err = h('div', { class: 'note-box bad', role: 'alert', hidden: true });
    const field = (label, control, hint, attrs = {}) => h('label', { class: 'field', ...attrs }, h('span', {}, label), control, hint ? h('span', { class: 'hint' }, hint) : null);
    const select = (name, choices, value) => h('select', { name, class: 'in' }, choices.map(([id, label]) => h('option', { value: id, selected: id === value }, label)));
    const text = (name, { value = '', placeholder = '', type = 'text', required = false, readonly = false } = {}) => h('input', { name, type, value, placeholder, required, readonly, autocomplete: 'off', spellcheck: 'false' });
    const keyName = text('keyName', { value: a?.keyName || '', placeholder: envName(a?.label) });
    // Only the box the chosen way of sending the key needs.
    const extra = {
      header: field('Header name', text('header', { value: auth.header || '', placeholder: 'X-API-Key' }), null, { hidden: auth.scheme !== 'header' }),
      basic: field('Username', text('username', { value: auth.username || '', placeholder: 'api' }), 'What the service’s docs say to send as the username.', { hidden: auth.scheme !== 'basic' }),
      query: field('Parameter name', text('param', { value: auth.param || '', placeholder: 'api_key' }), null, { hidden: auth.scheme !== 'query' }),
    };
    const scheme = select('scheme', SCHEME_CHOICES, auth.scheme);
    scheme.addEventListener('change', () => {
      for (const [id, el] of Object.entries(extra)) el.hidden = scheme.value !== id;
    });
    const name = text('name', { value: a?.label || '', placeholder: 'Creem', required: true, readonly: !!a });
    name.addEventListener('input', () => { keyName.placeholder = envName(name.value); });
    const form = h('form', { onsubmit: (e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const body = Object.fromEntries(['name', 'category', 'docs', 'hosts', 'value', 'scheme', 'header', 'username', 'param', 'keyName', 'test'].map((k) => [k, String(f.get(k) || '').trim()]));
      err.hidden = true;
      busy(e.submitter, async () => {
        try {
          state.accounts = await post('/api/accounts/custom', body);
        } catch (x) {
          err.textContent = x.message;
          err.hidden = false;
          // A problem with how the key is sent is under More options: show it.
          if (/header|username|parameter|key name|test address|sent/i.test(x.message)) more.open = true;
          err.scrollIntoView({ block: 'nearest' });
          return;
        }
        const saved = state.accounts.find((x) => x.custom && x.label.toLowerCase() === body.name.toLowerCase());
        dlg.close();
        toast(saved?.check?.ok ? `${body.name} added. The key works.` : `${body.name} added`);
        await refresh(true);
      });
    } },
    h('div', { class: 'modal-head' }, h('span', { class: 'head-tile' }, icon(a ? 'key' : 'plus')), h('div', {},
      h('h2', {}, a ? `Change ${a.label}` : 'Add a service Liftoff doesn’t list'),
      h('p', { class: 'small' }, `${ai()} reads its docs and calls its API through Liftoff, which adds your key to each request. The key is stored encrypted, goes only to the address you give, and never enters ${ai()}’s sandbox.`))),
    field('Name', name),
    field('What it’s for', select('category', CATEGORY_CHOICES, a?.category || 'payments')),
    field('Link to its API docs', text('docs', { value: a?.docs || '', placeholder: 'https://docs.example.com/api', type: 'url', required: true }), `${ai()} starts reading here.`),
    field('API address', text('hosts', { value: (a?.hosts || []).join(', '), placeholder: 'api.example.com', required: true }), 'Where its API answers. Your key is only ever sent here. Separate more than one with commas.'),
    field(a ? 'Key (paste it again)' : 'Key', h('input', { name: 'value', type: 'password', autocomplete: 'off', spellcheck: 'false', required: true, placeholder: 'Its secret API key' })),
    h('details', { class: 'more' },
      h('summary', {}, icon('chevron'), 'More options'),
      field('How the key is sent', scheme, 'Most APIs use a bearer token. The docs say which.'),
      extra.header, extra.basic, extra.query,
      field('Name in your code', keyName, 'The environment variable your app reads the key from.'),
      field('Test address', text('test', { value: a?.test || '', placeholder: 'https://api.example.com/v1/me', type: 'url' }), 'Optional. An address that needs the key, like the one that returns your account. Liftoff calls it to check the key works.')),
    err,
    h('div', { class: 'acts' }, h('button', { class: 'btn quiet', type: 'button', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, a ? 'Save' : 'Add service')));
    const more = form.querySelector('details.more');
    if (a && auth.scheme !== 'bearer') more.open = true;
    dlg.append(form);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  function customAction(a) {
    const bad = a.check?.ok === false;
    return h('span', { class: 'row' },
      bad ? h('span', { class: 'pill bad', title: a.check.detail }, 'Check the key') : null,
      h('button', { class: 'btn quiet', title: `Change ${a.label}’s key or how it’s sent`, onclick: () => customDialog(a) }, 'Change'),
      h('button', { class: 'btn quiet', title: `Remove ${a.label}`, onclick: (e) => busy(e.currentTarget, async () => {
        if (!confirm(`Remove ${a.label}? Its key is deleted from Liftoff Cloud.`)) return;
        await api(`/api/accounts/${a.id}`, { method: 'DELETE' });
        await refresh(true);
      }) }, 'Remove'));
  }

  // The key-use log (lib/keylog.mjs): every time Liftoff used one of your
  // keys, what for and where it went. Fetched when the Accounts page shows,
  // and again after half a minute.
  const KEYLOG_SHOWN = 5;
  function keyLogCard() {
    const fresh = C.keylogAt && Date.now() - C.keylogAt < 30_000;
    if (!fresh && !C.keylogLoading) {
      C.keylogLoading = true;
      api('/api/me/keylog').then((r) => { C.keylog = r; }).catch(() => { C.keylog = C.keylog || { entries: [], total: 0 }; })
        .finally(() => { C.keylogLoading = false; C.keylogAt = Date.now(); repaint(); });
    }
    const list = C.keylog?.entries || [];
    const shown = Board.state.open['keylog-more'] ? list : list.slice(0, KEYLOG_SHOWN);
    const byId = Object.fromEntries(state.accounts.map((a) => [a.id, a]));
    return h('section', { class: 'card keylog', key: 'key-use' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Key use'), C.keylog?.total ? h('span', { class: 'count' }, C.keylog.total) : null,
        h('span', { class: 'end sub' }, 'Last 90 days')),
      h('div', { class: 'card-body' },
        h('p', { class: 'small own-intro' }, `Each time Liftoff used one of your keys, what for, and where it went. ${ai()}’s sandbox only ever sees a placeholder.`),
        !C.keylog ? h('div', { class: 'empty-row' }, 'Loading…')
          : !list.length ? h('div', { class: 'empty-row' }, 'Nothing yet. Each use shows here, starting with the check when you connect a key.')
            : h('div', { class: 'rows' }, shown.map((e, i) => h('div', { class: 'line', key: `${e.at}-${e.account}-${e.key}-${i}` },
              byId[e.account === 'github-signin' ? 'github' : e.account] ? Board.serviceTile(byId[e.account === 'github-signin' ? 'github' : e.account]) : h('span', { class: 'tile' }, icon('key')),
              h('div', { class: 'grow' },
                h('div', { class: 'name' }, e.label, h('code', { class: 'key-name' }, e.key)),
                h('div', { class: 'small' }, e.said, e.count > 1 ? ` · ${e.count} times` : null, e.hosts?.length ? [' · ', h('span', { class: 'mono' }, e.hosts.join(', '))] : null)),
              h('span', { class: 'small when', title: e.count > 1 ? `${new Date(e.first).toLocaleString()} to ${new Date(e.at).toLocaleString()}` : new Date(e.at).toLocaleString() }, ago(e.at))))),
        list.length > KEYLOG_SHOWN ? Board.moreButton('keylog-more', list.length - KEYLOG_SHOWN) : null));
  }

  // The Accounts page's card for services Liftoff doesn't list.
  function customCard() {
    const own = state.accounts.filter((a) => a.custom);
    return h('section', { class: 'card', key: 'own-services' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Your own services'), own.length ? h('span', { class: 'count' }, own.length) : null),
      h('div', { class: 'card-body' },
        h('p', { class: 'small own-intro' }, `Use something Liftoff doesn’t list? Add it with a link to its API docs. ${ai()} reads the docs and uses it like any other service, and Liftoff adds your key to each call.`),
        h('button', { class: 'btn', type: 'button', onclick: () => customDialog() }, icon('plus'), 'Add a service')));
  }

  // One-click connect (lib/connect.mjs): off to the service, back to this same view.
  const connectHref = (a) => `${a.connect.start}?next=${encodeURIComponent(location.hash || '#accounts')}`;

  // GitHub turned down every token Liftoff has (lib/github-auth.mjs). Signing
  // in again gives Liftoff a new one and comes back to this same view.
  const signInAgainHref = () => `/auth/github${location.hash ? `?next=${encodeURIComponent(location.hash)}` : ''}`;
  const canSignInAgain = () => !!(C.me?.github.oauth && C.me.github.signedIn);
  // Signed in with Google, Apple or email (lib/signin.mjs): GitHub can join
  // the account, and comes back to this same view.
  const canConnectGitHub = () => !!(C.me?.github.oauth && !C.me.github.signedIn && C.me.user.via !== 'local');
  const connectGitHubHref = (back) => `/auth/github?next=${encodeURIComponent(back || location.hash || '#!settings')}`;
  const connectGitHubBtn = (back, cls = 'btn') => h('a', { class: cls, href: connectGitHubHref(back) }, icon('github'), 'Connect GitHub');
  function githubNotice() {
    const p = C.me?.github.problem;
    if (!p) return null;
    const signin = p === 'signin' && canSignInAgain();
    return h('div', { class: 'note-box warn gh-notice', role: 'status', key: 'gh-notice' },
      icon('github'),
      h('span', { class: 'grow' }, signin
        ? 'GitHub stopped accepting Liftoff’s access to your account, so Liftoff can’t fetch your code or open pull requests. Sign in to GitHub again to fix it.'
        : 'GitHub turned down the token you added under Accounts, so Liftoff can’t fetch your code or open pull requests. Add a new token to fix it.'),
      signin
        ? h('a', { class: 'btn sm', href: signInAgainHref() }, icon('github'), 'Sign in to GitHub again')
        : h('button', { class: 'btn sm', type: 'button', onclick: () => go('accounts') }, icon('key'), 'Add a new token'));
  }

  function accountAction(a) {
    if (a.custom) return customAction(a);
    // GitHub through your sign-in: nothing to disconnect here, but a token can take its place.
    if (a.via === 'signin' && a.refused) {
      return h('span', { class: 'row' },
        h('button', { class: 'btn quiet', type: 'button', 'aria-label': `Use a ${a.label} token instead`, onclick: () => keyDialog(a) }, 'Use a token'),
        canSignInAgain() ? h('a', { class: 'btn', href: signInAgainHref(), 'aria-label': 'Sign in to GitHub again' }, icon('github'), 'Sign in again') : null);
    }
    if (a.via === 'signin') {
      return h('span', { class: 'row' },
        a.workflow === false && canSignInAgain() ? h('a', { class: 'btn', href: signInAgainHref(), title: `Sign in again so ${ai()} can add CI workflows to its pull requests` }, icon('github'), 'Sign in again')
          : h('span', { class: 'pill good' }, icon('check'), 'Connected'),
        h('button', { class: 'btn quiet', title: 'Use a GitHub token instead of your sign-in', 'aria-label': `Use a ${a.label} token instead`, onclick: () => keyDialog(a) }, 'Use a token'));
    }
    if (a.connected) {
      return h('span', { class: 'row' },
        h('span', { class: 'pill good' }, icon('check'), 'Connected'),
        h('button', { class: 'btn quiet', title: `Disconnect ${a.label}`, 'aria-label': `Disconnect ${a.label}`, onclick: (e) => busy(e.currentTarget, async () => {
          if (!confirm(a.source === 'oauth'
            ? `Disconnect ${a.label}? Liftoff deletes its access here. To take it back on ${a.label}’s side too, remove Liftoff Cloud in ${a.label}’s settings.`
            : `Disconnect ${a.label}? Its key is deleted from Liftoff Cloud.`)) return;
          await api(`/api/accounts/${a.id}`, { method: 'DELETE' });
          await refresh(true);
        }) }, 'Disconnect'));
    }
    if (a.connect) {
      return h('span', { class: 'row' },
        h('button', { class: 'btn quiet', type: 'button', 'aria-label': `Paste a ${a.label} key instead`, onclick: () => keyDialog(a) }, 'Use a key'),
        h('a', { class: 'btn', href: connectHref(a), 'aria-label': `Connect ${a.label}: sign in on ${a.label}` }, icon('external'), 'Connect'));
    }
    return h('button', { class: 'btn', 'aria-label': `Connect ${a.label}`, onclick: () => keyDialog(a) }, icon('key'), 'Connect');
  }

  // ---------- account settings ----------

  const THEMES = [
    { id: 'system', label: 'Match device', icon: 'monitor' },
    { id: 'light', label: 'Light', icon: 'sun' },
    { id: 'dark', label: 'Dark', icon: 'moon' },
  ];
  const longDate = (iso) => (iso ? new Date(iso).toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' }) : '');
  const meAvatar = (u, cls = '') => (u.avatar ? h('img', { class: `pic ${cls}`, src: u.avatar, alt: '' }) : h('span', { class: `pic ph ${cls}`, 'aria-hidden': 'true' }, (u.login || '?')[0].toUpperCase()));
  const hasOpenRun = () => state.apps.some((a) => a.cloud?.run && OPEN.has(a.cloud.run.status));

  async function savePrefs(change, done) {
    try {
      const r = await post('/api/me/prefs', change);
      if (C.me) Object.assign(C.me, { prefs: r.prefs, tiers: r.tiers });
      if (done) toast(done);
    } catch (e) {
      toast(e.message, { bad: true });
    }
    repaint();
  }

  // A small drawing of the app in that theme.
  function themePreview(kind) {
    const one = (k) => h('span', { class: `prev ${k}` },
      h('span', { class: 'prev-side' }, h('span', { class: 'prev-mark' }), h('span', { class: 'prev-line' }), h('span', { class: 'prev-line short' }), h('span', { class: 'prev-line' })),
      h('span', { class: 'prev-main' }, h('span', { class: 'prev-title' }), h('span', { class: 'prev-card' }), h('span', { class: 'prev-card' }, h('span', { class: 'prev-btn' }))));
    return kind === 'system' ? h('span', { class: 'prev-split' }, one('light'), one('dark')) : one(kind);
  }

  function appearanceCard() {
    const now = window.LiftoffTheme?.get() || 'system';
    return h('section', { class: 'card narrow' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Appearance'), h('span', { class: 'end sub' }, 'Saved to your account')),
      h('div', { class: 'card-body' },
        h('div', { class: 'theme-opts', role: 'radiogroup', 'aria-label': 'Theme' }, THEMES.map((t) => h('label', { class: 'theme-opt spot' + (now === t.id ? ' on' : ''), key: t.id },
          h('input', { type: 'radio', name: 'theme', value: t.id, checked: now === t.id, onchange: () => Board.setTheme(t.id) }),
          themePreview(t.id),
          h('span', { class: 'cap' }, icon(t.icon), h('span', {}, t.label), h('span', { class: 'tick', 'aria-hidden': 'true' }))))),
        h('p', { class: 'small tip' }, now === 'system'
          ? 'Follows your phone or computer: light when it’s set to light, dark when it’s set to dark.'
          : 'The sun and moon button at the top of each page switches it too.'),
        celebrationsPref()));
  }

  // Celebrations on or off, kept on this device (moments.js). Admins can play each one.
  function celebrationsPref() {
    const M = moments();
    if (!M) return null;
    const on = M.enabled();
    const sample = state.apps.find((a) => a.slug === C.slug) || state.apps[0] || { slug: 'your-app', name: 'Your app' };
    const play = (fn) => (e) => {
      e.currentTarget.blur();
      fn();
    };
    return h('div', { class: 'mo-pref' },
      h('button', { class: 'feat' + (on ? ' on' : ''), type: 'button', role: 'switch', 'aria-checked': String(on), onclick: () => { M.setEnabled(!on); render(); } },
        h('span', { class: 'sw', 'aria-hidden': 'true' }),
        h('span', { class: 'ft' }, h('b', {}, 'Celebrations'),
          h('span', { class: 'small' }, `A few seconds of animation when you get a Launch Pass or Pro, add an app, or an app is Launch certified. ${reduced() ? 'Your device asks for less motion, so they show as still pictures.' : 'Click or press Esc to skip one.'} Saved on this device.`))),
      C.me?.admin ? h('div', { class: 'mo-try' }, h('span', { class: 'small' }, 'Play one:'),
        h('button', { class: 'btn', type: 'button', onclick: play(() => celebratePaid('pass', sample, true)) }, 'Launch Pass'),
        h('button', { class: 'btn', type: 'button', onclick: play(() => celebratePaid('pro', sample, true)) }, 'Pro'),
        h('button', { class: 'btn', type: 'button', onclick: play(() => celebrateCertified(sample, { score: 100 }, true)) }, 'Launch certified'),
        h('button', { class: 'btn', type: 'button', onclick: () => obStart(true) }, 'Welcome')) : null);
  }

  // How someone signs in (lib/signin.mjs), as the profile card names it.
  const WAY = { github: 'GitHub', google: 'Google', apple: 'Apple', email: 'Email code' };
  function profileCard(me) {
    const u = me.user;
    const github = u.via === 'github';
    const local = u.via === 'local';
    const ways = (u.methods || []).filter((m) => m !== 'email' || me.signin?.email || u.via === 'email');
    const about = local ? 'This is the local developer account, for running Liftoff Cloud on your own machine.'
      : github ? (u.methods || []).length > 1 ? 'You can sign in with any of these. Your GitHub username is your Liftoff name.' : 'Your name and picture come from GitHub and update each time you sign in.'
        : u.via === 'google' ? 'Your name and picture come from Google and update each time you sign in.'
          : u.via === 'apple' ? 'You sign in with your Apple Account.'
            : 'You sign in with a code sent to your email.';
    return h('section', { class: 'card narrow profile' },
      meAvatar(u, 'lg'),
      h('div', { class: 'grow' },
        h('h2', {}, u.name || u.login),
        h('div', { class: 'meta' },
          github ? h('span', {}, `@${u.login}`) : u.email && u.name ? h('span', {}, u.email) : null,
          local ? h('span', { class: 'pill sm' }, icon('terminal'), 'Signed in on this machine')
            : ways.map((m) => h('span', { class: 'pill sm', key: m }, m === 'github' ? icon('github') : null, `${WAY[m]} sign-in`)),
          u.createdAt ? h('span', {}, `Joined ${longDate(u.createdAt)}`) : null,
          h('span', {}, Board.plural(state.apps.length, 'app'))),
        h('p', { class: 'small' }, about)),
      github ? h('a', { class: 'btn quiet', href: `https://github.com/${encodeURIComponent(u.login)}`, target: '_blank', rel: 'noopener' }, 'GitHub profile', icon('external')) : null);
  }

  function runsCard(me) {
    const choice = me.tiers.default;
    return h('section', { class: 'card narrow' },
      h('div', { class: 'card-head' }, h('h2', {}, `Runs with ${ai()}`)),
      h('div', { class: 'card-body' },
        tiers().length ? [
          h('div', { class: 'sec-head' }, h('span', { class: 'sec-title' }, 'Default mode')),
          h('div', { class: 'picker models', role: 'radiogroup', 'aria-label': 'Default mode' }, tiers().map((t) => h('label', { class: 'pick spot' + (t.id === choice ? ' on' : ''), key: t.id },
            h('input', { type: 'radio', name: 'default-tier', value: t.id, checked: t.id === choice, onchange: () => { C.tier = null; savePrefs({ tier: t.id }, `New runs start in ${t.label}`); } }),
            h('span', { class: 't' }, h('b', {}, t.label), h('span', { class: 'small' }, t.hint))))),
          h('p', { class: 'small' }, 'New runs start in this mode. You can still pick the other one when you start a run.'),
        ] : null,
        h('dl', { class: 'kv' },
          h('div', {}, h('dt', {}, 'Budget per run'), h('dd', {}, tok(me.limits.runBudgetTokens))),
          h('div', {}, h('dt', {}, 'Runs at once'), h('dd', {}, `Up to ${me.limits.maxRuns}`)),
          h('div', {}, h('dt', {}, `Runs with ${ai()}`), h('dd', {}, me.ai.ok ? h('span', { class: 'pill good sm' }, 'Available') : h('span', { class: 'small', title: me.ai.why }, 'Not available yet')))),
        h('p', { class: 'small powered' }, `${ai()} is Liftoff’s coding agent.${me.help?.on ? ' The helper, at the foot of every page, does things in Liftoff and can start ' + ai() + ' for you.' : ''}`)));
  }

  function connectionsCard(me) {
    const connected = state.accounts.filter((a) => a.connected);
    const gh = me.github;
    const canPr = gh.signedIn && /\brepo\b/.test(gh.scope || '');
    // GitHub stopped taking the sign-in (lib/github-auth.mjs).
    if (gh.signedIn && gh.problem === 'signin') {
      return h('section', { class: 'card narrow' },
        h('div', { class: 'card-head' }, h('h2', {}, 'Connections')),
        h('div', { class: 'card-body rows' },
          h('div', { class: 'line' },
            h('span', { class: 'tile' }, icon('github')),
            h('div', { class: 'grow' }, h('div', { class: 'name' }, 'GitHub'),
              h('div', { class: 'small' }, `Signed in as @${me.user.login}, but GitHub stopped accepting Liftoff’s access. Sign in again to fetch your code and open pull requests.`)),
            gh.oauth ? h('a', { class: 'btn', href: signInAgainHref() }, icon('github'), 'Sign in again') : null)));
    }
    return h('section', { class: 'card narrow' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Connections')),
      h('div', { class: 'card-body rows' },
        h('div', { class: 'line' },
          h('span', { class: 'tile' }, icon('github')),
          h('div', { class: 'grow' }, h('div', { class: 'name' }, 'GitHub'),
            h('div', { class: 'small' }, gh.signedIn ? `Signed in as @${me.user.login}. ${canPr ? 'GitHub calls this full control of your repositories. Liftoff reads them to import your code, and writes only to open branches and pull requests for you to review, add Actions secrets you approve, and post its check on pull requests if you turn that on.' : 'Liftoff can read your public repos.'}${canPr && !/\bworkflow\b/.test(gh.scope || '') && gh.oauth ? ` Sign in again to let ${ai()} add GitHub Actions workflows, like CI, to its pull requests: GitHub turns those down without that permission.` : ''}`
              : gh.token ? 'Using the GitHub token you added under Accounts.'
                : canConnectGitHub() ? 'Not connected. Connect it to import your repos and get pull requests. It joins this account, so you can sign in with either.'
                  : 'Not connected. Public repos still import; add a GitHub token under Accounts for private ones.')),
          // Signed in before Liftoff asked for the workflow permission: GitHub
          // refuses Pilot's pushes to .github/workflows until they sign in again.
          gh.signedIn && canPr && !/\bworkflow\b/.test(gh.scope || '') && gh.oauth ? h('a', { class: 'btn', href: signInAgainHref(), title: `Sign in again so ${ai()} can add CI workflows to its pull requests` }, icon('github'), 'Sign in again')
            : gh.signedIn ? h('a', { class: 'btn quiet', href: 'https://github.com/settings/applications', target: '_blank', rel: 'noopener', title: 'See or take back the access you gave Liftoff Cloud' }, 'Manage on GitHub', icon('external'))
            : canConnectGitHub() ? connectGitHubBtn('#!settings')
              : h('span', { class: 'pill sm' + (gh.token ? ' good' : '') }, gh.token ? 'Token' : 'Not connected')),
        h('div', { class: 'line' },
          h('span', { class: 'tile' }, icon('key')),
          h('div', { class: 'grow' }, h('div', { class: 'name' }, 'Service keys'),
            h('div', { class: 'small' }, connected.length ? `${connected.length} of ${state.accounts.length} connected: ${connected.slice(0, 4).map((a) => a.label).join(', ')}${connected.length > 4 ? ` and ${connected.length - 4} more` : ''}.` : `None of ${state.accounts.length} connected yet. Stripe, hosting, analytics and the rest go here.`)),
          h('button', { class: 'btn', type: 'button', onclick: () => go('accounts') }, 'Manage', icon('arrow')))));
  }

  // Alerts (lib/alerts.mjs): where Liftoff says a watched app broke. A Slack
  // or Discord webhook for now; saving one sends a first message to it.
  function alertsCard(me) {
    const ch = me.alerts?.channel || null;
    const save = (e) => {
      e.preventDefault();
      const url = e.currentTarget.elements.hook.value.trim();
      if (!url) return;
      busy(e.submitter, async () => {
        const r = await post('/api/me/alerts', { url });
        C.me.alerts = r;
        toast(`Connected. Check ${r.channel.label} for Liftoff’s first message.`);
        repaint();
      });
    };
    const test = (e) => busy(e.currentTarget, async () => {
      C.me.alerts = await post('/api/me/alerts/test');
      toast(`Sent a test to ${ch.label}`);
      repaint();
    });
    // The weekly digest (lib/digest.mjs), to the same channel.
    const dg = me.digest;
    const digestOn = (on) => (e) => busy(e.currentTarget, async () => {
      C.me.digest = await post('/api/me/digest', { on });
      toast(on ? 'Weekly digest on' : 'Weekly digest off');
      repaint();
    });
    const digestNow = (e) => busy(e.currentTarget, async () => {
      C.me.digest = await post('/api/me/digest/send');
      toast(`Sent this week’s digest to ${ch.label}`);
      repaint();
    });
    const when = (iso) => new Date(iso).toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' });
    const remove = (e) => busy(e.currentTarget, async () => {
      if (!confirm(`Stop sending alerts to ${ch.label}?`)) return;
      C.me.alerts = await api('/api/me/alerts', { method: 'DELETE' });
      toast('Alerts turned off');
      repaint();
    });
    return h('section', { class: 'card narrow alerts-card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Alerts'), h('span', { class: 'end sub' }, ch ? `To ${ch.label}` : 'Off')),
      h('div', { class: 'card-body' },
        h('p', { class: 'small' }, 'When Liftoff is watching an app and something breaks (the site goes down, a check stops passing, a certificate or domain is about to run out), it tells you here, and again when it’s fixed.'),
        ch ? [
          h('div', { class: 'line' },
            h('span', { class: 'tile' }, icon('activity')),
            h('div', { class: 'grow' }, h('div', { class: 'name' }, `${ch.label} webhook ending in …${ch.hint}`),
              h('div', { class: 'small' }, ch.lastError ? `The last alert didn’t go through: ${ch.lastError}` : ch.lastSentAt ? `Last message ${ago(ch.lastSentAt)}` : `Added ${ago(ch.addedAt)}`)),
            h('button', { class: 'btn', type: 'button', onclick: test }, 'Send a test'),
            h('button', { class: 'btn quiet', type: 'button', onclick: remove }, 'Remove')),
          dg ? h('div', { class: 'line digest-line' },
            h('span', { class: 'tile' }, icon('clock')),
            h('div', { class: 'grow' }, h('div', { class: 'name' }, 'Weekly digest'),
              h('div', { class: 'small' }, dg.on ? `Each watched app’s week: uptime, what broke and what was fixed, pull requests and your numbers, with a Fix it link where something’s broken. Next one ${when(dg.next)}.` : 'Off. Alerts still come when something breaks.')),
            dg.on ? h('button', { class: 'btn', type: 'button', onclick: digestNow }, 'Send one now') : null,
            h('button', { class: dg.on ? 'btn quiet' : 'btn', type: 'button', onclick: digestOn(!dg.on) }, dg.on ? 'Turn off' : 'Turn on')) : null,
        ] : h('form', { class: 'alerts-form', onsubmit: save },
          h('label', { class: 'k', for: 'alert-hook' }, 'Slack or Discord webhook'),
          h('div', { class: 'row' },
            h('input', { id: 'alert-hook', name: 'hook', class: 'in grow mono', type: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://hooks.slack.com/services/…' }),
            h('button', { class: 'btn primary', type: 'submit' }, 'Connect')),
          h('p', { class: 'small tip' }, 'In Slack: add the Incoming Webhooks app and pick a channel. In Discord: channel settings, Integrations, New Webhook. Paste the address here; Liftoff sends a first message to check it.'))));
  }

  // Two apps with one name: where each came from (the sidebar and Purchases).
  function appSource(a) {
    const src = a.cloud?.source;
    if (src?.type === 'github') return src.fullName;
    return src?.importedAt ? `zip, ${new Date(src.importedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : 'zip';
  }
  const appLabel = (slug, name) => {
    const a = appOf(slug);
    return a && state.apps.some((o) => o.slug !== slug && o.name === a.name) ? `${name} (${appSource(a)})` : name;
  };

  // What you've bought from Liftoff (lib/billing.mjs purchases): each Launch
  // Pass and Pro plan, with Stripe's receipt. Fetched when settings open.
  const moneyOf = (amount, cur = 'usd') => (amount == null ? '' : new Intl.NumberFormat(undefined, { style: 'currency', currency: String(cur).toUpperCase() }).format(amount / 100));
  function purchasesCard() {
    const fresh = C.buysAt && Date.now() - C.buysAt < 60_000;
    if (!fresh && !C.buysLoading) {
      C.buysLoading = true;
      api('/api/me/purchases').then((r) => { C.buys = r; }).catch(() => { C.buys = C.buys || null; })
        .finally(() => { C.buysLoading = false; C.buysAt = Date.now(); repaint(); });
    }
    const b = C.buys;
    if (!b?.enabled) return null;
    // The tab opens on the click itself, so a pop-up blocker lets it through,
    // and goes to Stripe's receipt once the server has found it.
    const receipt = (x) => (e) => {
      if (C.busy) return;
      const tab = window.open('about:blank', '_blank');
      busy(e.currentTarget, async () => {
        try {
          const { url } = await post('/api/me/purchases/receipt', { payment: x.payment });
          if (!tab) return void (location.href = url);
          tab.opener = null;
          tab.location.href = url;
        } catch (err) {
          tab?.close();
          throw err;
        }
      });
    };
    const billing = (e) => busy(e.currentTarget, async () => {
      const { url } = await post(`/api/apps/${b.billingSlug}/pro/billing`);
      location.href = url;
    });
    const line = (x) => {
      if (x.kind === 'pro') {
        const when = !x.on ? `ended${x.endsAt ? ` ${shortDay(x.endsAt)}` : ''}` : x.endsAt ? `ends ${shortDay(x.endsAt)}` : x.chargesFrom ? `first payment ${shortDay(x.chargesFrom)}` : x.renewsAt ? `renews ${shortDay(x.renewsAt)}` : 'monthly';
        return h('div', { class: 'line', key: `pro-${x.slug}` },
          h('span', { class: 'tile' }, icon('activity')),
          h('div', { class: 'grow' }, h('div', { class: 'name' }, `${x.plan === 'watch' ? 'Watch' : 'Pro'} for ${appLabel(x.slug, x.app)}`), h('div', { class: 'small' }, [`${usd0(x.usd)} a month`, when, x.test ? 'test mode' : null].filter(Boolean).join(' · '))),
          h('span', { class: `pill sm${x.on ? ' good' : ''}` }, x.on ? 'On' : 'Ended'));
      }
      const back = x.back ? (x.back.why === 'dispute' ? (x.back.open ? 'Disputed' : 'Taken back') : x.guarantee ? 'Refunded: guarantee' : 'Refunded') : null;
      const what = x.plan === 'done' ? 'Done for you' : 'Launch Pass';
      return h('div', { class: 'line', key: `pass-${x.payment || x.at}` },
        h('span', { class: 'tile' }, icon(x.plan === 'done' ? 'shield' : 'rocket')),
        h('div', { class: 'grow' }, h('div', { class: 'name' }, `${what} for ${appLabel(x.slug, x.app)}`),
          h('div', { class: 'small' }, [longDate(x.at), moneyOf(x.amount, x.currency), `${tok(x.tokens)} for runs`, x.covered ? `covered a ${x.covered.plan === 'watch' ? 'Watch' : 'Pro'} payment (${usd0(x.covered.usd)})` : null, x.test ? 'test mode' : null].filter(Boolean).join(' · '))),
        back ? h('span', { class: 'pill sm warn' }, back) : null,
        x.receipt ? h('button', { class: 'btn quiet', type: 'button', 'aria-label': `Receipt for ${what} for ${appLabel(x.slug, x.app)}`, onclick: receipt(x) }, 'Receipt', icon('external')) : null);
    };
    return h('section', { class: 'card narrow buys', key: 'purchases' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Purchases'), b.items.length ? h('span', { class: 'count' }, b.items.length) : null),
      h('div', { class: 'card-body' },
        b.items.length ? [h('div', { class: 'rows' }, (Board.state.open['buys-more'] ? b.items : b.items.slice(0, 3)).map(line)),
          b.items.length > 3 ? Board.moreButton('buys-more', b.items.length - 3) : null]
          : h('div', { class: 'empty-row' }, 'Nothing bought yet. A Launch Pass is paid once per app, and nothing renews unless you start Watch or Pro.'),
        h('div', { class: 'row buys-foot' },
          h('span', { class: 'small grow' }, `Runs only ever use the tokens on an app’s pass: adding tokens to a paused run never charges your card. Stripe emails a receipt for each payment too.`),
          b.billingSlug ? h('button', { class: 'btn', type: 'button', onclick: billing }, 'Billing', icon('external')) : null)));
  }

  function sessionsCard() {
    return h('section', { class: 'card narrow' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Signing in')),
      h('div', { class: 'card-body rows' },
        h('div', { class: 'line' },
          h('span', { class: 'tile' }, icon('logout')),
          h('div', { class: 'grow' }, h('div', { class: 'name' }, 'This device'), h('div', { class: 'small' }, 'You stay signed in here for 30 days.')),
          h('form', { method: 'post', action: '/auth/logout' }, h('button', { class: 'btn', type: 'submit' }, 'Sign out'))),
        h('div', { class: 'line' },
          h('span', { class: 'tile' }, icon('devices')),
          h('div', { class: 'grow' }, h('div', { class: 'name' }, 'Other devices'), h('div', { class: 'small' }, 'Sign out everywhere else, like a shared or lost computer.')),
          h('button', { class: 'btn', type: 'button', onclick: (e) => busy(e.currentTarget, async () => {
            const r = await post('/api/me/sign-out-others');
            toast(r.ended ? `Signed out of ${Board.plural(r.ended, 'other session')}` : 'You weren’t signed in anywhere else');
          }) }, 'Sign out others'))));
  }

  function deleteDialog() {
    const login = C.me.user.login;
    const n = state.apps.length;
    const dlg = h('dialog', { class: 'modal', 'aria-label': 'Delete your account' });
    const form = h('form', { onsubmit: (e) => {
      e.preventDefault();
      const typed = e.currentTarget.elements.confirm.value;
      busy(e.submitter, async () => {
        const r = await api('/api/me', { method: 'DELETE', body: JSON.stringify({ confirm: typed }) });
        if (!r) return;
        try { sessionStorage.removeItem('lc-run'); } catch {}
        location.href = r.githubRevoked === false ? '/login?deleted=github' : '/login?deleted=1';
      });
    } },
    h('div', { class: 'modal-head' }, h('span', { class: 'head-tile bad' }, icon('trash')), h('div', {}, h('h2', {}, 'Delete your account?'),
      h('p', { class: 'small' }, 'This can’t be undone. Liftoff Cloud deletes:'))),
    h('ul', { class: 'list-tight' },
      h('li', {}, n === 1 ? 'Your app, with its imported code and run history' : n ? `Your ${n} apps, with their imported code and run history` : 'Your apps, imported code and run history'),
      h('li', {}, 'The feedback you sent'),
      h('li', {}, 'The keys you saved for Stripe, hosting and other services, here and in the vault your runs use'),
      h('li', {}, C.me.github.signedIn ? 'Your GitHub sign-in, and the access you gave Liftoff Cloud' : 'Your settings and sign-ins'),
      h('li', {}, 'Any Pro plans, which end now without renewing, and your launch report links')),
    h('p', { class: 'small' }, `Your repositories, pull requests and the services ${ai()} set up stay as they are. So do the anonymous run records Liftoff learns from, which hold your app’s stack and how each step went, but no names, code or keys.`),
    h('label', { class: 'field' }, h('span', {}, 'Type ', h('b', { class: 'mono' }, login), ' to confirm'),
      h('input', { name: 'confirm', type: 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', 'aria-label': `Type ${login} to confirm`,
        oninput: (e) => { e.currentTarget.form.querySelector('.btn.danger-solid').disabled = e.currentTarget.value.trim().toLowerCase() !== login.toLowerCase(); } })),
    h('div', { class: 'acts' }, h('button', { class: 'btn quiet', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { class: 'btn danger-solid', type: 'submit', disabled: true }, icon('trash'), 'Delete account')));
    dlg.append(form);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  function dangerCard() {
    const open = hasOpenRun();
    return h('section', { class: 'card narrow danger-card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Delete account')),
      h('div', { class: 'card-body' },
        h('div', { class: 'line' },
          h('div', { class: 'grow' }, h('div', { class: 'small' }, open
            ? `A run with ${ai()} is still going. Stop it first, then you can delete your account.`
            : 'Removes your apps, run history, saved keys and GitHub access from Liftoff Cloud. Your code and services stay as they are.')),
          h('button', { class: 'btn danger', type: 'button', disabled: open, onclick: deleteDialog }, icon('trash'), 'Delete account…'))));
  }

  function settingsView() {
    const head = h('div', { class: 'page-head narrow' }, h('div', {},
      h('h1', {}, 'Account settings'),
      h('p', {}, 'Your profile, how Liftoff Cloud looks, how your runs start, and where alerts go.')));
    if (!C.me) return [head, h('div', { class: 'card narrow empty' }, h('p', {}, 'Loading your settings…'))];
    return [head, profileCard(C.me), appearanceCard(), runsCard(C.me), purchasesCard(), alertsCard(C.me), C.me.admin ? feedbackCard() : null, C.me.admin ? newsCard() : null, C.me.admin ? recordsCard() : null, C.me.legal ? legalCard(C.me.legal) : null, C.me.signinSetup ? signinSetupCard(C.me.signinSetup) : null, C.me.connectSetup ? connectSetupCard(C.me.connectSetup) : null, connectionsCard(C.me), tourCard(), sessionsCard(), dangerCard(),
      h('nav', { class: 'settings-legal narrow small', 'aria-label': 'Legal' }, legalLink('/privacy', 'Privacy Policy'), legalLink('/terms', 'Terms of Service'), legalLink('/refunds', 'Refund Policy'))];
  }

  // An admin's server setup card: one line (its name and how far along it
  // is) until opened, since it's read once while setting the server up.
  function foldCard(id, cls, head, body) {
    const key = `card:${id}`;
    return h('details', { class: `card narrow fold-card ${cls}`, key, open: !!C.open[key], ontoggle: (e) => { C.open[key] = e.currentTarget.open; } },
      h('summary', { class: 'card-head' }, head, h('span', { class: 'end' }, h('span', { class: 'pill sm' }, 'Admin'), icon('chevron', 'chev'))),
      body);
  }

  // Setup steps an admin reads once: folded under one line until opened.
  function setupFold(id, label, ...body) {
    const key = `setup:${id}`;
    return h('details', { class: 'setup-fold', key, open: !!C.open[key], ontoggle: (e) => { C.open[key] = e.currentTarget.open; } },
      h('summary', { class: 'small' }, label, icon('chevron', 'chev')),
      h('div', { class: 'setup-body' }, body));
  }

  // Liftoff's own legal pages (admins only): which details still show as
  // placeholders, and the settings that fill them in.
  function legalCard(legal) {
    const missing = legal.missing || [];
    return foldCard('legal', 'legal-card', [h('h2', {}, 'Legal pages'),
      missing.length ? h('span', { class: `pill sm ${legal.payments ? 'warn' : ''}` }, `${missing.length} to fill in`) : h('span', { class: 'pill sm good' }, 'Filled in')],
      h('div', { class: 'card-body' },
        h('p', { class: 'small' }, 'Liftoff’s privacy policy, terms and refund policy. A plain-language draft, not legal advice: have someone qualified read them before you take real payments.'),
        missing.length ? [
          h('p', { class: `note-box ${legal.payments ? 'warn' : ''}` }, icon('pencil'), h('span', {}, `${missing.length === 1 ? 'One detail still shows' : `${missing.length} details still show`} as a placeholder. Add ${missing.length === 1 ? 'it' : 'them'} in Render, under Environment.`)),
          h('ul', { class: 'legal-missing' }, missing.map((m) => h('li', { key: m.env }, h('b', { class: 'mono' }, m.env), h('span', { class: 'small' }, `${m.label}: ${m.hint}`)))),
        ] : h('p', { class: 'note-box' }, icon('checkCircle'), h('span', {}, 'Every detail is filled in.')),
        h('div', { class: 'row legal-open' }, legalLink('/privacy', 'Privacy'), legalLink('/terms', 'Terms'), legalLink('/refunds', 'Refunds'))));
  }

  // Ways to sign in besides GitHub (admins only, lib/signin.mjs): which are
  // on, and for the rest, where to register and the addresses to give.
  function signinSetupCard(list) {
    const on = list.filter((x) => x.on).length;
    const copyRow = (label, value, what) => h('div', { class: 'small copy-row' }, `${label} `, h('code', { class: 'mono' }, value), h('button', { class: 'btn quiet sm', type: 'button', 'aria-label': `Copy ${what}`, onclick: () => Board.copy(value) }, icon('copy')));
    return foldCard('signin', 'connect-setup', [h('h2', {}, 'Sign-in methods'), h('span', { class: 'count' }, `${on}/${list.length} on`)],
      h('div', { class: 'card-body' },
        h('p', { class: 'small' }, 'GitHub stays the main way in. These show on the sign-in page once their settings are in Render.'),
        h('div', { class: 'rows' }, list.map((x) => h('div', { class: 'line', key: x.id },
          h('span', { class: 'tile' }, icon(x.id === 'email' ? 'mail' : x.id === 'apple' ? 'phone' : 'globe')),
          h('div', { class: 'grow' },
            h('div', { class: 'name' }, x.label, x.on ? h('span', { class: 'pill sm good' }, 'On') : h('span', { class: 'pill sm' }, 'Not set up')),
            x.on ? (x.id === 'email' ? h('div', { class: 'small' }, `${Board.plural(x.today || 0, 'code')} sent today.`) : null) : setupFold(`signin:${x.id}`, 'How to set it up',
              h('div', { class: 'small' }, `Create ${x.kind}: `, h('a', { href: x.register, target: '_blank', rel: 'noopener' }, 'open', ' ', icon('external'))),
              x.origin ? copyRow('Origin', x.origin, `${x.label}'s origin`) : null,
              x.domain ? copyRow('Domain', x.domain, `${x.label}'s domain`) : null,
              x.callback ? copyRow(x.id === 'apple' ? 'Return URL' : 'Callback', x.callback, `${x.label}'s callback address`) : null,
              h('div', { class: 'small' }, 'Then set ', x.env.map((e, i) => [i ? ', ' : '', h('code', { class: 'mono' }, e)])),
              h('div', { class: 'small' }, x.cost))))))));
  }

  // One-click connect (admins only): which services have it, and for the
  // rest, where to register Liftoff and the callback address to give.
  function connectSetupCard(list) {
    const on = list.filter((x) => x.on).length;
    return foldCard('connect', 'connect-setup', [h('h2', {}, 'One-click connect'), h('span', { class: 'count' }, `${on}/${list.length} on`)],
      h('div', { class: 'card-body' },
        h('p', { class: 'small' }, 'People connect these by signing in instead of pasting a key. Register Liftoff with each one (free), give it the callback address, then add its settings in Render.'),
        h('div', { class: 'rows' }, list.map((x) => h('div', { class: 'line', key: x.id },
          Board.serviceTile({ id: x.id, label: x.label }),
          h('div', { class: 'grow' },
            h('div', { class: 'name' }, x.label, x.on ? h('span', { class: 'pill sm good' }, 'On') : h('span', { class: 'pill sm' }, 'Not set up')),
            x.on ? null : setupFold(`connect:${x.id}`, 'How to set it up',
              h('div', { class: 'small' }, `Create ${x.kind}: `, h('a', { href: x.register, target: '_blank', rel: 'noopener' }, 'open', ' ', icon('external'))),
              h('div', { class: 'small copy-row' }, 'Callback ', h('code', { class: 'mono' }, x.callback), h('button', { class: 'btn quiet sm', type: 'button', 'aria-label': `Copy ${x.label}'s callback address`, onclick: () => Board.copy(x.callback) }, icon('copy'))),
              h('div', { class: 'small' }, 'Then set ', x.env.map((e, i) => [i ? ', ' : '', h('code', { class: 'mono' }, e)])))))))));
  }

  // ---------- feedback (lib/feedback.mjs) ----------
  // A message to the person who runs Liftoff. Not Help, which answers by
  // itself, and not Pilot: nothing answers here, a person reads it.

  // What was typed and not sent yet, so closing the dialog by mistake loses nothing.
  const FB = { text: '', email: null };
  function feedbackDialog() {
    if (document.querySelector('dialog.feedback')) return;
    // Taken now: the page behind can change while the dialog is open.
    const where = Board.where?.() || { view: state.view };
    const error = Board.lastError?.() || '';
    const dlg = h('dialog', { class: 'modal feedback', 'aria-label': 'Send feedback' });
    const err = h('div', { class: 'note-box bad', role: 'alert', hidden: true });
    const form = h('form', { onsubmit: (e) => {
      e.preventDefault();
      err.hidden = true;
      busy(e.submitter, async () => {
        try {
          await post('/api/feedback', { text: FB.text, email: FB.email ?? '', where, error });
        } catch (x) {
          err.textContent = x.message;
          err.hidden = false;
          return;
        }
        FB.text = '';
        dlg.close();
        toast('Sent. Thank you!');
        // An admin trying it out sees it land.
        if (C.me?.admin) refresh(true).catch(() => {});
      });
    } },
    h('div', { class: 'modal-head' }, h('span', { class: 'head-tile' }, icon('feedback')), h('div', {}, h('h2', {}, 'Send feedback'),
      h('p', { class: 'small' }, 'Stuck, confused, or missing something? This goes to the person who runs Liftoff.'))),
    h('label', { class: 'field' }, h('span', {}, 'Your message'),
      h('textarea', { class: 'in', name: 'text', required: true, rows: '5', maxlength: '4000', placeholder: 'What were you trying to do, and what happened?', oninput: (e) => { FB.text = e.currentTarget.value; } })),
    h('label', { class: 'field' }, h('span', {}, 'Your email', h('span', { class: 'hint' }, ' (optional, if you’d like a reply)')),
      h('input', { class: 'in', name: 'email', type: 'email', autocomplete: 'email', maxlength: '254', oninput: (e) => { FB.email = e.currentTarget.value; } })),
    err,
    h('p', { class: 'small' }, `Your sign-in name, this page${error ? ', the last error you saw' : ''} and your browser are sent with it.`),
    h('div', { class: 'acts' }, h('button', { class: 'btn quiet', type: 'button', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Send')));
    if (FB.email === null) FB.email = C.me?.user.email || '';
    form.elements.text.value = FB.text;
    form.elements.email.value = FB.email;
    dlg.append(form);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    form.elements.text.focus();
  }
  Board.openFeedback = feedbackDialog;

  async function loadFeedback() {
    if (!C.me?.admin) return;
    try {
      C.feedback = await api('/api/feedback');
      C.feedbackError = null;
    } catch (e) {
      C.feedbackError = e.message;
    }
  }

  const openFeedbackPage = () => {
    go('feedback');
    loadFeedback().then(repaint);
  };
  const unreadWord = (n) => Board.plural(n, 'new message');

  // On an admin's Home: feedback nobody has dealt with yet.
  function feedbackNotice() {
    const n = C.me?.feedback?.unread;
    if (!n || state.view !== 'overview') return null;
    return h('div', { class: 'note-box gh-notice', role: 'status', key: 'fb-notice' }, icon('feedback'),
      h('span', { class: 'grow' }, `${unreadWord(n)} from people using Liftoff.`),
      h('button', { class: 'btn sm', type: 'button', onclick: openFeedbackPage }, 'Read feedback'));
  }

  function feedbackCard() {
    const n = C.me.feedback?.unread || 0;
    return h('section', { class: 'card narrow' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Feedback'), n ? h('span', { class: 'count' }, n) : null, h('span', { class: 'end pill sm' }, 'Admin')),
      h('div', { class: 'card-body' },
        h('div', { class: 'line' },
          h('div', { class: 'grow' }, h('div', { class: 'small' }, `What people send with the Feedback button. ${n ? `${unreadWord(n)}.` : 'Nothing new.'}`)),
          h('button', { class: 'btn', type: 'button', onclick: openFeedbackPage }, 'Open', icon('arrow')))));
  }

  // An admin deals with a message: done, back to new, or deleted.
  function feedbackAct(btn, x, opts, said) {
    busy(btn, async () => {
      C.feedback = await api(`/api/feedback/${encodeURIComponent(x.id)}`, opts);
      if (C.me.feedback) C.me.feedback.unread = C.feedback.unread;
      repaint();
      toast(said);
    });
  }

  function feedbackRow(x) {
    const about = [ago(x.at), x.place, x.browser].filter(Boolean).join(' · ');
    return h('article', { class: 'fb-row', key: x.id },
      h('div', { class: 'fb-head' }, h('b', {}, x.login), h('span', { class: 'small', title: new Date(x.at).toLocaleString() }, about)),
      h('p', { class: 'fb-text' }, x.text),
      x.error ? h('p', { class: 'small' }, `Last error they saw: ${x.error}`) : null,
      h('div', { class: 'row' },
        x.email ? h('a', { class: 'btn sm', href: `mailto:${encodeURIComponent(x.email)}?subject=${encodeURIComponent('Your Liftoff feedback')}` }, icon('mail'), `Reply to ${x.email}`) : h('span', { class: 'small' }, 'No email left'),
        h('button', { class: 'btn sm', type: 'button', onclick: (e) => feedbackAct(e.currentTarget, x, { method: 'POST', body: JSON.stringify({ done: !x.done }) }, x.done ? 'Back to new' : 'Marked done') }, x.done ? 'Mark new' : 'Mark done'),
        h('button', { class: 'btn quiet sm', type: 'button', 'aria-label': `Delete ${x.login}’s message`, onclick: (e) => {
          if (confirm('Delete this message for good?')) feedbackAct(e.currentTarget, x, { method: 'DELETE' }, 'Deleted');
        } }, 'Delete')));
  }

  function feedbackView() {
    const f = C.feedback;
    const head = h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Feedback'),
      h('p', {}, 'What people send with the Feedback button. Only admins see this page.',
        f ? ` ${f.emailTo ? `New messages are also emailed to ${f.emailTo}.` : 'To get them by email too, set up email sign-in and LIFTOFF_FEEDBACK_EMAIL.'}` : null)));
    const only = (text) => [head, h('div', { class: 'card empty' }, h('p', {}, text))];
    if (!C.me) return only('Loading…');
    if (!C.me.admin) return only('This page is only for the admins of this server.');
    if (C.feedbackError && !f) return [head, h('div', { class: 'note-box bad' }, icon('x'), h('span', {}, C.feedbackError))];
    if (!f) return only('Loading the feedback…');
    const fresh = f.items.filter((x) => !x.done);
    const done = f.items.filter((x) => x.done);
    const card = (title, rows, none) => h('section', { class: 'card', key: title },
      h('div', { class: 'card-head' }, h('h2', {}, title), h('span', { class: 'count' }, rows.length)),
      h('div', { class: 'card-body' }, rows.length ? rows.map(feedbackRow) : h('p', { class: 'small' }, none)));
    return [head, card('New', fresh, 'Nothing new.'), done.length ? card('Done', done) : null];
  }

  // ---------- what's new (lib/news.mjs) ----------
  // Updates an admin wrote, in a pop-up everyone sees once on Home, and again
  // from the What's new link in the foot. Admins write them on their own page.

  // One change a line. "Name: what it does" gets its name in bold.
  function newsLine(line) {
    const m = /^([^:]{1,40}):\s+(.+)$/.exec(line);
    return h('li', {}, m ? [h('b', {}, m[1]), h('span', {}, inline(m[2]))] : h('span', {}, inline(line)));
  }
  const newsLines = (x) => h('ul', { class: 'nw-list' }, x.text.split('\n').map((l) => l.trim()).filter(Boolean).map(newsLine));

  function newsDialog(items, { acts, onClose } = {}) {
    const dlg = h('dialog', { class: 'modal news', 'aria-labelledby': 'nw-title' });
    dlg.append(
      h('div', { class: 'modal-head' }, h('span', { class: 'head-tile' }, icon('news')), h('div', {}, h('h2', { id: 'nw-title' }, 'What’s new'),
        h('p', { class: 'small' }, 'Updates to Liftoff'))),
      // Focusable, so a long one scrolls with the keyboard too.
      h('div', { class: 'nw-body', tabindex: '0', role: 'group', 'aria-label': 'Updates' }, items.map((x) => h('section', { class: 'nw-item' },
        h('div', { class: 'nw-top' }, h('h3', {}, x.title), h('span', { class: 'small' }, longDate(x.at))), newsLines(x)))),
      h('div', { class: 'acts' }, acts ? acts(dlg) : h('button', { class: 'btn primary', type: 'button', autofocus: true, onclick: () => dlg.close() }, 'Got it')));
    dlg.addEventListener('close', () => {
      dlg.remove();
      onClose?.();
    });
    document.body.append(dlg);
    dlg.showModal();
  }

  // Shown on this page already: an answer that left the server before the
  // pop-up was closed doesn't open it again.
  const newsShown = new Set();
  function newsPopUp() {
    const items = (C.me?.news?.fresh || []).filter((x) => !newsShown.has(x.id));
    // Only on Home, and never over the welcome tour, another dialog, a
    // celebration, or someone typing.
    if (!items.length || state.view !== 'overview' || !state.lastSync || C.waitPaid || document.hidden) return;
    if (!C.me.prefs?.onboarded && !state.apps.length) return;
    if (document.querySelector('dialog[open], .mo') || document.activeElement?.matches('input, textarea, select')) return;
    for (const x of items) newsShown.add(x.id);
    newsDialog(items, { onClose: () => {
      // Not saved (offline, say): it shows again next time.
      post('/api/news/seen', { id: items[0].id }).catch(() => {});
    } });
  }
  async function openNews() {
    if (document.querySelector('dialog.news')) return;
    const { items } = await api('/api/news');
    if (items.length) newsDialog(items);
  }

  // What's typed in the form, and the update being edited (null: a new one).
  const NW = { id: null, title: '', text: '', touched: false };
  const newsDraft = (x) => Object.assign(NW, { id: x?.id || null, title: x?.title || '', text: x?.text || '', touched: !!x });

  function takeNews(r) {
    C.news = r;
    // Nothing published yet: start from the suggestion.
    if (r.starter && !NW.touched) Object.assign(NW, { title: r.starter.title, text: r.starter.text });
    if (C.me?.news) C.me.news.any = r.items.length > 0;
  }
  async function loadNews() {
    if (!C.me?.admin) return;
    try {
      takeNews(await api('/api/news/all'));
      C.newsError = null;
    } catch (e) {
      C.newsError = e.message;
    }
  }
  const openNewsPage = () => {
    go('news');
    loadNews().then(repaint);
  };

  function newsCard() {
    return h('section', { class: 'card narrow' },
      h('div', { class: 'card-head' }, h('h2', {}, 'What’s new'), h('span', { class: 'end pill sm' }, 'Admin')),
      h('div', { class: 'card-body' },
        h('div', { class: 'line' },
          h('div', { class: 'grow' }, h('div', { class: 'small' }, 'Tell everyone what changed, in a pop-up they see once.')),
          h('button', { class: 'btn', type: 'button', onclick: openNewsPage }, 'Open', icon('arrow')))));
  }

  // The form's button shows the pop-up as people will see it; publishing is a button on that.
  function previewNews(e) {
    e.preventDefault();
    const editing = NW.id;
    const err = h('div', { class: 'note-box bad', role: 'alert', hidden: true });
    const at = C.news?.items.find((x) => x.id === editing)?.at || new Date().toISOString();
    newsDialog([{ title: NW.title, text: NW.text, at }], { acts: (dlg) => [
      err,
      h('button', { class: 'btn quiet', type: 'button', onclick: () => dlg.close() }, 'Keep editing'),
      h('button', { class: 'btn primary', type: 'button', onclick: (ev) => busy(ev.currentTarget, async () => {
        err.hidden = true;
        try {
          takeNews(await post(editing ? `/api/news/${encodeURIComponent(editing)}` : '/api/news', { title: NW.title, text: NW.text }));
        } catch (x) {
          err.textContent = x.message;
          err.hidden = false;
          return;
        }
        newsDraft(null);
        NW.touched = true;
        dlg.close();
        render();
        toast(editing ? 'Saved' : 'Published. People see it next time they open Home.');
      }) }, editing ? 'Save changes' : 'Publish to everyone'),
    ] });
  }

  function newsView() {
    const n = C.news;
    const head = h('div', { class: 'page-head narrow' }, h('div', {}, h('h1', {}, 'What’s new'),
      h('p', {}, 'Updates people see once, in a pop-up on Home. New accounts only get the ones published after they join.')));
    const only = (text) => [head, h('div', { class: 'card narrow empty' }, h('p', {}, text))];
    if (!C.me) return only('Loading…');
    if (!C.me.admin) return only('This page is only for the admins of this server.');
    if (C.newsError && !n) return [head, h('div', { class: 'note-box bad' }, icon('x'), h('span', {}, C.newsError))];
    if (!n) return only('Loading the updates…');
    const set = (k) => (e) => { NW[k] = e.currentTarget.value; NW.touched = true; };
    return [head,
      h('section', { class: 'card narrow', key: `nw-form-${NW.id || 'new'}` },
        h('div', { class: 'card-head' }, h('h2', {}, NW.id ? 'Edit update' : 'New update')),
        h('form', { class: 'card-body nw-form', onsubmit: previewNews },
          h('label', { class: 'field' }, h('span', {}, 'Title'),
            h('input', { class: 'in', type: 'text', required: true, maxlength: '80', value: NW.title, oninput: set('title') })),
          h('label', { class: 'field' }, h('span', {}, 'Changes', h('span', { class: 'hint' }, ' (one per line, like “Feedback: what it does”)')),
            h('textarea', { class: 'in', required: true, rows: '7', maxlength: '2000', oninput: set('text') }, NW.text)),
          h('div', { class: 'acts' },
            NW.id ? h('button', { class: 'btn quiet', type: 'button', onclick: () => { newsDraft(null); render(); } }, 'Cancel') : null,
            h('button', { class: 'btn primary', type: 'submit' }, 'Preview')))),
      h('section', { class: 'card narrow', key: 'nw-out' },
        h('div', { class: 'card-head' }, h('h2', {}, 'Published'), h('span', { class: 'count' }, n.items.length)),
        h('div', { class: 'card-body' }, n.items.length ? n.items.map((x) => h('article', { class: 'nw-row', key: x.id },
          h('div', { class: 'nw-top' }, h('h3', {}, x.title), h('span', { class: 'small', title: new Date(x.at).toLocaleString() }, longDate(x.at))),
          newsLines(x),
          h('div', { class: 'row' },
            h('button', { class: 'btn sm', type: 'button', 'aria-label': `Edit ${x.title}`, onclick: () => { newsDraft(x); render(); scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' }); } }, icon('pencil'), 'Edit'),
            h('button', { class: 'btn quiet sm', type: 'button', 'aria-label': `Delete ${x.title}`, onclick: (e) => {
              if (!confirm('Delete this update? People who haven’t seen it won’t.')) return;
              busy(e.currentTarget, async () => {
                takeNews(await api(`/api/news/${encodeURIComponent(x.id)}`, { method: 'DELETE' }));
                if (NW.id === x.id) newsDraft(null);
                render();
                toast('Deleted');
              });
            } }, 'Delete')))) : h('p', { class: 'small' }, 'Nothing published yet.')))];
  }

  // ---------- run records (admins only) ----------

  async function loadRecords(force = false) {
    if (!C.me?.admin) return;
    if (!force && C.recordsAt && Date.now() - C.recordsAt < 30000) return;
    C.recordsAt = Date.now();
    try {
      C.records = await api('/api/records');
      C.recordsError = null;
    } catch (e) {
      C.recordsError = e.message;
    }
  }

  const openRecords = () => {
    go('records');
    loadRecords(true).then(repaint);
  };

  function recordsCard() {
    return h('section', { class: 'card narrow' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Run records'), h('span', { class: 'end pill sm' }, 'Admin')),
      h('div', { class: 'card-body' },
        h('div', { class: 'line' },
          h('div', { class: 'grow' }, h('div', { class: 'small' }, `How every run on this server went: success rates by stack and step, what a step really costs in dollars, and the notes ${ai()} learns from. No names, code or keys.`)),
          h('button', { class: 'btn', type: 'button', onclick: openRecords }, 'Open', icon('arrow')))));
  }

  const OUTCOME_WORD = { ...RUN_WORD, running: 'Still going' };
  const rate = (n, of) => (of ? `${Math.round((n / of) * 100)}%` : '–');

  function statTile(label, value, hint) {
    return h('div', { class: 'stat spot' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'hint' }, hint));
  }

  // cols: [{ label, cell(row), num }]
  // A long table shows its first rows (most used first) and folds the rest.
  const REC_ROWS = 8;
  function recTable(label, cols, rows) {
    const key = `rec:${label}`;
    const shown = rows.length > REC_ROWS + 2 && !Board.state.open[key] ? rows.slice(0, REC_ROWS) : rows;
    return [h('div', { class: 'table-scroll', role: 'region', 'aria-label': label, tabindex: '0' },
      h('table', { class: 'rec-table' },
        h('thead', {}, h('tr', {}, cols.map((c) => h('th', { scope: 'col', class: c.num ? 'num' : '' }, c.label)))),
        h('tbody', {}, shown.map((r) => h('tr', {}, cols.map((c) => h('td', { class: c.num ? 'num' : '' }, c.cell(r)))))))),
    rows.length > REC_ROWS + 2 ? Board.moreButton(key, rows.length - REC_ROWS) : null];
  }

  function recCard(title, count, body, sub) {
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, title), count != null ? h('span', { class: 'count' }, count) : null, sub ? h('span', { class: 'end sub' }, sub) : null),
      h('div', { class: 'card-body' }, body));
  }

  // ---------- the playbook: notes Pilot left for later launches (lib/playbook.mjs) ----------

  const PROOF = { verified: ['Verify proved it', 'good'], done: ['The step got done', 'warn'] };
  // Waiting first (worked, not decided), then not proven yet, then shared, then hidden.
  const lessonOrder = (l) => (l.state === 'new' ? (l.proof ? 0 : 1) : l.state === 'shared' ? 2 : 3);

  async function decideLesson(btn, l, next) {
    await busy(btn, async () => {
      const res = await post(`/api/records/lessons/${encodeURIComponent(l.id)}`, { state: next });
      if (C.records) C.records.playbook = res.playbook;
      repaint();
      toast(next === 'shared' ? `Shared with apps like it (${l.stack})` : next === 'hidden' ? 'Hidden from every run' : 'Back to waiting');
    });
  }

  function lessonRow(l) {
    const [proofWord, proofTone] = PROOF[l.proof] || ['Not proven yet', ''];
    const say = (label, text) => (text ? h('div', { class: 'small' }, h('b', {}, `${label} `), text) : null);
    const act = (label, next, primary) => h('button', { class: 'btn sm' + (primary ? ' primary' : ''), type: 'button', 'aria-label': `${label}: ${l.title}`, onclick: (e) => decideLesson(e.currentTarget, l, next) }, label);
    return h('div', { class: 'line lesson' },
      h('div', { class: 'grow' },
        h('div', { class: 'name' }, l.title),
        h('div', { class: 'small' }, [l.stack, l.kind === 'step' ? 'step' : 'check', ago(l.at)].join(' · ')),
        h('div', { class: 'lesson-text' }, say('What went wrong:', l.problem), say('Why:', l.cause), say('Fix:', l.fix))),
      h('div', { class: 'lesson-side' },
        h('div', { class: 'lesson-pills' },
          h('span', { class: 'pill sm ' + proofTone }, proofWord),
          l.state === 'shared' ? h('span', { class: 'pill sm good' }, 'Shared') : l.state === 'hidden' ? h('span', { class: 'pill sm bad' }, 'Hidden') : null),
        h('div', { class: 'acts' },
          l.state === 'new' ? [act('Share', 'shared', true), act('Hide', 'hidden')] : act(l.state === 'shared' ? 'Stop sharing' : 'Show again', 'new'))));
  }

  function playbookCard(pb) {
    if (!pb) return null;
    const intro = h('p', { class: 'small' }, `Notes ${ai()} left when it got past a problem, scrubbed like error texts. Each app’s own notes go to its next runs. Share a note to give it to runs on apps with the same framework and platform; hide one that’s wrong or names something it shouldn’t. A note works when verify proved the check after it, or the step got done.`);
    const body = pb.total
      ? [intro, h('div', { class: 'rows' }, [...pb.lessons].sort((a, b) => lessonOrder(a) - lessonOrder(b)).map(lessonRow))]
      : [intro, h('p', { class: 'small' }, 'No notes yet. They come in as runs fix things.')];
    return recCard('Playbook', pb.total, body, pb.total ? `${pb.waiting} waiting · ${pb.shared} shared · ${pb.worked} worked` : null);
  }

  // ---------- launch results per stack (lib/outcomes.mjs) ----------

  function resultsCard(res) {
    if (!res) return null;
    const hours = (h) => (h === null || h === undefined ? '–' : h < 1 ? 'under an hour' : h < 48 ? `${Math.round(h)} h` : `${Math.round((h / 24) * 10) / 10} days`);
    const share = (n, of) => (of ? `${n} of ${of} (${Math.round((100 * n) / of)}%)` : '–');
    const rows = res.stacks.length > 1 ? [...res.stacks, { ...res.all, label: 'Every stack', published: res.all.published }] : res.stacks;
    const note = h('p', { class: 'small' }, `What /results publishes: per web stack, launches certified within ${res.windowDays} days of their first run and after one run, and the median time to certified. A stack goes public once ${res.min} launches count (LIFTOFF_RESULTS_MIN_APPS). Admins’ and free logins’ apps are left out${res.staffApps ? ` (${Board.plural(res.staffApps, 'app')} here)` : ''}, and so are apps certified before their first run.`);
    const body = rows.length
      ? [note, recTable('Launch results by stack', [
        { label: 'Stack', cell: (x) => h('b', {}, x.label) },
        { label: 'Launches', num: true, cell: (x) => x.launches },
        { label: 'Still in their 30 days', num: true, cell: (x) => x.waiting || '–' },
        { label: 'Certified', num: true, cell: (x) => share(x.certified, x.launches) },
        { label: 'After one run', num: true, cell: (x) => share(x.afterOneRun, x.launches) },
        { label: 'Median time', num: true, cell: (x) => hours(x.medianHours) },
        { label: 'Public', cell: (x) => h('span', { class: 'pill sm' + (x.published ? ' good' : '') }, x.published ? 'Published' : `Needs ${res.min - x.launches} more`) },
      ], rows), h('div', { class: 'row' }, h('a', { class: 'btn sm', href: '/results', target: '_blank', rel: 'noopener' }, 'Open the public page', icon('arrow')))]
      : [note, h('p', { class: 'small' }, 'No launches yet. An app counts from its first cloud run.')];
    return recCard('Launch results', null, body, 'Public at /results');
  }

  // ---------- Pro's weekly check-ups (lib/checkups.mjs): what they cost Liftoff ----------

  function checkupsCard(cu) {
    if (!cu) return null;
    const note = h('p', { class: 'small' }, cu.on
      ? `Pro apps from GitHub get a weekly check-up by ${ai()} when their code changed or a check broke. Liftoff pays for it out of Pro, up to ${usd(cu.capUsd)} each (LIFTOFF_CHECKUP_USD). Weeks with nothing to look at are skipped and cost nothing. Last 30 days:`
      : 'Weekly check-ups are off (LIFTOFF_CHECKUPS=0).');
    if (!cu.on) return recCard('Weekly check-ups', null, note);
    return recCard('Weekly check-ups', null, [note, h('section', { class: 'stats', 'aria-label': 'Weekly check-ups' },
      statTile('Apps on', String(cu.apps), 'Pro apps with check-ups on'),
      statTile('Ran', String(cu.ran), `${Board.plural(cu.prs, 'pull request')} opened · ${cu.skipped} skipped`),
      statTile('Cost', usd(cu.cost), cu.capped ? `${cu.capped} stopped at the limit` : 'None stopped at the limit'),
      statTile('Per app', cu.perApp == null ? '–' : usd(cu.perApp), 'Out of each Pro month'))], 'Part of Pro');
  }

  // Done for you (lib/done.mjs): sales, and how the guarantee came out.
  function doneCard(d) {
    if (!d || (!d.on && !d.sold)) return null;
    const settled = d.sold - d.open;
    const note = h('p', { class: 'small' }, d.on
      ? `Done for you is ${usd0(d.usd)} per app (LIFTOFF_DONE_USD), with ${usd(d.aiUsd)} of AI time, for apps up to ${num(d.maxFiles)} code files. If an app isn’t Launch certified within ${d.days} days, Liftoff refunds it by itself, unless the owner didn’t merge ${ai()}’s last pull request.`
      : 'Done for you is off (LIFTOFF_DONE_USD isn’t set). What was sold before:');
    return recCard('Done for you', null, [note, h('section', { class: 'stats', 'aria-label': 'Done for you' },
      statTile('Sold', String(d.sold), `${d.open} still in their days`),
      statTile('Certified', String(d.met), settled ? `${rate(d.met, settled)} of the ${settled} settled` : 'None settled yet'),
      statTile('Refunded', String(d.refunded), d.refunded ? `${usd(d.refundedUsd)} back` : 'Nothing back yet'),
      statTile('AI cost', usd(d.spent), d.lapsed ? `${d.lapsed} ended without the guarantee` : 'On their runs'))], 'Guaranteed');
  }

  // The helper (lib/help.mjs): free for people, so admins see what it costs.
  function helpCard(hp) {
    if (!hp || (!hp.on && !hp.messages)) return null;
    const small = (n) => (n === null || n === undefined ? '–' : `$${Number(n).toFixed(n < 1 ? 4 : 2)}`);
    const note = h('p', { class: 'small' }, hp.on
      ? `It answers with the ${hp.engine} engine, free for people: up to ${num(hp.perDay)} messages a day each (LIFTOFF_HELP_PER_DAY) and ${num(hp.sitePerDay)} for the whole server (LIFTOFF_HELP_SITE_PER_DAY). Chats aren’t kept, only these counts.`
      : 'It’s off on this server. What it answered before:');
    return recCard('Helper', null, [note, h('section', { class: 'stats', 'aria-label': 'Helper' },
      statTile('Messages', num(hp.messages), `last ${hp.days} days, ${num(hp.today.messages)} today`),
      statTile('Did for people', num(hp.actions || 0), 'Ticks, answers, settings'),
      statTile('Cost', small(hp.usd), `${small(hp.today.usd)} today`),
      statTile('Per message', small(hp.perMessage), hp.refusals ? `${hp.refusals} declined` : 'Model time only'),
      statTile('Turned away', num(hp.capped), hp.errors ? `${hp.errors} failed` : 'At a daily cap'))], 'Free');
  }

  // Liftoff's own AI bill today (lib/guard.mjs): the daily limit, who's using
  // it, and the switches for when something looks wrong.
  async function guardPost(btn, path, body, done) {
    await busy(btn, async () => {
      const res = await post(path, body);
      if (C.records) C.records.guard = res.guard;
      repaint();
      if (done) toast(done(res));
    });
  }

  // The free beta's last day, from when it ends (midnight UTC after it).
  const betaDay = (until) => (until ? new Date(Date.parse(until) - 1).toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' }) : null);

  // The free beta, as the person reads it (lib/guard.mjs readyFor).
  function betaLine(b) {
    const day = betaDay(b.until);
    return `${ai()} is free in the beta${day ? ` through ${day}` : ''}. You have ${num(b.left)} of your ${tok(b.tokens)} left.`;
  }

  // The free beta on the admin's card: when it ends, and what it took.
  function betaNote(b) {
    if (!b) return null;
    const day = betaDay(b.until);
    if (b.badDate) return h('div', { class: 'note-box bad' }, icon('x'), h('span', {}, 'LIFTOFF_OPEN_RUNS_UNTIL isn’t a date like 2026-12-15, so the free beta is closed.'));
    const took = `${usd(b.total)} so far, ${Board.plural(b.people, 'person', 'people')}.`;
    if (!b.on) return h('div', { class: 'note-box' }, icon('clock'), h('span', {}, `The free beta ended${day ? ` ${day}` : ''}. ${took}`));
    return h('div', { class: 'note-box warn' }, icon('clock'), h('span', {},
      `Free beta, open to everyone ${day ? `through ${day} (ends midnight UTC)` : 'with no end date: set LIFTOFF_OPEN_RUNS_UNTIL'}. `,
      `Today ${usd(b.today)} of $${num(b.dailyUsd)}. Each person $${num(b.personUsd)} in total. ${took}`));
  }

  function guardCard(g) {
    if (!g) return null;
    const t = g.today;
    const small = (n) => `$${Number(n || 0).toFixed(n && n < 1 ? 3 : 2)}`;
    const share = g.dailyUsd ? Math.min(100, (t.used / g.dailyUsd) * 100) : 0;
    const [word, tone] = g.off ? ['Off', 'bad'] : g.paused ? ['Paused', 'bad'] : t.left < 1 ? ['At today’s limit', 'warn'] : ['On', 'good'];
    const pause = (e) => guardPost(e.currentTarget, '/api/records/guard', { paused: !g.paused }, () => (g.paused ? `${ai()} is back on` : `${ai()} is paused`));
    const stopAll = (e) => {
      if (!confirm(`Stop every run that’s going, on every account?`)) return;
      guardPost(e.currentTarget, '/api/records/guard/stop', {}, (res) => (res.stopped ? `Stopped ${Board.plural(res.stopped, 'run')}` : 'No runs were going'));
    };
    const saveLimits = (e) => {
      e.preventDefault();
      const f = e.currentTarget.elements;
      const val = (input, was) => (input.value.trim() === '' ? null : Number(input.value) === was ? undefined : Number(input.value));
      const body = { dailyUsd: val(f.daily, g.dailyUsd), personUsd: val(f.person, g.personUsd) };
      guardPost(e.submitter || f.save, '/api/records/guard', body, () => 'Limits saved');
    };
    const person = (p) => (e) => guardPost(e.currentTarget, `/api/records/guard/people/${encodeURIComponent(p.uid)}`, { paused: !p.blocked }, () => (p.blocked ? `${ai()} is back on for ${p.login}` : `${ai()} is paused for ${p.login}`));
    const who = (p) => h('div', { class: 'line' },
      h('div', { class: 'grow' },
        h('div', { class: 'name' }, p.login),
        h('div', { class: 'small' }, p.runs != null ? [usd(p.usd), Board.plural(p.runs, 'run'), p.going ? `${p.going} going` : null].filter(Boolean).join(' · ') : `Paused ${ago(p.at)}`)),
      p.runs != null ? h('span', { class: 'pill sm' + (p.free && !p.admin ? ' warn' : '') }, p.admin ? 'Admin' : p.free ? 'Free' : 'Paid') : null,
      p.blocked ? h('span', { class: 'pill sm bad' }, 'Paused') : null,
      p.admin ? null : h('button', { class: 'btn sm', type: 'button', 'aria-label': `${p.blocked ? 'Turn back on' : 'Pause'} for ${p.login}`, onclick: person(p) }, p.blocked ? 'Turn back on' : 'Pause'));
    const listed = new Set(g.people.map((p) => p.uid));
    const blockedOnly = g.blocked.filter((b) => !listed.has(b.uid)).map((b) => ({ ...b, blocked: true, runs: null }));
    const field = (name, label, value, fallback) => h('label', { class: 'field guard-field' },
      h('span', {}, label, value === fallback ? null : h('span', { class: 'hint' }, ` (server: $${fallback})`)),
      h('input', { class: 'in', name, type: 'number', min: '1', step: '1', inputmode: 'decimal', value: String(value), 'aria-label': label }));
    const body = [
      h('p', { class: 'small' }, g.off
        ? `${ai()} is off on this server (LIFTOFF_AI=0): no runs, check-ups or help.`
        : `New runs stop at the daily limit. A run that’s going holds its whole budget until it stops, so the day never goes over.`),
      g.locked ? h('div', { class: 'note-box warn' }, icon('lock'), h('span', {}, 'Payments aren’t live, so runs are only for admins and free logins.')) : null,
      betaNote(g.beta),
      h('div', { class: 'meter guard-meter', role: 'meter', 'aria-label': 'Today’s AI spend', 'aria-valuemin': '0', 'aria-valuemax': String(g.dailyUsd), 'aria-valuenow': String(t.used) },
        h('span', { class: share >= 80 ? 'blk' : 'ok', style: { width: `${Math.max(share, t.used ? 1 : 0)}%` } })),
      h('section', { class: 'stats', 'aria-label': 'AI spend today' },
        statTile('Today', usd(t.used), `of $${num(g.dailyUsd)} · ${usd(t.held)} held by runs going`),
        statTile('Runs today', num(t.runs), `${t.going} going now`),
        statTile('Help today', small(t.help), 'Counted in today'),
        statTile('Turned away', num(t.refused), t.signupsRefused ? `${Board.plural(t.signupsRefused, 'sign-up')} too` : 'At a limit')),
      g.off ? null : h('div', { class: 'row guard-acts' },
        h('button', { class: 'btn' + (g.paused ? ' primary' : ''), type: 'button', onclick: pause }, icon(g.paused ? 'play' : 'stop'), g.paused ? `Turn ${ai()} back on` : `Pause ${ai()}`),
        h('button', { class: 'btn quiet', type: 'button', onclick: stopAll, disabled: !t.going }, 'Stop every run')),
      g.paused ? h('p', { class: 'small' }, `Paused ${ago(g.paused.at)}${g.paused.by ? ` by ${g.paused.by}` : ''}. No new runs, check-ups or help. Runs already going keep going until you stop them.`) : null,
      h('form', { class: 'guard-limits', onsubmit: saveLimits },
        field('daily', 'Daily limit ($)', g.dailyUsd, g.defaults.dailyUsd),
        field('person', 'Free runs, each person ($)', g.personUsd, g.defaults.personUsd),
        h('button', { class: 'btn', type: 'submit', name: 'save' }, 'Save')),
      h('div', { class: 'sec-head' }, h('span', { class: 'sec-title' }, 'Who used it today')),
      g.people.length || blockedOnly.length
        ? h('div', { class: 'rows' }, [...g.people, ...blockedOnly].map(who))
        : h('p', { class: 'small' }, 'No runs today yet.'),
      g.history.length ? h('p', { class: 'small' }, `Before today: ${g.history.map((x) => `${new Date(`${x.day}T12:00:00Z`).toLocaleDateString([], { month: 'short', day: 'numeric' })} ${usd(x.usd)}`).join(' · ')}`) : null,
    ];
    return recCard(`${ai()} spend today`, null, body, h('span', { class: `pill sm ${tone}` }, word));
  }

  function recordsView() {
    const r = C.records;
    const head = h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Run records'),
        h('p', {}, 'Every run on this server: the stack, how each step ended, the checklist before and after, and the real cost in dollars (people see tokens). No names, code or keys are kept. Only admins see this page.')),
      r?.total ? h('div', { class: 'actions' }, h('a', { class: 'btn', href: '/api/records/export', download: '' }, icon('download'), 'Download all')) : null);
    if (!C.me) return [head, h('div', { class: 'card empty' }, h('p', {}, 'Loading…'))];
    if (!C.me.admin) return [head, h('div', { class: 'card empty' }, h('p', {}, 'Run records are only for the admins of this server.'))];
    if (C.recordsError && !r) return [head, h('div', { class: 'note-box bad' }, icon('x'), h('span', {}, C.recordsError))];
    if (!r) return [head, h('div', { class: 'card empty' }, h('p', {}, 'Loading the records…'))];
    if (!r.total) return [head, guardCard(r.guard), h('div', { class: 'card empty' }, h('p', {}, 'No runs recorded yet. Each run adds one when it starts, and fills it in when it stops.')), checkupsCard(r.checkups), doneCard(r.done), helpCard(r.help)];

    const stats = h('section', { class: 'stats', 'aria-label': 'Totals' },
      statTile('Runs', String(r.total), `${Board.plural(r.apps, 'app')} since ${new Date(r.since).toLocaleDateString([], { month: 'short', day: 'numeric' })}`),
      statTile('Finished', rate(r.finished, r.ended), `${r.finished} of ${Board.plural(r.ended, 'run')} that stopped`),
      statTile('Cost per run', usd(r.avgCost), `${usd(r.cost)} in all`),
      statTile('Cost per step done', usd(r.costPerStep), Board.plural(r.stepsDone, 'step') + ' done'));

    const byStack = recCard('By stack', r.byStack.length, recTable('Runs by stack', [
      { label: 'Stack', cell: (x) => h('b', {}, x.label) },
      { label: 'Apps', num: true, cell: (x) => x.apps },
      { label: 'Runs', num: true, cell: (x) => x.runs },
      { label: 'Finished', num: true, cell: (x) => rate(x.finished, x.ended) },
      { label: 'Failed', num: true, cell: (x) => x.failed || '–' },
      { label: 'Per run', num: true, cell: (x) => usd(x.avgCost) },
      { label: 'Per step', num: true, cell: (x) => usd(x.costPerStep) },
      { label: 'Fails most', cell: (x) => (x.topFailure ? h('span', { class: 'small' }, `${x.topFailure.title} (${x.topFailure.n})`) : '–') },
    ], r.byStack));

    const bySteps = recCard('By step', r.bySteps.length, recTable('Runs by step', [
      { label: 'Step', cell: (x) => h('b', {}, x.label) },
      { label: 'Tried', num: true, cell: (x) => x.tried },
      { label: 'Done', num: true, cell: (x) => x.done },
      { label: 'Blocked', num: true, cell: (x) => x.blocked || '–' },
      { label: 'Success', num: true, cell: (x) => (x.rate == null ? '–' : h('span', { class: 'pill sm ' + (x.rate >= 80 ? 'good' : x.rate >= 50 ? 'warn' : 'bad') }, `${x.rate}%`)) },
      { label: 'Usually with', cell: (x) => (x.providers.length ? x.providers.map((p) => p.provider).join(', ') : '–') },
      { label: 'Why it got stuck', cell: (x) => (x.why.length ? h('span', { class: 'small' }, x.why[0].text) : '–') },
    ], r.bySteps), 'A step is tried when a run works on it and it wasn’t done yet');

    const byModel = recCard('By mode and engine', null, recTable('Runs by mode and engine', [
      { label: 'Mode · engine', cell: (x) => h('b', {}, x.label) },
      { label: 'Runs', num: true, cell: (x) => x.runs },
      { label: 'Finished', num: true, cell: (x) => rate(x.finished, x.ended) },
      { label: 'Per run', num: true, cell: (x) => usd(x.avgCost) },
      { label: 'Per step', num: true, cell: (x) => usd(x.costPerStep) },
    ], r.byModel));

    const costs = costsCard(r.costs);

    const failures = recCard('Checks still failing after a run', r.failures.length, r.failures.length
      ? h('div', { class: 'rows' }, r.failures.map((f) => h('div', { class: 'line' },
        h('div', { class: 'grow' }, h('div', { class: 'name' }, f.title), f.example ? h('div', { class: 'small' }, f.example) : null),
        h('span', { class: 'count' }, f.n))))
      : h('p', { class: 'small' }, 'None so far.'));

    const errors = recCard('Errors runs hit most', r.errors.length, r.errors.length
      ? h('div', { class: 'rows' }, r.errors.map((e) => h('div', { class: 'line' }, h('div', { class: 'grow small mono' }, e.text), h('span', { class: 'count' }, e.n))))
      : h('p', { class: 'small' }, 'None so far.'));

    const recentShown = Board.state.open['rec:recent'] ? r.recent : r.recent.slice(0, 5);
    const recent = recCard('Latest runs', null, [h('div', { class: 'rows' }, recentShown.map((x) => h('div', { class: 'line' },
      h('div', { class: 'grow' },
        h('div', { class: 'name' }, x.steps.length ? x.steps.map((st) => st.label).join(', ') : 'No step changed'),
        h('div', { class: 'small' }, [x.stack, x.model, ago(x.at), usd(x.cost), x.minutes != null ? (x.minutes < 1 ? 'under a minute' : `${Math.round(x.minutes)} min`) : null, x.errors ? Board.plural(x.errors, 'error') : null].filter(Boolean).join(' · '))),
      h('span', { class: 'pill sm ' + (RUN_TONE[x.outcome] || '') }, OUTCOME_WORD[x.outcome] || x.outcome)))),
      r.recent.length > 5 ? Board.moreButton('rec:recent', r.recent.length - 5) : null]);

    return [head, guardCard(r.guard), stats, resultsCard(r.results), checkupsCard(r.checkups), doneCard(r.done), helpCard(r.help), playbookCard(r.playbook), costs, byStack, bySteps, h('div', { class: 'rec-grid' }, failures, errors), byModel, recent];
  }

  // What runs cost (lib/records.mjs costSummary): per kind of run, per engine
  // with where the tokens went, and per step on each engine.
  function costsCard(c) {
    if (!c || (!c.kinds.length && !c.engines.length)) return null;
    const num = (n) => (n == null ? '–' : Number(n).toLocaleString('en-US'));
    const pct = (n) => (n == null ? '–' : `${n}%`);
    const kinds = recTable('Cost by kind of run', [
      { label: 'Kind of run', cell: (x) => h('b', {}, x.label) },
      { label: 'Runs', num: true, cell: (x) => x.runs },
      { label: 'Typical', num: true, cell: (x) => usd(x.medianCost) },
      { label: 'Average', num: true, cell: (x) => usd(x.avgCost) },
      { label: 'Most', num: true, cell: (x) => usd(x.maxCost) },
    ], c.kinds);
    const engines = recTable('Cost by engine', [
      { label: 'Mode · engine', cell: (x) => h('b', {}, x.label) },
      { label: 'Runs', num: true, cell: (x) => x.runs },
      { label: 'Finished', num: true, cell: (x) => rate(x.finished, x.ended) },
      { label: 'Typical run', num: true, cell: (x) => usd(x.medianCost) },
      { label: 'Per step done', num: true, cell: (x) => usd(x.costPerStep) },
      { label: 'Input from cache', num: true, cell: (x) => pct(x.cacheShare) },
      { label: 'Input per run', num: true, cell: (x) => num(x.inputPerRun) },
      { label: 'Output per run', num: true, cell: (x) => num(x.outputPerRun) },
      { label: 'Late answers', num: true, cell: (x) => (x.longWaits == null ? '–' : x.longWaits) },
    ], c.engines);
    const used = c.engineNames.filter((e) => c.steps.some((s) => s.cells[e.id]));
    const steps = c.steps.length ? recTable('Cost per step done, by engine', [
      { label: 'Step', cell: (x) => h('b', {}, x.label) },
      ...used.map((e) => ({ label: e.label, num: true, cell: (x) => (x.cells[e.id] ? h('span', { title: `${x.cells[e.id].n} done on ${e.label}` }, usd(x.cells[e.id].median)) : '–') })),
    ], c.steps) : h('p', { class: 'small' }, 'Each step’s cost shows here once runs report it.');
    const sec = (title) => h('div', { class: 'sec-head' }, h('span', { class: 'sec-title' }, title));
    return recCard('What runs cost', null, [
      sec('By kind of run'), kinds,
      sec('By engine'), engines,
      sec('Per step done'), steps,
      h('p', { class: 'small' }, 'Typical is the median. Input from cache is the share of input tokens read from the prompt cache. Late answers: per run, answers that came after the cache’s 5 minutes, so the next turn writes the whole conversation to the cache again, at 12 to 25 times the price of reading it.'),
    ], 'Real dollars, from each session');
  }

  // ---------- one app ----------

  function sourceLine(app) {
    const s = app.cloud?.source || {};
    if (s.type === 'github') {
      return h('span', {}, icon('github'), h('a', { href: s.url, target: '_blank', rel: 'noopener', class: 'path' }, `${s.fullName}`), h('span', { class: 'small' }, `@${s.ref}`));
    }
    return h('span', {}, icon('folder'), h('span', { class: 'path' }, s.filename || 'uploaded code'));
  }

  // Home's note from Pilot: only when a run is going, waiting on you or
  // paused, in Pilot's words, with the way into it.
  function pilotNote(apps) {
    const runs = apps.filter((a) => a.cloud?.run && OPEN.has(a.cloud.run.status));
    if (!runs.length) return null;
    const first = (st) => runs.find((a) => st.includes(a.cloud.run.status));
    const app = first(['needs-you']) || first(['budget']) || first(['running', 'starting']);
    const r = app.cloud.run;
    const others = runs.length - 1;
    const text = r.status === 'needs-you' ? `I need you on ${app.name}. ${r.pending === 1 ? 'One question is' : `${r.pending || 'A few'} questions are`} waiting in the run.`
      : r.status === 'budget' ? `${app.name}’s run paused at its budget. Say if I should go on.`
      : `I’m working on ${app.name}. I’ll ask before anything big.`;
    return h('section', { class: 'pilot-note' + (r.status === 'needs-you' || r.status === 'budget' ? ' waits' : ''), key: 'pilot-note' },
      h('span', { class: 'pn-av', 'aria-hidden': 'true' }, ai()[0]),
      h('div', { class: 'pn-body' },
        h('div', { class: 'pn-who' }, `${ai()} · ${r.status === 'needs-you' ? 'waiting on you' : r.status === 'budget' ? 'paused' : 'working now'}`),
        h('p', {}, text, others ? ` ${others === 1 ? 'One more run is' : `${others} more runs are`} going too.` : ''),
        h('div', { class: 'pn-acts' }, h('button', { class: 'btn', type: 'button', onclick: () => openRun(app.slug, r.id) }, 'Open run', icon('arrow')))));
  }

  function runCard(app) {
    const r = app.cloud?.run;
    if (!r || !OPEN.has(r.status)) return null;
    const needs = r.status === 'needs-you' || r.status === 'budget';
    return h('section', { class: 'card next run-card' + (needs ? ' needs' : '') },
      orb(r.status, true),
      h('div', { class: 'grow' },
        h('div', { class: 'small' }, 'Launch run'),
        h('h2', {}, r.status === 'needs-you' ? `${ai()} needs you (${r.pending})` : r.status === 'budget' ? 'Paused at its budget' : `${ai()} is working on this app`),
        h('p', {}, `Started ${ago(r.createdAt)}${r.tokens === null ? '' : ` · ${tok(r.tokens)} so far`}`)),
      h('div', { class: 'acts' }, h('button', { class: 'btn primary', onclick: () => openRun(app.slug, r.id) }, 'Open run', icon('arrow'))));
  }

  function scanCard(app) {
    const scan = app.cloud?.scan;
    if (!scan || !scan.failing.length) return null;
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Found in your code'), h('span', { class: 'count' }, scan.failing.length), h('span', { class: 'end sub' }, `Scanned ${ago(scan.at)}`)),
      h('div', { class: 'card-body' }, h('ul', { class: 'list-tight findings' }, scan.failing.map((f) => {
        const item = app.checklist.find((c) => c.id === f.id);
        return h('li', { title: f.detail }, h('b', {}, problemTitle(item, f.id)), h('div', { class: 'small' }, Board.brief(f.detail, 90)));
      }))));
  }

  // The Launch Pass (lib/billing.mjs): one payment per app opens cloud runs,
  // the purchase test and launch reports. The scan, verify and the readiness
  // score stay free, and this card shows them as the reason to buy.
  const usd0 = (n) => `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  // How far the pass's tokens go: a run checks with you before it passes
  // its own budget, so the pass covers at least this many runs.
  const passTokens = (price) => {
    const runs = price.runTokens ? Math.floor(price.tokens / price.runTokens) : 0;
    return runs >= 2 ? `${tok(price.tokens)} for runs included, at least ${runs} runs (each one asks before going past ${num(price.runTokens)})` : `${tok(price.tokens)} for runs included`;
  };
  const locked = (app) => !!app.cloud?.pass && !app.cloud.pass.unlocked;
  // Tokens left on the app's pass (Infinity when payments are off or free).
  const tokensLeft = (app) => app.cloud?.pass?.pass?.tokens?.left ?? Infinity;
  const usedUp = (app) => !!app.cloud?.pass?.pass?.tokens?.usedUp;
  // Nothing left because a run going now holds it (Done for you's run holds
  // every token): not used up, and nothing to buy. What it doesn't spend comes back.
  const allHeld = (t) => !!t?.usedUp && t.held > 0;
  const outOfTokens = (app) => (allHeld(app.cloud?.pass?.pass?.tokens) ? 'A run going now holds this app’s tokens.' : 'This app’s tokens are used up.');
  // Going to Checkout from "Start a run" keeps the steps, mode and note you
  // picked, and brings you back to them, paid or not.
  // Payments aren't live yet and this person can't buy (lib/billing.mjs notYet).
  const notYet = (app) => !!app.cloud?.pass?.notYet;
  const notYetNote = () => h('p', { class: 'small pass-soon' }, 'Liftoff isn’t taking payments yet. The free scan, checks and Verify work now.');
  const buyPass = (slug) => (e) => busy(e.currentTarget, async () => {
    const { url } = await post(`/api/apps/${slug}/pass`);
    if (state.view === 'run' && C.slug === slug && !C.run) {
      try { sessionStorage.setItem('lc-draft', JSON.stringify({ slug, pick: C.pick, note: C.note, tier: C.tier, at: Date.now() })); } catch {}
    }
    location.href = url;
  });
  // Done for you (lib/done.mjs): the same pass at its own price, with a guarantee.
  const buyDone = (slug) => (e) => busy(e.currentTarget, async () => {
    const { url } = await post(`/api/apps/${slug}/pass`, { plan: 'done' });
    location.href = url;
  });
  const passHint = () => h('button', { class: 'small pass-hint', type: 'button', title: 'Open the Plan tab', onclick: () => Board.setTab('plan') }, icon('rocket'), 'Part of the Launch Pass');
  // Liftoff's own terms and refund policy (lib/legal.mjs), next to every button that pays.
  const legalLink = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
  const agree = (lead = 'Paying through Stripe, you agree to') => h('p', { class: 'small agree' }, `${lead} Liftoff’s `, legalLink('/terms', 'Terms'), ' and ', legalLink('/refunds', 'Refund Policy'), '.');
  // A pass taken back: refunded, or its payment disputed (lib/billing.mjs revoked).
  const passGone = (g) => h('p', { class: 'note-box warn pass-gone' }, icon(g.why === 'dispute' && g.open ? 'clock' : 'lock'), h('span', {},
    g.why === 'dispute' && g.open ? `This app’s Launch Pass is on hold since ${shortDay(g.at)}, because its payment is disputed. Runs, the purchase test and new reports stay locked until the dispute closes, and the badge doesn’t say certified.`
      : g.guarantee ? `Liftoff refunded Done for you on ${shortDay(g.at)} under its guarantee, because the app wasn’t Launch certified in time. Runs, the purchase test and new reports are locked again. You can still get a Launch Pass: tokens used before still count.`
      : g.why === 'dispute' ? `This app’s Launch Pass was taken back on ${shortDay(g.at)}, after a payment dispute. Runs, the purchase test and new reports are locked, and the badge doesn’t say certified. You can get the pass again.`
        : `This app’s Launch Pass was refunded on ${shortDay(g.at)}. Runs, the purchase test and new reports are locked again, and the badge doesn’t say certified. You can get the pass again: tokens used before the refund still count.`));

  // How apps like this one did (lib/outcomes.mjs), once Liftoff publishes their stack.
  function resultsLine(r) {
    if (!r) return null;
    return h('p', { class: 'small pass-results' }, icon('check'),
      h('span', {}, `Apps like yours (${r.label}): ${r.certified} of ${r.launches} launch certified within 30 days, ${r.afterOneRun} after one run. Median ${r.median}. `,
        h('a', { href: '/results', target: '_blank', rel: 'noopener' }, 'How we count')));
  }

  // What Done for you adds, next to the Launch Pass, for an app that can buy it.
  function doneOffer(app, o) {
    return h('div', { class: 'pass-done' },
      h('div', { class: 'k' }, icon('shield'), h('span', {}, `Or let ${ai()} do it all: Done for you`)),
      h('ul', { class: 'pass-list' },
        h('li', { key: 'every' }, icon('check'), h('span', {}, `${ai()} does every step in one run, and opens a pull request for you to merge`)),
        h('li', { key: 'tokens' }, icon('check'), h('span', {}, `${tok(o.tokens)} for runs included, and everything else in the Launch Pass`)),
        h('li', { key: 'guarantee' }, icon('check'), h('span', {}, `Launch certified within ${o.days} days, or Liftoff refunds you by itself`))),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: buyDone(app.slug) }, icon('shield'), `Get Done for you · ${usd0(o.usd)}`),
        h('a', { class: 'small', href: '/refunds#guarantee', target: '_blank', rel: 'noopener' }, 'How the guarantee works')));
  }

  // Done for you, once bought: the guarantee's date, and the every-step run.
  function doneBlock(app) {
    const d = app.cloud?.done;
    if (!d) return null;
    const over = Date.now() > Date.parse(d.until);
    const pull = d.unmerged || d.pull;
    const prLink = pull ? h('a', { href: pull.url, target: '_blank', rel: 'noopener' }, `pull request #${pull.number}`) : null;
    let line;
    if (d.outcome === 'met') line = [`Launch certified on ${shortDay(d.metAt)}, so the guarantee is met.`];
    else if (d.outcome === 'refunded') line = [`Liftoff refunded ${usd0(d.refund.usd)} on ${shortDay(d.refund.at)} under the guarantee.`];
    else if (d.outcome === 'lapsed' && d.unmerged) line = [`The days ended on ${shortDay(d.until)} without Launch certified, and ${ai()}’s `, prLink, d.why === 'closed' ? ' was closed without merging, so the guarantee didn’t apply.' : ' wasn’t merged, so the guarantee didn’t apply.'];
    else if (d.outcome) line = ['The guarantee for this app has ended.'];
    else if (over) line = [`The days ended on ${shortDay(d.until)}. Liftoff is settling the guarantee${d.waiting ? `: ${d.waiting}` : '.'}`];
    else line = [`Guaranteed: Launch certified by ${shortDay(d.until)}, or your ${usd0(d.usd)} back. Merge ${ai()}’s `, ...(prLink ? [prLink, ' and deploy it.'] : ['pull request when it comes, and deploy it.'])];
    const canStart = !d.outcome && !over && !d.busy && !usedUp(app);
    return h('div', { class: 'pass-done on' },
      h('div', { class: 'k' }, icon('shield'), h('span', {}, 'Done for you')),
      h('p', { class: 'small' }, ...line),
      canStart ? h('div', { class: 'row' },
        // Once there's a pull request, merging it comes first: running again is the lesser choice.
        h('button', { class: d.pull ? 'btn' : 'btn primary', onclick: (e) => busy(e.currentTarget, () => startRun(app.slug, { every: true })) }, icon(d.pull ? 'refresh' : 'play'), d.pull ? 'Run every step again' : `Let ${ai()} do every step`),
        h('span', { class: 'small' }, `One run, with every token left on the pass. Answer ${ai()}’s questions and give it keys when it asks.`)) : null);
  }

  function passCard(app) {
    const p = app.cloud?.pass;
    if (!p?.enabled || p.free) return null;
    if (p.pass) {
      const t = p.pass.tokens;
      // The bar counts what open runs may still spend too, like what's left does.
      const share = t.included ? Math.min(100, Math.round((100 * (t.included - t.left)) / t.included)) : 100;
      return h('section', { class: 'card pass on' },
        h('div', { class: 'card-head' }, icon('rocket'), h('h2', {}, 'Launch Pass'), h('span', { class: 'pill sm good' }, 'Active'), app.cloud?.done ? h('span', { class: 'pill sm' }, 'Done for you') : null, h('span', { class: 'end sub' }, `Bought ${ago(p.pass.at)}`)),
        h('div', { class: 'card-body' },
          h('div', { class: 'pass-meter' },
            h('div', { class: 'small' }, [`${num(t.used)} of ${tok(t.included)} used`, t.held ? `${num(t.held)} held for the run going now` : null, `${num(t.left)} left`].filter(Boolean).join(' · ')),
            h('div', { class: `bar${share >= 90 ? ' low' : ''}`, role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': String(t.included), 'aria-valuenow': String(t.included - t.left), 'aria-label': 'Tokens used or held for runs' }, h('span', { class: `fill w${Math.round(share / 5) * 5}` }))),
          allHeld(t) ? h('p', { class: 'small' }, 'The run going now holds every token left. What it doesn’t spend comes back when it ends.')
          : t.usedUp ? h('div', { class: 'row' },
            h('span', { class: 'small grow' }, `The tokens on this pass are used up. Another pass adds ${tok(p.price.tokens)}.`),
            h('button', { class: 'btn', onclick: buyPass(app.slug) }, icon('rocket'), `Add a pass · ${usd0(p.price.usd)}`)) : null,
          t.usedUp && !allHeld(t) ? agree() : null,
          doneBlock(app)));
    }
    // What's free (the score, the top problems) is on the Free card beside this one.
    return h('section', { class: 'card pass' },
      h('div', { class: 'card-head' }, icon('rocket'), h('h2', {}, 'Launch Pass'), h('span', { class: 'end sub' }, `${usd0(p.price.usd)} once, for this app`)),
      p.revoked ? passGone(p.revoked) : null,
      h('div', { class: 'card-body pass-body one' },
        h('div', { class: 'pass-buy' },
          h('p', { class: 'small pass-when' }, `For launch day. ${ai()} does the launch steps with you, then Liftoff proves they work.`),
          h('div', { class: 'k' }, 'The pass adds'),
          h('ul', { class: 'pass-list' },
            p.includes.map((x) => h('li', { key: x }, icon('check'), h('span', {}, x))),
            h('li', { key: 'tokens' }, icon('check'), h('span', {}, passTokens(p.price)))),
          p.later ? h('p', { class: 'small pass-later' }, p.later) : null,
          resultsLine(app.cloud?.results),
          p.notYet ? notYetNote() : [
            h('div', { class: 'row', key: 'buy' },
              h('button', { class: 'btn primary', onclick: buyPass(app.slug) }, icon('rocket'), `Get the Launch Pass · ${usd0(p.price.usd)}`)),
            agree(),
            p.done ? doneOffer(app, p.done) : null,
            p.testMode ? h('p', { class: 'small pass-test', key: 'test' }, 'Stripe test mode: pay with 4242 4242 4242 4242, any future date and any CVC.') : null])));
  }

  // Liftoff's own purchase test: its browser buys Pro on the app's test-mode
  // deploy, and Stripe's records decide. Screenshots open full size.
  const PROOF_WORD = { queued: 'Waiting its turn', running: 'Testing', passed: 'Passed', failed: 'Failed', error: "Didn't finish" };
  const PROOF_TONE = { queued: 'run', running: 'run', passed: 'good', failed: 'bad', error: 'warn' };
  const PROOF_NEXT = ['Opening the app', 'Signing up', 'Paying with the test card', 'Waiting for Pro to unlock', 'Cancelling in Stripe', 'Waiting for Pro to lock', "Checking Stripe's records"];
  // The host, and the path when the app lives under one (me.github.io/my-app).
  const hostOf = (u) => { try { const x = new URL(u); return x.host + x.pathname.replace(/\/+$/, ''); } catch { return null; } };

  // Where to fix what a card says is missing, now that the page has tabs.
  function fixWhere(app, text) {
    const to = /preview\.url|signup\.path|signin\.path|supabase\.ref/.test(text) ? ['Open Service details', () => { C.open[`svc:${app.slug}`] = true; Board.setTab('settings'); }]
      : /under Deployments/.test(text) ? ['Open the Live tab', () => Board.setTab('live')]
      : /Accounts page/.test(text) ? ['Open Accounts', () => go('accounts')] : null;
    return to ? [' ', h('button', { class: 'link', type: 'button', onclick: to[1] }, to[0])] : null;
  }

  function proofCard(app) {
    const p = app.cloud?.proof;
    if (!p || !p.applies) return null;
    const last = p.latest;
    const live = !!last && (last.status === 'queued' || last.status === 'running');
    const steps = last?.steps || [];
    const start = (e) => busy(e.currentTarget, async () => {
      await post(`/api/apps/${app.slug}/proof`);
      toast('Purchase test started. It takes a few minutes.');
      await refresh(true);
    });
    const when = !last ? 'Not run yet' : live ? `Started ${ago(last.startedAt || last.createdAt)}` : ago(last.endedAt || last.createdAt);
    return h('section', { class: 'card proof' },
      h('div', { class: 'card-head' }, icon('shield'), h('h2', {}, 'Purchase test'),
        last ? h('span', { class: `pill sm ${PROOF_TONE[last.status] || ''}` }, live ? h('span', { class: 'd' }) : null, PROOF_WORD[last.status] || last.status) : null,
        h('span', { class: 'end sub' }, when)),
      h('div', { class: 'card-body' },
        h('p', { class: 'small proof-what' }, `Liftoff opens ${hostOf(p.url) || 'your test-mode deploy'} in its own browser, signs up as a new user, buys Pro with Stripe’s test card, cancels, and checks Pro locks again. Stripe’s records decide the result.`),
        p.blocker ? h('p', { class: 'proof-block' }, p.blocker, fixWhere(app, p.blocker)) : null,
        steps.length || live ? h('ol', { class: 'proof-steps' },
          steps.map((s, i) => h('li', { key: `${last.id}:${i}`, class: s.ok ? 'ok' : 'no' },
            icon(s.ok ? 'checkCircle' : 'x'),
            h('div', { class: 'grow' }, h('div', { class: 'name' }, s.label || s.name), h('div', { class: 'small' }, s.detail)),
            s.shot ? h('a', { class: 'shot', href: s.shot, target: '_blank', rel: 'noopener', title: `Open the screenshot: ${s.label}` }, h('img', { src: s.shot, alt: `Screenshot: ${s.label}`, loading: 'lazy' })) : null)),
          live ? h('li', { key: `${last.id}:next`, class: 'now' }, icon('spinner'), h('div', { class: 'grow' }, h('div', { class: 'name' }, last.status === 'queued' ? 'Waiting for the test browser' : `${PROOF_NEXT[steps.length] || 'Finishing'}…`))) : null) : null,
        last && !live && last.status === 'error' ? h('p', { class: 'small proof-block' }, last.detail) : null,
        h('div', { class: 'row' }, h('button', { class: `btn${last?.status === 'passed' ? '' : ' primary'}`, disabled: !!p.blocker || live || locked(app), onclick: start }, icon('play'), live ? 'Testing…' : last ? 'Run it again' : 'Run the purchase test'),
          locked(app) ? passHint() : null)));
  }

  // Liftoff's sign-up test: its browser signs up on the app's own form,
  // Liftoff confirms the email in Supabase or Clerk (no inbox), the browser
  // signs in, and the service's records decide. The test user is deleted after.
  const SIGNUP_NEXT = ['Opening the sign-up page', 'Signing up', 'Confirming the email', 'Signing in', 'Checking the records'];
  function signupCard(app) {
    const p = app.cloud?.signupTest;
    if (!p || !p.applies) return null;
    const last = p.latest;
    const live = !!last && (last.status === 'queued' || last.status === 'running');
    const steps = last?.steps || [];
    const start = (e) => busy(e.currentTarget, async () => {
      await post(`/api/apps/${app.slug}/signup-test`);
      toast('Sign-up test started. It takes a minute or two.');
      await refresh(true);
    });
    const when = !last ? 'Not run yet' : live ? `Started ${ago(last.startedAt || last.createdAt)}` : ago(last.endedAt || last.createdAt);
    return h('section', { class: 'card proof', key: 'signup-test' },
      h('div', { class: 'card-head' }, icon('user'), h('h2', {}, 'Sign-up test'),
        last ? h('span', { class: `pill sm ${PROOF_TONE[last.status] || ''}` }, live ? h('span', { class: 'd' }) : null, PROOF_WORD[last.status] || last.status) : null,
        h('span', { class: 'end sub' }, when)),
      h('div', { class: 'card-body' },
        h('p', { class: 'small proof-what' }, `Liftoff signs up as a new user on ${hostOf(p.url) || 'your live site'}, confirms the email in ${p.service || 'your sign-in service'} so no inbox is needed, signs in, and checks ${p.service ? `${p.service}’s` : 'its'} records. Then it deletes the test user.`),
        p.blocker ? h('p', { class: 'proof-block' }, p.blocker, fixWhere(app, p.blocker)) : null,
        steps.length || live ? h('ol', { class: 'proof-steps' },
          steps.map((s, i) => h('li', { key: `${last.id}:${i}`, class: s.ok ? 'ok' : 'no' },
            icon(s.ok ? 'checkCircle' : 'x'),
            h('div', { class: 'grow' }, h('div', { class: 'name' }, s.label || s.name), h('div', { class: 'small' }, s.detail)),
            s.shot ? h('a', { class: 'shot', href: s.shot, target: '_blank', rel: 'noopener', title: `Open the screenshot: ${s.label}` }, h('img', { src: s.shot, alt: `Screenshot: ${s.label}`, loading: 'lazy' })) : null)),
          live ? h('li', { key: `${last.id}:next`, class: 'now' }, icon('spinner'), h('div', { class: 'grow' }, h('div', { class: 'name' }, last.status === 'queued' ? 'Waiting for the test browser' : `${SIGNUP_NEXT[steps.length] || 'Finishing'}…`))) : null) : null,
        last && !live && last.status !== 'passed' ? h('p', { class: 'small proof-block' }, last.detail) : null,
        last && !live && last.removed === false ? h('p', { class: 'small proof-block' }, `Liftoff couldn’t delete the test user ${last.email}. Delete it in ${p.service || 'your sign-in service'}.`) : null,
        h('div', { class: 'row' }, h('button', { class: `btn${last?.status === 'passed' ? '' : ' primary'}`, disabled: !!p.blocker || live || locked(app), onclick: start }, icon('play'), live ? 'Testing…' : last ? 'Run it again' : 'Run the sign-up test'),
          locked(app) ? passHint() : null)));
  }

  // The launch report: a dated public page of what Liftoff proved, and the
  // badge for the app's site that links to the newest one.
  const longDay = (iso) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  const badgeCode = (b) => `<a href="${b.url}"><img src="${b.image}" alt="Liftoff launch report" height="20"></a>`;
  async function copyText(text, done) {
    try {
      const btn = document.activeElement;
      await navigator.clipboard.writeText(text);
      moments()?.copied(btn);
      toast(done);
    } catch {
      toast('Select the code in the box and copy it.');
    }
  }

  // What the badge says now, and for how long (lib/report.mjs badgeNow).
  function badgeSays(app, b) {
    const links = 'It links to the newest report.';
    if (!b) return links;
    if (b.withdrawn) return `Says “launch report”: Liftoff withdrew the certificate on ${longDay(b.withdrawn)}, when this app’s Launch Pass was ${app.cloud?.pass?.revoked?.why === 'dispute' ? 'disputed' : 'refunded'}. The report pages say so too. With the pass again, a new certified report brings it back. ${links}`;
    if (b.live && b.certified) return `Says “launch certified · watched” while Liftoff watches this app and every required check keeps passing on its daily run. ${links}`;
    if (b.live) return `Says “launch report” for now: not every required check passes on Liftoff’s daily run. It says certified again once they do. ${links}`;
    const pro = app.cloud?.watch?.pro;
    const proLater = pro && ['none', 'ended'].includes(pro.via) ? ' Pro keeps it live after that, for as long as every required check passes.' : '';
    if (b.certified) return `Says “launch certified” with the newest report’s date until ${longDay(b.until)}, 30 days after it.${proLater} ${links}`;
    if (b.until) return `The certificate ended on ${longDay(b.until)}, so it says “launch report”. A new certified report, or Pro, brings it back. ${links}`;
    return `Says “launch report” until a report is certified, then “launch certified”. ${links}`;
  }

  function reportCard(app) {
    const r = app.cloud?.report;
    if (!r) return null;
    const { now, latest, badge } = r;
    const c = now.counts;
    const create = (e) => busy(e.currentTarget, async () => {
      // Certified for the first time (or again after a withdrawn certificate) gets the lift-off.
      const was = !!latest?.certified && !badge?.says?.withdrawn;
      toast('Running every check again for the report…');
      await post(`/api/apps/${app.slug}/report`);
      await refresh(true);
      const made = appOf(app.slug)?.cloud?.report?.latest;
      if (made?.certified && !was && celebrateCertified(appOf(app.slug), made)) return;
      toast(made?.certified ? 'Launch certified. The report and your badge are updated.' : 'Report made. It lists what’s left to prove.');
    });
    const takeDown = (id) => (e) => busy(e.currentTarget, async () => {
      if (!confirm('Take this report down? Its link stops working.')) return;
      await api(`/api/apps/${app.slug}/report/${id}`, { method: 'DELETE' });
      toast('Report taken down');
      await refresh(true);
    });
    const missing = now.missing.slice(0, 6);
    return h('section', { class: 'card report' },
      h('div', { class: 'card-head' }, icon('flag'), h('h2', {}, 'Launch report'),
        badge?.says?.withdrawn ? h('span', { class: 'pill sm warn' }, 'Certificate withdrawn')
          : h('span', { class: `pill sm${now.certified ? ' good' : ''}` }, !now.certified ? 'Not certified yet' : latest?.certified ? 'Certified' : 'Ready to certify'),
        h('span', { class: 'end sub' }, latest ? `Last report ${ago(latest.at)}` : 'No report yet')),
      h('div', { class: 'card-body' },
        h('p', { class: 'small report-what' }, 'A dated page anyone with the link can open: every check, the evidence and a score. It says “Launch certified” only when every required check ran on Liftoff’s server and passed.'),
        h('div', { class: 'report-score' },
          h('div', { class: 'num' }, String(now.score), h('span', {}, '/100')),
          h('div', { class: 'small' }, [`${c.proven} proven by Liftoff`, c.reported - (c.auto || 0) ? `${c.reported - (c.auto || 0)} marked done by you or ${ai()}` : null, c.auto ? `${c.auto} found in the code` : null, c.failed ? `${c.failed} failing` : null, `${c.unproven + c.open} to go`].filter(Boolean).join(' · '))),
        !now.certified && missing.length ? h('div', { class: 'small report-need' }, `Still needed for “Launch certified”:`) : null,
        !now.certified && missing.length ? h('ul', { class: 'report-missing' },
          missing.map((m) => h('li', { key: m }, icon('circle'), h('span', {}, m))),
          now.missing.length > missing.length ? h('li', { key: 'more', class: 'more' }, h('span', {}, `and ${now.missing.length - missing.length} more`)) : null) : null,
        now.unnamed ? h('p', { class: 'small report-what' }, now.unnamed === 1 ? 'The public page counts the security check that hasn’t passed without naming it, so it doesn’t point anyone at a weakness.' : `The public page counts the ${now.unnamed} security checks that haven’t passed without naming them, so it doesn’t point anyone at a weakness.`) : null,
        h('div', { class: 'row' },
          h('button', { class: `btn${now.certified || !latest ? ' primary' : ''}`, disabled: locked(app), onclick: create }, icon('flag'), latest ? 'Make a new report' : 'Make the report'),
          locked(app) ? passHint() : null),
        badge ? h('div', { class: 'report-badge' },
          h('div', { class: 'k' }, 'Badge for your site'),
          h('div', { class: 'small' }, badgeSays(app, badge.says)),
          h('div', { class: 'row' },
            h('img', { class: 'badge-img', src: `${new URL(badge.image).pathname}?v=${latest?.id || 'none'}-${badge.says?.live ? 'l' : 's'}${badge.says?.certified ? 'c' : 'n'}`, alt: 'Your Liftoff badge', height: '20' }),
            h('span', { class: 'small grow' }, `${badge.clicks} ${badge.clicks === 1 ? 'visit' : 'visits'} from the badge`)),
          h('div', { class: 'row' },
            h('input', { class: 'in mono grow', type: 'text', readonly: true, value: badgeCode(badge), 'aria-label': 'Badge code', onfocus: (e) => e.currentTarget.select() }),
            h('button', { class: 'btn', onclick: () => copyText(badgeCode(badge), 'Copied the badge code. Paste it into your site’s footer.') }, icon('copy'), 'Copy'))) : null,
        r.history.length > 1 ? h('details', { class: 'report-history' },
          h('summary', {}, `Earlier reports (${r.history.length - 1})`),
          h('ul', {}, r.history.slice(1).map((x) => h('li', { key: x.id },
            h('span', { class: `pill sm${x.certified && !badge?.says?.withdrawn ? ' good' : ''}` }, x.certified ? (badge?.says?.withdrawn ? 'Withdrawn' : 'Certified') : 'Not certified'),
            h('button', { class: 'linkish grow', type: 'button', 'aria-pressed': String(C.reportShown[app.slug] === x.id), onclick: () => { C.reportShown[app.slug] = x.id; render(); } }, `${longDay(x.at)} · score ${x.score}`),
            h('button', { class: 'btn sm ghost', title: 'Take this report down', 'aria-label': 'Take this report down', onclick: takeDown(x.id) }, icon('trash')))))) : null,
        latest ? h('p', { class: 'small report-down' }, h('button', { class: 'link', onclick: takeDown(latest.id) }, 'Take the newest report down')) : null));
  }

  // Watching (lib/watch.mjs): once the app is live, Liftoff checks the site
  // every few minutes and runs every check again each day. What broke shows
  // here as an incident until it's fixed.
  const WATCH_WORD = { up: 'Up', down: 'Down', checking: 'Checking again', pending: 'Starting', off: 'Not watching' };
  const WATCH_TONE = { up: 'good', down: 'bad', checking: 'warn', pending: 'run', off: '' };
  const soon = (iso) => {
    const s = Math.max(0, (Date.parse(iso) - Date.now()) / 1000);
    if (s < 60) return 'in a moment';
    if (s < 3600) return `in ${Math.round(s / 60)}m`;
    return `in ${Math.round(s / 3600)}h`;
  };
  const span = (from, to) => {
    const m = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 60000));
    return m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
  };
  const pctText = (n) => (n === null || n === undefined ? '–' : `${n}%`);
  const shortDay = (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });

  // Lemon Squeezy and PayPal don't share which events reached the app.
  // Liftoff's own webhook gets a copy of each one, and the app's webhook
  // checks in for each it handled (lib/copies.mjs).
  const CHECKIN_LINE = "await fetch(process.env.LIFTOFF_CHECKIN_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event), signal: AbortSignal.timeout(3000) }).catch(() => {});";
  function copiesCard(app) {
    const c = app.cloud?.copies;
    if (!c) return null;
    const turn = (on) => (e) => busy(e.currentTarget, async () => {
      await post(`/api/apps/${app.slug}/watch/copies`, { on });
      await refresh(true);
      toast(on ? `Liftoff gets a copy of each ${c.name} event now` : `Event copies off. Liftoff removed its ${c.name} webhook.`);
    });
    const head = h('div', { class: 'card-head' }, icon('activity'), h('h2', {}, `${c.name} event copies`),
      c.on ? h('span', { class: `pill sm ${c.missed ? 'bad' : 'good'}` }, c.missed ? `${c.missed} missed` : 'On') : null);
    if (!c.on) {
      const wait = !c.connected ? h('button', { class: 'link', type: 'button', onclick: () => go('accounts') }, `Connect ${c.name} first`)
        : !c.hasLive ? h('span', { class: 'small' }, 'Add the live address first.') : null;
      return h('section', { class: 'card copies' }, head,
        h('div', { class: 'card-body' },
          h('p', { class: 'small' }, `${c.name} doesn’t share which events reached your app. Liftoff can add its own webhook in ${c.name} to get a copy of each payment event. Your webhook tells Liftoff each one it handled, so a missed payment gets caught, like with Stripe.`),
          h('p', { class: 'small' }, 'Free. Payments still go straight to your app.'),
          h('div', { class: 'row' }, h('button', { class: 'btn primary', disabled: !!wait, onclick: turn(true) }, icon('activity'), 'Get event copies'), wait)));
    }
    const counts = `Since ${shortDay(c.at)}: ${c.copies} ${c.copies === 1 ? 'copy' : 'copies'}, ${c.checkedIn} checked in${c.missed ? `, ${c.missed} missed` : ''}.`;
    return h('section', { class: 'card copies' }, head,
      h('div', { class: 'card-body' },
        h('p', { class: `small${c.missed ? ' bad' : ''}` }, counts),
        h('div', { class: 'k' }, 'Check-in address'),
        h('div', { class: 'row' },
          h('input', { class: 'in mono grow', type: 'text', readonly: true, value: c.checkinUrl, 'aria-label': 'Check-in address', onfocus: (e) => e.currentTarget.select() }),
          h('button', { class: 'btn', onclick: () => copyText(c.checkinUrl, 'Copied. Put it in LIFTOFF_CHECKIN_URL on your host.') }, icon('copy'), 'Copy')),
        h('p', { class: 'small' }, 'Put it in LIFTOFF_CHECKIN_URL on your host. Then add this line to your webhook, after it handles the event:'),
        h('div', { class: 'row' },
          h('input', { class: 'in mono grow', type: 'text', readonly: true, value: CHECKIN_LINE, 'aria-label': 'Check-in line', onfocus: (e) => e.currentTarget.select() }),
          h('button', { class: 'btn', onclick: () => copyText(CHECKIN_LINE, 'Copied the line. Paste it into your webhook.') }, icon('copy'), 'Copy')),
        h('div', { class: 'row' }, h('button', { class: 'btn quiet', onclick: turn(false) }, 'Turn off'))));
  }

  function watchCard(app) {
    const w = app.cloud?.watch;
    if (!w?.enabled) return null;
    const pause = (paused) => (e) => busy(e.currentTarget, async () => {
      await post(`/api/apps/${app.slug}/watch`, { paused });
      toast(paused ? 'Watching paused for this app' : 'Watching again');
      await refresh(true);
    });
    const checkNow = (e) => busy(e.currentTarget, async () => {
      await post(`/api/apps/${app.slug}/watch/check`);
      await refresh(true);
      const now = appOf(app.slug)?.cloud?.watch;
      toast(now?.uptime?.ok ? `${hostOf(now.target)} answered` : `${hostOf(w.target)} didn’t answer`);
    });
    const head = h('div', { class: 'card-head' }, icon('activity'), h('h2', {}, 'Watching'),
      w.watching ? h('span', { class: `pill sm ${WATCH_TONE[w.status] || ''}` }, w.status === 'pending' || w.status === 'checking' ? h('span', { class: 'd' }) : null, WATCH_WORD[w.status] || w.status) : null,
      h('span', { class: 'end sub' }, w.watching && w.uptime ? `Checked ${ago(w.uptime.at)}` : w.paused ? 'Paused' : ''));
    const copied = !!app.cloud?.copies?.on;
    const what = `Liftoff checks ${w.target ? hostOf(w.target) : 'your live site'} ${everyMin(w.everyMinutes)}, runs every check again once a day${w.delivery ? copied ? `, checks every hour that each ${w.delivery.from} event reached your webhook` : `, asks ${w.delivery.from || 'Stripe'} every hour about payment events your webhook didn’t take` : ''}, and tells you when something breaks.`;

    // A monthly plan (lib/billing.mjs), Watch or Pro, pays for watching.
    // It's managed on the Plan tab; here one line says where it stands.
    const price = app.cloud?.pass?.pro ? `${usd0(app.cloud.pass.pro.usd)}/month` : '';
    const watchPrice = app.cloud?.pass?.watch ? `${usd0(app.cloud.pass.watch.usd)}/month` : '';
    const github = app.cloud?.source?.type === 'github';
    const proAdds = github && app.cloud?.checkups?.why !== 'off';
    const badgeLine = !!app.cloud?.report?.badge && !app.cloud.report.badge.says?.withdrawn;
    const plan = () => {
      const pro = w.pro;
      const p = pro?.via === 'pro' ? pro.plan : null;
      const word = planWord(pro);
      const said = pro?.via === 'pass' ? `Included with the Launch Pass until ${shortDay(pro.until)}.`
        : p?.pastDue ? `Stripe couldn’t take the last ${word} payment.`
        : p?.endsAt ? `${word} ends on ${shortDay(p.endsAt)}, and watching stops then.`
        : p ? `Watching is on ${word}.` : null;
      if (!said) return null;
      return h('p', { class: `small watch-plan-line${p?.pastDue ? ' bad' : ''}` }, `${said} `,
        h('button', { class: 'link', type: 'button', onclick: () => Board.setTab('plan') }, p?.pastDue ? 'Update the card on the Plan tab' : pro?.via === 'pass' ? 'See the plans on the Plan tab' : `Manage ${word} on the Plan tab`));
    };

    // Pull requests on GitHub (lib/prs.mjs): checked before they merge, when on.
    const prs = app.cloud?.prs;
    const prToggle = (on) => (e) => busy(e.currentTarget, async () => {
      await post(`/api/apps/${app.slug}/watch/prs`, { on });
      toast(on ? 'Checking the open pull requests now' : 'Stopped checking pull requests');
      await refresh(true);
    });
    const prSaid = (p) => (p.result === 'ok' ? 'nothing broken' : p.result === 'problems' ? p.problems.map((x) => `${x.title}: ${x.detail}`).join('; ') : p.detail || 'couldn’t check it');
    const prBlock = () => {
      if (!prs) return null;
      const head = h('div', { class: 'k' }, 'Pull requests');
      if (!prs.on) {
        return h('div', { class: 'watch-prs' }, head,
          h('p', { class: 'small' }, 'Liftoff can check each pull request before it’s merged, for secret keys in the files it changes and launch checks it would break. The answer shows on GitHub next to your other checks.'),
          h('div', { class: 'row' }, h('button', { class: 'btn', onclick: prToggle(true) }, icon('pr'), 'Check pull requests')));
      }
      const list = prs.prs || [];
      const posted = list.find((p) => p.statusError);
      return h('div', { class: 'watch-prs' }, head,
        prs.error ? h('p', { class: 'small watch-note' }, prs.error) : null,
        list.length ? h('ul', { class: 'watch-lines' }, list.map((p) => h('li', { key: `pr${p.number}`, class: p.result === 'problems' ? 'bad' : p.result === 'error' ? 'wait' : '' },
          icon(p.result === 'problems' ? 'x' : p.result === 'ok' ? 'checkCircle' : 'clock'),
          h('span', {}, h('a', { href: p.url, target: '_blank', rel: 'noopener' }, `#${p.number} ${p.title}`), `: ${prSaid(p)}`))))
          : h('p', { class: 'small' }, prs.running || !prs.checkedAt ? 'Checking the open pull requests…' : 'No open pull requests right now.'),
        posted ? h('p', { class: 'small watch-note' }, `GitHub didn’t take Liftoff’s answer on #${posted.number} (${posted.statusError}), so it only shows here.`) : null,
        h('p', { class: 'small watch-what' }, `New commits are checked within ${prs.everyMinutes} minutes. On GitHub the answer is the check named “Liftoff”.`),
        h('div', { class: 'row' }, h('button', { class: 'btn quiet', onclick: prToggle(false) }, 'Stop checking pull requests')));
    };

    // Pro's weekly check-up (lib/checkups.mjs): the assistant looks the app over and fixes what broke.
    const cu = app.cloud?.checkups;
    const cuToggle = (on) => (e) => busy(e.currentTarget, async () => {
      await post(`/api/apps/${app.slug}/watch/checkups`, { on });
      toast(on ? 'Weekly check-ups are on' : 'Weekly check-ups are off');
      await refresh(true);
    });
    const checkupBlock = () => {
      // On Watch: the check-up is what Pro adds, so say so where it would be.
      if (!cu?.offer && cu?.why === 'watch-plan' && github) {
        const p = w.pro?.plan;
        return h('div', { class: 'watch-checkup' }, h('div', { class: 'k' }, 'Weekly check-up'),
          h('p', { class: 'small' }, `With Pro, ${ai()} looks the app over once a week when the code changed or a check broke, and fixes what broke in a draft pull request.`),
          p && !p.pastDue && !p.endsAt ? h('div', { class: 'row' }, h('button', { class: 'btn', onclick: switchPlan(app.slug, 'pro') }, icon('wrench'), `Switch to Pro · ${price}`)) : null);
      }
      if (!cu?.offer) return null;
      const head = h('div', { class: 'k' }, 'Weekly check-up');
      const what = `Once a week, when the code changed or a check broke, ${ai()} looks the app over, fixes what broke and opens a draft pull request for you to review. It’s part of Pro and uses none of this app’s tokens.`;
      if (!cu.on) {
        return h('div', { class: 'watch-checkup' }, head,
          h('p', { class: 'small' }, what, cu.offer === 'free' ? ' Liftoff pays for it, so on free accounts it’s off until you turn it on.' : ''),
          h('div', { class: 'row' }, h('button', { class: 'btn', onclick: cuToggle(true) }, icon('wrench'), 'Turn on weekly check-ups')));
      }
      const going = cu.current && OPEN.has(cu.current.status) ? cu.current : null;
      const lines = cu.history.slice(0, 3).map((x, i) => h('li', { key: `cu${i}`, class: x.skipped ? 'wait' : '' },
        icon(x.pr ? 'pr' : x.skipped ? 'clock' : 'checkCircle'),
        h('span', {}, `${shortDay(x.at)}: ${x.note}`, x.pr ? [' · ', h('a', { href: x.pr.url, target: '_blank', rel: 'noopener' }, `pull request #${x.pr.number}`)] : null)));
      return h('div', { class: 'watch-checkup' }, head,
        h('p', { class: 'small' }, what),
        going ? h('p', { class: 'small' }, `${ai()}’s check-up is going now.`) : h('p', { class: 'small watch-what' }, cu.nextAt ? `Next check-up ${Date.parse(cu.nextAt) - Date.now() > 86400000 ? `on ${shortDay(cu.nextAt)}` : soon(cu.nextAt)}.` : 'The first check-up is scheduled within a few minutes.'),
        lines.length ? h('ul', { class: 'watch-lines' }, lines) : null,
        h('div', { class: 'row' },
          going ? h('button', { class: 'btn', onclick: () => openRun(app.slug, going.runId) }, icon('play'), 'Open the check-up') : null,
          h('button', { class: 'btn quiet', onclick: cuToggle(false) }, 'Turn off weekly check-ups')));
    };

    if (!w.watching) {
      const body = [h('p', { class: 'small watch-what' }, what)];
      if (w.why === 'no-live-url') body.push(h('p', { class: 'small watch-note' }, 'Add the live address under Deployments and watching starts on its own.'));
      if (w.why === 'not-pro') {
        const ended = w.pro?.via === 'ended';
        const lead = ended ? `The 30 days of watching that came with this app’s Launch Pass ended on ${shortDay(w.pro.until)}.` : null;
        if (watchPrice) {
          // Watch first: the small monthly plan. Pro only where it adds the check-up.
          body.push(h('p', { class: 'small watch-note' }, [lead,
            `Watch keeps it checked for ${watchPrice}${badgeLine ? ', with the badge live while every check passes' : ''}.`,
            proAdds ? `Pro, ${price}, adds a weekly check-up by ${ai()}.` : null,
            ended ? 'Cancel any time.' : 'Cancel any time. A Launch Pass includes the first 30 days.'].filter(Boolean).join(' ')),
          notYet(app) ? notYetNote() : h('div', { class: 'row' },
            h('button', { class: 'btn primary', onclick: startPro(app.slug, 'watch') }, icon('activity'), `${ended ? 'Keep watching' : 'Start Watch'} · ${watchPrice}`),
            proAdds ? h('button', { class: 'btn', onclick: startPro(app.slug, 'pro') }, `Start Pro · ${price}`) : null),
          notYet(app) ? null : agree('Starting a plan, you agree to'));
        } else {
          body.push(h('p', { class: 'small watch-note' }, ended
            ? `${lead} Pro keeps it going for ${price}${badgeLine ? ', with the “Launch certified” badge live while every check passes' : ''}, and you can cancel any time.`
            : `Watching is part of Pro: ${price} for this app${proAdds ? `, with a weekly check-up by ${ai()}` : ''}, and you can cancel any time. A Launch Pass includes the first 30 days.`),
          notYet(app) ? notYetNote() : h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: startPro(app.slug) }, icon('activity'), `${ended ? 'Keep watching' : 'Start Pro'} · ${price}`)),
          notYet(app) ? null : agree('Starting Pro, you agree to'));
        }
      }
      if (w.why === 'paused') {
        body.push(h('p', { class: 'small watch-note' }, 'Paused: Liftoff isn’t checking this app.'),
          h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: pause(false) }, icon('play'), 'Watch again')), plan());
      }
      return h('section', { class: 'card watch off' }, head, h('div', { class: 'card-body' }, body));
    }

    const u = w.uptime;
    const d = w.daily;
    const open = w.incidents.open;

    // "Fix it": a run for what broke (lib/digest.mjs fixList). A domain is
    // renewed by a person, so it isn't on the list.
    const fixable = open.filter((i) => i.kind !== 'domain');
    const runOpen = app.cloud?.run && OPEN.has(app.cloud.run.status) ? app.cloud.run : null;
    const fixIt = (e) => busy(e.currentTarget, async () => {
      if (!confirm(`Start a run for ${ai()} to fix ${fixable.map((i) => fixWord(i.title)).join(', ')}? It uses tokens from this app’s Launch Pass.`)) return;
      const run = await post(`/api/apps/${app.slug}/runs`, { fix: true });
      await openRun(app.slug, run.id);
    });
    const fixBlock = () => {
      if (!fixable.length || !C.me?.ai.ok) return null;
      const what = `${ai()} looks for the cause, fixes it, and proves the fix with Verify. Code changes come back for you to review before they go live.`;
      if (locked(app)) return h('div', { class: 'watch-fix' }, h('p', { class: 'small' }, `${what} Runs are part of the Launch Pass.`), notYet(app) ? null : h('div', { class: 'row' }, h('button', { class: 'btn', onclick: buyPass(app.slug) }, icon('rocket'), `Get the Launch Pass · ${usd0(app.cloud.pass.price.usd)}`)));
      if (runOpen) return h('div', { class: 'watch-fix' }, h('p', { class: 'small' }, `${what} A run is going on this app now.`), h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => openRun(app.slug, runOpen.id) }, icon('play'), 'Open the run')));
      const left = tokensLeft(app);
      return h('div', { class: 'watch-fix' },
        h('p', { class: 'small' }, what, usedUp(app) ? ` ${outOfTokens(app)}` : left === Infinity ? '' : ` Up to ${tok(Math.min(C.me?.limits.runBudgetTokens ?? Infinity, left))} from the ${tok(left)} left on the pass.`),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: fixIt, disabled: usedUp(app) }, icon('wrench'), 'Fix it')));
    };
    const recent = w.incidents.recent;
    const label = { up: 'Up', down: 'Down', part: 'Partly down', none: 'Not checked' };
    // Payment events Stripe, Paddle or Polar couldn't deliver to the webhook (pay-delivery), every hour.
    const dl = w.delivery;
    const payer = dl?.from || 'Stripe';
    const deliveryLine = !dl ? null
      : !dl.at ? `${payer}’s payment deliveries are checked within a few minutes, then every hour.`
      : dl.ok === true ? `${copied ? `Every ${payer} event reached the webhook` : `${payer} delivered every payment event to the webhook`}, checked ${ago(dl.at)}. Checked every hour.`
      : dl.ok === false ? `Some payment events didn’t reach the webhook, checked ${ago(dl.at)}. Checked every hour.`
      : `Payment deliveries: ${String(dl.detail || 'not checked yet').replace(/[.\s]+$/, '')}.`;
    const certLine = d?.cert && !d.cert.error && d.cert.days !== null ? `HTTPS certificate good for ${d.cert.days} more day${d.cert.days === 1 ? '' : 's'}` : null;
    const domainLine = d?.domain?.days !== null && d?.domain?.days !== undefined ? `${d.domain.name} registered for ${d.domain.days} more day${d.domain.days === 1 ? '' : 's'}` : null;
    return h('section', { class: `card watch${w.status === 'down' ? ' down' : ''}` }, head,
      h('div', { class: 'card-body' },
        u ? h('div', { class: 'watch-facts' },
          h('div', {}, h('div', { class: 'k' }, 'Last 24 hours'), h('div', { class: 'v' }, pctText(u.day))),
          h('div', {}, h('div', { class: 'k' }, u.from ? `Since ${shortDay(u.from)}` : 'Last 30 days'), h('div', { class: 'v' }, pctText(u.month))),
          h('div', {}, h('div', { class: 'k' }, 'Answers in'), h('div', { class: 'v' }, u.typicalMs === null ? '–' : `${num(u.typicalMs)} ms`))) : h('p', { class: 'small watch-what' }, `${what} The first check runs within a minute.`),
        u ? h('div', { class: 'watch-bars', role: 'img', 'aria-label': `Uptime over the last 24 hours: ${pctText(u.day)}` },
          w.bars.map((b, i) => h('span', { key: `b${i}`, class: b, title: label[b] }))) : null,
        u ? h('div', { class: 'watch-axis small', 'aria-hidden': 'true' }, h('span', {}, '24 hours ago'), h('span', {}, 'Now')) : null,
        open.length ? h('ul', { class: 'watch-incidents' }, open.map((i) => h('li', { key: i.id, class: 'open' }, icon('x'),
          h('div', { class: 'grow' }, h('div', { class: 'name' }, i.title), h('div', { class: 'small' }, `${i.detail} · since ${ago(i.openedAt)}`))))) : null,
        fixBlock(),
        h('ul', { class: 'watch-lines' },
          d ? h('li', { key: 'daily', class: d.failed ? 'bad' : '' }, icon(d.failed ? 'x' : 'checkCircle'), h('span', {}, `Every check ran again ${ago(d.at)}: ${d.passed} passed${d.failed ? `, ${d.failed} failing` : ''}. Next run ${soon(d.next)}.`)) : h('li', { key: 'daily', class: 'wait' }, icon('clock'), h('span', {}, 'Every check runs again within a few minutes, then once a day.')),
          deliveryLine ? h('li', { key: 'delivery', class: dl.ok === false ? 'bad' : dl.ok === true ? '' : 'wait' }, icon(dl.ok === false ? 'x' : dl.ok === true ? 'checkCircle' : 'clock'), h('span', {}, deliveryLine)) : null,
          certLine ? h('li', { key: 'cert', class: d.cert.days <= 14 || d.cert.trusted === false ? 'bad' : '' }, icon(d.cert.days <= 14 || d.cert.trusted === false ? 'x' : 'checkCircle'), h('span', {}, certLine)) : null,
          domainLine ? h('li', { key: 'domain', class: d.domain.days <= 30 ? 'bad' : '' }, icon(d.domain.days <= 30 ? 'x' : 'checkCircle'), h('span', {}, domainLine)) : null),
        recent.length ? h('details', { class: 'watch-history' },
          h('summary', {}, `Fixed recently (${recent.length})`),
          h('ul', {}, recent.map((i) => h('li', { key: i.id }, h('span', { class: 'grow' }, i.title), h('span', { class: 'small' }, `${shortDay(i.openedAt)}, ${span(i.openedAt, i.closedAt)}`))))) : null,
        h('p', { class: 'small watch-alerts' }, C.me?.alerts?.channel ? `Alerts go to ${C.me.alerts.channel.label}.` : 'Get alerts in Slack or Discord: ', C.me?.alerts?.channel ? null : h('button', { class: 'link', type: 'button', onclick: () => go('settings') }, 'add a webhook in Account settings')),
        prBlock(),
        checkupBlock(),
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: checkNow }, icon('refresh'), 'Check now'),
          h('button', { class: 'btn quiet', onclick: pause(true) }, 'Pause watching')),
        plan()));
  }

  // An app that's already live: its address, so the free Verify can check
  // hosting, HTTPS and the legal pages without a run. Saving it empty removes it.
  function liveForm(app) {
    const id = `live-${app.slug}`;
    const save = (e) => {
      e.preventDefault();
      const url = e.currentTarget.elements.url.value.trim();
      if (url === (app.liveUrl || '')) return;
      busy(e.submitter, async () => {
        await post(`/api/apps/${app.slug}/live`, { url });
        toast(url ? 'Saved. Press Verify to check the live site.' : 'Live address removed');
        await refresh(true);
      });
    };
    return h('form', { class: 'live-form', onsubmit: save },
      h('label', { class: 'k', for: id }, app.liveUrl ? 'Live address' : 'Already live?'),
      app.liveUrl ? null : h('div', { class: 'small' }, 'Add its address so Verify can check hosting, HTTPS and the privacy and terms pages.'),
      h('div', { class: 'row' },
        h('input', { id, name: 'url', class: 'in grow', type: 'text', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://myapp.com', value: app.liveUrl || '' }),
        h('button', { class: 'btn', type: 'submit', 'aria-label': 'Save the live address' }, 'Save')));
  }

  // The ids Verify and Pulse use to find the app's project at each service.
  // Most are found by themselves, so they sit folded under the Settings tab.
  function serviceSettingsCard(app) {
    const keys = C.me?.settings || {};
    const names = Object.keys(keys);
    if (!names.length) return null;
    const filled = names.filter((k) => app.config[k]).length;
    const openKey = `svc:${app.slug}`;
    // A value the server turns down stays marked, with why, until it's changed:
    // the toast alone goes, and the field would look saved.
    C.svcErr ||= {};
    const errKey = (k) => `${app.slug}:${k}`;
    const save = (k, value) => {
      if ((app.config[k] || '') === value.trim()) {
        if (C.svcErr[errKey(k)]) { delete C.svcErr[errKey(k)]; render(); }
        return;
      }
      busy(null, async () => {
        try {
          await post(`/api/apps/${app.slug}/settings`, { key: k, value });
        } catch (e) {
          // Kept with what was typed, so the field shows the value that was turned down.
          C.svcErr[errKey(k)] = { message: e.message, value };
          render();
          throw e;
        }
        delete C.svcErr[errKey(k)];
        toast(value.trim() ? `Saved ${k}` : `Cleared ${k}`);
        await refresh(true);
      });
    };
    return h('section', { class: 'card svc-card', key: 'svc' },
      h('details', { class: 'svc', open: !!C.open[openKey], ontoggle: (e) => { C.open[openKey] = e.currentTarget.open; } },
        h('summary', { class: 'card-head' }, icon('chevron', 'chev'), h('h2', {}, 'Service details'), h('span', { class: 'count' }, `${filled}/${names.length}`),
          h('span', { class: 'end sub' }, 'Advanced')),
        h('div', { class: 'card-body' },
          h('p', { class: 'small svc-what' }, 'Verify and Pulse read these to find this app’s project at each service. Most are found on their own: fill one in when a check says it can’t find something.'),
          Object.entries(keys).map(([k, d]) => h('div', { class: 'set' + (C.svcErr[errKey(k)] ? ' bad' : ''), key: k },
            h('div', {}, h('div', { class: 'k' }, k), h('div', { class: 'd' }, d)),
            C.svcErr[errKey(k)] ? h('p', { class: 'set-err', id: `svc-err-${k}`, role: 'alert' }, ((m) => m[0].toUpperCase() + m.slice(1))(C.svcErr[errKey(k)].message.replace(`${k}: `, ''))) : null,
            h('input', {
              class: 'in', type: 'text', value: C.svcErr[errKey(k)] ? C.svcErr[errKey(k)].value : app.config[k] || '', 'aria-label': k, 'aria-invalid': C.svcErr[errKey(k)] ? 'true' : null, 'aria-describedby': C.svcErr[errKey(k)] ? `svc-err-${k}` : null, placeholder: { 'health.path': '/api/health', 'signup.path': '/signup', 'signin.path': '/login', 'preview.url': 'https://my-app-git-main.vercel.app', 'ios.bundle': 'com.example.app', 'android.package': 'com.example.app' }[k] || '',
              onchange: (e) => save(k, e.currentTarget.value),
              onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } },
            }))))));
  }

  function removeCard(app) {
    return h('section', { class: 'card remove-card', key: 'remove' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Remove app')),
      h('div', { class: 'card-body' },
        h('div', { class: 'row danger-zone' },
          h('span', { class: 'small grow' }, 'Removing deletes the imported code, records and run history from Liftoff Cloud. Nothing changes in your repo or services.'),
          h('button', { class: 'btn danger', onclick: (e) => busy(e.currentTarget, async () => {
            const plan = app.cloud?.watch?.pro?.via === 'pro' && !app.cloud.watch.pro.plan?.endsAt;
            if (!confirm(`Remove ${app.name} from Liftoff Cloud?${plan ? ` Its ${planWord(app.cloud.watch.pro)} plan stops renewing.` : ''}`)) return;
            await api(`/api/apps/${app.slug}`, { method: 'DELETE' });
            await refresh(true);
            go('overview');
          }) }, icon('trash'), 'Remove app'))));
  }

  // ---------- the app page's tabs ----------

  // Report (when the app can have one) and Plan join board.js's tabs:
  // Launch, Checks, Report, Live, Plan, Settings.
  function appTabs(app, tabs) {
    const out = tabs.map((t) => ({ ...t }));
    const at = (id) => out.findIndex((t) => t.id === id);
    const w = app.cloud?.watch;
    const live = out[at('live')];
    if (live && w?.watching) {
      live.dot = { up: 'live', down: 'down', checking: 'warn', pending: 'run' }[w.status] || '';
      live.hint = WATCH_WORD[w.status] || '';
    }
    const r = app.cloud?.report;
    if (r) {
      const withdrawn = !!r.badge?.says?.withdrawn;
      const cert = r.latest?.certified && !withdrawn;
      out.splice(at('live'), 0, { id: 'report', label: 'Report', count: cert ? 'Certified' : withdrawn ? 'Withdrawn' : '', tone: cert ? 'good' : withdrawn ? 'warn' : '' });
    }
    const p = app.cloud?.pass;
    const planCount = !p?.enabled ? 'Off' : p.free ? 'Free' : p.pass ? 'Active' : p.revoked ? (p.revoked.why === 'dispute' && p.revoked.open ? 'On hold' : 'Taken back') : '';
    const pastDue = w?.pro?.plan?.pastDue;
    out.splice(at('settings'), 0, { id: 'plan', label: 'Plan', count: pastDue ? 'Card failed' : planCount, tone: pastDue || p?.revoked ? 'bad' : p?.pass ? 'good' : '' });
    return out;
  }

  // The live site is down: said above every tab, until you look at the Live tab.
  function downAlert(app) {
    const w = app.cloud?.watch;
    if (w?.status !== 'down') return null;
    const open = w.incidents?.open || [];
    return h('section', { class: 'card next run-card needs down-alert', key: 'down' },
      h('span', { class: 'tile' }, icon('activity')),
      h('div', { class: 'grow' },
        h('div', { class: 'small' }, 'Watching'),
        h('h2', {}, `${hostOf(w.target) || app.name} is down`),
        h('p', {}, open.length ? open.map((i) => i.title).join(' · ') : 'The live site isn’t answering.')),
      h('div', { class: 'acts' }, h('button', { class: 'btn primary', onclick: () => Board.setTab('live') }, 'See what broke', icon('arrow'))));
  }

  // The Launch tab's side: where the app's pass stands, and the way to it.
  function passSummary(app) {
    const p = app.cloud?.pass;
    if (!p?.enabled || p.free) return null;
    const toPlan = h('button', { class: 'btn quiet sm', type: 'button', onclick: () => Board.setTab('plan') }, 'Plan', icon('arrow'));
    if (p.pass) {
      const t = p.pass.tokens;
      return h('section', { class: 'card pass-mini', key: 'pass-mini' },
        h('div', { class: 'card-head' }, icon('rocket'), h('h2', {}, 'Launch Pass'), h('span', { class: 'pill sm good' }, 'Active'), h('span', { class: 'end' }, toPlan)),
        h('div', { class: 'card-body' }, h('p', { class: 'small' }, allHeld(t) ? 'The run going now holds every token left.' : t.usedUp ? 'The tokens on this pass are used up. Another pass adds more.' : `${num(t.left)} of ${tok(t.included)} left for runs.`)));
    }
    return h('section', { class: 'card pass-mini', key: 'pass-mini' },
      h('div', { class: 'card-head' }, icon('rocket'), h('h2', {}, 'Launch Pass'), h('span', { class: 'end sub' }, `${usd0(p.price.usd)} once`)),
      h('div', { class: 'card-body' },
        h('p', { class: 'small' }, p.revoked ? 'This app’s Launch Pass was taken back. The Plan tab says why, and how to get it again.'
          : `For launch day: runs with ${ai()}, the purchase test and the launch report. The scan, leaked keys and the launch score stay free.`),
        h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => Board.setTab('plan') }, p.revoked ? 'Open the Plan tab' : 'See what’s included', icon('arrow')))));
  }

  // ---------- Report tab: the report itself, opened right here ----------

  // A report page shown inside the app (/r/<id>?embed=1, same origin): it
  // takes the height of what's in it, and the app's light or dark.
  function syncFrame(frame) {
    let doc;
    try { doc = frame.contentDocument; } catch { return null; }
    if (!doc?.documentElement) return null;
    const t = window.LiftoffTheme?.resolved();
    if (t && doc.documentElement.dataset.theme !== t) doc.documentElement.dataset.theme = t;
    return doc;
  }
  function fitFrame(frame, id) {
    const doc = syncFrame(frame);
    if (!doc?.body) return;
    frame.__ro?.disconnect();
    const fit = () => {
      const px = Math.ceil(doc.documentElement.offsetHeight);
      if (!px || C.frameH[id] === px) return;
      C.frameH[id] = px;
      frame.style.setProperty('height', `${px}px`);
    };
    fit();
    frame.__ro = new ResizeObserver(fit);
    frame.__ro.observe(doc.documentElement);
    frame.classList.add('ready');
  }
  addEventListener('liftoff-theme', () => { for (const f of document.querySelectorAll('.report-frame')) syncFrame(f); });

  function reportViewer(app, r, x) {
    const newest = x.id === r.latest?.id;
    const withdrawn = !!r.badge?.says?.withdrawn;
    const path = (() => { try { return new URL(x.url).pathname; } catch { return `/r/${x.id}`; } })();
    const px = C.frameH[x.id];
    return h('section', { class: 'card report-view', key: `rv-${x.id}` },
      h('div', { class: 'card-head' }, icon('file'),
        h('h2', {}, newest ? 'Your launch report' : `Earlier report: ${longDay(x.at)}`),
        h('span', { class: `pill sm${x.certified && !withdrawn ? ' good' : ''}` }, x.certified ? (withdrawn ? 'Withdrawn' : 'Certified') : 'Not certified'),
        h('span', { class: 'end' },
          newest ? null : h('button', { class: 'btn quiet sm', type: 'button', onclick: () => { delete C.reportShown[app.slug]; render(); } }, 'Show the newest'),
          h('button', { class: 'btn sm', type: 'button', onclick: () => copyText(x.url, 'Copied the report’s link. Anyone with it can open the report.') }, icon('copy'), 'Copy link'),
          h('a', { class: 'btn sm', href: x.url, target: '_blank', rel: 'noopener' }, 'Public page', icon('external')))),
      h('p', { class: 'small report-view-what' }, newest
        ? `What anyone with the link sees, made ${longDay(x.at)}. Make a new report to bring it up to date.`
        : `A snapshot from ${longDay(x.at)}. Its link still works, and it points readers to the newest report.`),
      h('iframe', {
        class: 'report-frame' + (px ? ' ready' : ''), key: `rf-${x.id}`, src: `${path}?embed=1`, title: `${app.name}: launch report, ${longDay(x.at)}`,
        style: px ? { height: `${px}px` } : {}, onload: (e) => fitFrame(e.currentTarget, x.id),
      }));
  }

  function reportTab(app) {
    const r = app.cloud?.report;
    if (!r) return null;
    const want = C.reportShown[app.slug];
    const x = (want && r.history.find((y) => y.id === want)) || r.latest;
    if (!x) return Board.twoCols(reportCard(app), null);
    return Board.twoCols(reportViewer(app, r, x), reportCard(app), 'report-cols');
  }

  // ---------- Plan tab: everything Liftoff sells for this app ----------

  // "every 5 minutes", or "every minute" when it's one.
  const everyMin = (n) => (Number(n) === 1 ? 'every minute' : `every ${n} minutes`);
  // Which monthly plan watches an app (lib/billing.mjs pro().level): Watch or Pro.
  const planWord = (pro) => (pro?.via === 'pro' && pro.level === 'watch' ? 'Watch' : 'Pro');
  const PLAN_WORD = { watch: 'Watch', pro: 'Pro' };
  const startPro = (slug, plan = 'pro') => (e) => busy(e.currentTarget, async () => {
    const { url } = await post(`/api/apps/${slug}/pro`, { plan });
    location.href = url;
  });
  const switchPlan = (slug, plan) => (e) => busy(e.currentTarget, async () => {
    if (!confirm(`Switch this app to ${PLAN_WORD[plan]}? Stripe works out the difference for the rest of this month and puts it on your next bill.`)) return;
    await post(`/api/apps/${slug}/pro/switch`, { plan });
    toast(`Switched to ${PLAN_WORD[plan]}.`);
    await refresh(true);
  });
  const renewPro = (slug, on, word = 'Pro') => (e) => busy(e.currentTarget, async () => {
    await post(`/api/apps/${slug}/pro/renew`, { renew: on });
    toast(on ? `${word} renews again` : `${word} won’t renew. Liftoff keeps watching until the month you paid for ends.`);
    await refresh(true);
  });
  const billingPage = (slug) => (e) => busy(e.currentTarget, async () => {
    const { url } = await post(`/api/apps/${slug}/pro/billing`);
    location.href = url;
  });

  // What's free for every app, first on the Plan tab: the scan (leaked keys
  // and the security checks with it), Verify and release readiness, with what
  // they found for this app.
  function freeCard(app) {
    // What the scan found in the code first (the most serious first), then
    // what Verify proved isn't working.
    const scanIds = (app.cloud?.scan?.failing || []).map((f) => f.id);
    const problems = [...scanIds.map((id) => app.checklist.find((c) => c.id === id)), ...app.checklist.filter((c) => c.verify?.ok === false && !scanIds.includes(c.id))].filter(Boolean).slice(0, 3);
    return h('section', { class: 'card plan-free', key: 'free' },
      h('div', { class: 'card-head' }, icon('shield'), h('h2', {}, 'Free'), h('span', { class: 'pill sm good' }, 'Every app')),
      h('div', { class: 'card-body' },
        h('p', { class: 'small' }, 'The scan, leaked keys and the security checks, Verify against your live services, and release readiness. Run them as often as you like.'),
        // The same number as the ring at the top of the page, so one page shows one score.
        h('div', { class: 'report-score' }, h('div', { class: 'num' }, String(pctOf(app)), h('span', {}, '%')), h('div', { class: 'small' }, 'Release readiness: the steps and checks done so far')),
        problems.length ? [
          h('div', { class: 'k' }, 'Top problems found'),
          h('ul', { class: 'report-missing' }, problems.map((c) => h('li', { key: c.id }, icon('x'), h('span', {}, problemTitle(c, c.id))))),
        ] : null,
        h('div', { class: 'row' }, h('button', { class: 'btn quiet', type: 'button', onclick: () => Board.setTab('checks') }, 'Open Checks', icon('arrow')))));
  }

  // The monthly plans (lib/billing.mjs), one per app: Watch, every check
  // again each day with alerts, and Pro, which adds the weekly check-up.
  function proCard(app) {
    const w = app.cloud?.watch;
    const pass = app.cloud?.pass;
    if (!w?.enabled || !pass?.enabled || pass.free || !pass.pro) return null;
    const pro = w.pro || { via: 'none' };
    const p = pro.via === 'pro' ? pro.plan : null;
    const on = p ? (pro.level === 'watch' ? 'watch' : 'pro') : null;
    const word = on ? PLAN_WORD[on] : 'A plan';
    const usd = { watch: pass.watch?.usd || null, pro: pass.pro.usd };
    const monthly = (k) => `${usd0(usd[k])}/month`;
    // A badge withdrawn with a refunded pass doesn't stay live with a plan.
    const badge = !!app.cloud?.report?.badge && !app.cloud.report.badge.says?.withdrawn;
    const checkups = app.cloud?.source?.type === 'github' && app.cloud?.checkups?.why !== 'off';
    // Pro adds the weekly check-up, so an app that can't have one (a zip,
    // or check-ups off) is offered Watch alone.
    const plans = [usd.watch ? 'watch' : null, !usd.watch || checkups || on === 'pro' ? 'pro' : null].filter(Boolean);
    const noAddress = w.why === 'no-live-url' && !p;
    const settled = !!p && !p.pastDue && !p.endsAt;
    const manage = pass.pro.billingPage ? h('button', { class: 'btn quiet', type: 'button', onclick: billingPage(app.slug) }, 'Billing', icon('external')) : null;
    const lines = {
      watch: ['Every launch check again each day, leaked keys included', `The live site checked ${everyMin(w.everyMinutes)}`, 'Alerts in Slack or Discord, and a weekly digest', badge ? 'The “Launch certified” badge stays live' : null],
      pro: usd.watch
        ? ['Everything in Watch', checkups ? `A weekly check-up by ${ai()}, who fixes what broke in a pull request` : null]
        : [`The live site ${everyMin(w.everyMinutes)}, and every check again each day`, 'Alerts in Slack or Discord, and a weekly digest', badge ? 'The “Launch certified” badge stays live' : null, checkups ? `A weekly check-up by ${ai()}, who fixes what broke in a pull request` : null],
    };
    const option = (k) => {
      const mine = on === k;
      let act = null;
      if (!p && !noAddress && !pass.notYet) {
        const first = k === plans[0];
        const label = pro.via === 'ended' && first ? 'Keep watching' : `${pro.via === 'pass' ? 'Add' : 'Start'} ${PLAN_WORD[k]}`;
        act = h('button', { class: first ? 'btn primary' : 'btn', type: 'button', onclick: startPro(app.slug, k) }, icon('activity'), `${label} · ${monthly(k)}`);
      } else if (settled && !mine) {
        act = h('button', { class: 'btn', type: 'button', onclick: switchPlan(app.slug, k) }, `Switch to ${PLAN_WORD[k]}`);
      }
      return h('div', { class: `plan-option${mine ? ' on' : ''}`, key: k },
        h('div', { class: 'plan-top' }, h('h3', {}, PLAN_WORD[k]), mine ? h('span', { class: 'pill sm good' }, 'Your plan') : null,
          h('span', { class: 'plan-price' }, h('b', {}, usd0(usd[k])), h('span', {}, '/month'))),
        h('ul', { class: 'pass-list' }, lines[k].filter(Boolean).map((x) => h('li', { key: x }, icon('check'), h('span', {}, x)))),
        act ? h('div', { class: 'row' }, act) : null);
    };
    let pill = null;
    let said;
    let acts = [];
    let agreeTo = null;
    if (p?.pastDue) {
      pill = h('span', { class: 'pill sm bad' }, 'Payment failed');
      said = `Stripe couldn’t take the last ${word} payment and is trying again. Update the card so watching doesn’t stop.`;
      acts = [h('button', { class: 'btn primary', type: 'button', onclick: billingPage(app.slug) }, 'Update the card')];
    } else if (p?.endsAt) {
      pill = h('span', { class: 'pill sm warn' }, `Ends ${shortDay(p.endsAt)}`);
      said = `${word} ends on ${shortDay(p.endsAt)}, and watching stops then.`;
      acts = [h('button', { class: 'btn', type: 'button', onclick: renewPro(app.slug, true, word) }, `Keep ${word}`), manage];
    } else if (p) {
      pill = h('span', { class: 'pill sm good' }, 'On');
      const when = p.chargesFrom ? `first payment on ${shortDay(p.chargesFrom)}, when the Launch Pass days end`
        : p.covered ? (p.covered.usd >= usd[on] ? `the payment on ${shortDay(p.covered.at)} covered by the Launch Pass` : `${usd0(p.covered.usd)} off the payment on ${shortDay(p.covered.at)}, from the Launch Pass`)
        : p.renewsAt ? `renews on ${shortDay(p.renewsAt)}` : 'monthly';
      // During the pass's free days nothing is charged, so a switch costs nothing then.
      said = `${word}: ${monthly(on)}, ${when}.${plans.length > 1 && !p.chargesFrom ? ' Switching puts the difference on your next bill.' : ''}`;
      acts = [manage, h('button', { class: 'btn quiet', type: 'button', onclick: renewPro(app.slug, false, word) }, `Cancel ${word}`)];
    } else if (pro.via === 'pass') {
      pill = h('span', { class: 'pill sm good' }, 'Included');
      said = `Watching comes with the Launch Pass until ${shortDay(pro.until)}. To keep it going after that${badge ? ', and the badge live' : ''}, add a plan: nothing is charged before ${shortDay(pro.until)}.`;
      agreeTo = agree('Adding a plan, you agree to');
    } else if (pro.via === 'ended') {
      pill = h('span', { class: 'pill sm' }, 'Ended');
      said = `The 30 days of watching that came with the Launch Pass ended on ${shortDay(pro.until)}. A plan keeps it going, and you can cancel any time.`;
      agreeTo = agree('Starting a plan, you agree to');
    } else {
      said = 'Per app. Cancel any time. A Launch Pass includes the first 30 days.';
      agreeTo = agree('Starting a plan, you agree to');
    }
    // Nothing to watch yet: no plan to start until the app has a live address.
    if (noAddress || pass.notYet) agreeTo = null;
    return h('section', { class: 'card pro-card', key: 'pro' },
      h('div', { class: 'card-head' }, icon('activity'), h('h2', {}, 'Watching'), pill, h('span', { class: 'end sub' }, on ? monthly(on) : plans.length > 1 ? `from ${monthly(plans[0])}` : monthly(plans[0]))),
      h('div', { class: 'card-body' },
        h('div', { class: `plan-options n${plans.length}` }, plans.map(option)),
        h('p', { class: 'small' }, said),
        pass.notYet && !p ? notYetNote()
        : noAddress ? h('p', { class: 'small pro-note' }, 'Watching starts once the app has a live address. ', h('button', { class: 'link', type: 'button', onclick: () => Board.setTab('live') }, 'Add it on the Live tab')) : null,
        acts.filter(Boolean).length ? h('div', { class: 'row' }, acts.filter(Boolean)) : null,
        agreeTo));
  }

  // Payments off on this server (no LIFTOFF_STRIPE_SECRET_KEY): the tab says
  // what's free meanwhile instead of hiding. Admins see how to turn them on.
  function planOffCard(app) {
    const o = app.cloud?.pass?.off || {};
    // Whether runs are open to you, and to everyone else (lib/guard.mjs).
    const { you, all } = C.me?.pilot || {};
    const free = 'the purchase test, launch reports and the badge, and watching';
    const now = you === 'closed' ? `Until they are, ${free} are free for ${app.name}. Runs with ${ai()} open once payments are on.`
      : you === 'beta' ? `Until they are, ${free} are free for ${app.name}. Runs with ${ai()} are in a free beta, with a small share for each person.`
        : `Until they are, ${app.name} gets everything free: runs with ${ai()}, ${free}.${C.me?.admin && all === 'closed' ? ' Other people can’t start runs until payments are on.' : ''}`;
    const price = (n, how) => (n ? `${usd0(n)} ${how}` : null);
    const sells = [
      o.watchUsd ? ['activity', 'Watch', price(o.watchUsd, 'a month per app'), 'Every check again each day, leaked keys included, the live site every few minutes, and alerts.'] : null,
      ['activity', 'Pro', price(o.proUsd, 'a month per app'), `${o.watchUsd ? 'Watch' : 'Watching'}, plus a weekly check-up by ${ai()} that fixes what broke in a pull request.`],
      ['rocket', 'Launch Pass', price(o.passUsd, 'once per app'), `For launch day: runs with ${ai()} (tokens included), the purchase test, the launch report and badge, and 30 days of watching.`],
      ['shield', 'Done for you', o.doneUsd ? price(o.doneUsd, 'per app') : 'not on sale yet', `${ai()} does every step, and the app is Launch certified in time or Liftoff refunds it.`],
    ];
    const code = (t) => h('code', { class: 'mono' }, t);
    const webhook = `${location.origin}/billing/stripe-webhook`;
    const setup = C.me?.admin ? h('div', { class: 'plan-setup' },
      h('div', { class: 'k' }, 'Turn payments on', h('span', { class: 'pill sm' }, 'Admin')),
      h('ol', { class: 'plan-steps' },
        h('li', { key: 'key' }, 'In Stripe, test mode first, copy the secret key into ', code('LIFTOFF_STRIPE_SECRET_KEY'), ', in the server’s settings.'),
        h('li', { key: 'hook' }, 'Add a webhook endpoint at ', h('span', { class: 'copy-row' }, code(webhook), h('button', { class: 'btn quiet sm', type: 'button', 'aria-label': 'Copy the webhook address', onclick: () => Board.copy(webhook) }, icon('copy'))),
          ' and copy its signing secret into ', code('LIFTOFF_STRIPE_WEBHOOK_SECRET'), '.',
          h('details', { class: 'plan-events' }, h('summary', {}, 'Events to send'),
            h('div', { class: 'small mono' }, 'checkout.session.completed, checkout.session.async_payment_succeeded, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted, charge.refunded, charge.dispute.created, charge.dispute.updated, charge.dispute.closed'))),
        h('li', { key: 'portal' }, 'In Stripe, open Settings, Billing, Customer portal and save it once, so Pro’s Billing button opens.'),
        h('li', { key: 'prices' }, 'Prices: ', code('LIFTOFF_PASS_USD'), ` (now ${usd0(o.passUsd || 99)}), `, code('LIFTOFF_WATCH_USD'), o.watchUsd ? ` (now ${usd0(o.watchUsd)}; 0 stops offering it), ` : ' (0 now, so Watch isn’t offered), ', code('LIFTOFF_PRO_USD'), ` (now ${usd0(o.proUsd || 29)}) and `, code('LIFTOFF_DONE_USD'), o.doneUsd ? ` (now ${usd0(o.doneUsd)}).` : ' (not set, so Done for you stays off).'),
        h('li', { key: 'legal' }, 'Before real payments, fill in the legal details: ', h('button', { class: 'link', type: 'button', onclick: () => go('settings') }, 'Account settings, Legal pages'), '.')))
      : null;
    return h('section', { class: 'card plan-off', key: 'plan-off' },
      h('div', { class: 'card-head' }, icon('rocket'), h('h2', {}, 'Plan'), h('span', { class: 'pill sm warn' }, 'Payments off')),
      h('div', { class: 'card-body' },
        h('p', { class: 'note-box' }, icon('checkCircle'), h('span', {}, h('b', {}, 'Payments aren’t on yet. '), now)),
        h('div', { class: 'k' }, 'What people buy once payments are on'),
        h('div', { class: 'rows plan-sells' }, sells.filter(Boolean).map(([ic, name, cost, what]) => h('div', { class: 'line', key: name },
          h('span', { class: 'tile' }, icon(ic)),
          h('div', { class: 'grow' }, h('div', { class: 'name' }, name, cost ? h('span', { class: 'small plan-price' }, cost) : null), h('div', { class: 'small' }, what))))),
        setup));
  }

  function planTab(app) {
    const p = app.cloud?.pass;
    if (!p?.enabled) return planOffCard(app);
    if (p.free) {
      return h('section', { class: 'card plan-off', key: 'plan-free' },
        h('div', { class: 'card-head' }, icon('rocket'), h('h2', {}, 'Plan'), h('span', { class: 'pill sm good' }, 'Free')),
        h('div', { class: 'card-body' }, h('p', { class: 'note-box' }, icon('checkCircle'), h('span', {}, `This account’s apps are free, so there’s nothing to buy: runs with ${ai()}, the purchase test, reports and watching are all open.`))));
    }
    const receipts = h('section', { class: 'card plan-more', key: 'receipts' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Receipts')),
      h('div', { class: 'card-body' },
        h('p', { class: 'small' }, 'Every payment, with Stripe’s receipt, is under Purchases in Account settings. Runs only use the tokens on an app’s pass, so they never charge your card.'),
        h('div', { class: 'row' }, h('button', { class: 'btn quiet', type: 'button', onclick: () => go('settings') }, 'Open Purchases', icon('arrow')))));
    // Free and the small monthly plan first: most people find out whether
    // anyone wants their app before they pay for launch day.
    return Board.twoCols([freeCard(app), proCard(app)], [passCard(app), receipts]);
  }

  // ---------- runs ----------

  // An app's open run, or the page that starts one. The helper uses it too.
  Board.openPilot = (app) => openRun(app.slug, openRunOf(app)?.id || null);
  Board.openPilot.run = (slug) => openRun(slug);
  Board.openPilot.label = (app) => (openRunOf(app) ? 'Open run' : `Run with ${ai()}`);

  async function openRun(slug, runId = null) {
    C.slug = slug;
    C.run = null;
    C.runs = null;
    C.pick = {}; C.pickNote = null;
    C.stick = true;
    C.runId = runId;
    C.loading = true;
    go('run');
    await loadRun(true);
    C.loading = false;
    render();
  }

  async function loadRun(full) {
    if (!C.slug) return;
    try {
      if (full || !C.runs) {
        C.runs = await api(`/api/apps/${C.slug}/runs`);
        if (!C.runId) {
          const open = C.runs.find((r) => OPEN.has(r.status));
          C.runId = open?.id || null;
        }
      }
      if (!C.runId) {
        C.run = null;
        return;
      }
      const after = !full && C.run?.id === C.runId ? C.run.seq : 0;
      const r = await api(`/api/apps/${C.slug}/runs/${C.runId}?after=${after}`);
      if (after && C.run) {
        const fresh = r.events.filter((e) => e.n > after);
        // A message still on its way to the server stays until its copy comes back.
        const sending = C.run.events.filter((e) => e.temp && !fresh.some((x) => x.kind === 'you' && x.text === e.text));
        const events = C.run.events.filter((e) => !e.temp).concat(fresh);
        C.run = { ...r, events: events.slice(-600).concat(sending) };
      } else C.run = r;
      remember();
    } catch (e) {
      if (/No such/.test(e.message)) { C.runId = null; C.run = null; }
    }
  }

  // The unfinished steps these steps wait on, and what those wait on, in launch order.
  function needsOf(app, ids) {
    const byId = new Map(app.steps.map((s) => [s.id, s]));
    const out = new Set();
    const walk = (id) => { for (const n of byId.get(id)?.waitingOn || []) if (!out.has(n)) { out.add(n); walk(n); } };
    for (const id of ids) walk(id);
    return app.steps.filter((s) => out.has(s.id)).map((s) => s.id);
  }
  // "Database, Sign-in and Deploy and domain", with each name in bold so the
  // "and" inside a name doesn't read as another step.
  const stepList = (app, ids) => ids.flatMap((id, i) => [i === 0 ? null : i === ids.length - 1 ? ' and ' : ', ', h('b', { key: id }, stepLabel(app, id))]).filter(Boolean);
  // Ticking a step ticks what it waits on (Pilot can't start it before them);
  // unticking one unticks the picked steps that wait on it. A note says so.
  function pickStep(app, s, on) {
    C.pick[s.id] = on;
    C.pickNote = null;
    if (on) {
      const add = needsOf(app, [s.id]).filter((id) => !C.pick[id]);
      for (const id of add) C.pick[id] = true;
      if (add.length) C.pickNote = { pre: 'Added ', ids: add, post: `: ${s.label} waits on ${add.length === 1 ? 'it' : 'them'}.` };
    } else {
      const drop = app.steps.filter((x) => C.pick[x.id] && needsOf(app, [x.id]).includes(s.id)).map((x) => x.id);
      for (const id of drop) C.pick[id] = false;
      if (drop.length) C.pickNote = { pre: 'Also took off ', ids: drop, post: `: ${drop.length === 1 ? 'it waits' : 'they wait'} on ${s.label}.` };
    }
    render();
  }

  function stepPicker(app) {
    const steps = app.steps;
    const left = steps.filter((s) => !['done', 'skipped'].includes(s.status));
    if (!Object.keys(C.pick).length) for (const s of steps) C.pick[s.id] = !['done', 'skipped'].includes(s.status);
    const chosen = steps.filter((s) => C.pick[s.id]);
    // Picked steps can still wait on unpicked ones (a saved draft, an older
    // run's steps): Pilot couldn't start those, so say what to add.
    const gap = needsOf(app, chosen.map((s) => s.id)).filter((id) => !C.pick[id]);
    const waiters = chosen.filter((s) => (s.waitingOn || []).some((id) => gap.includes(id)));
    const missing = app.accounts.filter((a) => !a.connected);
    const picked = tiers().some((t) => t.id === C.tier) ? C.tier : C.me?.tiers?.default;
    const mode = app.cloud?.source?.type === 'github' && C.me?.github.token ? 'github' : 'upload';
    // Admins can pick what does the work, to compare engines on a test app.
    const engines = C.me?.engines || null;
    const engine = engines?.choices.some((x) => x.id === C.engine) ? C.engine : null;
    const start = (e) => busy(e.currentTarget, async () => {
      await startRun(app.slug, { steps: chosen.map((s) => s.id), note: C.note, tier: picked, ...(engine ? { engine } : {}) });
      C.note = '';
    });
    return h('section', { class: 'card launch' },
      h('div', { class: 'launch-top' },
        orb('idle', true),
        h('div', { class: 'grow' },
          h('h2', {}, `Start a run with ${ai()}`),
          h('p', {}, `${ai()} is Liftoff’s coding agent. It works in a private cloud sandbox with a copy of your code, following the same skills as the Liftoff plugin. It asks you here before anything that spends money, changes DNS or goes live.`),
          h('ul', { class: 'facts-inline' },
            h('li', {}, icon(mode === 'github' ? 'pr' : 'download'), mode === 'github' ? `Changes go on a new branch with a draft pull request on ${app.cloud.source.fullName}.` : 'Changes come back as a patch and an updated zip to download.'),
            h('li', {}, icon('shield'), 'Connected accounts are used through placeholders. Real keys stay on the server.')))),
      h('div', { class: 'launch-body' },
        !C.me?.ai.ok ? h('div', { class: 'note-box bad' }, icon('x'), h('span', {}, C.me?.ai.why || 'Cloud runs are not set up on this server.')) : null,
        C.me?.ai.ok && C.me.ai.beta ? h('div', { class: 'note-box', role: 'status' }, icon('clock'), h('span', {}, betaLine(C.me.ai.beta))) : null,
        missing.length ? h('div', { class: 'note-box warn' }, icon('key'),
          h('span', {}, `Not connected yet: ${missing.map((a) => a.label).join(', ')}. Steps that need them are marked blocked with a task for you. `,
            h('a', { href: '#accounts', onclick: (e) => { e.preventDefault(); go('accounts'); } }, 'Connect accounts'))) : null,
        h('div', { class: 'sec-head' }, h('span', { class: 'sec-title' }, 'Steps'), h('span', { class: 'count' }, `${chosen.length}/${steps.length}`),
          h('button', { class: 'btn quiet sm', type: 'button', onclick: () => { for (const s of steps) C.pick[s.id] = false; C.pickNote = null; render(); } }, 'Clear')),
        h('div', { class: 'picker' }, steps.map((s) => {
          const done = ['done', 'skipped'].includes(s.status);
          return h('label', { class: 'pick spot' + (C.pick[s.id] ? ' on' : '') + (done && !C.pick[s.id] ? ' off' : ''), key: s.id },
            h('input', { type: 'checkbox', checked: !!C.pick[s.id], onchange: (e) => pickStep(app, s, e.currentTarget.checked) }),
            h('span', { class: 't' }, h('b', {}, s.label), h('span', { class: 'small' }, done ? Board.STEP_WORD[s.status] : s.waitingOn?.length ? `Waits on ${s.waitingOn.map((id) => stepLabel(app, id)).join(', ')}` : s.note || 'Not started')));
        })),
        gap.length ? h('div', { class: 'note-box warn', role: 'status' }, icon('flag'),
          h('span', {}, ...stepList(app, waiters.map((s) => s.id)), ` ${waiters.length === 1 ? 'waits' : 'wait'} on `, ...stepList(app, gap), `, so ${ai()} can’t start ${waiters.length === 1 ? 'it' : 'them'} in this run. `,
            h('button', { class: 'linkish', type: 'button', onclick: () => { for (const id of gap) C.pick[id] = true; C.pickNote = null; render(); } }, gap.length === 1 ? `Add ${stepLabel(app, gap[0])}` : `Add these ${gap.length} steps`)))
          : C.pickNote ? h('div', { class: 'note-box', role: 'status' }, icon('layers'), h('span', {}, C.pickNote.pre, ...stepList(app, C.pickNote.ids), C.pickNote.post)) : null,
        tiers().length > 1 ? [
          h('div', { class: 'sec-head' }, h('span', { class: 'sec-title' }, 'Mode')),
          h('div', { class: 'picker models', role: 'radiogroup', 'aria-label': 'Mode' }, tiers().map((t) => h('label', { class: 'pick spot' + (t.id === picked ? ' on' : ''), key: t.id },
            h('input', { type: 'radio', name: 'run-tier', value: t.id, checked: t.id === picked, onchange: () => { C.tier = t.id; render(); } }),
            h('span', { class: 't' }, h('b', {}, t.label, t.id === C.me.tiers.default ? h('span', { class: 'hint' }, ' (default)') : null), h('span', { class: 'small' }, t.hint))))),
        ] : null,
        engines ? h('label', { class: 'field' },
          h('span', {}, 'Engine ', h('span', { class: 'pill sm' }, 'Admin')),
          h('select', { class: 'in', 'aria-label': 'Engine', onchange: (e) => { C.engine = e.currentTarget.value || null; render(); } },
            h('option', { value: '', selected: !engine }, engines.lite ? 'Automatic: Cruise hands light work to Lite' : 'Automatic: the mode’s own engine (Lite is off)'),
            engines.choices.map((x) => h('option', { value: x.id, selected: engine === x.id }, `${x.label}, ${x.effort} effort`))),
          h('span', { class: 'small' }, 'Only admins see this. Pick one to compare engines on a test app: the run records show what each run and step cost.')) : null,
        h('label', { class: 'field' }, h('span', {}, `Note for ${ai()} `, h('span', { class: 'hint' }, '(optional)')),
          h('textarea', { class: 'in', oninput: (e) => { C.note = e.currentTarget.value; }, placeholder: `Anything ${ai()} should know? e.g. "Use Cloudflare, not Vercel" or "Price Pro at $8/month"`, 'aria-label': `Note for ${ai()}`, maxlength: '1000' }, C.note || '')),
        locked(app) && notYet(app) ? null
        : locked(app) ? h('div', { class: 'launch-go' },
          h('button', { class: 'btn primary big', type: 'button', onclick: buyPass(app.slug) }, icon('rocket'), `Get the Launch Pass · ${usd0(app.cloud.pass.price.usd)}`),
          h('span', { class: 'small' }, `Cloud runs are part of the Launch Pass, with ${tok(app.cloud.pass.price.tokens)} included.`))
        : h('div', { class: 'launch-go' },
          h('button', { class: 'btn primary big', type: 'button', disabled: !C.me?.ai.ok || !chosen.length || gap.length > 0 || usedUp(app), onclick: start }, icon('play'), chosen.length === left.length ? 'Start the launch' : `Run ${chosen.length} step${chosen.length === 1 ? '' : 's'}`),
          h('span', { class: 'small' }, tokensLeft(app) === Infinity ? (C.me?.ai.ok && C.me.ai.beta ? `Up to ${tok(Math.min(C.me.limits.runBudgetTokens, C.me.ai.beta.left))} for this run` : `Budget ${tok(C.me?.limits.runBudgetTokens)} per run`) : usedUp(app) ? outOfTokens(app) : `Up to ${tok(Math.min(C.me?.limits.runBudgetTokens ?? Infinity, tokensLeft(app)))} for this run · ${tok(tokensLeft(app))} left on the pass`))));
  }

  // What a run is for: its steps, or what it fixes.
  const fixWord = (title) => String(title).replace(/: stopped passing$/, '');
  const runTitle = (app, r) => (r.fix?.length ? `Fix ${r.fix.map((f) => f.title).join(', ')}` : r.done ? 'Done for you: every step' : r.steps.length ? r.steps.map((id) => stepLabel(app, id)).join(', ') : 'All remaining steps');

  async function startRun(slug, body) {
    const run = await post(`/api/apps/${slug}/runs`, body);
    C.runId = run.id;
    C.run = run;
    C.runs = null;
    C.stick = true;
    remember();
    await refresh(true);
  }

  // ----- the thread -----

  // What a tool does, for "Pilot asks before …".
  const TOOL_DOING = { bash: 'running a command', write: 'writing a file', edit: 'changing a file', web_fetch: 'opening a web page', web_search: 'searching the web', liftoff_call: 'calling one of your services' };
  const TOOL_ICON = { bash: 'terminal', read: 'file', write: 'pencil', edit: 'pencil', glob: 'search', grep: 'search', web_fetch: 'globe', web_search: 'globe', open_pull_request: 'pr', github_set_secret: 'key', vercel_set_env: 'key', supabase_set_secret: 'key', netlify_set_env: 'key', liftoff_look: 'globe' };
  const toolIcon = (e) => TOOL_ICON[e.tool] || (e.kind === 'liftoff' ? 'rocket' : 'terminal');

  // A Liftoff step that finished, got blocked or was skipped shows as a milestone.
  // Not when Liftoff turned the change down (it waits on another step, say):
  // that stays in the tool group with its error, and the step didn't change.
  function milestone(app, e) {
    if (e.kind !== 'liftoff' || e.tool !== 'liftoff_step' || e.isError) return null;
    const m = String(e.text).match(/^(\S+) → (done|blocked|skipped)(?:: (.*))?$/s);
    return m ? { label: stepLabel(app, m[1]), status: m[2], note: m[3] || '' } : null;
  }

  function summarize(items) {
    const n = { cmd: 0, read: 0, edit: 0, lift: 0, other: 0 };
    for (const e of items) {
      if (e.tool === 'bash') n.cmd++;
      else if (['read', 'glob', 'grep'].includes(e.tool)) n.read++;
      else if (['write', 'edit'].includes(e.tool)) n.edit++;
      else if (e.kind === 'liftoff') n.lift++;
      else n.other++;
    }
    const parts = [];
    if (n.cmd) parts.push(`ran ${n.cmd} command${n.cmd === 1 ? '' : 's'}`);
    if (n.edit) parts.push(`edited ${n.edit} file${n.edit === 1 ? '' : 's'}`);
    if (n.read) parts.push(`read ${n.read} file${n.read === 1 ? '' : 's'}`);
    if (n.lift) parts.push(`${n.lift} Liftoff update${n.lift === 1 ? '' : 's'}`);
    if (n.other) parts.push(`${n.other} other action${n.other === 1 ? '' : 's'}`);
    const s = parts.slice(0, 3).join(', ');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  // A Liftoff update in words: step ids become their names.
  const STEP_NOW = { done: 'done', running: 'started', blocked: 'blocked', skipped: 'skipped', todo: 'back to not started' };
  function liftText(e) {
    const m = e.tool === 'liftoff_step' && String(e.text).match(/^(\S+) → (\w+)(?::\s*([\s\S]*))?$/);
    if (!m) return e.text || e.tool;
    const app = appOf(C.slug);
    const name = app?.steps.find((s) => s.id === m[1])?.label || app?.leftOut?.find((s) => s.id === m[1])?.label || m[1];
    return `${name}: ${STEP_NOW[m[2]] || m[2]}${m[3] ? ` (${m[3]})` : ''}`;
  }

  function actText(e) {
    if (e.tool === 'bash') return h('code', { class: 'cmd-inline' }, e.text);
    if (['read', 'write', 'edit', 'glob', 'grep'].includes(e.tool)) {
      const [verb, ...rest] = String(e.text).split(' ');
      return [h('span', {}, { read: 'Read', write: 'Wrote', edit: 'Edited', glob: 'Searched', grep: 'Searched for' }[verb] || verb, ' '), h('code', { class: 'cmd-inline' }, rest.join(' '))];
    }
    return liftText(e);
  }

  function actRow(run, e, working) {
    const key = `o-${run.id}-${e.n}`;
    const body = e.out
      ? h('details', { class: 'act-body', open: !!C.open[key], ontoggle: (ev) => { C.open[key] = ev.currentTarget.open; } },
        h('summary', {}, actText(e), e.isError ? h('span', { class: 'err-tag' }, 'failed') : null), h('pre', { class: 'out' }, e.out))
      : h('div', { class: 'act-body' }, actText(e));
    return h('li', { class: 'act' + (e.isError ? ' err' : '') + (working ? ' working' : ''), key: `a-${e.n}`, title: clock(e.at) },
      h('span', { class: 'act-i' }, working ? icon('spinner') : icon(toolIcon(e))), body);
  }

  function toolGroup(run, g, working) {
    const key = `g-${run.id}-${g.key}`;
    const failed = g.items.some((e) => e.isError);
    const last = g.items[g.items.length - 1];
    return h('details', { class: 'acts-group' + (working ? ' working' : '') + (failed ? ' has-err' : ''), key, open: !!C.open[key], ontoggle: (e) => { C.open[key] = e.currentTarget.open; } },
      h('summary', {},
        h('span', { class: 'acts-i' }, working ? icon('spinner') : icon(failed ? 'x' : 'checkCircle')),
        h('span', { class: 'acts-title' },
          h('span', { class: 'acts-sum' }, summarize(g.items)),
          h('span', { class: 'acts-last' }, liftText(last))),
        h('span', { class: 'count' }, g.items.length),
        icon('chevronDown', 'chev')),
      h('ol', { class: 'acts-list' }, g.items.map((e, i) => actRow(run, e, working && i === g.items.length - 1 && !e.out))));
  }

  function answer(run, p, text, btn) {
    busy(btn, async () => {
      C.run = await post(`/api/apps/${C.slug}/runs/${run.id}/answer`, { eventId: p.id, text });
      C.stick = true;
      render();
    });
  }

  function decide(run, p, allow, e) {
    const reason = e.currentTarget.closest('.ask-card')?.querySelector('[name=reason]')?.value || '';
    busy(e.currentTarget, async () => {
      C.run = await post(`/api/apps/${C.slug}/runs/${run.id}/approve`, { eventId: p.id, allow, reason: allow ? '' : reason });
      C.stick = true;
      render();
    });
  }

  function askCard(run, p) {
    const key = `p-${run.id}-${p.id}`;
    if (p.kind === 'question') {
      return h('div', { class: 'ask-card', key },
        h('div', { class: 'ask-top' }, h('span', { class: 'ask-badge' }, icon('flag'), `${ai()} asks`), h('time', {}, ago(p.at))),
        h('div', { class: 'ask-q rich' }, rich(p.text)),
        p.options?.length ? h('div', { class: 'chips' }, p.options.map((o) => h('button', { class: 'chip', type: 'button', onclick: (e) => answer(run, p, o, e.currentTarget) }, o))) : null,
        h('form', { class: 'ask-form', onsubmit: (e) => {
          e.preventDefault();
          const v = e.currentTarget.elements.answer.value;
          if (v.trim()) answer(run, p, v, e.submitter);
        } },
        h('input', { class: 'in', name: 'answer', type: 'text', placeholder: p.options?.length ? 'Or type your own answer…' : 'Type your answer…', 'aria-label': 'Your answer', autocomplete: 'off' }),
        h('button', { class: 'send', type: 'submit', 'aria-label': 'Send answer' }, icon('arrowUp'))));
    }
    return h('div', { class: 'ask-card approve', key },
      h('div', { class: 'ask-top' },
        h('span', { class: 'ask-badge' }, icon(p.kind === 'secret' ? 'key' : 'shield'), p.kind === 'secret' ? `Copy a key to ${{ vercel_set_env: 'Vercel', supabase_set_secret: 'Supabase', netlify_set_env: 'Netlify' }[p.tool] || 'GitHub'}` : `${ai()} asks before ${TOOL_DOING[p.tool] || `using ${p.tool}`}`),
        h('time', {}, ago(p.at))),
      h('div', { class: 'ask-q' }, p.text),
      p.detail && p.kind === 'approval' ? h('pre', { class: 'cmd' }, p.detail) : null,
      h('div', { class: 'ask-actions' },
        h('button', { class: 'btn good', type: 'button', onclick: (e) => decide(run, p, true, e) }, icon('check'), 'Allow'),
        h('button', { class: 'btn', type: 'button', onclick: (e) => decide(run, p, false, e) }, 'Decline'),
        h('input', { class: 'in grow', name: 'reason', type: 'text', placeholder: `Why not? (optional, shown to ${ai()})`, 'aria-label': 'Reason' })));
  }

  // Where more tokens for a paused run come from: the app's Launch Pass,
  // never a card. Said in full so nobody thinks the button charges them.
  function budgetFrom(app) {
    const left = tokensLeft(app);
    if (left === Infinity) return ' Adding more doesn’t charge anything.';
    if (usedUp(app)) return ' The tokens on this app’s Launch Pass are used up, so it can’t go on. Another pass adds more.';
    return ` More comes out of the ${tok(left)} left on this app’s Launch Pass. Nothing is charged to your card.`;
  }

  // Turn the run's events into thread rows: { side, key, node }.
  function threadRows(app, run) {
    const pending = new Map(run.pending.map((p) => [p.id, p]));
    const working = run.status === 'running' || run.status === 'starting';
    const rows = [];
    let group = null;
    let lastAt = 0;
    const lastYou = [...run.events].reverse().find((e) => e.kind === 'you');
    const flush = () => {
      if (group) rows.push({ side: 'pilot', key: `g-${group.key}`, group });
      group = null;
    };
    const stamp = (at) => {
      const t = new Date(at).getTime();
      if (t - lastAt > 10 * 60 * 1000) rows.push({ side: 'stamp', key: `t-${at}`, node: h('div', { class: 'stamp' }, clock(at)) });
      lastAt = t;
    };
    for (const e of run.events) {
      const p = e.id ? pending.get(e.id) : null;
      if (!p && (e.kind === 'tool' || (e.kind === 'liftoff' && !milestone(app, e)))) {
        if (!group) {
          stamp(e.at);
          group = { key: e.n, items: [] };
        }
        group.items.push(e);
        continue;
      }
      flush();
      stamp(e.at);
      const key = `${e.n}`;
      if (p) {
        pending.delete(e.id);
        rows.push({ side: 'pilot', key: `p-${p.id}`, node: askCard(run, p), card: true });
        continue;
      }
      const ms = milestone(app, e);
      if (ms) {
        rows.push({ side: 'sys', key, node: h('div', { class: `sys milestone ${ms.status}` }, icon(ms.status === 'blocked' ? 'x' : ms.status === 'skipped' ? 'minus' : 'checkCircle'),
          h('span', {}, h('b', {}, ms.label), ms.status === 'done' ? ' is done' : ms.status === 'skipped' ? ' was skipped' : ' is blocked', ms.note ? ` · ${ms.note}` : '')) });
        continue;
      }
      switch (e.kind) {
        case 'message':
          rows.push({ side: 'pilot', key, node: h('div', { class: 'bubble rich', title: clock(e.at) }, rich(e.text)) });
          break;
        case 'question':
          rows.push({ side: 'pilot', key, node: h('div', { class: 'bubble rich asked', title: clock(e.at) }, h('span', { class: 'asked-tag' }, icon('flag'), 'Asked you'), rich(e.text)) });
          break;
        case 'error':
          rows.push({ side: 'pilot', key, node: h('div', { class: 'bubble err', title: clock(e.at) }, icon('x'), h('span', {}, e.text)) });
          break;
        case 'you': {
          const decision = String(e.text).match(/^(Allowed|Declined): ([\s\S]*)$/);
          const k = C.sent && e === lastYou && e.text === C.sent.text ? C.sent.key : key;
          rows.push({ side: 'you', key: k, node: h('div', { class: 'bubble' + (decision ? ` decision ${decision[1].toLowerCase()}` : '') + (e.temp ? ' sending' : ''), title: e.at ? clock(e.at) : '' },
            decision ? [icon(decision[1] === 'Allowed' ? 'check' : 'x'), h('span', {}, h('b', {}, decision[1]), ' ', decision[2])] : e.text) });
          break;
        }
        case 'kickoff': {
          const k = `o-${run.id}-${e.n}`;
          rows.push({ side: 'sys', key, node: h('details', { class: 'sys brief', open: !!C.open[k], ontoggle: (ev) => { C.open[k] = ev.currentTarget.open; } },
            h('summary', {}, icon('rocket'), h('span', {}, e.text), icon('chevronDown', 'chev')), h('pre', { class: 'out' }, e.detail || '')) });
          break;
        }
        default: // status, note
          rows.push({ side: 'sys', key, node: h('div', { class: 'sys' + (/finished/i.test(e.text) ? ' good' : '') }, icon(/finished/i.test(e.text) ? 'checkCircle' : e.kind === 'note' ? 'clock' : 'activity'), h('span', {}, e.text)) });
      }
    }
    flush();
    for (const p of pending.values()) rows.push({ side: 'pilot', key: `p-${p.id}`, node: askCard(run, p), card: true });
    if (run.status === 'budget') {
      rows.push({ side: 'pilot', key: 'budget', card: true, node: h('div', { class: 'ask-card' },
        h('div', { class: 'ask-top' }, h('span', { class: 'ask-badge' }, icon('flag'), 'Paused at budget')),
        h('div', { class: 'ask-q' }, `This run used its budget of ${tok(run.budgetTokens)} and paused.`, budgetFrom(app)),
        h('div', { class: 'ask-actions' }, h('button', { class: 'btn primary', type: 'button', disabled: usedUp(app), onclick: (e) => busy(e.currentTarget, async () => { C.run = await post(`/api/apps/${C.slug}/runs/${run.id}/budget`, { addTokens: topUp() }); render(); }) }, `Add ${tok(Math.min(topUp(), tokensLeft(app)))} and continue`))) });
    }
    // Tool work still going on: the newest group shows a spinner.
    const tail = rows[rows.length - 1];
    if (tail?.group) tail.working = working;
    if (working) {
      rows.push({ side: 'pilot', key: 'typing', node: h('div', { class: 'bubble typing', role: 'status' },
        h('span', { class: 'dots' }, h('i'), h('i'), h('i')),
        h('span', { class: 'shimmer' }, run.status === 'starting' ? 'Setting up the sandbox' : `${ai()} is working`)) });
    }
    return rows;
  }

  // When each row first showed up, so only rows that arrive while you watch animate in.
  const born = new Map();
  let bornRun = null;

  function threadNodes(app, run) {
    const rows = threadRows(app, run);
    const now = Date.now();
    const settled = bornRun === run.id;
    if (!settled) {
      born.clear();
      bornRun = run.id;
    }
    const out = [];
    rows.forEach((r, i) => {
      if (r.group) r.node = toolGroup(run, r.group, !!r.working);
      if (!born.has(r.key)) born.set(r.key, settled ? now : 0);
      const isNew = now - born.get(r.key) < 1500 ? ' new' : '';
      if (r.side === 'stamp' || r.side === 'sys') {
        out.push(h('div', { class: `cmsg center${isNew}`, key: `${run.id}-${r.key}` }, r.node));
        return;
      }
      const first = rows[i - 1]?.side !== r.side;
      const last = rows[i + 1]?.side !== r.side;
      out.push(h('div', { class: `cmsg ${r.side}${first ? ' first' : ''}${last ? ' last' : ''}${r.card || r.group ? ' wide' : ''}${isNew}`, key: `${run.id}-${r.key}` },
        r.side === 'pilot' ? h('div', { class: 'gutter' }, last ? orb(r.key === 'typing' ? 'running' : run.status === 'needs-you' && r.card ? 'needs-you' : 'idle') : null) : null,
        h('div', { class: 'col' }, first && r.side === 'pilot' && r.key !== 'typing' ? h('div', { class: 'who-line' }, ai()) : null, r.node)));
    });
    return out;
  }

  function scrollToEnd(smooth) {
    const t = document.querySelector('.thread');
    if (!t) return;
    C.stick = true;
    C.autoScroll = Date.now();
    t.closest('.chat')?.classList.remove('scrolled');
    t.scrollTo({ top: t.scrollHeight, behavior: smooth && !reduced() ? 'smooth' : 'auto' });
  }

  function grow(ta) {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`;
  }

  function sendMessage(run, e) {
    e.preventDefault();
    const text = C.draft.trim();
    if (!text) return;
    // Show the bubble right away; the server's copy takes its place.
    const key = `sent-${Date.now()}`;
    C.sent = { text, key };
    C.run.events = [...C.run.events, { n: key, kind: 'you', text, at: new Date().toISOString(), temp: true }];
    C.draft = '';
    C.stick = true;
    render();
    busy(e.currentTarget.querySelector('.send'), async () => {
      try {
        C.run = await post(`/api/apps/${C.slug}/runs/${run.id}/message`, { text });
      } catch (err) {
        C.run.events = C.run.events.filter((x) => x.n !== key);
        C.draft = text;
        C.sent = null;
        render();
        throw err;
      }
      render();
    });
  }

  function chatPanel(app, run) {
    const live = LIVE.has(run.status);
    const disabled = run.status === 'needs-you' || run.status === 'budget' || run.status === 'starting';
    const placeholder = run.status === 'needs-you' ? `Answer ${ai()} above first`
      : run.status === 'budget' ? 'Raise the budget to keep going'
        : run.status === 'starting' ? `${ai()} is setting up…`
          : live ? `Message ${ai()}…` : `Message ${ai()} to keep going…`;
    const status = run.status === 'starting' ? 'Setting up a private sandbox'
      : run.status === 'running' ? 'Working on your app'
        : run.status === 'needs-you' ? `Waiting on you (${run.pending.length})`
          : run.status === 'budget' ? 'Paused at its budget'
            : run.status === 'finished' ? 'Finished. Send a message to keep going.'
              : RUN_WORD[run.status] || run.status;
    const thread = h('div', {
      class: 'thread', role: 'log', 'aria-live': 'polite', 'aria-label': `Conversation with ${ai()}`, tabindex: '0',
      onscroll: (e) => {
        const t = e.currentTarget;
        if (Date.now() - C.autoScroll < 700) return;
        C.stick = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
        t.closest('.chat')?.classList.toggle('scrolled', !C.stick);
      },
    }, h('div', { class: 'thread-in' }, threadNodes(app, run)));
    return h('section', { class: 'card chat' + (live ? ' live' : '') + (C.stick ? '' : ' scrolled'), key: `chat-${run.id}` },
      h('header', { class: 'chat-head' },
        orb(run.status),
        h('div', { class: 'grow' }, h('div', { class: 'chat-name' }, ai(), run.tier ? h('span', { class: 'pill sm' }, tierLabel(run.tier)) : null), h('div', { class: 'small' }, status)),
        runPill(run.status, true)),
      h('div', { class: 'thread-wrap' }, thread,
        h('button', { class: 'jump', type: 'button', onclick: () => scrollToEnd(true), tabindex: C.stick ? '-1' : '0' }, icon('arrowDown'), 'Latest')),
      h('form', { class: 'composer', onsubmit: (e) => sendMessage(run, e) },
        h('div', { class: 'composer-box' + (disabled ? ' off' : '') },
          h('textarea', {
            class: 'in', rows: '1', placeholder, 'aria-label': `Message ${ai()}`, disabled,
            oninput: (e) => {
              C.draft = e.currentTarget.value;
              grow(e.currentTarget);
              e.currentTarget.form.querySelector('.send').disabled = !C.draft.trim();
            },
            onkeydown: (e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                e.currentTarget.form.requestSubmit();
              }
            },
          }, C.draft || ''),
          h('button', { class: 'send', type: 'submit', 'aria-label': 'Send', disabled: disabled || !(C.draft || '').trim() }, icon('arrowUp'))),
        h('div', { class: 'composer-hint' }, disabled ? '' : 'Enter to send, Shift+Enter for a new line')));
  }

  function runInfo(app, run) {
    const spent = run.budgetTokens ? Math.min(100, ((run.tokens || 0) / run.budgetTokens) * 100) : 0;
    const ids = run.steps.length ? run.steps : null;
    const STEP_I = { done: 'checkCircle', skipped: 'minus', running: 'spinner', blocked: 'x' };
    return h('section', { class: 'card run-info' },
      h('div', { class: 'card-head' }, h('h2', {}, 'This run'), h('span', { class: 'end' }, h('span', { class: 'sub' }, `Started ${ago(run.createdAt)}`))),
      h('div', { class: 'card-body' },
        h('div', { class: 'spend' },
          h('div', { class: 'spend-top' }, h('span', { class: 'spend-n' }, num(run.tokens)), h('span', { class: 'small' }, `${Number(run.tokens) === 1 ? 'token' : 'tokens'} of a ${num(run.budgetTokens)}-token budget`)),
          h('div', { class: 'meter', role: 'meter', 'aria-label': 'Tokens used', 'aria-valuemin': '0', 'aria-valuemax': String(run.budgetTokens || 0), 'aria-valuenow': String(run.tokens || 0) }, h('span', { class: 'ok', style: { width: `${Math.max(spent, run.tokens ? 2 : 0)}%` } }))),
        h('dl', { class: 'kv' },
          h('div', {}, h('dt', {}, 'Mode'), h('dd', {}, run.tier ? tierLabel(run.tier) : '–')),
          h('div', {}, h('dt', {}, 'Changes'), h('dd', {}, run.pr ? h('a', { href: run.pr.url, target: '_blank', rel: 'noopener' }, icon('pr'), `Pull request #${run.pr.number}`) : run.mode === 'github' ? 'Draft pull request' : 'Patch and zip'))),
        run.fix?.length ? [
          h('div', { class: 'sec-head' }, h('span', { class: 'sec-title' }, 'What broke')),
          h('ul', { class: 'run-steps' }, run.fix.map((f) => {
            // Fixed once watching sees it pass again (the checks run again when the run ends).
            const still = (app.cloud?.watch?.incidents?.open || []).some((i) => i.key === f.id);
            return h('li', { class: still ? 'blocked' : 'done', key: f.id }, icon(still ? 'x' : 'checkCircle'), h('span', {}, still ? f.title : `${f.title}: fixed`));
          })),
        ] : h('div', { class: 'sec-head' }, h('span', { class: 'sec-title' }, 'Steps')),
        run.fix?.length ? null : ids ? h('ul', { class: 'run-steps' }, ids.map((id) => {
          const s = app.steps.find((x) => x.id === id);
          const st = s?.status || 'todo';
          return h('li', { class: st, key: id }, icon(STEP_I[st] || 'circle'), h('span', {}, stepLabel(app, id)));
        })) : h('div', { class: 'small' }, 'All remaining steps')));
  }

  function runView() {
    const app = appOf(C.slug);
    if (!app) return h('div', { class: 'card empty' }, h('div', { class: 'tile' }, icon('play')), h('h2', {}, 'Pick an app'), h('p', {}, `Open an app and choose Run with ${ai()}.`));
    const run = C.run;
    const head = h('div', { class: 'page-head run-head' },
      Board.avatar(app, true),
      h('div', { class: 'grow' }, h('h1', {}, app.name), h('p', {}, run ? runTitle(app, run) : 'Launch run')),
      h('div', { class: 'actions' },
        run && LIVE.has(run.status) ? h('button', { class: 'btn', onclick: (e) => busy(e.currentTarget, async () => { C.run = await post(`/api/apps/${C.slug}/runs/${run.id}/stop`); render(); }) }, icon('stop'), 'Stop') : null,
        run && !OPEN.has(run.status) && strongest() && run.tier !== strongest() && tiers().some((t) => t.id === strongest()) && C.me?.ai.ok
          ? h('button', { class: 'btn', title: `Start a new run for the same ${run.fix ? 'problems' : 'steps'} in ${tierLabel(strongest())} mode`, onclick: (e) => busy(e.currentTarget, () => startRun(C.slug, run.fix ? { fix: true, note: run.note || '', tier: strongest() } : { steps: run.steps, note: run.note || '', tier: strongest() })) }, icon('refresh'), `Try again with ${tierLabel(strongest())}`) : null,
        run && !OPEN.has(run.status) ? h('button', { class: 'btn', onclick: () => { C.runId = null; C.run = null; C.pick = {}; C.pickNote = null; remember(); render(); } }, icon('plus'), 'New run') : null,
        h('button', { class: 'btn quiet', onclick: () => go('app', app.slug) }, `Back to ${app.name}`, icon('arrow'))));

    if (C.loading) return [head, h('div', { class: 'card empty' }, orb('running', true), h('p', {}, 'Loading the run…'))];
    if (!run) return [head, stepPicker(app), historyCard(app)];

    return [
      head,
      run.error ? h('div', { class: 'note-box bad' }, icon('x'), h('span', {}, run.error)) : null,
      h('div', { class: 'run-grid' },
        chatPanel(app, run),
        h('div', { class: 'stack run-side' },
          runInfo(app, run),
          run.outputs?.length ? h('section', { class: 'card' }, h('div', { class: 'card-head' }, icon('download'), h('h2', {}, run.mode === 'upload' ? 'Your updated code' : 'Files from this run')),
            h('div', { class: 'card-body rows' }, run.outputs.map((f) => h('div', { class: 'line', key: f.id },
              h('span', { class: 'tile' }, icon('file')), h('div', { class: 'grow' }, h('div', { class: 'name' }, f.filename), h('div', { class: 'small' }, f.size ? `${Math.round(f.size / 1024)} KB` : '')),
              h('a', { class: 'btn', href: `/api/apps/${C.slug}/runs/${run.id}/outputs/${encodeURIComponent(f.id)}` }, icon('download'), 'Download'))))) : null,
          historyCard(app))),
    ];
  }

  function historyCard(app) {
    const past = (C.runs || []).filter((r) => r.id !== C.run?.id);
    if (!past.length) return null;
    return h('section', { class: 'card history' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Earlier runs'), h('span', { class: 'count' }, past.length)),
      h('div', { class: 'card-body' }, h('div', { class: 'rows' }, (Board.state.open['runs-more'] ? past.slice(0, 10) : past.slice(0, 5)).map((r) => h('div', { class: 'line', key: r.id, role: 'button', tabindex: '0', onclick: () => openRun(app.slug, r.id), onkeydown: (e) => { if (e.key === 'Enter') openRun(app.slug, r.id); } },
        h('div', { class: 'grow' }, h('div', { class: 'name' }, runTitle(app, r)),
          h('div', { class: 'small' }, `${ago(r.createdAt)} · ${tok(r.tokens)}`)),
        r.pr ? h('span', { class: 'pill sm' }, `PR #${r.pr.number}`) : null,
        runPill(r.status, true)))),
        past.length > 5 ? Board.moreButton('runs-more', Math.min(past.length, 10) - 5) : null));
  }

  // ---------- hooks ----------

  // Something on the server is going for this app: a run, the purchase
  // test, or a pull request check. The page refreshes more often meanwhile.
  const working = (a) => LIVE.has(a.cloud?.run?.status) || ['queued', 'running'].includes(a.cloud?.proof?.latest?.status) || !!a.cloud?.prs?.running;

  Board.configure({
    brand: 'Liftoff Cloud',
    unauthorized: () => { location.href = '/login'; },
    // How often the page refreshes in the background (board.js): every 2 s
    // on a run that's going, 4 s while anything runs, 15 s when nothing
    // does, and once a minute after 5 minutes with nobody at the page.
    // Hidden tabs don't refresh at all.
    pollMs: ({ idleMs = 0 } = {}) => {
      if (state.view === 'run' && C.run && LIVE.has(C.run.status)) return 2000;
      if ((C.run && LIVE.has(C.run.status)) || state.apps.some(working)) return 4000;
      return idleMs > 5 * 60_000 ? 60_000 : 15_000;
    },
    load: async () => {
      const me = Board.poll('/api/me').then(({ body: m }) => {
        if (!m) return;
        C.me = m;
        // Your saved theme follows you to a new browser, once per page load.
        if (!C.themeSynced) {
          C.themeSynced = true;
          if (m.prefs?.theme && window.LiftoffTheme && m.prefs.theme !== window.LiftoffTheme.get()) window.LiftoffTheme.set(m.prefs.theme, { animate: false });
        }
      });
      const run = state.view === 'run' ? loadRun(false) : null;
      const records = state.view === 'records' ? me.then(() => loadRecords()) : null;
      const feedback = state.view === 'feedback' ? me.then(() => loadFeedback()) : null;
      const news = state.view === 'news' ? me.then(() => loadNews()) : null;
      await Promise.all([me, run, records, feedback, news]);
      return true;
    },
    views: {
      add: { title: 'Add an app', render: addView, nav: 'apps' },
      welcome: { title: 'Welcome', render: welcomeView },
      settings: { title: 'Account settings', render: settingsView },
      records: { title: 'Run records', render: recordsView },
      feedback: { title: 'Feedback', render: feedbackView },
      news: { title: 'What’s new', render: newsView },
      run: { nav: 'apps', get title() { const a = appOf(C.slug); const kind = C.run?.fix?.length ? 'Fix run' : 'Launch run'; return a ? `${a.name} · ${kind}` : kind; }, render: runView, key: () => `${C.slug}:${C.loading ? 'loading' : C.run?.id || 'new'}` },
    },
    // Your picture at the end of the top bar opens Account settings.
    // Beside it, Feedback: a message to the person who runs Liftoff.
    topbarEnd: () => (C.me ? [h('button', { class: 'btn quiet top-fb', type: 'button', 'aria-label': 'Send feedback', title: 'Tell us what’s confusing, broken or missing', onclick: feedbackDialog }, icon('feedback'), h('span', {}, 'Feedback')), h('button', { class: 'top-me' + (state.view === 'settings' ? ' on' : ''), type: 'button', title: 'Account settings', 'aria-label': 'Account settings', onclick: () => go('settings') }, meAvatar(C.me.user))] : null),
    appSource,
    notice: () => [githubNotice(), feedbackNotice()],
    // Under every page: the legal pages, What's new, and Send feedback again.
    foot: () => C.me ? h('nav', { class: 'side-legal', 'aria-label': 'Legal' }, legalLink('/privacy', 'Privacy'), legalLink('/terms', 'Terms'), legalLink('/refunds', 'Refunds'), C.me.news?.any ? h('button', { class: 'linkish', type: 'button', onclick: (e) => busy(e.currentTarget, openNews) }, 'What’s new') : null, h('button', { class: 'linkish', type: 'button', onclick: feedbackDialog }, 'Send feedback')) : null,
    // Home greets you by your first name, or your GitHub name.
    userName: () => (C.me && C.me.user.via !== 'local' ? String(C.me.user.name || C.me.user.login || '').trim().split(/\s+/)[0] || null : null),
    pilotNote,
    themeChanged: (pref) => {
      C.themeSynced = true;
      if (C.me?.prefs?.theme !== pref) savePrefs({ theme: pref });
    },
    // The overview's app cards: a watched site that's down says so instead of "Live".
    appStatus: (a) => (a.cloud?.watch?.status === 'down' ? h('span', { class: 'pill bad' }, h('span', { class: 'd' }), 'Down') : null),
    appBadge: (a) => {
      if (a.cloud?.watch?.status === 'down') return h('span', { class: 'pill bad sm watch-down', title: 'The live site is down' }, 'Down');
      const r = a.cloud?.run;
      if (!r) return null;
      if (r.status === 'needs-you') return h('span', { class: 'pill warn sm', title: `${ai()} needs you` }, '!');
      if (r.status === 'running' || r.status === 'starting') return h('span', { class: 'status-dot run', title: `${ai()} is working` });
      return null;
    },
    emptyOverview: () => [
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Welcome to Liftoff Cloud'),
        h('p', {}, `Add your app to see what stands between it and real users. Then let ${ai()} set it up, step by step, in the cloud.`))),
      addForms(),
      h('div', { class: 'row tour-nudge' }, h('span', { class: 'small' }, 'New here?'), h('button', { class: 'btn quiet sm', type: 'button', onclick: obStart }, icon('play'), 'Take the two-minute tour')),
    ],
    appsActions: () => h('button', { class: 'btn primary', onclick: () => go('add') }, icon('plus'), 'Add an app'),
    accountAction,
    accountsMore: () => [customCard(), keyLogCard()],
    // Under a connected account: whether its key is a limited one, and when
    // Liftoff last used it (lib/keylog.mjs).
    accountRowMore: (a) => [
      // GitHub turned a token added here down (lib/github-auth.mjs).
      a.id === 'github' && a.refused && !a.via ? h('div', { class: 'small acct-oauth lapsed' },
        h('span', {}, C.me?.github.token ? 'GitHub turned this token down (it may have expired or been deleted), so Liftoff uses your GitHub sign-in instead. Add a new token, or disconnect this one.' : 'GitHub turned this token down. It may have expired or been deleted. Add a new one.'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => keyDialog(a) }, icon('key'), 'Add a new token')) : null,
      a.source === 'oauth' && a.check?.ok !== false ? h('div', { class: 'small acct-oauth' }, icon('checkCircle'), h('span', {}, `Signed in on ${a.label}. No key to look after: Liftoff renews its access when it needs to.`)) : null,
      // The service stopped renewing (the person took the access back there).
      a.source === 'oauth' && a.check?.ok === false ? h('div', { class: 'small acct-oauth lapsed' },
        h('span', {}, a.connect ? `${a.label} stopped letting Liftoff renew its access. Connect again to keep using it.` : `${a.label} stopped letting Liftoff renew its access. Disconnect it, then add a key.`),
        a.connect ? h('a', { class: 'btn sm', href: connectHref(a) }, icon('refresh'), 'Connect again') : null) : null,
      a.limited === false ? h('div', { class: 'small acct-safer' }, h('span', { class: 'pill sm warn', title: a.safer || '' }, 'Full access'),
        a.custom ? null : h('button', { class: 'linkish', type: 'button', onclick: () => keyDialog(a) }, `Swap it for ${a.saferKind}`))
        : a.limited === true ? h('div', { class: 'small acct-safer' }, h('span', { class: 'pill sm good' }, 'Limited key')) : null,
      a.lastUse ? h('div', { class: 'small acct-used' }, `Last used ${ago(a.lastUse.at)}: ${a.lastUse.said}`) : null,
    ],
    accountsIntro: () => `Add a key once and all your apps can use it. Keys are encrypted on the server, and ${ai()}’s sandbox only sees placeholders that turn into the real key on the way to that service.`,
    // Checklist items the assistant ticked say so by its name.
    whoTicked: (by) => (by === 'claude' ? ai() : null),
    heroMeta: sourceLine,
    heroActions: (app) => [
      h('button', { class: 'btn', title: 'Fetch the code again, rescan it and verify', onclick: (e) => busy(e.currentTarget, async () => { toast('Rescanning…'); await post(`/api/apps/${app.slug}/rescan`); await refresh(true); toast('Rescanned and verified'); }) }, icon('refresh'), 'Rescan'),
      h('button', { class: 'btn primary', title: pilotDoes(), onclick: () => Board.openPilot(app) }, pilotMark(), Board.openPilot.label(app)),
    ],
    // The app page's tabs (board.js renderApp): what can't wait sits above
    // them, and each slot below fills a part of one tab.
    heroAlerts: (app) => [runCard(app), state.tab === 'live' ? null : downAlert(app)],
    appTabs,
    launchSide: passSummary,
    checksTop: scanCard,
    checksSide: (app) => [proofCard(app), signupCard(app)],
    // Where to fix what checks Verify couldn't do wait on (board.js waitsOn).
    verifyFix: (app, f) => ({
      live: () => Board.setTab('live'),
      account: () => go('accounts'),
      setting: () => { C.open[`svc:${app.slug}`] = true; Board.setTab('settings'); },
    })[f.to],
    liveMain: (app) => [watchCard(app), copiesCard(app)],
    // "Lemon Squeezy doesn't share webhook deliveries…": event copies can.
    cantFix: (app, c) => (app.cloud?.copies && !app.cloud.copies.on && ['pay-delivery', 'pay-e2e'].includes(c.id)
      ? h('button', { class: 'link', type: 'button', onclick: (e) => { e.preventDefault(); Board.setTab('live'); } }, 'Set up event copies') : null),
    settingsSide: (app) => [serviceSettingsCard(app), removeCard(app)],
    appTab: (app, id) => (id === 'report' ? reportTab(app) : id === 'plan' ? planTab(app) : null),
    nextActionButton: (app, a) => (a.skill || a.command ? h('button', { class: 'btn', onclick: () => {
      const ids = app.steps.filter((s) => s.skill === a.skill && !['done', 'skipped'].includes(s.status)).map((s) => s.id);
      openRun(app.slug).then(() => { if (ids.length && !C.run) { C.pick = Object.fromEntries(app.steps.map((s) => [s.id, ids.includes(s.id)])); render(); } });
    } }, pilotMark(), `Do it with ${ai()}`) : null),
    stepsHeadEnd: (app) => [h('span', { class: 'sub steps-by' }, `${ai()}, the coding agent, can do these`),
      h('button', { class: 'btn', title: pilotDoes(), onclick: () => openRun(app.slug) }, pilotMark(), `Run with ${ai()}`)],
    deploysFoot: liveForm,
    popstate: popped,
    afterRender: () => {
      document.body.classList.toggle('ob-on', state.view === 'welcome');
      // A new account with no apps starts on the welcome tour, once.
      if (!C.obChecked && C.me && state.lastSync) {
        C.obChecked = true;
        if (!C.me.prefs?.onboarded && !state.apps.length && state.view === 'overview') queueMicrotask(() => obStart(true));
      }
      afterMoments();
      newsPopUp();
      const ta = document.querySelector('.composer textarea');
      if (ta) grow(ta);
      const t = document.querySelector('.thread');
      if (!t) return;
      // Stay pinned to the newest message unless you scrolled up to read.
      const fresh = !t.__seen;
      t.__seen = true;
      if (fresh || C.stick) {
        const grew = t.scrollHeight - t.scrollTop - t.clientHeight > 2;
        if (fresh) t.scrollTop = t.scrollHeight;
        else if (grew) scrollToEnd(true);
      }
    },
  });

  // Back from Stripe Checkout (paid or not) to the run you were setting up:
  // the steps, mode and note you picked are still there.
  try {
    const draft = JSON.parse(sessionStorage.getItem('lc-draft') || 'null');
    sessionStorage.removeItem('lc-draft');
    const fresh = draft && Date.now() - draft.at < 2 * 3600_000 && /^[a-z0-9-]+$/.test(draft.slug || '');
    if (fresh && ([`#${draft.slug}`, `#${draft.slug}/plan`].includes(location.hash) || new URLSearchParams(location.search).get('pass'))) {
      setTimeout(() => openRun(draft.slug).then(() => {
        if (C.run || C.slug !== draft.slug) return;
        C.pick = draft.pick && typeof draft.pick === 'object' ? draft.pick : {};
        C.note = String(draft.note || '').slice(0, 1000);
        C.tier = draft.tier || null;
        render();
      }), 0);
    }
  } catch {}

  // Back from connecting GitHub to an account made with Google, Apple or email.
  {
    const q = new URLSearchParams(location.search);
    const said = {
      connected: 'GitHub connected. Your repos are ready to import.',
      taken: 'That GitHub account has its own Liftoff account. Sign out, then sign in with GitHub to use it.',
    }[q.get('github')];
    if (said) {
      history.replaceState(history.state, '', location.pathname + location.hash);
      setTimeout(() => toast(said, q.get('github') === 'taken' ? { bad: true } : undefined), 600);
    }
  }

  // Back from connecting a service in one click (lib/connect.mjs).
  {
    const q = new URLSearchParams(location.search);
    const label = (id) => ({ vercel: 'Vercel', netlify: 'Netlify', supabase: 'Supabase', sentry: 'Sentry', polar: 'Polar' })[id] || 'The service';
    if (q.get('connected')) {
      history.replaceState(history.state, '', location.pathname + location.hash);
      setTimeout(() => toast(`${label(q.get('connected'))} connected`), 600);
    } else if (q.get('connect')) {
      history.replaceState(history.state, '', location.pathname + location.hash);
      const who = label(q.get('service'));
      const said = {
        denied: `${who} wasn’t connected: the request was cancelled there.`,
        expired: 'That sign-in took too long or came from another tab. Press Connect again.',
        failed: `${who} sent you back, but Liftoff couldn’t finish connecting. Press Connect again, or use a key.`,
      }[q.get('connect')];
      if (said) setTimeout(() => toast(said), 600);
    }
  }

  // An app's address (#<app>) turned to one of its tabs (#<app>/<tab>), for
  // links that land on an app: back from Stripe goes to Plan, "Fix it" to Live.
  const onTab = (tab) => {
    const m = /^#([^/!]+)$/.exec(location.hash);
    return m && m[1] !== 'accounts' ? `#${m[1]}/${tab}` : location.hash;
  };

  // Back from Stripe Checkout. A payment that went through gets the pass
  // moment; one Stripe is still confirming gets it when the pass turns on.
  const backSlug = (() => {
    const m = /^#([^/!]+)$/.exec(location.hash);
    return m ? decodeURIComponent(m[1]) : null;
  })();
  const back = new URLSearchParams(location.search).get('pass');
  if (back) {
    history.replaceState(null, '', location.pathname + onTab('plan'));
    const said = { ok: 'Launch Pass active. Runs, the purchase test and reports are open for this app.', done: `Done for you is on. Press “Let ${ai()} do every step” below to start.`, pending: 'Stripe is still confirming the payment. The pass turns on as soon as it does.', error: 'Couldn’t confirm that checkout. If you paid, it turns on once Stripe tells Liftoff.' }[back];
    const kind = { ok: 'pass', done: 'done' }[back];
    if (back === 'pending' && backSlug) C.waitPaid = { slug: backSlug, kind: 'pass', until: Date.now() + 15 * 60_000 };
    if (kind && backSlug && party()) whenLoaded(() => celebratePaid(kind, appOf(backSlug)) || toast(said));
    else if (said) setTimeout(() => toast(said), 600);
  }
  const backPro = new URLSearchParams(location.search).get('pro');
  if (backPro) {
    history.replaceState(null, '', location.pathname + onTab('plan'));
    const word = new URLSearchParams(location.search).get('watch') === '1' ? 'Watch' : 'Pro';
    const said = { ok: `${word} is on. Liftoff keeps watching this app.`, pending: `Stripe is still confirming. ${word} turns on as soon as it does.` }[backPro];
    if (backPro === 'pending' && backSlug) C.waitPaid = { slug: backSlug, kind: 'pro', until: Date.now() + 15 * 60_000 };
    if (backPro === 'ok' && backSlug && party()) whenLoaded(() => celebratePaid('pro', appOf(backSlug)) || toast(said));
    else if (said) setTimeout(() => toast(said), 600);
  }

  // From the weekly digest's "Fix it" link: bring the app's Fix it button (Live tab) into view.
  if (new URLSearchParams(location.search).get('fix')) {
    history.replaceState(null, '', location.pathname + onTab('live'));
    let tries = 0;
    const find = () => {
      const b = document.querySelector('.watch-fix');
      if (b) {
        b.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
        b.classList.add('flash');
        b.querySelector('button')?.focus({ preventScroll: true });
      } else if (++tries < 24) setTimeout(find, 250);
    };
    setTimeout(find, 300);
  }

  Board.start();
})();
