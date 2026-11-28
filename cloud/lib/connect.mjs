// One-click account connect (roadmap Phase 2): instead of making a key and
// pasting it, a person signs in at the service and approves Liftoff, and
// comes back connected. The token the service gives is stored like a pasted
// key (encrypted, used through the same placeholders), so verify, Pulse and
// runs don't change.
//
// Each service needs an OAuth app that Liftoff's owner registers once with
// that service (free). Its client id and secret go in environment variables:
// LIFTOFF_CONNECT_<SERVICE>_ID and _SECRET (Netlify needs only the id, and
// Sentry too when it's registered as a public client; plus _SLUG for Vercel,
// and optionally _SCOPE). A service without them keeps the paste-a-key dialog
// only. The callback to register is <public url>/connect/<service>/callback.
//
// Tokens that expire are renewed before Liftoff uses them (verify, Pulse,
// the start of a run) and, while a run is going, a few minutes before they
// expire, with the run's vault credential updated in place. A service that
// won't renew (the person took the access back) marks the account "Key
// turned down" until it's connected again.
import crypto from 'node:crypto';
import { ACCOUNTS } from '../../lib/catalog.mjs';
import { checkKey } from './key-check.mjs';
import { syncVault } from './accounts.mjs';

const MIN = 60_000;
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// What each service's OAuth looks like. `grant` is how a token is renewed:
// 'refresh' (a refresh token, which may rotate), 'client' (Vercel: a fresh
// short-lived token for the installation), or null (it doesn't expire).
// `fragment`: the token comes back in the address's #fragment (Netlify's
// documented flow), so a small page posts it to the server.
export const PROVIDERS = {
  vercel: {
    field: 'VERCEL_TOKEN',
    authorize: (p, q) => `https://vercel.com/integrations/${encodeURIComponent(p.slug)}/new?state=${encodeURIComponent(q.state)}`,
    token: 'https://api.vercel.com/v2/oauth/access_token',
    codeGrant: false,
    grant: 'client',
    needs: ['slug'],
    register: 'https://vercel.com/dashboard/integrations/console',
    kind: 'a connectable integration',
  },
  netlify: {
    field: 'NETLIFY_AUTH_TOKEN',
    authorize: 'https://app.netlify.com/authorize',
    fragment: true,
    grant: null,
    register: 'https://app.netlify.com/user/applications#oauth-applications',
    kind: 'an OAuth application',
  },
  supabase: {
    field: 'SUPABASE_ACCESS_TOKEN',
    authorize: 'https://api.supabase.com/v1/oauth/authorize',
    token: 'https://api.supabase.com/v1/oauth/token',
    basic: true,
    pkce: true,
    grant: 'refresh',
    register: 'https://supabase.com/dashboard/org/_/apps',
    kind: 'an OAuth app',
  },
  sentry: {
    field: 'SENTRY_AUTH_TOKEN',
    authorize: 'https://sentry.io/oauth/authorize/',
    token: 'https://sentry.io/oauth/token/',
    pkce: true,
    // Sentry can register the app as a public client (PKCE, no secret).
    publicOk: true,
    // Reading crashes and releases, plus making the project and its new-issue
    // alert the crash-reports step sets up.
    scope: 'org:read team:read project:read project:write project:releases event:read alerts:write',
    grant: 'refresh',
    register: 'https://sentry.io/settings/account/api/applications/',
    kind: 'an API application',
  },
  polar: {
    field: 'POLAR_ACCESS_TOKEN',
    authorize: 'https://polar.sh/oauth2/authorize',
    token: 'https://api.polar.sh/v1/oauth2/token',
    // One organization per connection, like the organization tokens people paste.
    params: { sub_type: 'organization' },
    scope: 'openid organizations:read products:read products:write checkouts:read orders:read subscriptions:read subscriptions:write customers:read webhooks:read webhooks:write',
    grant: 'refresh',
    register: 'https://polar.sh/settings#oauth',
    kind: 'an OAuth client',
  },
};

// The OAuth apps Liftoff's owner registered, from the environment.
export function connectConfig(env = process.env) {
  const out = {};
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const pre = `LIFTOFF_CONNECT_${id.toUpperCase()}`;
    const c = { clientId: env[`${pre}_ID`] || null, clientSecret: env[`${pre}_SECRET`] || null, slug: env[`${pre}_SLUG`] || null, scope: env[`${pre}_SCOPE`] || p.scope || null };
    // The fragment flow (Netlify) never sends the secret, and a public client
    // (Sentry's option) has none, so those need only the id.
    c.on = !!(c.clientId && (p.fragment || p.publicOk || c.clientSecret) && (p.needs || []).every((k) => c[k]));
    out[id] = c;
  }
  return out;
}

