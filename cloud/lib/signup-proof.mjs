// Liftoff's sign-up test. Its test browser (proof/signup.mjs) signs up a new
// user on the app's own sign-up form. When the app asks to confirm the email,
// this server confirms it in the sign-in service instead of an inbox: in
// Supabase it marks the address confirmed (one SQL statement with the
// connected access token), and for Clerk it hands the browser Clerk's test
// code (test addresses get no email). The browser then signs in. The tick
// comes from the service's own records: the new user is there and signed in
// during the test. Then the test user is deleted.
//
// It shares the test browser and its queue with the purchase test (lib/proof.mjs).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SIGNUP_STEPS } from '../../proof/protocol.mjs';
import { authOf } from '../../lib/checks-services.mjs';
import { userEnv, usesFor } from './accounts.mjs';
import { supabaseProjectOf, verifyApp } from './tools.mjs';
import { HttpError } from './http.mjs';

export const SIGNUP_ID = /^s_[a-f0-9]{12}$/;
const SHOT_FILE = /^\d{2}-[a-z-]{1,20}\.jpg$/;
const STEP_NAMES = new Set(SIGNUP_STEPS.map(([id]) => id));
const LABEL = Object.fromEntries(SIGNUP_STEPS);
const OPEN = new Set(['queued', 'running']);
// Failures in these steps are the app's own; they untick auth-signin.
const APP_FAULT = new Set(['sign-up', 'confirm', 'sign-in', 'records']);
const KEEP_RUNS = 5;
const MAX_SHOT = 2 * 1048576;
const MAX_PER_HOUR = 10;
const CLERK_TEST_CODE = '424242';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function answerJson(res, what) {
  const out = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${what} answered ${res.status}${out?.message || out?.errors?.[0]?.message ? `: ${String(out.message || out.errors[0].message).slice(0, 200)}` : ''}`);
  return out;
}

// What the test does in each sign-in service. `fetch` carries the key (the
// key-use log wraps it); `ref` is the Supabase project.
const SERVICES = {
  supabase: {
    name: 'Supabase',
    account: 'supabase',
    keyName: 'SUPABASE_ACCESS_TOKEN',
    email: (id, domain) => `liftoff+${id}@${domain}`,
    ready(env, state) {
      if (!env.SUPABASE_ACCESS_TOKEN) return 'Connect Supabase on the Accounts page: Liftoff confirms the test user’s email there and reads its records.';
      if (!supabaseProjectOf(state)) return 'Set supabase.ref (the Supabase project the app signs in with) in Service details.';
      return null;
    },
    async sql(c, query) {
      const res = await c.fetch(`https://api.supabase.com/v1/projects/${c.ref}/database/query`, { method: 'POST', headers: { authorization: `Bearer ${c.env.SUPABASE_ACCESS_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ query }), signal: AbortSignal.timeout(20000) });
      return answerJson(res, 'Supabase');
    },
    async user(c, email) {
      const rows = await this.sql(c, `select id, email_confirmed_at, last_sign_in_at from auth.users where email = '${email.replace(/'/g, "''")}' limit 1`);
      const u = Array.isArray(rows) ? rows[0] : null;
      if (!u || !UUID.test(u.id || '')) return null;
      return { id: u.id, confirmed: !!u.email_confirmed_at, signedInAt: u.last_sign_in_at ? Date.parse(u.last_sign_in_at) : null };
    },
    async confirm(c, email, need) {
      if (need === 'code') return { error: 'The app asks for a code from the email. Liftoff confirms Supabase sign-ups without an inbox, but it can’t read a code: the test needs the app to sign in with the password once the email is confirmed.' };
      let u = null;
      for (let i = 0; i < 5 && !u; i++) {
        if (i) await sleep(c.pollMs);
        u = await this.user(c, email);
      }
      if (!u) return { error: `Supabase project ${c.ref} has no user ${email}, so the sign-up went somewhere else. Check supabase.ref is the project the live site uses.` };
      if (u.confirmed) return { confirmed: true, detail: 'Supabase already shows the email confirmed' };
      // As the dashboard's "Confirm email" does.
      await this.sql(c, `update auth.users set email_confirmed_at = now() where id = '${u.id}' and email_confirmed_at is null`);
      return { confirmed: true, detail: 'Liftoff confirmed the email in Supabase, so no inbox was needed' };
    },
    async remove(c, u) {
      await this.sql(c, `delete from auth.users where id = '${u.id}'`);
    },
  },
  clerk: {
    name: 'Clerk',
    account: 'clerk',
    keyName: 'CLERK_SECRET_KEY',
    // Clerk's test addresses (+clerk_test) get no email; their code is always 424242.
    email: (id) => `liftoff_${id}+clerk_test@example.com`,
    ready(env) {
      return env.CLERK_SECRET_KEY ? null : 'Connect Clerk on the Accounts page: Liftoff reads the test user’s records there and deletes it after.';
    },
    async user(c, email) {
      const res = await c.fetch(`https://api.clerk.com/v1/users?email_address=${encodeURIComponent(email)}&limit=1`, { headers: { authorization: `Bearer ${c.env.CLERK_SECRET_KEY}` }, signal: AbortSignal.timeout(20000) });
      const out = await answerJson(res, 'Clerk');
      const u = (Array.isArray(out) ? out : out?.data || [])[0];
      if (!u || !/^user_[A-Za-z0-9]{1,100}$/.test(u.id || '')) return null;
      return { id: u.id, confirmed: true, signedInAt: u.last_sign_in_at || null };
    },
    async confirm(c, email, need) {
      if (need === 'code') return { code: CLERK_TEST_CODE, detail: `Typed Clerk’s test code: the address is a Clerk test address, so no email was sent` };
      return { error: 'The app asks to click a link in the email. Liftoff confirms Clerk sign-ups with Clerk’s test code: use a code for email verification in Clerk to let Liftoff test it.' };
    },
    async remove(c, u) {
      const res = await c.fetch(`https://api.clerk.com/v1/users/${u.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${c.env.CLERK_SECRET_KEY}` }, signal: AbortSignal.timeout(20000) });
      await answerJson(res, 'Clerk');
    },
  },
};

