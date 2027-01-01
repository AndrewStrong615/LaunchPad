// Flight Board front end, shared by the local dashboard (lib/server.mjs)
// and Liftoff Cloud (cloud/). A host page adds views and controls with
// Board.configure({ ...hooks }) and then calls Board.start(); the local page has no
// hooks and starts on its own.
//
// Rendering builds fresh nodes with h() and then patches the live DOM to match
// (see patch() below) instead of replacing it, so the few-second refresh keeps
// hover, focus, scroll and running transitions, and only new things animate in.
const state = { apps: [], accounts: [], view: 'overview', selected: null, tab: 'launch', open: {}, lastSync: null, offline: false, taskLen: {}, taskBlocks: {}, verifying: {}, proofOpen: {}, proofs: {} };
const HOOKS = {};
const hook = (name, ...args) => (typeof HOOKS[name] === 'function' ? HOOKS[name](...args) : undefined);
const $ = (id) => document.getElementById(id);

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') for (const [p, x] of Object.entries(v)) p.startsWith('--') ? el.style.setProperty(p, x) : (el.style[p] = x);
    else if (k === 'key') el.setAttribute('data-key', v);
    else if (k.startsWith('on')) {
      (el.__on ||= {})[k.slice(2)] = v;
      el.addEventListener(k.slice(2), dispatch);
    }
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
// Handlers live on the element so a patch can swap them without re-binding.
function dispatch(e) {
  const f = this.__on && this.__on[e.type];
  return f ? f.call(this, e) : undefined;
}

// ---------- patching ----------
// polling: a background refresh is rendering, so leave typed-in fields alone.
let polling = false;
const HANDLER_PROPS = ['onclick', 'onchange', 'oninput', 'onkeydown', 'onsubmit', 'ondragover', 'ondragleave', 'ondrop', 'onscroll', 'ontoggle', 'onfocus', 'onblur'];
const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute('data-key') : null);
const asNodes = (kids) => kids.flat(Infinity).filter((k) => k != null && k !== false).map((k) => (k instanceof Node ? k : document.createTextNode(String(k))));

// Make parent's children match kids, reusing live nodes where they line up
// (by data-key when given, else by position and tag).
function morph(parent, kids) {
  const want = asNodes([kids]);
  const old = [...parent.childNodes];
  const byKey = new Map();
  for (const n of old) if (keyOf(n) !== null) byKey.set(keyOf(n), n);
  const used = new Set();
  let i = 0;
  const next = want.map((n) => {
    const k = keyOf(n);
    let match = null;
    if (k !== null) {
      const o = byKey.get(k);
      if (o && o.nodeName === n.nodeName && !used.has(o)) match = o;
    } else {
      while (i < old.length && (used.has(old[i]) || keyOf(old[i]) !== null)) i++;
      if (i < old.length && old[i].nodeName === n.nodeName) match = old[i++];
    }
    if (!match) return n;
    used.add(match);
    patch(match, n);
    return match;
  });
  for (const n of old) if (!used.has(n)) n.remove();
  next.forEach((n, idx) => {
    const at = parent.childNodes[idx];
    if (at !== n) parent.insertBefore(n, at || null);
  });
}

function patch(a, b) {
  if (a.nodeType !== 1) {
    if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue;
    return;
  }
  // data-busy marks a button that's working on something (Liftoff Cloud's busy()); it outlives a refresh.
  for (const { name } of [...a.attributes]) if (name !== 'style' && name !== 'data-busy' && !b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (name !== 'style' && a.getAttribute(name) !== value) a.setAttribute(name, value);
  // Styles go through the CSSOM, since the cloud's CSP blocks style attributes
  // set as text. The cursor-spotlight position (--mx/--my) stays on the live node.
  for (const prop of [...a.style]) if (prop !== '--mx' && prop !== '--my' && !b.style.getPropertyValue(prop)) a.style.removeProperty(prop);
  for (const prop of b.style) {
    const v = b.style.getPropertyValue(prop);
    if (a.style.getPropertyValue(prop) !== v) a.style.setProperty(prop, v, b.style.getPropertyPriority(prop));
  }
  a.__on = b.__on;
  for (const t of Object.keys(b.__on || {})) a.addEventListener(t, dispatch);
  for (const p of HANDLER_PROPS) if (a[p] !== b[p]) a[p] = b[p];
  const tag = a.nodeName;
  if (tag !== 'TEXTAREA') morph(a, [...b.childNodes]);
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    if (a.type === 'checkbox' || a.type === 'radio') { if (a.checked !== b.checked) a.checked = b.checked; }
    else if (a.type !== 'file' && !polling && a.value !== b.value) a.value = b.value;
  }
}

// Small inline icon set (stroke icons, 24px grid).
const ICONS = {
  rocket: '<path d="M5 15c-1.5 1.5-2 5-2 5s3.5-.5 5-2c.8-.8.8-2.2 0-3s-2.2-.8-3 0z"/><path d="M9 12a22 22 0 0 1 11-9c0 3-1 7.5-9 11z"/><path d="M9 12H4s.5-3 2-4c1.6-1 5 0 5 0"/><path d="M12 15v5s3-.5 4-2c1-1.6 0-5 0-5"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.3-9.3M16 7l3 3M14 9l2 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  circle: '<circle cx="12" cy="12" r="8.5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20c.8-3.6 3.8-5.5 7.5-5.5s6.7 1.9 7.5 5.5"/>',
  spinner: '<path d="M12 3a9 9 0 1 0 9 9"/>',
  x: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
  minus: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18h2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  monitor: '<rect x="3" y="4" width="18" height="12.5" rx="2"/><path d="M8.5 20.5h7M12 16.5v4"/>',
  shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z"/><path d="m9 12 2 2 4-4"/>',
  xMark: '<path d="M7 7l10 10M17 7 7 17"/>',
  dash: '<path d="M7 12h10"/>',
  up: '<path d="M12 19V6M6.5 11.5 12 6l5.5 5.5"/>',
  shieldEmpty: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z"/>',
};
function icon(name, cls = '') {
  const span = document.createElement('span');
  // i-<name> lets the styles move an icon its own way (a rocket leans up on hover).
  span.innerHTML = `<svg class="i i-${name} ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  return span.firstChild;
}

// A service's own logo (dashboard/logos.js), or null when there isn't one.
// Each use gets its own gradient ids, since an id that's on the page twice
// can paint from a copy that's hidden.
let logoUses = 0;
function logo(id) {
  const l = window.LiftoffLogos?.[id];
  if (!l) return null;
  const [vb, body] = l;
  const [, , w, h] = vb.split(' ').map(Number);
  const n = ++logoUses;
  const span = document.createElement('span');
  span.innerHTML = `<svg class="logo logo-${id}${w / h > 1.5 ? ' wide' : ''}" viewBox="${vb}" aria-hidden="true">${body.replace(/(id="|url\(#)([\w-]+)/g, `$1$2-${n}`)}</svg>`;
  return span.firstChild;
}
const initials = (label) => label.split(/\s|\(/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
// The square in front of a service's name: its logo, else its initials.
function serviceTile(a) {
  const mark = logo(a.id);
  return mark ? h('span', { class: 'tile brand' }, mark) : h('span', { class: 'tile' }, initials(a.label));
}

// A request that never reached the server (offline, server down) says so in
// words, and the top bar stops saying Synced until one gets through again.
const OFFLINE = 'Can’t reach the server. Check your connection and try again.';
function setOffline(on) {
  if (!!state.offline === on) return;
  state.offline = on;
  queueMicrotask(() => repaint());
}
async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } });
  } catch {
    setOffline(true);
    throw new Error(OFFLINE);
  }
  setOffline(false);
  if (res.status === 401 && HOOKS.unauthorized) return hook('unauthorized');
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    // action: what would fix it, for the host to offer (Liftoff Cloud: 'github-signin').
    const err = new Error(body.error || res.statusText);
    if (body.action) err.action = body.action;
    throw err;
  }
  return body;
}

// A background refresh asks only for what changed. Each answer's tag (ETag)
// goes back with the next ask, and the server answers 304, with no body,
// when nothing did. Returns { body, same }; `merge` turns a new answer into
// what the page keeps. A server without tags (the plugin's own Flight Board)
// just answers in full.
const fresh = new Map();
async function poll(path, { headers = {}, merge = (b) => b } = {}) {
  const last = fresh.get(path);
  let res;
  try {
    res = await fetch(path, { cache: 'no-store', headers: { ...headers, ...(last ? { 'if-none-match': last.etag } : {}) } });
  } catch {
    setOffline(true);
    throw new Error(OFFLINE);
  }
  setOffline(false);
  if (res.status === 304 && last) return { body: last.body, same: true };
  if (res.status === 401 && HOOKS.unauthorized) return { body: hook('unauthorized'), same: false };
  const raw = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(raw.error || res.statusText);
    if (raw.action) err.action = raw.action;
    throw err;
  }
  const body = merge(raw);
  const etag = res.headers.get('etag');
  if (etag && body) fresh.set(path, { etag, body });
  else fresh.delete(path);
  return { body, same: false };
}

// The apps list: the server is told which apps the page has (each app's
// `rev`) and sends only the ones that changed in full; the others come as
// { slug, rev, same: true } and keep what the page has.
async function pollApps() {
  const known = new Map(state.apps.filter((a) => a.rev).map((a) => [a.rev, a]));
  let lost = false;
  const merge = (list) => {
    if (!Array.isArray(list)) return list;
    const out = list.map((a) => (a?.same ? known.get(a.rev) : a));
    lost = !out.every(Boolean);
    return lost ? null : out;
  };
  const r = await poll('/api/apps', { headers: { 'x-liftoff-have': [...known.keys()].join(',') }, merge });
  // An app the page lost track of: ask for the whole list.
  if (lost) {
    known.clear();
    return poll('/api/apps', { headers: { 'x-liftoff-have': '' }, merge });
  }
  return r;
}