const b64url = (buf) => buf.toString('base64url');

export class Connect {
  constructor(ctx, { now = () => Date.now() } = {}) {
    this.ctx = ctx;
    this.now = now;
    this.renewing = new Map();
  }

  get cfg() {
    return this.ctx.config.connect || {};
  }

  on(id) {
    return !!(PROVIDERS[id] && this.cfg[id]?.on);
  }

  callbackUrl(id) {
    return `${this.ctx.config.publicUrl}/connect/${id}/callback`;
  }

  // Where to send the person, and what to remember until they're back.
  start(id) {
    const p = PROVIDERS[id];
    const c = this.cfg[id];
    const state = b64url(crypto.randomBytes(16));
    const verifier = p.pkce ? b64url(crypto.randomBytes(32)) : null;
    let location;
    if (typeof p.authorize === 'function') location = p.authorize(c, { state });
    else {
      const q = new URLSearchParams({ client_id: c.clientId, redirect_uri: this.callbackUrl(id), response_type: p.fragment ? 'token' : 'code', state, ...(p.params || {}) });
      if (c.scope) q.set('scope', c.scope);
      if (verifier) {
        q.set('code_challenge', b64url(crypto.createHash('sha256').update(verifier).digest()));
        q.set('code_challenge_method', 'S256');
      }
      location = `${p.authorize}?${q}`;
    }
    return { location, state, verifier };
  }

  // The service's answer to a code: its token response.
  async exchange(id, code, verifier) {
    const p = PROVIDERS[id];
    const c = this.cfg[id];
    const body = { ...(p.codeGrant === false ? {} : { grant_type: 'authorization_code' }), code, redirect_uri: this.callbackUrl(id) };
    if (verifier) body.code_verifier = verifier;
    return this.post(id, body);
  }

  async post(id, fields, { basic = PROVIDERS[id].basic } = {}) {
    const p = PROVIDERS[id];
    const c = this.cfg[id];
    const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    const body = new URLSearchParams(fields);
    if (basic) headers.authorization = `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`;
    else {
      body.set('client_id', c.clientId);
      if (c.clientSecret) body.set('client_secret', c.clientSecret);
    }
    let res;
    try {
      res = await this.fetch(p.token, { method: 'POST', headers, body: body.toString(), signal: AbortSignal.timeout(15000), redirect: 'manual' });
    } catch (e) {
      throw Object.assign(new Error(`couldn’t reach it (${e.cause?.code || e.message})`), { reach: true });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || typeof data.access_token !== 'string' || !data.access_token) {
      throw Object.assign(new Error(clip(data.error_description || data.error?.message || data.error || `it answered ${res.status}`, 200)), { status: res.status });
    }
    return data;
  }

  get fetch() {
    return this.ctx.connectFetch || this.ctx.safeFetch;
  }

