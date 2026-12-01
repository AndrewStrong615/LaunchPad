// A tiny app with the money-path test ids, and a stand-in for Stripe's hosted
// Checkout on another loopback address (127.0.0.2), for the test browser's tests.
import http from 'node:http';

const page = (body) => `<!doctype html><html><head><meta charset="utf-8"><title>Shop</title></head><body>${body}</body></html>`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Stripe's newer hosted Checkout: the whole form in a Stripe Elements frame,
// payment methods listed with Card folded, Link's opt-in ticking itself once
// the card is in (paying with it ticked asks for a phone number). The form posts to the top window, as Stripe's does.
const FRAME_FORM = (id, email, { showMs = 0, slowMs = 0 } = {}) => `<form method="post" action="/c/pay/${id}" target="_top">
  <input id="linkAuthentication-emailInput" name="email" value="${esc(email)}">
  <div data-testid="payment-accordion-wrapper" id="methods"${showMs ? ' hidden' : ''}>
    <div role="button" tabindex="0" id="pick-card" data-value="card" aria-expanded="false">Card <span>Visa Mastercard</span></div>
    <div id="card" hidden>
      <input id="payment-numberInput" name="number" autocomplete="cc-number"><input id="payment-expiryInput" name="expiry">
      <input id="payment-cvcInput" name="cvc"><input id="payment-nameInput" name="name"><input id="payment-postalCodeInput" name="postalCode">
      <label><input type="checkbox" id="payment-linkOptInInput" name="linkOptIn"> Save my information for faster checkout</label>
      <input id="payment-linkMobilePhoneInput" name="linkMobilePhone">
      <div role="alert" id="frame-error"></div>
    </div>
    <div role="button" tabindex="0">Cash App Pay</div>
    <div role="button" tabindex="0">Klarna</div>
  </div>
  <button type="submit" data-testid="payment-form-submit-button">Subscribe</button></form>
  <script>
    setTimeout(() => { document.getElementById('methods').hidden = false; }, ${Number(showMs) || 0});
    // Like Stripe: Link's box ticks itself a moment after the card number goes in,
    // and paying with it ticked and no phone number stays on the page with an error.
    document.getElementById('payment-numberInput').addEventListener('input', () => setTimeout(() => { document.getElementById('payment-linkOptInInput').checked = true; }, 300), { once: true });
    document.querySelector('form').addEventListener('submit', (e) => {
      if (document.getElementById('payment-linkOptInInput').checked && !document.getElementById('payment-linkMobilePhoneInput').value) {
        e.preventDefault();
        document.getElementById('frame-error').textContent = 'Your phone number is incomplete.';
      }
    });
    setTimeout(() => document.getElementById('pick-card').addEventListener('click', (e) => { document.getElementById('card').hidden = false; e.currentTarget.setAttribute('aria-expanded', 'true'); }), ${Number(slowMs) || 0});
  </script>`;