// ---------- helpers ----------
// Every app gets one of eight hues (board.css .hue-*), the same one
// everywhere: its tile, its chip and its row in Lately. colorFor gives the
// hue for the few places that need a colour value (the celebrations).
const HUES = ['mint', 'sky', 'rose', 'peach', 'teal', 'lilac', 'amber', 'plum'];
const PALETTE = ['#059669', '#0284c7', '#e11d48', '#ea580c', '#0d9488', '#7c3aed', '#b45309', '#a21caf'];
const hueIndex = (slug = '') => { let n = 0; for (const c of slug) n = (n * 31 + c.charCodeAt(0)) >>> 0; return n % HUES.length; };
function colorFor(slug) { return PALETTE[hueIndex(slug)]; }
function hueFor(slug) { return HUES[hueIndex(slug)]; }
// An app's tile: its own logo from its code when it has one, else its first
// letter on its hue. size: true (or 'lg') for the big one, 'xs' for a tiny one.
const brokenLogos = new Set();
const logoSrc = (app) => (app.logo?.hash ? `/api/apps/${encodeURIComponent(app.slug)}/logo?v=${encodeURIComponent(app.logo.hash)}` : null);
function logoImg(src) {
  return h('img', { src, alt: '', decoding: 'async', draggable: 'false', onerror: () => { if (!brokenLogos.has(src)) { brokenLogos.add(src); render(); } } });
}
function avatar(app, size) {
  const cls = 'avatar' + (size === 'xs' ? ' xs' : size ? ' lg' : '');
  const src = logoSrc(app);
  if (src && !brokenLogos.has(src)) return h('span', { class: `${cls} own`, 'aria-hidden': 'true' }, logoImg(src));
  return h('span', { class: `${cls} hue-${hueFor(app.slug)}`, 'aria-hidden': 'true' }, (app.name || '?')[0].toUpperCase());
}
// The site's address without https:// : the host, and the path when the app
// lives under one (me.github.io/my-app).
function host(url) { try { const u = new URL(url); return u.host + u.pathname.replace(/\/+$/, ''); } catch { return url; } }
function doneCount(a) { return a.stepsDone + a.checksDone; }
function totalCount(a) { return a.stepsTotal + a.checksTotal; }
function pct(a) { return totalCount(a) ? Math.round((doneCount(a) / totalCount(a)) * 100) : 0; }
function toDo(a) { return totalCount(a) - doneCount(a) + a.openTasks; }
function plural(n, one, many = one + 's') { return `${n} ${n === 1 ? one : many}`; }
// A reason cut to one short line: its first clause, at most n characters.
// The whole of it goes in a tooltip.
function brief(text = '', n = 70) {
  let t = String(text).split(/;\s/)[0];
  if (t.length > n && /^.{15,}?:\s/.test(t)) t = t.split(/:\s/)[0];
  if (t.length > n) t = t.slice(0, t.lastIndexOf(' ', n) > 20 ? t.lastIndexOf(' ', n) : n);
  const cut = t.length < String(text).length;
  // A line under a check starts like a sentence ("Nothing alerts you…"), but
  // a file or package name keeps its case ("server.js:202", "next@15.1.0").
  t = t.replace(/^[a-z](?=[a-z’']*\s)/, (c) => c.toUpperCase());
  return cut ? `${t.replace(/[\s,.:]+$/, '')}…` : t;
}
function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
const PLATFORM = { web: 'Web', ios: 'iOS', android: 'Android' };

function appStatus(a) {
  const custom = hook('appStatus', a);
  if (custom) return custom;
  if (a.readyForRelease) return h('span', { class: 'pill good' }, icon('check'), 'Ready for users');
  if (a.liveUrl) return h('span', { class: 'pill good' }, h('span', { class: 'd' }), 'Live');
  if (a.steps.some((s) => s.status === 'running')) return h('span', { class: 'pill run' }, h('span', { class: 'd' }), 'In progress');
  return h('span', { class: 'pill' }, h('span', { class: 'd' }), 'Not live');
}

function meter(a) {
  const p = pct(a);
  return h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': p, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': `${p}% ready` },
    h('span', { class: 'ok', style: { width: `${p}%` } }));
}

// An app's launch score as ten lights, one for each tenth of the way.
function lights(p, cls = '') {
  const on = Math.round(p / 10);
  return h('span', { class: 'lights' + (cls ? ` ${cls}` : ''), 'aria-hidden': 'true' }, Array.from({ length: 10 }, (_, i) => h('i', { class: i < on ? 'on' : '' })));
}

function stepSegments(a) {
  return h('div', { class: 'segs', 'aria-hidden': 'true' }, a.steps.map((s) => h('span', { class: s.status || 'todo', title: `${s.label}: ${s.status || 'todo'}` })));
}

// ---------- top bar ----------
// The brand, then Home, Apps and Accounts, then the theme switch and the
// host's own end (Liftoff Cloud: your picture). Home carries a yellow count of
// the to-dos waiting on you. An app's page and the host's app views (Add an
// app, a run) light up Apps.
function navSection() {
  if (state.view === 'app' || state.view === 'apps') return 'apps';
  return HOOKS.views?.[state.view]?.nav || state.view;
}
function renderNav() {
  const brand = $('brand');
  if (brand) {
    brand.onclick = () => go('overview');
    morph(brand, [h('span', { class: 'mark' }, icon('up')), h('span', { class: 'nm' }, HOOKS.brand || 'Flight Board')]);
  }
  const on = navSection();
  const waiting = state.apps.reduce((n, a) => n + (a.openTasks || 0), 0);
  for (const [id, view, label] of [['nav-overview', 'overview', 'Home'], ['nav-apps', 'apps', 'Apps'], ['nav-accounts', 'accounts', 'Accounts']]) {
    const el = $(id);
    if (!el) continue;
    el.className = 'nav' + (on === view ? ' on' : '');
    if (on === view) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
    morph(el, [h('span', {}, label), view === 'overview' && waiting
      ? h('span', { class: 'badge', title: `${plural(waiting, 'to-do')} waiting on you` }, h('span', { 'aria-hidden': 'true' }, waiting > 99 ? '99+' : waiting), h('span', { class: 'sr' }, `, ${plural(waiting, 'to-do')} waiting on you`))
      : null]);
  }
  // The foot under every page (Liftoff Cloud: Privacy, Terms, Refunds).
  const foot = $('foot');
  if (foot && HOOKS.foot) morph(foot, [hook('foot')]);
}

// The grey block glides to whichever page is on.
function placeNavPill() {
  const nav = $('topnav');
  if (!nav) return;
  let pill = nav.querySelector(':scope > .nav-ind');
  if (!pill) {
    pill = h('span', { class: 'nav-ind', 'aria-hidden': 'true' });
    nav.prepend(pill);
  }
  const on = nav.querySelector('.nav.on');
  if (!on || !on.offsetWidth) return pill.classList.remove('on');
  const jump = !pill.classList.contains('on');
  if (jump) pill.style.transition = 'none';
  pill.style.width = `${on.offsetWidth}px`;
  pill.style.transform = `translateX(${on.offsetLeft}px)`;
  if (jump) {
    void pill.offsetWidth;
    pill.style.transition = '';
  }
  pill.classList.add('on');
}

// The quick light/dark switch in the top bar. theme.js keeps the choice; a host
// page can also save it (the themeChanged hook).
const Theme = () => window.LiftoffTheme || null;
function setTheme(pref) {
  const T = Theme();
  if (!T) return;
  T.set(pref);
  hook('themeChanged', T.get());
}
function themeButton() {
  const T = Theme();
  if (!T) return null;
  const dark = T.resolved() === 'dark';
  const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
  return h('button', { class: 'btn quiet icon-only theme-btn', type: 'button', title: label, 'aria-label': label, onclick: () => setTheme(Theme().resolved() === 'dark' ? 'light' : 'dark') }, icon(dark ? 'sun' : 'moon'));
}

function renderTopbar() {
  morph($('top-end'), [
    // Only a problem is worth a word up here: the page refreshes by itself.
    state.offline
      ? h('span', { class: 'sync off', role: 'status', title: state.lastSync ? `Last synced ${ago(new Date(state.lastSync).toISOString())}. Trying again every few seconds.` : 'Trying again every few seconds.' }, h('span', { class: 'status-dot down' }), 'Offline')
      : null,
    themeButton(),
    hook('topbarEnd')]);
}

// ---------- home ----------
// A greeting that says what the day holds, Pilot's note (Liftoff Cloud), your
// next move, the launch board with every app, then the rest of what needs you
// beside what happened lately.
const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const numberWord = (n) => NUMBER_WORDS[n] || String(n);
function greeting(apps) {
  const now = new Date();
  const hr = now.getHours();
  const part = hr < 5 ? 'Evening' : hr < 12 ? 'Morning' : hr < 18 ? 'Afternoon' : 'Evening';
  const name = hook('userName');
  const blocking = apps.reduce((n, a) => n + a.blockingTasks, 0);
  const open = apps.reduce((n, a) => n + a.openTasks, 0);
  const line = blocking
    ? [h('mark', { class: 'hl' }, `${numberWord(blocking)} ${blocking === 1 ? 'thing blocks' : 'things block'}`), ' release.']
    : open
      ? [h('mark', { class: 'hl' }, `${numberWord(open)} ${open === 1 ? 'to-do' : 'to-dos'}`), ' when you’re ready.']
      : [h('mark', { class: 'hl' }, 'Nothing'), ' needs you today.'];
  const live = apps.filter((a) => a.liveUrl).length;
  return h('header', { class: 'greet', key: 'greet' },
    h('div', {},
      h('div', { class: 'date' }, now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })),
      h('h1', {}, name ? `Good ${part === 'Morning' ? 'morning' : part === 'Afternoon' ? 'afternoon' : 'evening'}, ${name}.` : `${part === 'Morning' ? 'Good morning' : part === 'Afternoon' ? 'Good afternoon' : 'Good evening'}.`),
      h('p', { class: 'greet-line' }, line, ` ${plural(apps.length, 'app')}, ${live} live.`)),
    h('div', { class: 'actions' }, hook('appsActions')));
}

// Every open to-do across your apps, most urgent first: what blocks release,
// then paperwork that takes days, then the rest. "Later" moves one to the end.
function openTodos(apps) {
  const all = apps.flatMap((app) => app.tasks.filter((t) => !t.done).map((t) => ({ app, t, key: `${app.slug}/${t.id}` })));
  all.sort((x, y) => byUrgency(x.t, y.t) || y.app.blockingTasks - x.app.blockingTasks);
  const later = state.later || [];
  return [...all.filter((x) => !later.includes(x.key)), ...later.map((k) => all.find((x) => x.key === k)).filter(Boolean)];
}
const chip = (app) => h('span', { class: `app-chip hue-${hueFor(app.slug)}` }, h('i'), app.name);

// Your next move: the one thing to do next, on a white card with a yellow edge.
function upNext(todos) {
  if (!todos.length) {
    return h('section', { class: 'upnext', key: 'upnext' },
      h('div', { class: 'sec-head' }, h('h2', {}, 'Your next move')),
      h('div', { class: 'focus-done' }, icon('checkCircle'), h('b', {}, 'Nothing waiting on you.'), h('span', { class: 'muted' }, 'Liftoff adds to-dos here when a step needs you.')));
  }
  const { app, t } = todos[0];
  const url = `/api/apps/${app.slug}/tasks/${t.id}`;
  return h('section', { class: 'upnext', key: 'upnext' },
    h('div', { class: 'sec-head' }, h('h2', {}, 'Your next move'), h('span', { class: 'sub' }, `1 of ${todos.length}`)),
    h('div', { class: 'focus-stack' + (todos.length > 2 ? ' two' : todos.length > 1 ? ' one' : '') },
      h('article', { class: 'focus', key: `focus-${app.slug}/${t.id}` },
        h('div', { class: 'focus-top' },
          h('button', { class: 'focus-app', type: 'button', onclick: () => go('app', app.slug) }, chip(app)),
          t.leadTime ? h('span', { class: 'when' }, leadWords(t.leadTime, true)) : t.blocksRelease ? h('span', { class: 'pill bad' }, 'Blocks release') : null),
        h('h3', { title: t.title }, t.short || t.title),
        t.short && t.short !== t.title ? h('p', { class: 'why' }, t.title) : t.blocksRelease && t.leadTime ? h('p', { class: 'why' }, 'It blocks release, so it comes first.') : null,
        h('div', { class: 'focus-acts' },
          t.url ? h('a', { class: 'btn primary', href: t.url, target: '_blank', rel: 'noopener' }, t.leadTime ? 'Start' : 'Open', icon('external')) : null,
          h('button', { class: 'btn' + (t.url ? '' : ' primary'), type: 'button', onclick: () => mutate(url, 'POST', { done: true }) }, 'Done'),
          todos.length > 1 ? h('button', { class: 'btn quiet', type: 'button', onclick: () => { state.later = [...(state.later || []).filter((k) => k !== `${app.slug}/${t.id}`), `${app.slug}/${t.id}`]; render(); } }, 'Later') : null))));
}

// The rest of what needs you, one row each with its app.
const TODOS_SHOWN = 4;
function alsoNeeds(todos) {
  if (!todos.length) return null;
  const all = !!state.open['todo-more'];
  const shown = all ? todos : todos.slice(0, TODOS_SHOWN);
  return h('section', { class: 'also', key: 'also' },
    h('div', { class: 'sec-head' }, h('h2', {}, 'Also needs you'), h('span', { class: 'sub' }, `${todos.length} more`)),
    h('div', { class: 'card todo-card' },
      h('div', { class: 'rows' }, shown.map(({ app, t }) => taskRow(app, t, { brief: true, chip: true }))),
      todos.length > TODOS_SHOWN ? moreButton('todo-more', todos.length - TODOS_SHOWN) : null));
}

// To-dos done each day this week, when there are any.
function weekCard(apps) {
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const days = Array.from({ length: 7 }, () => 0);
  for (const a of apps) for (const t of a.tasks) {
    if (!t.done || !t.doneAt) continue;
    const d = Math.floor((new Date(t.doneAt) - monday) / 86400000);
    if (d >= 0 && d < 7) days[d] += 1;
  }
  const total = days.reduce((n, x) => n + x, 0);
  if (!total) return null;
  const today = (now.getDay() + 6) % 7;
  const top = Math.max(...days);
  return h('section', { class: 'card week', key: 'week' },
    h('div', { class: 'card-head' }, h('h2', {}, 'This week')),
    h('div', { class: 'card-body' },
      h('div', { class: 'week-big' }, total, h('span', {}, total === 1 ? ' to-do done' : ' to-dos done')),
      h('div', { class: 'week-bars', 'aria-hidden': 'true' }, days.map((n, i) => h('i', { class: (i === today ? 'today' : n ? 'on' : ''), style: { '--n': top ? n / top : 0 } }))),
      h('div', { class: 'week-days', 'aria-hidden': 'true' }, ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => h('span', { class: i === today ? 'today' : '' }, d)))));
}

