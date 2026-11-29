// Liftoff Cloud's celebrations: short moments for the big events (a Launch
// Pass, Pro or Done for you bought; an app Launch certified; a new account or
// a new app) and a few small touches the pages use (numbers that count up, a
// tick on Copy). cloud.js decides when one plays and what it says; this file
// only draws.
//
// Every moment is skippable (a click anywhere, Esc, or it ends by itself),
// moves only transform and opacity (plus one canvas for confetti), and turns
// into a still card when the device asks for less motion. Account settings
// can turn them off on a device (localStorage liftoff-moments = off). Built
// from DOM nodes, CSS classes and the Web Animations API, never style text
// (the CSP is style-src 'self'), and no libraries.
(() => {
  const KEY = 'liftoff-moments';
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const enabled = () => {
    try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; }
  };
  const setEnabled = (on) => {
    try { on ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, 'off'); } catch {}
  };
  const h = (...a) => window.Board.h(...a);
  const icon = (name) => window.Board.icon(name);
  const svg = (markup, cls, viewBox) => {
    const wrap = document.createElement('span');
    wrap.innerHTML = `<svg class="${cls}" viewBox="${viewBox}" aria-hidden="true" focusable="false">${markup}</svg>`;
    return wrap.firstChild;
  };
  const rand = (a, b) => a + Math.random() * (b - a);
  const later = (ms, fn) => setTimeout(fn, ms);

  // ---------- confetti: one canvas over everything, gone when it's still ----------

  let fx = null;
  function sizeFx() {
    if (!fx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    fx.w = innerWidth;
    fx.h = innerHeight;
    fx.c.width = Math.round(fx.w * dpr);
    fx.c.height = Math.round(fx.h * dpr);
    fx.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  // While a moment's card is up, the confetti flies between its picture and
  // its card, so the words stay readable; otherwise over the page.
  function place(c) {
    const host = open?.root || null;
    if (host) host.insertBefore(c, host.querySelector('.mo-card'));
    else if (c.parentNode !== document.body) document.body.append(c);
    return host;
  }
  function fxCanvas() {
    if (fx) {
      if (fx.host !== (open?.root || null)) fx.host = place(fx.c);
      return fx;
    }
    const c = h('canvas', { class: 'mo-fx', 'aria-hidden': 'true' });
    fx = { c, ctx: c.getContext('2d'), parts: [], raf: 0, last: 0, w: 0, h: 0, host: null };
    fx.host = place(c);
    sizeFx();
    addEventListener('resize', sizeFx, { passive: true });
    return fx;
  }
  function fxStop() {
    if (!fx) return;
    cancelAnimationFrame(fx.raf);
    removeEventListener('resize', sizeFx);
    fx.c.remove();
    fx = null;
  }

  // The colours come from the page: ink, the two status colours that mean
  // "good" and "warm", a quiet grey, and the app's own tile colour if given.
  function palette(extra) {
    const css = getComputedStyle(document.documentElement);
    const v = (name, fb) => css.getPropertyValue(name).trim() || fb;
    const base = [v('--ink', '#111'), v('--good-dot', '#1fc48a'), v('--warn-dot', '#f5a524'), v('--faint', '#a3a3a0')];
    return extra ? [...base, extra, extra] : base;
  }

  function addParts(list) {
    const f = fxCanvas();
    // Keep it light on small or busy screens.
    const room = Math.max(0, 320 - f.parts.length);
    f.parts.push(...list.slice(0, room));
    if (!f.raf) {
      f.last = performance.now();
      f.raf = requestAnimationFrame(tick);
    }
  }
  function piece(x, y, vx, vy, colors) {
    return {
      x, y, vx, vy,
      w: rand(5, 9), hgt: rand(8, 14), round: Math.random() < 0.28,
      rot: rand(0, Math.PI * 2), vr: rand(-9, 9), flip: rand(0, Math.PI * 2), vf: rand(6, 14),
      wob: rand(0, Math.PI * 2), color: colors[(Math.random() * colors.length) | 0],
      age: 0, life: rand(1.8, 2.8),
    };
  }
  function tick(now) {
    if (!fx) return;
    const dt = Math.min(0.033, (now - fx.last) / 1000);
    fx.last = now;
    const { ctx, w, h: ht } = fx;
    ctx.clearRect(0, 0, w, ht);
    fx.parts = fx.parts.filter((p) => {
      p.age += dt;
      // Gravity, and paper's air drag (it settles to a slow fall).
      p.vy = (p.vy + 620 * dt) * Math.pow(0.05, dt);
      p.vx *= Math.pow(0.08, dt);
      p.wob += dt * 5;
      p.x += (p.vx + Math.sin(p.wob) * 28) * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      p.flip += p.vf * dt;
      if (p.age > p.life || p.y > ht + 30) return false;
      const fade = Math.min(1, (p.life - p.age) / 0.5);
      ctx.save();
      ctx.globalAlpha = fade;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      if (p.round) {
        ctx.beginPath();
        ctx.arc(0, 0, p.w * 0.45, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.scale(1, Math.cos(p.flip));
        ctx.fillRect(-p.w / 2, -p.hgt / 2, p.w, p.hgt);
      }
      ctx.restore();
      return true;
    });
    if (fx.parts.length) fx.raf = requestAnimationFrame(tick);
    else fxStop();
  }

  const centerOf = (at) => {
    if (at instanceof Element) {
      const r = at.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return at || { x: innerWidth / 2, y: innerHeight / 2 };
  };
  const scaled = (n) => Math.round(n * Math.min(1, Math.max(0.55, innerWidth / 1100)));

  // A burst from a point or an element, mostly upward.
  function burst(at, { count = 70, power = 1, color } = {}) {
    if (reduced() || !enabled()) return;
    const { x, y } = centerOf(at);
    const colors = palette(color);
    const n = scaled(count);
    addParts(Array.from({ length: n }, () => {
      const a = rand(-Math.PI * 0.92, -Math.PI * 0.08);
      const s = rand(450, 1000) * power;
      return piece(x, y, Math.cos(a) * s, Math.sin(a) * s, colors);
    }));
  }
  // Confetti falling from the top of the window.
  function shower({ count = 120, color } = {}) {
    if (reduced() || !enabled()) return;
    const colors = palette(color);
    const n = scaled(count);
    addParts(Array.from({ length: n }, () => {
      const p = piece(rand(0, innerWidth), rand(-160, -10), rand(-60, 60), rand(80, 260), colors);
      p.life = rand(3, 4.4);
      return p;
    }));
  }

  // ---------- the overlay every big moment uses ----------

  let open = null;
  function close(now) {
    const o = open;
    if (!o) return;
    open = null;
    clearTimeout(o.timer);
    removeEventListener('keydown', o.onKey, true);
    const done = () => {
      // Its confetti goes with it.
      if (fx?.host === o.root) fxStop();
      o.root.remove();
      if (o.back && o.back.isConnected && document.activeElement?.closest?.('.mo') == null) o.back.focus?.({ preventScroll: true });
      o.onClose?.();
    };
    if (now || reduced()) return done();
    o.root.classList.add('out');
    later(240, done);
  }

  // scene: the picture (aria-hidden). card: { kicker, title, text, extra, action }.
  // hold: how long it stays before it closes by itself (paused while the
  // pointer is on the card). Under reduced motion it stays until closed.
  function overlay(kind, scene, card, { hold = 6000, onClose } = {}) {
    close(true);
    for (const t of document.querySelectorAll('.toast')) t.remove();
    const id = `mo-t-${Date.now()}`;
    const btn = h('button', { class: 'btn primary big mo-go', type: 'button' }, card.action || 'Continue');
    const timeBar = reduced() ? null : h('span', { class: 'mo-time', 'aria-hidden': 'true' }, h('i'));
    const box = h('div', { class: 'mo-card' },
      card.badge || null,
      card.kicker ? h('div', { class: 'mo-kicker' }, card.kicker) : null,
      h('h2', { id }, card.title),
      card.text ? h('p', { id: `${id}-d` }, card.text) : null,
      card.extra || null,
      h('div', { class: 'mo-acts' }, btn),
      timeBar);
    const root = h('div', { class: `mo mo-k-${kind}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': id, ...(card.text ? { 'aria-describedby': `${id}-d` } : {}) },
      h('div', { class: 'mo-stage', 'aria-hidden': 'true' }, scene),
      box);
    const o = { root, back: document.activeElement, onClose };
    o.onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (e.key === 'Tab') {
        // Keep focus on the card while it's up.
        e.preventDefault();
        btn.focus();
      }
    };
    root.addEventListener('click', (e) => {
      // A click on the card's text stays (to select it); anywhere else, or the button, closes.
      if (e.target.closest('.mo-card') && !e.target.closest('button')) return;
      close();
    });
    if (timeBar) timeBar.firstChild.addEventListener('animationend', () => { if (open === o) close(); });
    timeBar?.firstChild.style.setProperty('--hold', `${hold}ms`);
    addEventListener('keydown', o.onKey, true);
    open = o;
    document.body.append(root);
    btn.focus({ preventScroll: true });
    return o;
  }

  const today = () => new Date().toLocaleDateString([], { day: 'numeric', month: 'short' });

  // ---------- 1. bought: the pass slides in and gets stamped ----------
  // kind: pass | done | pro
  function pass({ kind = 'pass', name = 'Your app', color, title, text, plan, force } = {}) {
    if (!force && !enabled()) return false;
    const label = plan || { pass: 'Launch Pass', done: 'Done for you', pro: 'Pro' }[kind] || 'Launch Pass';
    const field = (k, v) => h('div', { class: 'mo-f' }, h('span', {}, k), h('b', {}, v));
    const bars = h('span', { class: 'mo-bars' }, Array.from({ length: 18 }, (_, i) => h('i', { class: i % 3 === 0 ? 'w' : i % 2 ? 'n' : '' })));
    const ticket = h('div', { class: `mo-pass is-${kind}` },
      h('div', { class: 'mo-pass-main' },
        h('div', { class: 'mo-pass-top' }, h('span', { class: 'mark' }, icon('rocket')), h('span', { class: 'brand' }, 'Liftoff'), h('span', { class: 'kind' }, label)),
        h('div', { class: 'mo-pass-app' }, h('span', {}, kind === 'pro' ? 'Watching' : 'App'), h('b', {}, name)),
        h('div', { class: 'mo-pass-row' }, field('Plan', label), field('Date', today()), field(kind === 'pro' ? 'Checks' : 'Status', kind === 'pro' ? 'Daily' : 'Cleared'))),
      h('div', { class: 'mo-pass-stub' }, bars, h('span', { class: 'mo-admit' }, kind === 'pro' ? 'Every day' : 'Admit one app')),
      h('span', { class: 'mo-stamp' }, svg('<circle cx="24" cy="24" r="20"/><path d="m15 24.5 6 6 12-13"/>', 'mo-stamp-i', '0 0 48 48')));
    if (color) ticket.style.setProperty('--c', color);
    const o = overlay('pass', ticket, { title, text, action: 'Continue' }, { hold: 6500 });
    if (!reduced()) {
      later(820, () => {
        const stamp = o.root.querySelector('.mo-stamp');
        if (open === o && stamp) burst(stamp, { count: 80, power: 0.9, color });
      });
      later(1150, () => { if (open === o) shower({ count: 70, color }); });
    }
    return true;
  }

  // ---------- 2. Launch certified: the rocket lifts off ----------
  const ROCKET = '<path class="r-fin" d="M17 74 4 98v10l15-8z"/><path class="r-fin" d="m47 74 13 24v10l-15-8z"/>'
    + '<path class="r-body" d="M32 4c14 14 16 38 16 64v34c0 4-2 6-6 6H22c-4 0-6-2-6-6V68c0-26 2-50 16-64z"/>'
    + '<rect class="r-band" x="16" y="82" width="32" height="6"/>'
    + '<circle class="r-win" cx="32" cy="48" r="9.5"/><circle class="r-glass" cx="32" cy="48" r="6"/>'
    + '<path class="r-fin" d="M29.5 90h5v20a2.5 2.5 0 0 1-5 0z"/>'
    + '<path class="r-nozzle" d="M24 108h16l-3 8H27z"/>';
  const FLAME = '<path class="f-out" d="M7 0h26c4 22-3 52-13 84C10 52 3 22 7 0z"/><path class="f-in" d="M13 0h14c2 16-1 34-7 56-6-22-9-40-7-56z"/>';

  function certified({ name = 'Your app', score, color, title = 'Launch certified', text, force } = {}) {
    if (!force && !enabled()) return false;
    const puffs = Array.from({ length: 14 }, (_, i) => {
      const side = i % 2 ? 1 : -1;
      const p = h('span', { class: 'mo-puff' });
      p.style.setProperty('--dx', `${Math.round(side * rand(40, 170))}px`);
      p.style.setProperty('--dy', `${Math.round(rand(-46, -6))}px`);
      p.style.setProperty('--s', rand(1.6, 3.2).toFixed(2));
      p.style.setProperty('--d', `${Math.round(260 + i * 55 + rand(0, 80))}ms`);
      return p;
    });
    const stars = Array.from({ length: 16 }, () => {
      const s = h('span', { class: 'mo-star' });
      s.style.setProperty('--x', `${rand(4, 96).toFixed(1)}%`);
      s.style.setProperty('--y', `${rand(4, 70).toFixed(1)}%`);
      s.style.setProperty('--d', `${Math.round(rand(0, 2400))}ms`);
      return s;
    });
    const scene = h('div', { class: 'mo-launch' },
      h('div', { class: 'mo-sky' }, stars),
      h('div', { class: 'mo-pad' },
        h('span', { class: 'mo-trail' }),
        h('span', { class: 'mo-tower' }, h('i', { class: 'mo-arm a1' }), h('i', { class: 'mo-arm a2' })),
        h('div', { class: 'mo-rocket' },
          svg(ROCKET, 'mo-rocket-i', '0 0 64 120'),
          h('span', { class: 'mo-flame' }, svg(FLAME, 'mo-flame-i', '0 0 40 84'))),
        h('div', { class: 'mo-smoke' }, puffs),
        h('span', { class: 'mo-ground' })));
    if (color) scene.style.setProperty('--c', color);
    const seal = h('span', { class: 'mo-seal', 'aria-hidden': 'true' }, svg('<circle cx="28" cy="28" r="24"/><path d="m17 28.5 7.5 7.5L40 20.5"/>', 'mo-seal-i', '0 0 56 56'));
    const extra = score != null ? h('div', { class: 'mo-score' }, h('b', {}, String(score)), h('span', {}, '/100 launch score')) : null;
    const o = overlay('launch', scene, { badge: seal, kicker: name, title, text, extra, action: 'Continue' }, { hold: 8000 });
    if (!reduced()) {
      later(1750, () => { if (open === o) burst(o.root.querySelector('.mo-seal'), { count: 60, power: 0.8, color }); });
      later(1950, () => { if (open === o) shower({ count: 130, color }); });
    }
    return true;
  }

  // ---------- 3. hello: a tile lands where it lives, with a ripple and confetti ----------
  // For a new account (the welcome tour's Liftoff mark) and a new app (its tile).
  function arrive(el, { color, big = false, delay = 120, force } = {}) {
    if (!el || (!force && !enabled())) return false;
    if (reduced()) return true;
    el.animate([
      { transform: 'translate3d(0, -42px, 0) scale(.55)', opacity: 0 },
      { transform: 'translate3d(0, 0, 0) scale(1.09, .9)', opacity: 1, offset: 0.55 },
      { transform: 'translate3d(0, -5px, 0) scale(.97, 1.04)', offset: 0.78 },
      { transform: 'none', opacity: 1 },
    ], { duration: big ? 900 : 760, delay, easing: 'cubic-bezier(.3, .7, .4, 1)', fill: 'backwards' });
    later(delay + (big ? 480 : 410), () => {
      if (!el.isConnected) return;
      const r = el.getBoundingClientRect();
      const radius = getComputedStyle(el).borderRadius;
      for (const [i, scale] of [[0, 2.3], [1, 3.4]]) {
        const ring = h('span', { class: 'mo-ring', 'aria-hidden': 'true' });
        for (const [k, v] of [['left', r.left], ['top', r.top], ['width', r.width], ['height', r.height]]) ring.style.setProperty(k, `${v}px`);
        ring.style.setProperty('border-radius', radius);
        if (color) ring.style.setProperty('--c', color);
        document.body.append(ring);
        ring.animate([{ transform: 'scale(1)', opacity: 0.55 }, { transform: `scale(${scale})`, opacity: 0 }],
          { duration: 900 + i * 250, delay: i * 110, easing: 'cubic-bezier(.16, 1, .3, 1)', fill: 'backwards' }).finished.finally(() => ring.remove());
      }
      burst(el, { count: big ? 90 : 75, power: big ? 0.95 : 0.85, color });
    });
    return true;
  }

  // ---------- small touches ----------

  // Numbers that are new on screen count up from zero once, in step with
  // the readiness ring filling. A refresh that changes the number mid-count
  // wins.
  const COUNTED = '.stat .value, .fact .value, .report-score .num, .ring b, .ob-num b';
  function countUp(root) {
    if (!root || reduced()) return;
    for (const el of root.querySelectorAll(COUNTED)) {
      if (el.__counted) continue;
      const t = [...el.childNodes].find((n) => n.nodeType === 3);
      const m = t && /^\s*(\d{1,5})(%?)\s*$/.exec(t.nodeValue);
      if (!m || !+m[1]) continue;
      el.__counted = true;
      const to = +m[1];
      const suffix = m[2];
      const dur = el.matches('.ring b') ? 1150 : 800;
      const start = performance.now();
      let wrote = `0${suffix}`;
      t.nodeValue = wrote;
      const step = (now) => {
        if (!t.isConnected || t.nodeValue !== wrote) return;
        const k = Math.min(1, (now - start) / dur);
        const eased = 1 - Math.pow(1 - k, 4);
        wrote = `${Math.round(to * eased)}${suffix}`;
        t.nodeValue = wrote;
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
  }

  // A button that just copied something ticks for a moment.
  function copied(btn) {
    if (!(btn instanceof HTMLElement) || !btn.matches('button, .btn')) return;
    btn.classList.remove('mo-copied');
    void btn.offsetWidth;
    btn.classList.add('mo-copied');
    later(1200, () => btn.classList.remove('mo-copied'));
  }

  window.LiftoffMoments = { enabled, setEnabled, pass, certified, arrive, burst, shower, countUp, copied, close, isOpen: () => !!open };
})();