  // Save what the service gave: the token as the account's key, the rest to renew it.
  async save(uid, id, data, extra = {}) {
    const { store, config } = this.ctx;
    const p = PROVIDERS[id];
    const token = String(data.access_token);
    const values = { [p.field]: token };
    const meta = {
      installationId: data.installation_id || extra.installationId || null,
      teamId: data.team_id || extra.teamId || null,
    };
    if (id === 'vercel' && meta.teamId) values.VERCEL_TEAM_ID = String(meta.teamId);
    // The usual check, so the account shows its mode (Polar: live or sandbox)
    // and the key-use log has it. A token the service just gave can lack a
    // scope the check reads; that's not worth a note.
    const keys = this.ctx.keylog?.trackValues(uid, [{ account: id, name: p.field, value: token }]);
    let check = config.checkKeys ? await checkKey(id, values, keys?.fetch || this.ctx.safeFetch).catch(() => null) : null;
    if (check?.ok === false) throw Object.assign(new Error(`${ACCOUNTS[id].label} gave Liftoff a token it then turned down. Try again.`), { status: 400 });
    check = check?.mode ? { ok: true, detail: `Connected by signing in on ${ACCOUNTS[id].label}.`, mode: check.mode } : null;
    const secrets = store.getSecrets(uid);
    secrets.accounts[id] = {
      connectedAt: new Date(this.now()).toISOString(),
      source: 'oauth',
      values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, store.encrypt(v)])),
      ...(check ? { check: { ...check, at: new Date(this.now()).toISOString() } } : {}),
      oauth: {
        refresh: data.refresh_token ? store.encrypt(String(data.refresh_token)) : null,
        expiresAt: Number(data.expires_in) > 0 ? new Date(this.now() + Number(data.expires_in) * 1000).toISOString() : null,
        scope: data.scope ? clip(data.scope, 500) : null,
        ...meta,
        renewedAt: null,
      },
    };
    store.saveSecrets(uid, secrets);
    keys?.done({ use: 'check', by: 'you' });
  }

  // Renew every token of this person's that expires within `within`. Two
  // callers at once share one renewal: a refresh token can only be used once.
  async freshen(uid, { within = 5 * MIN } = {}) {
    const secrets = this.ctx.store.getSecrets(uid);
    const due = Object.entries(secrets.accounts || {}).filter(([id, rec]) => rec.oauth && PROVIDERS[id]?.grant && this.on(id) && !rec.oauth.problem && rec.oauth.expiresAt && Date.parse(rec.oauth.expiresAt) - this.now() < within);
    const out = [];
    for (const [id] of due) {
      const key = `${uid}\0${id}`;
      if (!this.renewing.has(key)) this.renewing.set(key, this.renew(uid, id).finally(() => this.renewing.delete(key)));
      out.push(await this.renewing.get(key));
    }
    return out.filter(Boolean);
  }

  async renew(uid, id) {
    const { store } = this.ctx;
    const p = PROVIDERS[id];
    const rec = store.getSecrets(uid).accounts[id];
    if (!rec?.oauth) return null;
    let data;
    try {
      if (p.grant === 'client') {
        data = await this.post(id, { grant_type: 'client_credentials', installation_id: rec.oauth.installationId || '' }, { basic: true });
      } else {
        const refresh = rec.oauth.refresh ? store.decrypt(rec.oauth.refresh) : null;
        if (!refresh) throw Object.assign(new Error('no refresh token'), { status: 400 });
        let failed = null;
        try {
          data = await this.post(id, { grant_type: 'refresh_token', refresh_token: refresh });
        } catch (e) {
          failed = e.reach ? null : 'refused';
          throw e;
        } finally {
          // The refresh token went to the service: that's a use of the connection (lib/keylog.mjs).
          this.ctx.keylog?.add(uid, [{ account: id, name: p.field, hosts: [new URL(p.token).hostname] }], { use: 'renew', detail: failed });
        }
      }
    } catch (e) {
      if (e.reach) return null; // try again next time
      // The service said no: the person took the access back, or it lapsed.
      const fresh = store.getSecrets(uid);
      const r = fresh.accounts[id];
      if (r?.oauth) {
        r.oauth.problem = clip(e.message, 200);
        r.check = { ok: false, detail: `${ACCOUNTS[id].label} wouldn’t renew Liftoff’s access (${clip(e.message, 120)}). Connect it again.`, at: new Date(this.now()).toISOString() };
        store.saveSecrets(uid, fresh);
      }
      return null;
    }
    const fresh = store.getSecrets(uid);
    const r = fresh.accounts[id];
    if (!r?.oauth) return null;
    r.values[p.field] = store.encrypt(String(data.access_token));
    if (data.refresh_token) r.oauth.refresh = store.encrypt(String(data.refresh_token));
    r.oauth.expiresAt = Number(data.expires_in) > 0 ? new Date(this.now() + Number(data.expires_in) * 1000).toISOString() : null;
    r.oauth.renewedAt = new Date(this.now()).toISOString();
    store.saveSecrets(uid, fresh);
    return id;
  }

  // From the watcher's tick: while a run is going, its tokens are renewed
  // before they expire and its vault gets the new ones.
  async keepRunsFresh(live) {
    const uids = [...new Set(live.map((r) => r.uid))];
    for (const uid of uids) {
      const renewed = await this.freshen(uid, { within: 15 * MIN }).catch(() => []);
      if (renewed.length && this.ctx.anthropic) await syncVault(this.ctx.anthropic, this.ctx.store, uid).catch((e) => console.error('[liftoff-cloud] vault after renewal:', e?.message || e));
    }
  }

  // For the Accounts page and the admin setup card.
  view(id) {
    return this.on(id) ? { start: `/connect/${id}` } : null;
  }

  setup() {
    return Object.entries(PROVIDERS).map(([id, p]) => ({
      id,
      label: ACCOUNTS[id].label,
      on: this.on(id),
      callback: this.callbackUrl(id),
      register: p.register,
      kind: p.kind,
      env: [`LIFTOFF_CONNECT_${id.toUpperCase()}_ID`, ...(p.fragment || p.publicOk ? [] : [`LIFTOFF_CONNECT_${id.toUpperCase()}_SECRET`]), ...(p.needs || []).map((k) => `LIFTOFF_CONNECT_${id.toUpperCase()}_${k.toUpperCase()}`)],
    }));
  }
}