// The launch board: every app on one row with its status, its launch lights,
// its steps and what comes next. A row opens the app.
function nextUp(a) {
  if (a.blockingTasks) return { tone: 'bad', text: `${plural(a.blockingTasks, 'thing')} blocking release` };
  const run = a.steps.find((s) => s.status === 'running');
  if (run) return { tone: 'run', text: run.label };
  if (a.openTasks) return { tone: 'you', text: plural(a.openTasks, 'to-do') + ' for you' };
  const next = a.steps.find((s) => !['done', 'skipped'].includes(s.status));
  if (next) return { tone: '', text: `Next: ${next.label}` };
  return { tone: 'good', text: a.liveUrl ? 'Live and watched' : 'Every step done' };
}
function boardRow(a) {
  const p = pct(a);
  const n = nextUp(a);
  const sub = a.liveUrl ? host(a.liveUrl) : a.platforms.map((x) => PLATFORM[x] || x).join(' · ');
  return h('li', { key: a.slug },
    h('button', { class: 'lb-row', type: 'button', onclick: () => go('app', a.slug), 'aria-label': `Open ${a.name}: ${a.readyForRelease ? 'ready for users' : `${p}% ready`}, ${n.text}` },
      h('span', { class: 'lb-app' }, avatar(a), h('span', { class: 'tx' }, h('span', { class: 'nm', title: a.name }, a.name), h('span', { class: 'sub', title: sub }, sub))),
      h('span', { class: 'lb-status' }, appStatus(a), hook('appBadge', a)),
      h('span', { class: 'lb-score' }, lights(p), h('b', {}, `${p}%`)),
      h('span', { class: 'lb-steps' }, `${a.stepsDone} of ${a.stepsTotal}`),
      h('span', { class: `lb-next${n.tone ? ` ${n.tone}` : ''}` }, h('i', { class: 'd' }), h('span', { title: n.text }, n.text))));
}
function launchBoard(apps) {
  const live = apps.filter((a) => a.liveUrl).length;
  return h('section', { class: 'card board-card', key: 'board' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Launch board'), h('span', { class: 'end sub' }, `${live} of ${apps.length} live`)),
    h('div', { class: 'lb-head', 'aria-hidden': 'true' }, h('span', {}, 'App'), h('span', {}, 'Status'), h('span', {}, 'Launch score'), h('span', {}, 'Steps'), h('span', {}, 'Next')),
    h('ul', { class: 'lb', 'aria-label': 'Your apps' }, apps.map(boardRow)));
}

function lately(apps) {
  const list = apps.flatMap((a) => a.log.map((l) => ({ ...l, app: a }))).sort((x, y) => String(y.at).localeCompare(String(x.at))).slice(0, 5);
  if (!list.length) return null;
  return h('section', { class: 'card lately', key: 'lately' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Lately')),
    h('div', { class: 'card-body' }, h('div', { class: 'feed' }, list.map((l) => {
      const line = activityLine(l);
      return h('div', { class: 'feed-row' },
        h('span', { class: `feed-ic hue-${hueFor(l.app.slug)}`, 'aria-hidden': 'true' }, (l.app.name || '?')[0].toUpperCase()),
        h('span', { class: 'msg' }, h('b', {}, l.app.name), ' · ', line.text),
        h('time', { datetime: l.at, title: l.at ? new Date(l.at).toLocaleString() : '' }, ago(l.at)));
    }))));
}

function renderOverview() {
  if (!state.apps.length) {
    const custom = hook('emptyOverview');
    if (custom) return custom;
    return h('div', { class: 'card empty' },
      h('div', { class: 'tile' }, icon('rocket')),
      h('h2', {}, 'No apps yet'),
      h('p', {}, 'Run ', h('code', {}, '/liftoff:launch'), ' in an app. It shows up here right away.'));
  }
  const apps = state.apps;
  const todos = openTodos(apps);
  const side = slot(weekCard(apps), lately(apps));
  return h('div', { class: 'home', key: 'home' },
    greeting(apps),
    slot(hook('pilotNote', apps)),
    upNext(todos),
    launchBoard(apps),
    h('div', { class: 'home-grid', key: 'home-grid' },
      alsoNeeds(todos.slice(1)),
      side.length ? h('div', { class: 'home-side' }, side) : null));
}

// ---------- apps ----------
function renderApps() {
  if (!state.apps.length) return renderOverview();
  const apps = state.apps;
  const live = apps.filter((a) => a.liveUrl).length;
  return [
    h('div', { class: 'page-head', key: 'apps-head' },
      h('div', {}, h('h1', {}, 'Apps'), h('p', {}, `${plural(apps.length, 'app')}, ${live} live.`)),
      h('div', { class: 'actions' }, hook('appsActions'))),
    h('div', { class: 'apps', key: 'apps' }, apps.map(appCard)),
  ];
}

function appCard(a) {
  // Two apps with one name (the same app from GitHub and from a zip) say
  // where each came from.
  const from = state.apps.some((o) => o.slug !== a.slug && o.name === a.name) ? hook('appSource', a) || a.root : null;
  const sub = a.liveUrl ? host(a.liveUrl) : a.platforms.map((p) => PLATFORM[p] || p).join(' · ');
  return h('button', { class: 'card app-card', key: a.slug, onclick: () => go('app', a.slug), 'aria-label': `Open ${a.name}${from ? ` (${from})` : ''}` },
    h('div', { class: 'top' }, avatar(a),
      // A long address (me.github.io/A_LONG_NAME) ends in … before the badge; the whole of it is in the tooltip.
      h('div', { class: 'who' }, h('div', { class: 'nm', title: a.name }, a.name),
        h('div', { class: 'sub', title: from ? `${sub} · ${from}` : a.liveUrl ? host(a.liveUrl) : null }, from ? `${sub} · ${from}` : sub)),
      appStatus(a)),
    h('div', { class: 'mid' },
      h('div', { class: 'mid-line' }, h('span', {}, 'Launch steps'), h('span', { class: 'num' }, `${a.stepsDone} of ${a.stepsTotal}`)),
      stepSegments(a)),
    h('div', { class: 'bottom' },
      // On a phone the steps fold away and this says how ready it is instead.
      h('span', { class: 'ready-sm' }, `${pct(a)}% ready`),
      h('span', { class: 'ready-lg' }, `${pct(a)}% ready`),
      a.blockingTasks ? h('span', { class: 'flag' }, `${a.blockingTasks} blocking`) : null,
      h('span', {}, `${toDo(a)} left`),
      h('span', { class: 'go' }, 'Open', icon('arrow'))));
}

// A step's name for its id, from the app's steps or the ones left out of it.
function stepName(app, id) {
  return app?.steps.find((s) => s.id === id)?.label || app?.leftOut?.find((s) => s.id === id)?.label || id;
}
const STEP_SAID = { done: 'finished', running: 'started', blocked: 'is blocked', skipped: 'was skipped', todo: 'is back to not started' };
const titleCase = (w) => w.charAt(0).toUpperCase() + w.slice(1);

// One log line in words: step ids become their names ("database → running"
// is "Database started"), and a deploy says where it went.
function activityLine(l) {
  const msg = String(l.msg);
  let m = msg.match(/^([a-z0-9-]+) → (done|running|blocked|skipped|todo)(?::\s*([\s\S]*))?$/);
  if (m) return { tone: m[2] === 'done' || m[2] === 'skipped' ? 'good' : m[2] === 'running' ? 'run' : m[2] === 'blocked' ? 'bad' : '', text: [h('span', {}, stepName(l.app, m[1])), ` ${STEP_SAID[m[2]]}${m[3] && m[2] !== 'done' ? `: ${m[3]}` : ''}`] };
  m = msg.match(/^Started a cloud run \((.*)\)$/);
  if (m) return { tone: 'run', text: m[1] === 'all remaining steps' ? 'Started a run for all remaining steps' : `Started a run: ${m[1].split(', ').map((id) => stepName(l.app, id)).join(', ')}` };
  m = msg.match(/^Deployed (\S+)(?: → (\S+))?(?: \((\w+)\))?$/);
  if (m) return { tone: m[3] === 'failed' ? 'bad' : 'good', text: `Deployed to ${titleCase(m[1])}${m[2] ? ` at ${host(m[2])}` : ''}${m[3] && m[3] !== 'live' ? ` (${m[3]})` : ''}` };
  return { tone: '', text: msg };
}

function activity(entries, limit, showApp) {
  const list = entries.slice().sort((x, y) => String(y.at).localeCompare(String(x.at))).slice(0, limit);
  if (!list.length) return h('div', { class: 'empty-row' }, 'Nothing yet.');
  return h('div', { class: 'timeline' }, list.map((l) => {
    const line = activityLine(l);
    return h('div', { class: 'ev' },
      h('span', { class: 'bul ' + line.tone }),
      h('div', { class: 'msg' }, showApp ? h('b', {}, l.app.name + ' ') : null, line.text),
      h('time', { datetime: l.at, title: l.at ? new Date(l.at).toLocaleString() : '' }, ago(l.at)));
  }));
}

// ---------- accounts ----------
// What each service is for, in the order the Accounts page lists them.
const ACCOUNT_GROUPS = [
  ['payments', 'Payments'], ['auth', 'Sign-in'], ['database', 'Database'], ['hosting', 'Hosting'], ['email', 'Email'],
  ['analytics', 'Analytics'], ['crashes', 'Crash tracking'], ['builds', 'Code and builds'], ['stores', 'App stores'], ['other', 'Other'],
];
const MODE_WORD = { test: 'Test mode', sandbox: 'Sandbox', live: 'Live' };
// Under a service's name: what it's for, or when it was connected, which
// mode its key is in, and whether the service has turned the key down.
function accountSub(a) {
  if (!a.connected || a.custom || a.via) return h('div', { class: 'small' }, a.note);
  return h('div', { class: 'small acct-sub' },
    h('span', {}, `Connected ${a.connectedAt ? ago(a.connectedAt) : ''}`.trim()),
    a.mode ? h('span', { class: 'pill sm' + (a.mode === 'live' ? ' warn' : '') }, MODE_WORD[a.mode] || a.mode) : null,
    a.check?.ok === false ? h('span', { class: 'pill sm bad', title: a.check.detail }, 'Key turned down') : null);
}
function accountRows(accounts, { grouped = false } = {}) {
  const row = (a) => {
    // A full-width line under a connected account, if the host adds one.
    const more = a.connected ? [hook('accountRowMore', a)].flat().filter(Boolean) : [];
    return h('div', { class: 'line' + (more.length ? ' has-more' : ''), key: a.id },
      serviceTile(a),
      h('div', { class: 'grow' }, h('div', { class: 'name' }, a.label), accountSub(a)),
      hook('accountAction', a) || (a.connected
        ? h('span', { class: 'pill good' }, icon('check'), 'Connected')
        : h('button', { class: 'btn', title: 'Copy the command that connects it', 'aria-label': `Connect ${a.label}`, onclick: () => copy(`liftoff accounts connect ${a.id}`) }, icon('copy'), 'Connect')),
      more.length ? h('div', { class: 'line-more' }, more) : null);
  };
  const list = accounts.filter(Boolean);
  if (!grouped || !list.some((a) => a.category)) return h('div', { class: 'rows acct-rows' }, list.map(row));
  return h('div', { class: 'rows acct-rows' }, ACCOUNT_GROUPS.map(([id, label]) => {
    const mine = list.filter((a) => (a.category || 'other') === id);
    return mine.length ? [h('div', { class: 'group-head', key: `g-${id}` }, label), mine.map(row)] : null;
  }));
}

function renderAccounts() {
  const connected = state.accounts.filter((a) => a.connected);
  const rest = state.accounts.filter((a) => !a.connected);
  // What your apps use comes first; every other service folds under one line.
  const used = new Set(state.apps.flatMap((a) => (a.accounts || []).filter(Boolean).map((x) => x.id)));
  const groupOf = (a) => ACCOUNT_GROUPS.findIndex(([id]) => id === (a.category || 'other'));
  const needed = rest.filter((a) => used.has(a.id)).sort((x, y) => groupOf(x) - groupOf(y));
  const others = rest.filter((a) => !used.has(a.id));
  const split = needed.length && others.length;
  const notConnected = !rest.length ? h('div', { class: 'empty-row' }, icon('checkCircle'), 'Everything is connected.')
    : !split ? accountRows(rest, { grouped: true })
    : [h('div', { class: 'group-head', key: 'used' }, 'Your apps use'), accountRows(needed),
      h('details', { class: 'more-services', key: 'more-services', open: !!state.open['more-services'], ontoggle: (e) => { state.open['more-services'] = e.target.open; } },
        h('summary', {}, icon('chevron', 'chev'), `More services`, h('span', { class: 'count' }, others.length)),
        accountRows(others, { grouped: true }))];
  return [
    h('div', { class: 'page-head' }, h('div', {},
      h('h1', {}, 'Accounts'),
      h('p', {}, hook('accountsIntro') || ['Add a key once and every app on this machine can use it. Keys stay in your OS keychain (or ', h('code', {}, '~/.liftoff/credentials.env'), '), never in a repo.']))),
    h('div', { class: 'cols' },
      h('section', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', {}, 'Not connected'), h('span', { class: 'count' }, rest.length),
          h('span', { class: 'end sub' }, HOOKS.accountAction ? 'Keys are stored encrypted' : 'Connect copies the command')),
        h('div', { class: 'card-body' }, notConnected)),
      h('div', { class: 'stack' },
        h('section', { class: 'card' },
          h('div', { class: 'card-head' }, h('h2', {}, 'Connected'), h('span', { class: 'count' }, connected.length)),
          h('div', { class: 'card-body' }, connected.length ? accountRows(connected) : h('div', { class: 'empty-row' }, 'None yet.'))),
        hook('accountsMore'))),
  ];
}

// ---------- one app ----------
function money(n, cur = 'usd') {
  if (n === null || n === undefined) return '–';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur.toUpperCase(), maximumFractionDigits: n >= 1000 ? 0 : 2 }).format(n);
}
function pulseTile(label, value, delta, dir) {
  return h('div', {}, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value),
    delta ? h('div', { class: 'delta' + (dir ? ` ${dir}` : '') }, delta) : null);
}
function pulseCard(app) {
  const p = app.pulse;
  const refreshBtn = h('button', { class: 'btn quiet', onclick: (e) => { e.currentTarget.disabled = true; mutate(`/api/apps/${app.slug}/pulse`, 'POST'); } }, icon('activity'), 'Refresh');
  const head = h('div', { class: 'card-head' }, h('h2', {}, 'Pulse'), p ? h('span', { class: 'sub' }, ago(p.at)) : null, h('span', { class: 'end' }, refreshBtn));
  if (!p) {
    // Already connected: Refresh reads them now.
    const on = (app.accounts || []).filter((a) => a.connected && ['stripe', 'revenuecat', 'posthog', 'sentry'].includes(a.id)).map((a) => a.label);
    const say = on.length ? `No numbers yet. Press Refresh to read them from ${on.length > 1 ? `${on.slice(0, -1).join(', ')} and ${on.at(-1)}` : on[0]}.` : 'No numbers yet. Refresh once Stripe or RevenueCat, PostHog and Sentry are connected.';
    return h('section', { class: 'card' }, head, h('div', { class: 'card-body' }, h('div', { class: 'empty-row' }, say)));
  }
  const tiles = [];
  const rev = p.revenuecat?.mrr ?? p.stripe?.mrr;
  const cur = p.revenuecat?.currency || p.stripe?.currency || 'usd';
  if (rev !== undefined && rev !== null) {
    const ch = p.change?.mrr;
    tiles.push(pulseTile('MRR', money(rev, cur), ch !== null && ch !== undefined ? `${ch >= 0 ? '+' : ''}${money(ch, cur)} vs last week` : null, ch > 0 ? 'up' : ch < 0 ? 'down' : null));
  }
  const subs = p.revenuecat?.activeSubscriptions ?? p.stripe?.activeSubscriptions;
  if (subs !== undefined && subs !== null) tiles.push(pulseTile('Subscribers', subs, p.stripe ? `+${p.stripe.newSubscriptions7d} new, −${p.stripe.cancellations7d} cancelled (7d)` : null));
  if (p.posthog) {
    const hh = p.posthog;
    const d = hh.signups7d - hh.signupsPrev7d;
    tiles.push(pulseTile('Sign-ups (7d)', hh.signups7d, `${d >= 0 ? '+' : ''}${d} vs last week`, d > 0 ? 'up' : d < 0 ? 'down' : null));
    tiles.push(pulseTile('Paywall → Pro', hh.paywallViews7d ? `${Math.round((hh.upgrades7d / hh.paywallViews7d) * 1000) / 10}%` : '–', `${hh.upgrades7d} of ${hh.paywallViews7d} views`));
  }
  if (p.sentry) {
    const cf = p.sentry.crashFreeSessions;
    tiles.push(pulseTile('Crash-free', cf !== null && cf !== undefined ? `${Math.round(cf * 1000) / 10}%` : '–', `${p.sentry.newIssues7d} new issues (7d)`, cf !== null && cf < 0.99 ? 'down' : null));
  }
  if (p.uptime) tiles.push(pulseTile('Site', p.uptime.up ? 'Up' : 'Down', p.uptime.up ? `${p.uptime.ms} ms` : String(p.uptime.status || p.uptime.error || ''), p.uptime.up ? 'up' : 'down'));
  if (p.stripe?.failedPayments7d) tiles.push(pulseTile('Failed payments (7d)', p.stripe.failedPayments7d, null, 'down'));
  const errs = Object.entries(p.errors || {});
  return h('section', { class: 'card' }, head, h('div', { class: 'card-body' },
    tiles.length ? h('div', { class: 'pulse-grid' }, tiles) : h('div', { class: 'empty-row' }, 'No sources answered.'),
    errs.length ? h('div', { class: 'small' }, errs.map(([k, v]) => `${k}: ${v}`).join(' · ')) : null));
}
function nextCard(app) {
  const a = app.nextAction;
  // "Check what the app does" is the profile card itself, just above.
  if (!a || (a.profile && app.profile)) return null;
  const cmd = a.command && a.command.startsWith('/') ? a.command : null;
  return h('section', { class: 'card next' },
    h('span', { class: 'tile' }, icon('flag')),
    h('div', { class: 'grow' },
      h('div', { class: 'small' }, 'Do this next'),
      h('h2', {}, a.title),
      h('p', {}, a.why),
      h('p', {}, a.do)),
    h('div', { class: 'acts' },
      a.url ? h('a', { class: 'btn', href: a.url, target: '_blank', rel: 'noopener' }, 'Open', icon('external')) : null,
      a.taskId ? h('button', { class: 'btn', onclick: () => mutate(`/api/apps/${app.slug}/tasks/${a.taskId}`, 'POST', { done: true }) }, 'Mark done') : null,
      hook('nextActionButton', app, a) || (cmd ? h('button', { class: 'btn', onclick: () => copy(cmd) }, icon('copy'), cmd) : null)));
}