// What a failure means, in words a person can act on. The browser quotes
// what the app said; some of that is the sign-in service talking.
function explain(svc, r) {
  const d = String(r.detail || '');
  if (svc === 'supabase' && /not authorized/i.test(d)) {
    return { detail: `${d}. Supabase refused to email the new address because the project still sends with Supabase’s built-in email, which only reaches your team, so real visitors can’t sign up either. Set up your own email in Supabase (Authentication → Emails → SMTP), for example with Resend.` };
  }
  if (/is invalid/i.test(d) && /liftoff/i.test(d)) return { detail: `The sign-in service refused Liftoff’s test address: ${d}`, outside: true };
  if (svc === 'clerk' && r.failedAt === 'confirm' && /test code/i.test(d)) {
    return { detail: `${d}. Clerk takes its test code only when test mode is on for the instance (it is on development instances; for production, turn it on in Clerk’s settings).`, outside: true };
  }
  if (/rate limit/i.test(d)) return { detail: `${d}. The sign-in service limits sign-up emails per hour: try again later.`, outside: true };
  return null;
}

export class SignupRunner {
  constructor(ctx, proof, { pollMs = 2000, timeoutMs = 6 * 60000 } = {}) {
    this.ctx = ctx;
    this.proof = proof; // the purchase test's runner: its browser, signing and queue
    Object.assign(this, { pollMs, timeoutMs });
    this.jobs = new Map();
  }

  running(uid, slug) {
    return this.jobs.has(`${uid}:${slug}`);
  }

  service(uid, state) {
    const who = authOf(state, usesFor(this.ctx.store, uid, state));
    return SERVICES[who] ? who : null;
  }

  // The live site (or the preview), at the sign-up page; and where to sign in.
  target(state) {
    const base = state.liveUrl || state.config?.['preview.url'];
    if (!base) return null;
    try {
      const at = (p) => new URL(p || '/', base).href;
      return { url: at(state.config?.['signup.path']), signinUrl: at(state.config?.['signin.path'] || state.config?.['signup.path']) };
    } catch {
      return null;
    }
  }

  // A web app that signs people in.
  applies(uid, state) {
    return (state.platforms || []).includes('web') && !!authOf(state, usesFor(this.ctx.store, uid, state));
  }

  blocker(uid, state) {
    if (!this.proof.enabled) return "Liftoff's test browser isn't set up on this server.";
    if (!this.applies(uid, state)) return 'Liftoff runs the sign-up test for web apps that sign people in.';
    const svc = this.service(uid, state);
    if (!svc) return 'Liftoff’s sign-up test works with Supabase Auth and Clerk so far.';
    const why = SERVICES[svc].ready(userEnv(this.ctx.store, uid, [SERVICES[svc].account]), state);
    if (why) return why;
    if (!this.target(state)) return 'Add the live address under Deployments (or set preview.url) so the test has a site to sign up on.';
    return null;
  }

  view(uid, state) {
    const p = state.signupProof || {};
    let latest = p.latest || null;
    if (latest && OPEN.has(latest.status) && !this.running(uid, state.slug)) {
      latest = { ...latest, status: 'error', detail: 'The server restarted during the test. Run it again.' };
    }
    const applies = this.applies(uid, state);
    return {
      enabled: this.proof.enabled,
      applies,
      service: applies ? SERVICES[this.service(uid, state)]?.name || null : null,
      blocker: applies ? this.blocker(uid, state) : null,
      url: this.target(state)?.url || null,
      latest: latest ? publicRecord(latest, state.slug) : null,
      history: (p.history || []).slice(0, 5),
    };
  }

