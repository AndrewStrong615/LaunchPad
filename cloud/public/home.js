// The launch page (lib/home.mjs). Loaded in <head>: a link to an app's page
// (/#my-app/live, from an alert or a digest) opened while signed out belongs
// on the sign-in page, so it goes there before anything is drawn.
(() => {
  const HERE = ['', '#start', '#checks', '#how', '#prices', '#questions'];
  if (!HERE.includes(location.hash)) {
    location.replace(`/login${location.hash}`);
    return;
  }
  addEventListener('DOMContentLoaded', () => {
    const T = window.LiftoffTheme;
    const theme = document.getElementById('theme');
    if (T && theme) {
      const label = () => theme.setAttribute('aria-label', T.resolved() === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
      label();
      theme.hidden = false;
      theme.addEventListener('click', () => T.set(T.resolved() === 'dark' ? 'light' : 'dark'));
      addEventListener('liftoff-theme', label);
    }
    // One finding open at a time. Side by side, one always stays open; on a
    // phone they fold, so pressing the open one closes it.
    const wide = matchMedia('(min-width: 861px)');
    const finds = [...document.querySelectorAll('.find')];
    const open = (pick) => {
      for (const b of finds) {
        b.setAttribute('aria-expanded', String(b === pick));
        document.getElementById(b.getAttribute('aria-controls')).hidden = b !== pick;
      }
    };
    for (const b of finds) b.addEventListener('click', () => open(b.getAttribute('aria-expanded') === 'true' && !wide.matches ? null : b));
    wide.addEventListener('change', () => { if (wide.matches && !finds.some((b) => b.getAttribute('aria-expanded') === 'true')) open(finds[0]); });
  });
})();