// opts: { upgrade: true, live: false, unlock: true, lock: true, webhookMs: 1200,
//         layout: 'page' | 'frame', showMs: 0, slowMs: 0, clientPlan: false }.
// clientPlan: the app page reads the plan in the browser, 1.5 s after it loads. 'frame' is Stripe's newer Checkout: the form
// in a frame, several payment methods with Card folded, and Link's opt-in on.
// showMs: the payment methods show that long after the Subscribe button.
// slowMs: Card only opens once the frame's script is ready, that long after it loads.
export async function startFakeApp(opts = {}) {
  const o = { upgrade: true, live: false, unlock: true, webhookMs: 1200, layout: 'page', showMs: 0, slowMs: 0, clientPlan: false, ...opts };
  const users = new Map(); // email → { pro }
  const sessions = new Map(); // cs id → { email, paid }
  let port;
  const app = () => `http://127.0.0.1:${port}`;
  const checkout = () => `http://127.0.0.2:${port}`;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const host = (req.headers.host || '').split(':')[0];
    let raw = '';
    for await (const c of req) raw += c;
    const form = new URLSearchParams(raw);
    const who = /(?:^|;\s*)u=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    const email = who ? decodeURIComponent(who) : null;
    const html = (body) => res.writeHead(200, { 'content-type': 'text/html' }).end(page(body));
    const go = (to, extra = {}) => res.writeHead(303, { location: to, ...extra }).end();

    if (host === '127.0.0.2') {
      const id = url.pathname.split('/')[3];
      const s = sessions.get(id);
      if (!s) return res.writeHead(404).end();
      if (url.pathname.startsWith('/c/form/')) return html(FRAME_FORM(id, s.email, o));
      if (req.method === 'POST') {
        if ((form.get('cardNumber') || form.get('number')) !== '4242 4242 4242 4242') return html('<div role="alert">Your card was declined.</div>');
        if (form.get('linkOptIn')) return html('<div role="alert">Enter a mobile number to save your details with Link.</div>');
        s.paid = true;
        if (o.unlock) setTimeout(() => { users.get(s.email).pro = true; }, o.webhookMs);
        return go(`${app()}/success?session_id=${id}`);
      }
      if (o.layout === 'frame') return html(`<h1>Subscribe to Pro</h1><iframe src="/c/form/${id}" width="600" height="600" title="Secure payment input frame"></iframe>`);
      return html(`<form method="post"><input id="email" name="email" value="${esc(s.email)}" readonly>
        <input id="cardNumber" name="cardNumber"><input id="cardExpiry" name="cardExpiry"><input id="cardCvc" name="cardCvc">
        <input id="billingName" name="billingName"><input id="billingPostalCode" name="billingPostalCode">
        <button type="submit" class="SubmitButton">Subscribe</button></form>`);
    }

    if (url.pathname === '/signup' && req.method === 'POST') {
      const e = form.get('email');
      users.set(e, { pro: false });
      return go('/', { 'set-cookie': `u=${encodeURIComponent(e)}; Path=/` });
    }
    if (url.pathname === '/upgrade' && req.method === 'POST' && email) {
      const id = `cs_${o.live ? 'live' : 'test'}_a1${Math.random().toString(36).slice(2, 12)}`;
      sessions.set(id, { email, paid: false });
      return go(`${checkout()}/c/pay/${id}`);
    }
    if (url.pathname === '/plan') {
      const u = email && users.get(email);
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ pro: !!u?.pro, upgrade: !!(o.upgrade && u && !u.pro) }));
    }
    if (url.pathname === '/' || url.pathname === '/success') {
      const u = email && users.get(email);
      if (!u) {
        return html(`<form method="post" action="/signup"><input data-testid="signup-email" name="email">
          <input data-testid="signup-password" name="password" type="password"><button data-testid="signup-submit">Sign up</button></form>`);
      }
      if (o.clientPlan) {
        return html(`<p>Hi ${esc(email)}</p><div id="plan"></div><script>
          setTimeout(async () => {
            const p = await (await fetch('/plan')).json();
            document.getElementById('plan').innerHTML = p.pro ? '<p data-testid="pro-active">Pro</p>' : p.upgrade ? '<form method="post" action="/upgrade"><button data-testid="upgrade-button">Upgrade</button></form>' : '';
          }, 1500);
        </script>`);
      }
      return html(`<p>Hi ${esc(email)}</p>${u.pro ? '<p data-testid="pro-active">Pro</p>' : ''}
        ${o.upgrade && !u.pro ? '<form method="post" action="/upgrade"><button data-testid="upgrade-button">Upgrade</button></form>' : ''}`);
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '0.0.0.0', r));
  port = server.address().port;
  return {
    url: `${app()}/`,
    checkoutHost: '127.0.0.2',
    users,
    sessions,
    // What Liftoff Cloud's cancel plus the app's webhook do.
    lock(email, ms = 800) {
      setTimeout(() => { if (users.get(email)) users.get(email).pro = false; }, ms);
    },
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}
