// Back from a service that sends its token in the address's #fragment
// (Netlify): hand it to the server with the state it came back with, take it
// out of the address and history, and go back to where the person was.
(async () => {
  const id = location.pathname.split('/')[2] || '';
  const q = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
  const msg = document.getElementById('msg');
  const back = document.getElementById('back');
  try {
    const r = await fetch(`/connect/${encodeURIComponent(id)}/finish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ state: q.get('state') || '', access_token: q.get('access_token') || '', error: q.get('error') || null }),
    });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(b.error || `The server answered ${r.status}.`);
    location.replace(b.next || '/#accounts');
  } catch (e) {
    msg.textContent = `Couldn’t finish connecting. ${e.message}`;
    back.hidden = false;
  }
})();