  // Start (or join) the test for this app: { rec, done }; `done` never rejects.
  start(uid, slug) {
    const key = `${uid}:${slug}`;
    if (this.jobs.has(key)) return this.jobs.get(key);
    const state = this.ctx.store.loadApp(uid, slug);
    if (!state) throw new HttpError(404, 'No such app');
    const why = this.blocker(uid, state);
    if (why) throw new HttpError(400, why);
    const lastHour = (state.signupProof?.history || []).filter((x) => Date.now() - Date.parse(x.at) < 3600000).length;
    if (lastHour >= MAX_PER_HOUR) throw new HttpError(429, `This app has had ${MAX_PER_HOUR} sign-up tests in the last hour. Try again later.`);
    const svc = this.service(uid, state);
    const id = crypto.randomBytes(6).toString('hex');
    const where = this.target(state);
    const rec = { id: `s_${id}`, status: 'queued', service: svc, url: where.url, signinUrl: where.signinUrl, email: SERVICES[svc].email(id, this.ctx.config.testEmailDomain || 'example.com'), createdAt: new Date().toISOString(), steps: [] };
    this.save(uid, slug, rec);
    const done = this.proof.queue.then(() => this.run(uid, slug, rec));
    this.proof.queue = done;
    const job = { rec, done };
    this.jobs.set(key, job);
    done.then(() => this.jobs.delete(key));
    return job;
  }

  save(uid, slug, rec, final = false) {
    this.ctx.store.updateApp(uid, slug, (s) => {
      s.signupProof ||= { latest: null, history: [] };
      s.signupProof.latest = rec;
      if (final) {
        s.signupProof.history = [{ id: rec.id, at: rec.endedAt, status: rec.status, detail: rec.detail }, ...(s.signupProof.history || [])].slice(0, 10);
        s.log.push({ at: rec.endedAt, msg: `Sign-up test ${rec.status}: ${rec.detail}` });
      }
    });
  }