// What needs you, most urgent first: what blocks release, then paperwork to
// start now (it takes days), then the rest, and heads-ups that only matter if
// the app takes payments last. The sort is stable, so ties keep their order.
const urgency = (t) => (t.blocksRelease ? 0 : t.startNow ? 1 : t.maybe ? 3 : 2);
const byUrgency = (a, b) => urgency(a) - urgency(b);
// "1–2 days (D-U-N-S: up to 2 weeks)" is "Takes 1–2 days" in a short list.
// A deadline ("before March 31, 2027") is said as it is, never "Takes before…".
function leadWords(lead, brief) {
  const w = brief ? lead.split(/ \(|, (?=[A-Z])/)[0] : lead;
  if (/^(before|by|until)\b/i.test(w)) return w[0].toUpperCase() + w.slice(1);
  return /^\d/.test(w) ? `Takes ${w}` : brief ? w[0].toUpperCase() + w.slice(1) : `Takes ${w}`;
}

// One to-do. `brief` (the Overview) shows its short name, with the whole of
// it in a tooltip, and the shorter lead time.
function taskRow(app, t, { brief = false, chip: withApp = false } = {}) {
  const url = `/api/apps/${app.slug}/tasks/${t.id}`;
  const open = !t.done;
  return h('div', { class: 'task' + (t.done ? ' done' : '') + (brief ? ' brief' : ''), key: `${app.slug}/${t.id}` },
    h('button', { class: 'tick', role: 'checkbox', 'aria-checked': String(!!t.done), 'aria-label': t.done ? `Mark "${t.title}" not done` : `Mark "${t.title}" done`, title: t.done ? 'Undo' : 'Mark done',
      onclick: () => mutate(url, 'POST', { done: !t.done }) }, icon('check')),
    h('div', { class: 't' },
      h('div', { class: 'title', title: t.title }, (brief && t.short) || t.title),
      open && (withApp || t.blocksRelease || t.leadTime || t.url) ? h('div', { class: 'meta' },
        withApp ? chip(app) : null,
        // On Home the row is quieter: the words, not pills.
        t.blocksRelease ? h('span', { class: withApp ? 'blocks' : 'pill bad sm' }, 'Blocks release') : null,
        t.leadTime ? h('span', { class: withApp ? 'lead' : 'pill warn sm', title: brief ? leadWords(t.leadTime, false) : null }, leadWords(t.leadTime, brief)) : null,
        // Paperwork starts somewhere; anything else with a link (a pull request) opens it.
        t.url ? h('a', { href: t.url, target: '_blank', rel: 'noopener' }, t.leadTime ? 'Start' : 'Open', icon('external')) : null) : null),
    h('div', { class: 'acts' },
      open ? h('button', { class: 'btn', 'aria-label': `Mark "${t.title}" done`, onclick: () => mutate(url, 'POST', { done: true }) }, 'Mark done') : null,
      t.done ? h('button', { class: 'btn quiet icon-only', title: 'Remove', 'aria-label': 'Remove task', onclick: () => mutate(url, 'DELETE') }, icon('trash')) : null));
}

// "Show 4 more" under a short list, and "Show fewer" once it's open.
function moreButton(key, hidden) {
  const all = !!state.open[key];
  return h('button', { class: 'linkish more-btn', type: 'button', 'aria-expanded': all ? 'true' : 'false', onclick: () => { state.open[key] = !state.open[key]; render(); } },
    all ? 'Show fewer' : `Show ${hidden} more`);
}

// ---------- what the app does ----------
// Liftoff's read of what the app does (payments, sign-in, …). The launch
// steps, "Needs you" and the readiness checks follow it, so the owner fixes
// what the scan got wrong here. Until they confirm it, it shows in full at
// the top; after, as one line above the steps that opens again.
// Your answer, or Liftoff's suggestion and why. A suggestion isn't an
// answer: nothing is picked for you.
function featureNote(f) {
  if (f.source === 'you') return f.inCode && !f.on ? `Set by you (${f.inCode})` : 'Set by you';
  const why = f.why || (f.suggest ? 'Found in the code' : 'Not in the code');
  // A Yes Liftoff only suggests (nothing in the code does it yet) stays out of the plan until you say so.
  return `Suggested: ${f.suggest ? 'Yes' : 'No'}. ${why}${f.source === 'suggest' ? '. Left out until you say Yes' : ''}`;
}

// Who the app is for. Just me leaves out what only matters when other
// people use it (payments, sign-in and email it doesn't have, the landing
// page, analytics, the store listing) and checks that only you can open it.
const WHO = [
  { id: 'customers', label: 'Other people', sub: 'Customers, users or the public' },
  { id: 'personal', label: 'Just me', sub: 'Or a few people I know' },
];

async function chooseAudience(app, id, btn) {
  const counts = (a) => ({ stepsTotal: a.stepsTotal, checks: a.checklist.length, openTasks: a.openTasks });
  const before = counts(app);
  btn.disabled = true;
  try {
    await api(`/api/apps/${encodeURIComponent(app.slug)}/profile`, { method: 'POST', body: JSON.stringify({ audience: id }) });
    await refresh(true);
    const now = state.apps.find((a) => a.slug === app.slug);
    const moved = now ? changeWords(before, counts(now)) : '';
    toast(`${WHO.find((o) => o.id === id).label}.${moved ? ` ${moved[0].toUpperCase()}${moved.slice(1)}.` : ''}`);
  } catch (err) {
    toast(err.message, { bad: true });
  } finally {
    btn.disabled = false;
  }
}

function audienceChoice(app) {
  const a = app.profile.audience || {};
  const guess = a.source === 'scan' ? WHO.find((o) => o.id === a.value) : null;
  const note = a.source === 'you' ? 'Set by you' : guess ? `Suggested: ${guess.label}. ${a.why || 'From the code'}` : 'Liftoff can’t tell yet. Pick one to fit the plan';
  return h('div', { class: 'who-box' },
    h('div', { class: 'who-q' }, h('b', { id: `who-${app.slug}` }, 'Who is it for?'), h('span', { class: 'small' }, note)),
    h('div', { class: 'who-opts', role: 'radiogroup', 'aria-labelledby': `who-${app.slug}` }, WHO.map((o) => {
      // Only your own pick is picked; Liftoff's guess is marked as its suggestion.
      const on = a.source === 'you' && a.value === o.id;
      const sug = guess?.id === o.id;
      return h('button', {
        class: 'who-opt' + (on ? ' on' : '') + (sug ? ' sug' : ''), type: 'button', role: 'radio', 'aria-checked': String(on), key: o.id,
        'aria-label': `${o.label}${sug ? ', suggested' : ''}`,
        onclick: (e) => (on ? null : chooseAudience(app, o.id, e.currentTarget)),
      }, h('b', {}, o.label), h('span', { class: 'small' }, o.sub));
    })));
}

// How a change moved the launch: "2 fewer launch steps, 9 fewer checks".
function changeWords(before, after) {
  const d = (n, one, many) => (n === 0 ? null : `${Math.abs(n)} ${n > 0 ? 'more' : 'fewer'} ${Math.abs(n) === 1 ? one : many}`);
  return [d(after.stepsTotal - before.stepsTotal, 'launch step', 'launch steps'), d(after.checks - before.checks, 'check', 'checks'), d(after.openTasks - before.openTasks, 'to-do', 'to-dos')].filter(Boolean).join(', ');
}

// Says whether a feature applies to the app. It's your answer, so a rescan
// won't change it.
async function setFeature(app, f, on, btn) {
  const counts = (a) => ({ stepsTotal: a.stepsTotal, checks: a.checklist.length, openTasks: a.openTasks });
  const before = counts(app);
  btn.disabled = true;
  try {
    await api(`/api/apps/${encodeURIComponent(app.slug)}/profile`, { method: 'POST', body: JSON.stringify({ feature: f.id, on }) });
    await refresh(true);
    const now = state.apps.find((a) => a.slug === app.slug);
    const moved = now ? changeWords(before, counts(now)) : '';
    toast(`${f.label}: ${on ? 'applies' : 'doesn’t apply'}.${moved ? ` ${moved[0].toUpperCase()}${moved.slice(1)}.` : ''}`);
  } catch (err) {
    toast(err.message, { bad: true });
  } finally {
    btn.disabled = false;
  }
}
const toggleFeature = (app, f, btn) => setFeature(app, f, !f.on, btn);

// An Expo, React Native or Flutter app can also build for the web. Yes adds
// the deploy step and the website checks; No keeps it a phone app.
async function setWebToo(app, on, btn) {
  const counts = (a) => ({ stepsTotal: a.stepsTotal, checks: a.checklist.length, openTasks: a.openTasks });
  const before = counts(app);
  btn.disabled = true;
  try {
    await api(`/api/apps/${encodeURIComponent(app.slug)}/profile`, { method: 'POST', body: JSON.stringify({ web: on }) });
    await refresh(true);
    const now = state.apps.find((a) => a.slug === app.slug);
    const moved = now ? changeWords(before, counts(now)) : '';
    toast(`On the web too: ${on ? 'yes' : 'no'}.${moved ? ` ${moved[0].toUpperCase()}${moved.slice(1)}.` : ''}`);
  } catch (err) {
    toast(err.message, { bad: true });
  } finally {
    btn.disabled = false;
  }
}

function webRow(app) {
  const w = app.profile.web;
  if (!w) return null;
  const id = `feat-${app.slug}-web`;
  const answer = (on) => {
    const picked = w.source === 'you' && w.on === on;
    const sug = w.source !== 'you' && w.suggest === on;
    return h('button', {
      class: `yn-btn ${on ? 'yes' : 'no'}` + (picked ? ' on' : '') + (sug ? ' sug' : ''), type: 'button', key: on ? 'yes' : 'no',
      'aria-pressed': String(picked), 'aria-label': `On the web too: ${on ? 'yes' : 'no'}${sug ? ' (suggested)' : ''}`,
      onclick: (e) => (picked ? null : setWebToo(app, on, e.currentTarget)),
    }, on ? 'Yes' : 'No');
  };
  return h('div', { class: 'feat' + (w.source === 'you' && w.on ? ' on' : ''), key: 'web', role: 'group', 'aria-labelledby': id },
    h('span', { class: 'ft' }, h('b', { id }, 'On the web too'), h('span', { class: 'small' }, w.source === 'you' ? 'Set by you' : `Suggested: ${w.suggest ? 'Yes' : 'No'}. ${w.why}`)),
    h('span', { class: 'yn' }, answer(true), answer(false)));
}

// "Does this apply to Jarvis?" with a Yes or No for each thing an app can
// do. Yes puts its steps and checks in the launch; No leaves them out.
// Nothing is picked until you pick: Liftoff only marks its suggestion.
function featureSwitches(app) {
  const id = (f) => `feat-${app.slug}-${f.id}`;
  const answer = (f, on) => {
    const picked = f.source === 'you' && !!f.on === on;
    const sug = f.source !== 'you' && !!f.suggest === on;
    return h('button', {
      class: `yn-btn ${on ? 'yes' : 'no'}` + (picked ? ' on' : '') + (sug ? ' sug' : ''), type: 'button', key: on ? 'yes' : 'no',
      'aria-pressed': String(picked), 'aria-label': `${f.label}: ${on ? 'yes, it applies' : 'no, it doesn’t apply'}${sug ? ' (suggested)' : ''}`,
      onclick: (e) => (picked ? null : setFeature(app, f, on, e.currentTarget)),
    }, on ? 'Yes' : 'No');
  };
  return h('div', { class: 'applies' },
    h('div', { class: 'applies-q' }, h('b', {}, `Does this apply to ${app.name}?`),
      h('span', { class: 'small' }, 'Yes adds its launch steps and checks. No leaves them out.')),
    h('div', { class: 'feats' }, webRow(app), app.profile.features.map((f) => h('div', { class: 'feat' + (f.source === 'you' && f.on ? ' on' : ''), key: f.id, role: 'group', 'aria-labelledby': id(f) },
      h('span', { class: 'ft' }, h('b', { id: id(f) }, f.label), h('span', { class: 'small' }, featureNote(f))),
      h('span', { class: 'yn' }, answer(f, true), answer(f, false))))));
}

// Steps this app's platforms have that don't fit what it does, kept in
// sight under the launch steps. Add turns on what the step is for; a step
// for several things opens the switches instead.
function openProfile(app) {
  state.open[`profile:${app.slug}`] = true;
  // It sits on the Launch tab, above the steps it decides.
  if (state.tab !== 'launch') setTab('launch');
  else render();
  document.querySelector('.does')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function leftOutSteps(app) {
  const list = app.leftOut || [];
  if (!list.length || !app.profile) return null;
  const add = (s, btn) => {
    const f = s.features.length === 1 && app.profile.features.find((x) => x.id === s.features[0]);
    if (f && !f.on) toggleFeature(app, f, btn);
    else openProfile(app);
  };
  // A tile each: the name with Add on its line and when it's needed under
  // both, so the name never wraps word by word beside the button.
  // Folded: they're optional, so they don't add to the list until opened.
  const key = `left-out:${app.slug}`;
  return h('details', { class: 'left-out', open: !!state.open[key], ontoggle: (e) => { state.open[key] = e.target.open; } },
    h('summary', { class: 'lo-head' },
      icon('chevron', 'chev'), h('b', {}, `Doesn’t apply to ${app.name}`), h('span', { class: 'count' }, list.length)),
    h('p', { class: 'small lo-note' }, `Steps for things ${app.name} doesn’t do. Add any it will need.`),
    h('div', { class: 'lo-list' }, list.map((s) => h('div', { class: 'lo-item', key: s.id },
      icon('minus'),
      h('b', {}, s.label),
      s.byCode ? null : h('button', { class: 'btn quiet sm', type: 'button', 'aria-label': `Add ${s.label}`, onclick: (e) => add(s, e.currentTarget) }, icon('plus'), 'Add'),
      h('span', { class: 'note' }, s.for ? `Only if it ${s.for}` : 'Doesn’t fit this app')))));
}

// "16 checks left out (Payments 8, Sign-in 3, …)"
function leftOutChecks(app) {
  const list = app.checksLeftOut || [];
  const n = list.reduce((t, c) => t + c.count, 0);
  if (!n || !app.profile) return null;
  return h('div', { class: 'lo-checks small' },
    h('span', {}, `${plural(n, 'check')} ${n === 1 ? 'doesn’t' : 'don’t'} apply: ${list.map((c) => `${c.category} ${c.count}`).join(', ')}.`),
    h('button', { class: 'linkish', type: 'button', onclick: () => openProfile(app) }, 'Change what applies'));
}

function confirmProfile(app, btn) {
  btn.disabled = true;
  delete state.open[`profile:${app.slug}`];
  mutate(`/api/apps/${encodeURIComponent(app.slug)}/profile`, 'POST', { confirm: true });
}

// Suggestions you haven't answered yet: features, and who it's for.
const unanswered = (p) => p.features.filter((f) => f.source !== 'you').length + (p.audience?.source === 'scan' ? 1 : 0) + (p.web && p.web.source !== 'you' ? 1 : 0);

// Takes Liftoff's suggestion for each one you haven't answered.
async function useSuggestions(app, btn) {
  const counts = (a) => ({ stepsTotal: a.stepsTotal, checks: a.checklist.length, openTasks: a.openTasks });
  const before = counts(app);
  btn.disabled = true;
  try {
    await api(`/api/apps/${encodeURIComponent(app.slug)}/profile`, { method: 'POST', body: JSON.stringify({ accept: true }) });
    delete state.open[`profile:${app.slug}`];
    await refresh(true);
    const now = state.apps.find((a) => a.slug === app.slug);
    const moved = now ? changeWords(before, counts(now)) : '';
    toast(`Used Liftoff’s suggestions.${moved ? ` ${moved[0].toUpperCase()}${moved.slice(1)}.` : ''}`);
  } catch (err) {
    toast(err.message, { bad: true });
    btn.disabled = false;
  }
}

function profileCard(app) {
  const p = app.profile;
  if (!p) return null;
  const key = `profile:${app.slug}`;
  const asking = !p.confirmedAt;
  const left = unanswered(p);
  const open = asking || !!state.open[key];
  const counts = `${plural(app.stepsTotal, 'launch step')} · ${plural(app.checklist.length, 'check')} · ${plural(app.openTasks, 'to-do')} for you`;
  if (!open) {
    const on = p.features.filter((f) => f.on);
    return h('section', { class: 'card does slim', key: 'profile' },
      icon('layers'),
      h('span', { class: 'k' }, 'What applies'),
      h('div', { class: 'tags' },
        p.audience?.label ? h('span', { class: 'tag who-tag', key: 'who' }, p.audience.label) : null,
        p.web?.on ? h('span', { class: 'tag', key: 'web' }, 'On the web too') : null,
        on.length ? on.map((f) => h('span', { class: 'tag', key: f.id }, f.label)) : h('span', { class: 'tag' }, 'No payments, sign-in or server data')),
      h('span', { class: 'pill sm' }, p.sizeLabel),
      h('button', { class: 'btn quiet sm', type: 'button', 'aria-expanded': 'false', onclick: () => { state.open[key] = true; render(); } }, 'Change'));
  }
  return h('section', { class: 'card does' + (asking ? ' ask' : ''), key: 'profile' },
    h('div', { class: 'card-head' }, icon('layers'), h('h2', {}, `What ${app.name} does`), h('span', { class: 'pill sm' }, p.sizeLabel),
      // Says whose answers these are: "Suggested from the code" only while
      // some are, and "Confirmed by you" once every answer is yours (an app
      // confirmed before the Yes and No questions can still have suggestions).
      h('span', { class: 'end sub' }, left ? (asking ? 'Suggested from the code' : left === 1 ? '1 answer is still a suggestion' : `${left} answers are still suggestions`) : asking ? 'All answered by you' : 'Confirmed by you')),
    h('div', { class: 'card-body' },
      p.looksLike ? h('p', { class: 'looks' }, `Looks like ${p.looksLike}.`) : null,
      h('p', { class: 'small lead' }, left
        ? 'Liftoff suggests an answer for each. Until you answer, the plan has what the code shows or needs, and the other suggestions wait for you.'
        : 'Change this whenever the app changes. The steps and checks follow at once, and nothing you’ve done is lost.'),
      app.codeRead ? h('p', { class: 'small' }, `Liftoff reads ${app.codeRead} code less closely than JavaScript. Check that this is right.`) : null,
      audienceChoice(app),
      featureSwitches(app),
      h('div', { class: 'does-foot' },
        h('span', { class: 'small grow' }, counts),
        left && !asking ? h('button', { class: 'btn quiet', type: 'button', onclick: () => { delete state.open[key]; render(); } }, 'Done') : null,
        left
          ? h('button', { class: 'btn primary', type: 'button', onclick: (e) => useSuggestions(app, e.currentTarget) }, icon('check'), 'Use suggestions')
          : asking
            ? h('button', { class: 'btn primary', type: 'button', onclick: (e) => confirmProfile(app, e.currentTarget) }, icon('check'), 'Looks right')
            : h('button', { class: 'btn', type: 'button', onclick: () => { delete state.open[key]; render(); } }, 'Done'))));
}

const TASK_MAX = 500;
// The app page shows this many to-dos; the rest are behind "Show more".
const TASKS_SHOWN = 5;
// Who ticked a readiness check, where it isn't a person.
const BY_WORD = { verified: 'verified', auto: 'found in code' };
const STEP_WORD = { done: 'Done', skipped: 'Skipped', running: 'In progress', blocked: 'Blocked', todo: 'Not started' };

// ---------- one app: the header, then a tab for each part of the launch ----------
// The header (name, actions, readiness numbers and anything urgent) stays on
// every tab. The tabs split the rest by what you came to do: launch it, check
// it, keep it live, set it up. A host adds tabs and fills slots in them with
// hooks (Liftoff Cloud adds Report and Plan).

function heroCard(app) {
  const p = pct(app);
  return h('section', { class: 'hero', key: 'hero' },
    h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' },
      h('button', { type: 'button', onclick: () => go('apps') }, 'Apps'),
      h('span', { class: 'sep', 'aria-hidden': 'true' }, '/'),
      h('span', { class: 'here', 'aria-current': 'page' }, app.name)),
    h('div', { class: 'hero-row' },
      avatar(app, 'lg'),
      h('div', { class: 'id' },
        h('h1', {}, h('span', { class: 'nm' }, app.name), appStatus(app)),
        h('div', { class: 'meta' },
          h('span', { class: 'strong' }, app.readyForRelease ? 'Ready for users' : `${p}% ready`),
          app.blockingTasks ? h('button', { class: 'bad', type: 'button', title: 'Open Launch', onclick: () => setTab('launch') }, plural(app.blockingTasks, 'blocker')) : null,
          h('span', {}, app.framework),
          h('span', {}, app.platforms.map((x) => PLATFORM[x] || x).join(', ')),
          hook('heroMeta', app) || h('span', { class: 'path', title: app.root }, app.root))),
      h('div', { class: 'score-box', role: 'img', 'aria-label': `Launch score ${p} of 100` }, h('span', { class: 'k' }, 'Launch score'), lights(p, 'lg'), h('b', {}, p)),
      h('div', { class: 'cta' },
        hook('heroActions', app),
        app.liveUrl ? h('a', { class: 'btn', href: app.liveUrl, target: '_blank', rel: 'noopener' }, 'Visit', icon('external')) : null)));
}

// A step's state as a small disc: a tick, a spinner, a cross, a dash, or a
// dashed ring for not started.
const STATE_DISC = { done: 'pass', skipped: 'skip', running: 'run', blocked: 'fail', todo: 'wait' };
function stateDisc(st) {
  const k = STATE_DISC[st] || 'wait';
  return h('span', { class: `disc ${k}`, 'aria-hidden': 'true' }, k === 'pass' ? icon('check') : k === 'fail' ? icon('xMark') : k === 'skip' ? icon('dash') : null);
}

function stepsCard(app) {
  const now = app.steps.find((s) => s.status === 'running');
  return h('section', { class: 'card steps-card', key: 'steps' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Launch steps'),
      h('span', { class: 'end' }, hook('stepsHeadEnd', app) || h('span', { class: 'sub' }, `${app.stepsDone} of ${app.stepsTotal} done`))),
    h('div', { class: 'track', style: { '--n': app.steps.length }, 'aria-hidden': 'true' },
      app.steps.map((s) => h('i', { class: s.status === 'done' || s.status === 'skipped' ? 'done' : s.status === 'running' ? 'now' : s.status === 'blocked' ? 'blk' : '' }))),
    h('div', { class: 'steps' }, app.steps.map((s) => {
      const st = s.status || 'todo';
      const note = s.stale ? 'Stalled: run it again'
        : st === 'todo' && s.waitingOn?.length ? `Waits on ${s.waitingOn.map((id) => app.steps.find((x) => x.id === id)?.label || id).join(', ')}`
        : s.note || (s.provider ? s.provider : '');
      return h('div', { class: `step ${st}${s === now ? ' now' : ''}`, key: s.id, title: s.note || STEP_WORD[st] },
        stateDisc(st),
        h('div', { class: 'tx' }, h('div', { class: 'lbl' }, s.label), note ? h('div', { class: 'note' }, note) : null),
        h('span', { class: 'end' }, st === 'done' ? (s.provider && s.note ? s.provider : '') : STEP_WORD[st]));
    })),
    leftOutSteps(app));
}

function needsYouCard(app) {
  // A long task isn't cut off without a word: the last 100 characters count down.
  const leftOf = (n) => (TASK_MAX - n <= 100 ? `${TASK_MAX - n} characters left` : '');
  const input = h('input', { type: 'text', name: 'title', placeholder: 'Add a task for yourself…', 'aria-label': 'New task', maxlength: String(TASK_MAX), 'aria-describedby': `task-left-${app.slug}`,
    oninput: (e) => { state.taskLen[app.slug] = e.currentTarget.value.length; const el = document.getElementById(`task-left-${app.slug}`); if (el) el.textContent = leftOf(e.currentTarget.value.length); } });
  // Kept in state: the refresh every few seconds redraws the form, and an
  // unkept tick would be cleared before you press Add.
  const blocks = h('input', { type: 'checkbox', name: 'blocks', checked: !!state.taskBlocks[app.slug], onchange: (e) => { state.taskBlocks[app.slug] = e.currentTarget.checked; } });
  const open = app.tasks.filter((t) => !t.done).sort(byUrgency);
  const done = app.tasks.filter((t) => t.done);
  const more = `needs-more:${app.slug}`;
  const doneKey = `needs-done:${app.slug}`;
  const shown = state.open[more] ? open : open.slice(0, TASKS_SHOWN);
  return h('section', { class: 'card needs-card' + (open.length ? ' waiting' : ''), key: 'needs' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Needs you'), h('span', { class: 'count' }, app.openTasks),
      h('span', { class: 'end sub' }, 'Most urgent first')),
    h('div', { class: 'card-body' },
      h('div', { class: 'rows' }, shown.length ? shown.map((t) => taskRow(app, t)) : h('div', { class: 'empty-row' }, icon('checkCircle'), 'Nothing waiting on you.')),
      open.length > TASKS_SHOWN ? moreButton(more, open.length - TASKS_SHOWN) : null,
      // Done ones fold away, still there to undo.
      done.length ? h('details', { class: 'done-fold', key: 'done', open: !!state.open[doneKey], ontoggle: (e) => { state.open[doneKey] = e.target.open; } },
        h('summary', {}, icon('chevron', 'chev'), `Done (${done.length})`),
        h('div', { class: 'rows' }, done.map((t) => taskRow(app, t)))) : null,
      h('form', { class: 'add', onsubmit: (e) => {
        e.preventDefault();
        const f = e.currentTarget.elements;
        if (!f.title.value.trim()) return;
        state.taskLen[app.slug] = 0;
        const blocksRelease = f.blocks.checked;
        state.taskBlocks[app.slug] = false;
        mutate(`/api/apps/${app.slug}/tasks`, 'POST', { title: f.title.value, blocksRelease });
      } }, input, h('label', {}, blocks, 'Blocks release'), h('button', { class: 'btn', type: 'submit' }, icon('plus'), 'Add'),
        h('span', { class: 'small task-left', id: `task-left-${app.slug}`, 'aria-live': 'polite' }, leftOf(state.taskLen[app.slug] || 0)))));
}

// What a check Verify couldn't do waits on, in words for the person. `to`
// says where it's fixed: the live address, an account or a setting. Checks
// waiting on the same place share one button (the host's verifyFix hook).
function waitsOn(detail = '') {
  let m;
  if (/no live URL/i.test(detail)) return { to: 'live', text: 'Add the app’s live address' };
  if ((m = /^(.+?) not connected$/.exec(detail))) return { to: 'account', name: m[1], text: `Connect ${m[1]}` };
  if ((m = /^set ([\w.]+(?: and [\w.]+)?)/.exec(detail))) return { to: 'setting', name: m[1], text: `Fill in ${m[1]} under Service details` };
  if (/^couldn.t check: /.test(detail)) return { to: null, text: 'Couldn’t reach it. Try again' };
  if (/(test|sandbox) (key|token) for now/.test(detail)) return { to: null, text: 'Swap in the live key at launch' };
  return { to: null, text: detail ? detail[0].toUpperCase() + detail.slice(1) : 'Not checked yet' };
}

const listOf = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// The checks Liftoff proves, counted the one way every number on the Checks
// tab says them: passed (what counts toward readiness, the header's x/y),
// didn't pass, and waiting. A check proven by an earlier Verify, or found in
// the code, counts as passed even when the last Verify left it as it was.
function checkCounts(app) {
  const list = splitChecks(app) ? app.checklist.filter((c) => c.proves) : app.checklist;
  const passed = list.filter(counted);
  const failed = list.filter((c) => !counted(c) && c.verify?.ok === false);
  const waiting = list.filter((c) => !counted(c) && c.verify?.ok !== false);
  return { total: list.length, passed: passed.length, failed: failed.length, waiting };
}

// The last Verify in one strip: what passed, what didn't, what waits, and a
// button for each place that unblocks the waiting ones.
function lastVerify(app) {
  if (!app.lastVerifiedAt) return null;
  const { total, passed, failed, waiting } = checkCounts(app);
  if (!total) return null;
  const by = { live: [], account: [], setting: [] };
  for (const c of waiting) {
    if (!c.verify) continue;
    const w = waitsOn(c.verify.detail);
    if (w.to) by[w.to].push(w.name || '');
  }
  const uniq = (xs) => [...new Set(xs)];
  const fixes = [
    by.live.length && { to: 'live', n: by.live.length, text: 'Add live address' },
    by.account.length && { to: 'account', n: by.account.length, text: `Connect ${listOf(uniq(by.account))}` },
    by.setting.length && { to: 'setting', n: by.setting.length, text: 'Fill in service details' },
  ].filter(Boolean);
  return h('div', { class: 'verify-sum', key: 'verify-sum', role: 'status' },
    h('div', { class: 'vs-counts' },
      h('span', { class: 'vs-when' }, `Last Verify ${ago(app.lastVerifiedAt)}`),
      h('span', { class: 'ok' }, icon('checkCircle'), `${passed} of ${total} passed`),
      failed ? h('span', { class: 'no' }, icon('x'), `${failed} didn’t pass`) : null,
      waiting.length ? h('span', { class: 'wait' }, icon('circle'), `${waiting.length} waiting`) : null),
    fixes.length ? h('div', { class: 'vs-fixes' }, fixes.map((f) => {
      const label = [f.text, h('span', { class: 'n' }, String(f.n))];
      const go = hook('verifyFix', app, f);
      return go ? h('button', { class: 'vs-fix', type: 'button', key: f.to, title: `${plural(f.n, 'check')} wait on this`, onclick: go }, ...label, icon('arrow'))
        : h('span', { class: 'vs-fix', key: f.to }, ...label);
    })) : null);
}

function checkRow(app, c) {
  if (!c.proves) {
    const by = c.done && c.by && c.by !== 'you' ? BY_WORD[c.by] || `by ${hook('whoTicked', c.by) || c.by}` : null;
    // Why it's the owner's to tick, when a payment service doesn't share what
    // Liftoff would need ("Lemon Squeezy doesn't share webhook deliveries…").
    const cant = !c.done && c.verify?.ok == null && /\bcan't (check|prove)\b/.test(c.verify?.detail || '') ? c.verify.detail : null;
    return h('label', { class: 'check', key: c.id, title: c.verify?.ok === false ? `Didn’t pass: ${c.verify.detail}` : null },
      h('input', { type: 'checkbox', checked: c.done, onchange: (e) => mutate(`/api/apps/${app.slug}/checklist/${c.id}`, 'POST', { done: e.target.checked }) }),
      h('span', { class: 'tx' }, c.title, c.verify?.ok === false ? h('span', { class: 'why' }, brief(c.verify.detail)) : cant ? h('span', { class: 'wait-note' }, ...((fix) => (fix ? [cant.replace(/[.\s]*$/, '. '), fix] : [cant]))(hook('cantFix', app, c))) : null),
      by ? h('span', { class: 'by' }, by) : null);
  }
  // A check Liftoff proves: a shield instead of a box. What the last check
  // found shows under it only when it needs reading: a failure, or a wait
  // the strip above has no button for.
  const v = c.verify;
  const tone = c.done && c.by === 'verified' ? 'ok' : v?.ok === false ? 'no' : c.done ? 'found' : 'wait';
  const w = tone === 'wait' && v?.at ? waitsOn(v.detail) : null;
  const note = tone === 'no' ? h('span', { class: 'why' }, brief(v.detail))
    : w && !w.to ? h('span', { class: 'wait-note' }, brief(w.text)) : null;
  const tip = tone === 'ok' ? `Proven ${ago(c.at)}${v?.detail ? `: ${v.detail}` : ''}`
    : tone === 'no' ? `Didn’t pass (${ago(v.at)}): ${v.detail}`
    : tone === 'found' ? 'Found in the code. Verify proves it live.'
    : `Not proven yet${w ? `: ${w.text}` : '. Press Verify.'}`;
  const k = `${app.slug}:${c.id}`;
  const hasProof = !!(v?.proof?.length || v?.proofs);
  const open = hasProof && !!state.proofOpen[k];
  const row = h('div', { class: `check proved ${tone}${open ? ' proof-open' : ''}`, key: c.id, title: tip },
    h('span', { class: `state ${tone}`, role: 'img', 'aria-label': { ok: 'Proven by Liftoff', no: 'Didn’t pass', found: 'Found in code', wait: 'Liftoff checks this' }[tone] },
      tone === 'wait' ? null : icon({ ok: 'check', no: 'xMark', found: 'check' }[tone])),
    h('span', { class: 'tx' }, c.title, note),
    tone === 'found' ? h('span', { class: 'by' }, 'found in code') : null,
    hasProof ? h('button', { class: 'proof-btn', type: 'button', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': `proof-${c.id}`, title: 'See how Liftoff checked this', onclick: () => toggleProof(app, c) }, 'Proof', icon('chevron', 'chev')) : null);
  return open ? [row, proofPanel(app, c)] : row;
}

// ---------- proof ----------
// Behind each check Liftoff proves: the requests it made and what came back,
// the lines of code it read, and what a pass doesn't prove. The local board
// has it on the check; Liftoff Cloud sends it when the row is opened.
const PROOF_SOURCES = [[/(^|\.)stripe\.com$/, 'Stripe'], [/(^|\.)vercel\.com$/, 'Vercel'], [/(^|\.)netlify\.com$/, 'Netlify'], [/(^|\.)github\.com$/, 'GitHub'], [/(^|\.)supabase\.(com|co)$/, 'Supabase'], [/(^|\.)sentry\.io$/, 'Sentry'], [/(^|\.)posthog\.com$/, 'PostHog'], [/(^|\.)resend\.com$/, 'Resend'], [/(^|\.)postmarkapp\.com$/, 'Postmark'], [/(^|\.)sendgrid\.com$/, 'SendGrid'], [/(^|\.)clerk\.com$/, 'Clerk'], [/(^|\.)googleapis\.com$/, 'Google'], [/(^|\.)apple\.com$/, 'Apple'], [/(^|\.)osv\.dev$/, 'OSV.dev'], [/(^|\.)npmjs\.(org|com)$/, 'npm'], [/(^|\.)paddle\.com$/, 'Paddle'], [/(^|\.)polar\.sh$/, 'Polar'], [/(^|\.)lemonsqueezy\.com$/, 'Lemon Squeezy'], [/(^|\.)paypal\.com$/, 'PayPal'], [/(^|\.)neon\.tech$/, 'Neon']];

async function toggleProof(app, c) {
  const k = `${app.slug}:${c.id}`;
  state.proofOpen[k] = !state.proofOpen[k];
  const at = c.verify?.at;
  if (state.proofOpen[k] && !Array.isArray(c.verify?.proof) && state.proofs[k]?.at !== at) {
    state.proofs[k] = { at, loading: true };
    render();
    try {
      const r = await api(`/api/apps/${encodeURIComponent(app.slug)}/checks/${encodeURIComponent(c.id)}`);
      state.proofs[k] = { at, proof: r.verify?.proof || [], limits: r.limits };
    } catch (err) {
      state.proofs[k] = { at, error: err.message };
    }
  }
  render();
}

function proofPanel(app, c) {
  const inline = Array.isArray(c.verify?.proof) ? { proof: c.verify.proof } : null;
  const p = inline || state.proofs[`${app.slug}:${c.id}`] || { loading: true };
  const limits = c.limits || p.limits;
  return h('div', { class: 'proof', key: `${c.id}:proof`, id: `proof-${c.id}` },
    h('div', { class: 'proof-head' }, 'How Liftoff checked', c.verify?.at ? h('span', { class: 'when' }, ago(c.verify.at)) : null),
    p.loading ? h('div', { class: 'proof-wait' }, icon('spinner', 'spin'), 'Loading')
      : p.error ? h('div', { class: 'proof-wait bad' }, p.error)
        : p.proof?.length ? h('ol', { class: 'proof-list' }, p.proof.map(proofLine))
          : h('div', { class: 'proof-wait' }, 'Nothing to show for this one.'),
    limits ? h('p', { class: 'proof-limits' }, h('b', {}, 'Doesn’t prove: '), limits) : null);
}

function proofLine(e, i) {
  if (e.kind === 'code') {
    return h('li', { class: 'proof-line', key: `p${i}` }, h('span', { class: 'src' }, 'Code'),
      h('span', { class: 'body' }, h('span', { class: 'where' }, `${e.file}:${e.line}`), h('code', {}, e.text || ' ')));
  }
  if (e.kind === 'note') return h('li', { class: 'proof-line', key: `p${i}` }, h('span', { class: 'src' }, e.looked ? 'Checked' : 'Found'), h('span', { class: 'body' }, e.text));
  let hostname = '';
  try {
    hostname = new URL(e.url).hostname;
  } catch {}
  const from = PROOF_SOURCES.find(([re]) => re.test(hostname))?.[1] || 'Live';
  const answer = e.error || [e.status, e.said].filter((x) => x !== undefined && x !== null && x !== '').join(' · ');
  return h('li', { class: 'proof-line', key: `p${i}` }, h('span', { class: 'src' }, from),
    h('span', { class: 'body' }, h('code', { class: 'req' }, `${e.method} ${String(e.url).replace(/^https?:\/\//, '')}`), answer ? h('span', { class: 'ans' }, `→ ${answer}`) : null));
}

async function verifyNow(app) {
  const slug = app.slug;
  state.verifying[slug] = true;
  render();
  toast('Checking the live site and services…');
  try {
    await api(`/api/apps/${encodeURIComponent(slug)}/verify`, { method: 'POST' });
    delete state.verifying[slug];
    await refresh(true);
    const now = state.apps.find((a) => a.slug === slug);
    const c = now ? checkCounts(now) : { total: 0 };
    toast(c.total
      ? `Verify: ${c.passed} of ${c.total} passed, ${c.failed} didn’t pass, ${c.waiting.length} waiting.`
      : 'Nothing Verify can check yet.', { bad: c.failed > 0 });
  } catch (err) {
    delete state.verifying[slug];
    toast(err.message, { bad: true });
    render();
  }
}

// Where each check is: the cloud marks the checks Liftoff proves (c.proves).
// Then Release readiness holds only those, and only what Liftoff ticked
// counts; the rest go on the owner's own checklist, which doesn't count.
// Without the marks (the local Flight Board) every check is one list.
const splitChecks = (app) => app.checklist.some((c) => 'proves' in c);
// A check Liftoff proves counts when Liftoff ticked it; the others when ticked.
const counted = (c) => (!c.proves ? !!c.done : c.done && (c.by === 'verified' || c.by === 'auto'));

// Checks by category, each a fold with a meter. Only one opens by itself:
// the first category with a failing check, or else the first that isn't
// complete. The rest stay one line each, with a cross where something failed.
// Inside, what didn't pass comes first, then what waits; what passed folds
// under one line (a complete category shows it all).
function checkCats(app, list, keyOf) {
  const cats = [...new Set(list.map((c) => c.category))];
  const failing = new Set(list.filter((c) => c.verify?.ok === false).map((c) => c.category));
  const lead = cats.find((cat) => failing.has(cat)) || cats.find((cat) => list.some((c) => c.category === cat && !counted(c)));
  // Checks Liftoff proves "passed"; ones you tick (your own checklist) are "done".
  const word = list.some((c) => c.proves) ? 'passed' : 'done';
  return cats.map((cat) => {
    const items = list.filter((c) => c.category === cat);
    const passed = items.filter(counted);
    const left = items.filter((c) => !counted(c)).sort((a, b) => (b.verify?.ok === false) - (a.verify?.ok === false));
    const done = passed.length;
    const key = keyOf(cat);
    const isOpen = key in state.open ? state.open[key] : cat === lead;
    const passedKey = `${key}:passed`;
    const fold = left.length && passed.length;
    return h('details', { class: 'cat', key: `cat-${cat}`, open: isOpen, ontoggle: (e) => { state.open[key] = e.target.open; } },
      h('summary', {}, icon('chevron', 'chev'), h('span', { class: 'nm' }, cat),
        failing.has(cat) ? h('span', { class: 'cat-bad', title: 'Something here didn’t pass' }, icon('x')) : null,
        h('div', { class: 'meter' }, h('span', { class: 'ok', style: { width: `${(done / items.length) * 100}%` } })),
        h('span', { class: 'frac' + (done === items.length ? ' full' : '') }, done === items.length ? 'Complete' : `${done} of ${items.length}`)),
      h('div', { class: 'items' },
        cat === 'Security and safety' && splitChecks(app) ? h('div', { class: 'cat-note small', key: 'limits' }, 'A pass means Liftoff found no problem where it looked. It isn’t a full security audit.') : null,
        fold ? left.map((c) => checkRow(app, c)) : items.map((c) => checkRow(app, c)),
        fold ? h('button', { class: 'linkish more-btn passed-btn', type: 'button', key: 'passed', 'aria-expanded': state.open[passedKey] ? 'true' : 'false', onclick: () => { state.open[passedKey] = !state.open[passedKey]; render(); } },
          icon(state.open[passedKey] ? 'chevron' : 'check', state.open[passedKey] ? 'chev up' : ''), state.open[passedKey] ? `Hide ${word}` : `${done} ${word}`) : null,
        fold && state.open[passedKey] ? passed.map((c) => checkRow(app, c)) : null));
  });
}

// Python and Ruby apps: the code checks read only some of their code.
const codeReadNote = (app) => app.codeRead
  ? h('div', { class: 'list-note small', key: 'code-read' }, icon('layers'), `Liftoff reads ${app.codeRead} code lightly: libraries, keys and the payment webhook’s signature. Check the rest yourself.`)
  : null;

function readinessCard(app) {
  const split = splitChecks(app);
  const list = split ? app.checklist.filter((c) => c.proves) : app.checklist;
  const busy = !!state.verifying[app.slug];
  return h('section', { class: 'card', key: 'readiness' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Release readiness'), h('span', { class: 'count' }, `${app.checksDone}/${app.checksTotal}`),
      h('span', { class: 'end' },
        busy ? h('span', { class: 'sub' }, 'Verifying…') : app.lastVerifiedAt ? null : h('span', { class: 'sub' }, 'Not verified yet'),
        h('button', { class: 'btn', disabled: busy, 'aria-busy': busy ? 'true' : 'false', title: 'Check against the live site and connected services', onclick: () => verifyNow(app) }, icon(busy ? 'spinner' : 'checkCircle', busy ? 'spin' : ''), busy ? 'Verifying' : 'Verify'))),
    split ? h('div', { class: 'list-note small', key: 'note' }, icon('shieldEmpty'), 'Liftoff proves these. Press Verify.') : null,
    codeReadNote(app),
    lastVerify(app),
    list.length ? checkCats(app, list, (cat) => `${app.slug}:${cat}`) : h('div', { class: 'empty-row' }, 'Nothing Liftoff can prove yet.'),
    leftOutChecks(app));
}

// The checks Liftoff can't check from outside the app: the owner ticks them
// as they go. Their word, so they don't move readiness and Verify leaves them.
function ownChecksCard(app) {
  if (!splitChecks(app)) return null;
  const list = app.checklist.filter((c) => !c.proves);
  if (!list.length) return null;
  return h('section', { class: 'card', key: 'own-checks' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Your own checklist'), h('span', { class: 'count' }, `${app.ownDone}/${app.ownTotal}`)),
    h('div', { class: 'list-note small', key: 'note' }, h('span', { class: 'box', 'aria-hidden': 'true' }),
      'Your notes. Liftoff can’t check these, so they don’t count toward release readiness. Ticked, they count in full in the launch score.'),
    checkCats(app, list, (cat) => `${app.slug}:own:${cat}`));
}

function deploysCard(app) {
  return h('section', { class: 'card', key: 'deploys' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Deployments')),
    h('div', { class: 'card-body' },
      app.liveUrl ? h('a', { class: 'live-link', href: app.liveUrl, target: '_blank', rel: 'noopener' },
        h('span', { class: 'status-dot live' }), h('span', { class: 'host', title: app.liveUrl }, host(app.liveUrl)), icon('external')) : null,
      app.deploys.length ? h('div', { class: 'rows' }, app.deploys.map((d) => h('div', { class: 'deploy' },
        h('span', { class: 'tile' }, icon(d.platform === 'web' ? 'globe' : 'phone')),
        h('div', { class: 'grow' }, h('div', { style: { fontWeight: 500 } }, d.target),
          h('div', { class: 'small' }, d.platform === 'web' ? 'Web' : `${PLATFORM[d.platform] || d.platform} beta`, d.at ? ` · ${ago(d.at)}` : '')),
        h('div', { style: { textAlign: 'right' } },
          h('span', { class: 'pill sm ' + (d.status === 'live' ? 'good' : d.status === 'failed' ? 'bad' : 'run') }, h('span', { class: 'd' }), d.status === 'live' ? 'Live' : d.status),
          d.version ? h('div', { class: 'v', style: { marginTop: '3px' } }, d.version) : null))))
        : app.liveUrl ? null : h('div', { class: 'empty-row' }, 'Nothing deployed yet.'),
      hook('deploysFoot', app)));
}

function appAccountsCard(app) {
  return h('section', { class: 'card', key: 'accounts' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Accounts this app uses'),
      h('span', { class: 'end' }, h('button', { class: 'btn quiet', onclick: () => go('accounts') }, 'All accounts', icon('arrow')))),
    h('div', { class: 'card-body' }, accountRows(app.accounts)));
}

function activityCard(app) {
  return h('section', { class: 'card', key: 'activity' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Activity')),
    h('div', { class: 'card-body' }, activity(app.log.map((l) => ({ ...l, app })), 8, false)));
}

// Two columns when there's a side, else one. Slots are hook answers: a node,
// a list or nothing.
const slot = (...parts) => parts.flat(Infinity).filter(Boolean);
function twoCols(main, side, cls = '') {
  const m = slot(main);
  const s = slot(side);
  if (!s.length) return h('div', { class: 'stack' + (cls ? ` ${cls}` : '') }, m);
  return h('div', { class: 'cols' + (cls ? ` ${cls}` : '') }, h('div', { class: 'stack' }, m), h('div', { class: 'stack' }, s));
}

// Cards beside a side column, then a long list across the full width under
// both, so it isn't squeezed into the narrow column. In one column (a phone)
// the side comes last: top, the list, then the side.
function topThenFull(top, side, full) {
  const t = slot(top);
  const s = slot(side);
  return h('div', { class: 'top-full' + (t.length && s.length ? '' : ' one') },
    t.length ? h('div', { class: 'stack tf-top' }, t) : null,
    s.length ? h('div', { class: 'stack tf-side' }, s) : null,
    h('div', { class: 'stack tf-full' }, slot(full)));
}

// Each tab: id (in the address, #<app>/<id>), label, and a count, a tone
// ('bad', 'warn', 'good') or a status dot beside the label.
function appTabs(app) {
  const failing = checkCounts(app).failed;
  const tabs = [
    // A red dot: something on that tab needs fixing.
    { id: 'launch', label: 'Launch', count: `${app.stepsDone}/${app.stepsTotal}`, dot: app.blockingTasks ? 'down' : '', hint: app.blockingTasks ? `${plural(app.blockingTasks, 'thing')} blocking release` : '' },
    { id: 'checks', label: 'Checks', count: `${app.checksDone}/${app.checksTotal}`, dot: failing ? 'down' : '', hint: failing ? `${plural(failing, 'check')} didn’t pass` : '' },
    { id: 'live', label: 'Live', dot: app.liveUrl ? 'live' : '' },
    { id: 'settings', label: 'Settings' },
  ];
  return hook('appTabs', app, tabs) || tabs;
}
function tabLabel(app, id) {
  return appTabs(app).find((t) => t.id === id)?.label || id;
}

function tabPanel(app, id) {
  if (id === 'launch') {
    return [
      // Until you confirm what the app does, it's the first thing to check.
      app.profile && !app.profile.confirmedAt ? profileCard(app) : null,
      nextCard(app),
      app.profile?.confirmedAt ? profileCard(app) : null,
      // What only you can do comes first, then the steps Liftoff works through,
      // across the full width so each tile has room for what it waits on.
      topThenFull(needsYouCard(app), [hook('launchSide', app), activityCard(app)], stepsCard(app)),
    ];
  }
  // What the scan found, then the checks across the full width.
  if (id === 'checks') return topThenFull(hook('checksTop', app), hook('checksSide', app), [readinessCard(app), ownChecksCard(app)]);
  if (id === 'live') {
    const main = slot(hook('liveMain', app));
    return main.length ? twoCols(main, [deploysCard(app), pulseCard(app)]) : twoCols(deploysCard(app), pulseCard(app));
  }
  if (id === 'settings') return twoCols([appAccountsCard(app), hook('settingsMain', app)], hook('settingsSide', app));
  return hook('appTab', app, id);
}

// Tabs follow the ARIA tabs pattern: arrows, Home and End move between them.
function tabKeys(e) {
  const keys = { ArrowRight: 1, ArrowLeft: -1, Home: 'first', End: 'last' };
  if (!(e.key in keys)) return;
  const all = [...e.currentTarget.closest('[role="tablist"]').querySelectorAll('[role="tab"]')];
  const at = all.indexOf(e.currentTarget);
  const k = keys[e.key];
  const next = k === 'first' ? all[0] : k === 'last' ? all.at(-1) : all[(at + k + all.length) % all.length];
  e.preventDefault();
  next.focus();
  next.click();
}

function tabBar(app, tabs, on) {
  return h('nav', { class: 'tabs', key: 'tabs', role: 'tablist', 'aria-label': `${app.name} sections` },
    tabs.map((t) => h('button', {
      class: 'tab' + (t.id === on ? ' on' : ''), key: `tab-${t.id}`, type: 'button', role: 'tab', id: `tab-${t.id}`,
      'aria-selected': String(t.id === on), 'aria-controls': 'tab-panel', tabindex: t.id === on ? '0' : '-1', title: t.hint || null,
      onclick: () => setTab(t.id), onkeydown: tabKeys,
    },
    h('span', {}, t.label),
    t.count !== undefined && t.count !== null && t.count !== '' ? h('span', { class: 'count' + (t.tone ? ` ${t.tone}` : '') }, t.count) : null,
    t.dot ? h('span', { class: `status-dot ${t.dot}`, 'aria-hidden': 'true' }) : null,
    t.hint ? h('span', { class: 'sr' }, `: ${t.hint}`) : null)));
}

function renderApp(app) {
  const tabs = appTabs(app);
  if (!tabs.some((t) => t.id === state.tab)) state.tab = 'launch';
  return [
    heroCard(app),
    // What can't wait goes above the tabs (Liftoff Cloud: the assistant needs you, the site is down).
    slot(hook('heroAlerts', app)),
    tabBar(app, tabs, state.tab),
    h('div', { class: 'tab-panel stack', key: `panel-${state.tab}`, id: 'tab-panel', role: 'tabpanel', 'aria-labelledby': `tab-${state.tab}` }, tabPanel(app, state.tab)),
  ];
}

// Opens a tab of the app on screen. Each tab is a history entry, so Back
// returns to the tab you were on.
function setTab(tab) {
  if (state.view !== 'app') return;
  const was = state.tab;
  state.tab = tab;
  const hash = hashFor('app', state.selected, tab);
  if (hash !== location.hash) history.pushState(null, '', hash);
  render();
  if (was === tab) return;
  // Keep the tab bar in sight: a tab opened from far down starts at its top.
  const bar = document.querySelector('.tabs');
  if (bar && bar.getBoundingClientRect().top < 0) bar.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

// ---------- plumbing ----------
function render() {
  const app = state.apps.find((a) => a.slug === state.selected);
  if (state.view === 'app' && !app && state.lastSync) state.view = 'overview';
  if (state.view === 'app' && !app) return renderNav();
  renderNav();
  renderTopbar();
  const extra = HOOKS.views?.[state.view];
  // A notice the host puts above every view (Liftoff Cloud: GitHub needs a new sign-in).
  const notice = hook('notice');
  const page = state.view === 'app' ? renderApp(app) : extra ? extra.render() : state.view === 'accounts' ? renderAccounts() : state.view === 'apps' ? renderApps() : renderOverview();
  const view = [notice, page];
  const main = $('main');
  // A new view replaces the page and slides in; the same view is patched in place.
  const key = `${state.view}:${state.view === 'app' ? state.selected : extra?.key?.() ?? ''}`;
  if (key !== shownView) {
    shownView = key;
    main.replaceChildren(...asNodes([view]));
    main.classList.remove('entering');
    void main.offsetWidth;
    main.classList.add('entering');
    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => main.classList.remove('entering'), 1400);
  } else morph(main, [view]);
  showOpenTab(key);
  const brand = HOOKS.brand || 'Flight Board';
  document.title = state.view === 'app' ? `${app.name} · ${brand}` : extra ? `${extra.title} · ${brand}` : state.view === 'apps' ? `Apps · ${brand}` : state.view === 'accounts' ? `Accounts · ${brand}` : brand;
  placeNavPill();
  hook('afterRender');
}
let shownView = null;
let shownTab = null;
let enterTimer;

// On a phone the tab row scrolls sideways: when a tab opens, or the page loads
// on one, bring it into the row. Only the row moves, never the page.
function showOpenTab(view) {
  const tab = `${view}/${state.tab}`;
  if (tab === shownTab) return;
  shownTab = tab;
  const bar = document.querySelector('.tabs');
  const on = bar?.querySelector('.tab.on')?.getBoundingClientRect();
  const row = bar?.getBoundingClientRect();
  if (on) bar.scrollLeft += on.left + on.width / 2 - (row.left + row.width / 2);
}

let toastTimer;
// A failure gets a red dot, so it doesn't look like it went through.
function toast(msg, { bad = false } = {}) {
  for (const t of document.querySelectorAll('.toast')) t.remove();
  const el = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: bad ? 'alert' : 'status' }, msg);
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, 3200);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast(`Copied: ${text}`); }
  catch { toast(`Run: ${text}`); }
}

async function mutate(path, method, body) {
  try {
    await api(path, { method, body: body ? JSON.stringify(body) : undefined });
    await refresh(true);
  } catch (err) {
    toast(err.message, { bad: true });
    // Put back buttons that were turned off while it tried.
    render();
  }
}

// The view lives in the address (#<app>, #<app>/<tab>, #accounts, #!<view>),
// and each move to a new view or tab is a history entry, so the browser's Back
// and Forward (and a phone's back gesture) move between them instead of
// leaving the page. An app's first tab, Launch, is just #<app>.
function hashFor(view, slug, tab = 'launch') {
  if (view === 'app') return `#${encodeURIComponent(slug)}${tab && tab !== 'launch' ? `/${encodeURIComponent(tab)}` : ''}`;
  if (view === 'apps') return '#!apps';
  return view === 'accounts' ? '#accounts' : HOOKS.views?.[view] ? `#!${view}${tab && tab !== 'launch' ? `/${encodeURIComponent(tab)}` : ''}` : '#';
}

function readHash() {
  const hash = decodeURIComponent(location.hash.slice(1));
  state.selected = null;
  state.tab = 'launch';
  if (hash === 'accounts') state.view = 'accounts';
  else if (hash === '!apps') state.view = 'apps';
  else if (hash.startsWith('!') && HOOKS.views?.[hash.slice(1).split('/')[0]]) {
    // A host's page can have tabs too (Account settings: #!settings/alerts).
    const [view, tab] = hash.slice(1).split('/');
    state.view = view;
    state.tab = tab || 'launch';
  }
  else if (hash && !hash.startsWith('!')) {
    // App slugs never hold a slash, so what follows one is the tab.
    const [slug, tab] = hash.split('/');
    state.view = 'app';
    state.selected = slug;
    state.tab = tab || 'launch';
  } else state.view = 'overview';
}

function go(view, slug = null, tab = 'launch') {
  state.view = view;
  state.selected = slug;
  state.tab = tab || 'launch';
  const hash = hashFor(view, slug, state.tab);
  if (hash !== (location.hash || '#')) history.pushState(null, '', hash);
  render();
  window.scrollTo(0, 0);
}

// Re-render without resetting typed-in fields (for async updates while someone types).
function repaint() {
  polling = true;
  try {
    render();
  } finally {
    polling = false;
  }
}

async function refresh(force) {
  try {
    const [apps, accounts] = await Promise.all([pollApps(), poll('/api/accounts'), hook('load')]);
    if (!apps.body || !accounts.body) return;
    state.apps = apps.body;
    state.accounts = accounts.body;
    state.lastSync = Date.now();
  } catch (err) {
    if (force) toast(err.message, { bad: true });
    return;
  }
  // A background refresh patches the page but leaves whatever is typed in fields alone.
  if (force) render();
  else repaint();
}

function configure(hooks) {
  Object.assign(HOOKS, hooks);
}

let started = false;
function start() {
  if (started) return;
  started = true;
  $('nav-overview').onclick = () => go('overview');
  if ($('nav-apps')) $('nav-apps').onclick = () => go('apps');
  $('nav-accounts').onclick = () => go('accounts');
  // Cursor spotlight on .spot cards.
  document.addEventListener('pointermove', (e) => {
    const el = e.target instanceof Element ? e.target.closest('.spot') : null;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${Math.round(e.clientX - r.left)}px`);
    el.style.setProperty('--my', `${Math.round(e.clientY - r.top)}px`);
  }, { passive: true });
  addEventListener('resize', placeNavPill, { passive: true });
  // theme.js says when the theme changes (your pick, or the device switching).
  addEventListener('liftoff-theme', () => repaint());
  // Say so as soon as the device goes offline, and catch up when it's back.
  addEventListener('offline', () => setOffline(true));
  addEventListener('online', () => refresh());
  readHash();
  addEventListener('popstate', (e) => {
    readHash();
    hook('popstate', e.state);
    render();
    window.scrollTo(0, 0);
  });
  render();
  refresh(true);
  backgroundRefreshes();
}

// Background refreshes, every hook('pollMs') ms (4 s by default): none while
// the tab is hidden, one as soon as it's back, and one right away when
// someone comes back to a page that sat untouched. The host can refresh less
// often when nothing is running, or nobody has touched the page for a while
// (`idleMs`, since the last click, key or scroll).
function backgroundRefreshes() {
  let timer = null;
  let going = false;
  let touchedAt = Date.now();
  const every = () => hook('pollMs', { idleMs: Date.now() - touchedAt }) || 4000;
  const later = () => {
    clearTimeout(timer);
    timer = document.hidden ? null : setTimeout(now, every());
  };
  const now = async () => {
    clearTimeout(timer);
    timer = null;
    if (document.hidden || going) return;
    going = true;
    try {
      await refresh();
    } finally {
      going = false;
    }
    later();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(timer);
      timer = null;
    } else if (Date.now() - (state.lastSync || 0) >= every()) now();
    else later();
  });
  const touched = () => {
    const quiet = Date.now() - touchedAt;
    touchedAt = Date.now();
    if (quiet > 60_000 && !document.hidden && Date.now() - (state.lastSync || 0) > 4000) now();
  };
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, touched, { passive: true, capture: true });
  later();
}

window.Board = { configure, start, state, h, icon, logo, serviceTile, api, poll, mutate, go, setTab, render, refresh, toast, copy, ago, colorFor, avatar, lights, host, plural, brief, money, morph, repaint, setTheme, themeButton, featureSwitches, audienceChoice, unanswered, twoCols, slot, moreButton, PLATFORM, STEP_WORD, ICONS };
if (!document.body.hasAttribute('data-board-manual')) start();