  async run(uid, slug, rec) {
    const t0 = Date.now();
    const svc = SERVICES[rec.service];
    const state = this.ctx.store.loadApp(uid, slug);
    const env = userEnv(this.ctx.store, uid, [svc.account]);
    // In the key-use log (lib/keylog.mjs), with what the test did.
    const keys = this.ctx.keylog?.trackValues(uid, [{ account: svc.account, name: svc.keyName, value: env[svc.keyName] }]);
    const c = { env, ref: rec.service === 'supabase' ? supabaseProjectOf(state) : null, fetch: keys?.fetch || this.ctx.safeFetch, pollMs: this.pollMs };
    let user = null;
    let removed = false;
    const finish = (status, detail, extra = {}) => {
      Object.assign(rec, { status, detail: String(detail).slice(0, 600), endedAt: new Date().toISOString(), ms: Date.now() - t0 }, extra);
      this.save(uid, slug, rec, true);
      return rec;
    };
    let jobId = null;
    try {
      Object.assign(rec, { status: 'running', startedAt: new Date().toISOString() });
      this.save(uid, slug, rec);
      const job = { kind: 'signup', url: rec.url, signinUrl: rec.signinUrl, email: rec.email, password: `Lf-${crypto.randomBytes(9).toString('base64url')}-9!` };
      for (;;) {
        try {
          jobId = (await this.proof.call('POST', '/jobs', job)).id;
          break;
        } catch (e) {
          if (e.status !== 409 || Date.now() - t0 > this.timeoutMs / 2) throw e;
          await sleep(this.pollMs * 5);
        }
      }
      let answered = false;
      let cur;
      for (;;) {
        if (Date.now() - t0 > this.timeoutMs) throw new Error(`The test took longer than ${Math.round(this.timeoutMs / 60000)} minutes, so Liftoff stopped it`);
        await sleep(this.pollMs);
        cur = await this.proof.call('GET', `/jobs/${jobId}`);
        rec.steps = (cur.steps || []).filter((s) => STEP_NAMES.has(s?.name)).slice(0, 10).map((s) => ({ name: s.name, ok: s.ok === true, detail: String(s.detail || '').slice(0, 400) }));
        if (cur.phase === 'waiting' && !answered) {
          answered = true;
          const answer = await svc.confirm(c, rec.email, cur.need === 'code' ? 'code' : 'confirm').catch((e) => ({ error: `Liftoff couldn’t confirm the email in ${svc.name}: ${e.message}` }));
          await this.proof.call('POST', `/jobs/${jobId}/continue`, answer);
        }
        if (cur.phase === 'done') break;
        this.save(uid, slug, rec);
      }

      const r = cur.result || {};
      rec.steps = this.keep(uid, slug, rec.id, Array.isArray(r.steps) ? r.steps : []);
      user = await svc.user(c, rec.email).catch(() => null);
      if (!r.ok) {
        const why = explain(rec.service, r) || {};
        const detail = why.detail || String(r.detail || 'no details');
        if (r.crashed || r.outside || why.outside || !APP_FAULT.has(r.failedAt)) return finish('error', detail, { failedAt: r.failedAt });
        return finish('failed', detail, { failedAt: r.failedAt });
      }

      // The browser got through. The service's records decide.
      const step = (ok, detail) => rec.steps.push({ name: 'records', ok, detail, shot: null });
      if (!user) {
        step(false, `${svc.name} has no user ${rec.email}`);
        return finish('failed', `The browser signed up and in, but ${svc.name} has no user ${rec.email}: the app may sign people in with another service or project`, { failedAt: 'records' });
      }
      if (!user.signedInAt || user.signedInAt < t0 - 60000) {
        step(false, `${svc.name} shows the new user, but no sign-in during the test`);
        return finish('failed', `The browser looked signed in, but ${svc.name} shows no sign-in for ${rec.email} during the test`, { failedAt: 'records' });
      }
      step(true, `${svc.name} shows ${rec.email} signed up and signed in at ${new Date(user.signedInAt).toISOString().slice(11, 16)} UTC`);
      return finish('passed', `${r.confirmed ? 'Signed up, confirmed the email without an inbox, and signed in' : 'Signed up and signed in straight away'}; ${svc.name}’s records agree`, { confirmed: !!r.confirmed });
    } catch (e) {
      if (jobId) this.proof.call('POST', `/jobs/${jobId}/stop`).catch(() => {});
      return finish('error', e.message || String(e));
    } finally {
      // Never leave the test user behind.
      if (!user) user = await svc.user(c, rec.email).catch(() => null);
      if (user) {
        removed = await svc.remove(c, user).then(() => true, () => false);
        rec.removed = removed;
        this.ctx.store.updateApp(uid, slug, (s) => {
          if (s.signupProof?.latest?.id === rec.id) s.signupProof.latest.removed = removed;
        });
      }
      keys?.done({ use: 'signup-test', app: slug, by: 'sign-up test', detail: removed ? 'removed' : 'read' });
      if (['passed', 'failed'].includes(rec.status)) {
        await verifyApp(this.ctx, uid, slug, ['auth-signin'], { by: 'sign-up test' }).catch(() => {});
      }
    }
  }

  keep(uid, slug, id, steps) {
    const root = path.join(this.ctx.store.appDir(uid, slug), 'signup-proof');
    const dir = path.join(root, id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const out = steps.filter((s) => STEP_NAMES.has(s?.name)).slice(0, 10).map((s, i) => {
      let shot = null;
      if (typeof s.shot === 'string' && s.shot) {
        const buf = Buffer.from(s.shot, 'base64');
        const file = `${String(i + 1).padStart(2, '0')}-${s.name}.jpg`;
        if (buf.length <= MAX_SHOT && buf[0] === 0xff && buf[1] === 0xd8 && SHOT_FILE.test(file)) {
          fs.writeFileSync(path.join(dir, file), buf, { mode: 0o600 });
          shot = file;
        }
      }
      return { name: s.name, ok: s.ok === true, detail: String(s.detail || '').slice(0, 400), shot };
    });
    try {
      const old = fs.readdirSync(root).filter((d) => SIGNUP_ID.test(d)).map((d) => ({ d, t: fs.statSync(path.join(root, d)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const { d } of old.slice(KEEP_RUNS)) fs.rmSync(path.join(root, d), { recursive: true, force: true });
    } catch {}
    return out;
  }

  shot(uid, slug, id, file) {
    if (!SIGNUP_ID.test(id || '') || !SHOT_FILE.test(file || '')) throw new HttpError(404, 'No such screenshot');
    try {
      return fs.readFileSync(path.join(this.ctx.store.appDir(uid, slug), 'signup-proof', id, file));
    } catch {
      throw new HttpError(404, 'No such screenshot');
    }
  }
}

function publicRecord(rec, slug) {
  return {
    ...rec,
    steps: (rec.steps || []).map((s) => ({
      ...s,
      label: LABEL[s.name] || s.name,
      shot: typeof s.shot === 'string' && s.shot ? `/api/apps/${encodeURIComponent(slug)}/signup-test/${rec.id}/${s.shot}` : null,
    })),
  };
}
