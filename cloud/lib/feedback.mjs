// Send feedback: what people using Liftoff tell the person who runs it. The
// Feedback button (cloud.js) is on every page. It's a message to a person, so
// it stays apart from Liftoff Help (lib/help.mjs), which answers questions,
// and from Pilot, which does the work.
//
//   feedback/<id>.json   the message, who sent it, and where they were
//
// Admins read it on the Feedback page. A new one is also emailed, through the
// Resend account that sends sign-in codes (lib/signin.mjs), to
// LIFTOFF_FEEDBACK_EMAIL or the contact address on the legal pages. An
// admin's own Slack or Discord alerts say that one came, not what it says.
import fs from 'node:fs';
import path from 'node:path';
import { randomId } from './crypto.mjs';
import { hideKeys } from './help.mjs';
import { HttpError } from './http.mjs';
import { cleanEmail } from './signin.mjs';
import { readJson, writeJson } from './store.mjs';

const ID = /^fb_[a-z0-9]{6,20}$/;
const TEXT_CHARS = 4000;
// Each person, a day: plenty for someone who's stuck, too few to flood anyone.
const PER_DAY = 20;
// Emails a day, all together. They share Resend's free 100 a day with sign-in
// codes, which matter more; past this, messages only show on the page.
const EMAILS_PER_DAY = 20;
const SHOWN = 200;
const DAY = 86_400_000;

const VIEW_WORD = { overview: 'Home', apps: 'Apps', app: 'App page', accounts: 'Accounts', add: 'Add an app', settings: 'Account settings', run: 'Run', records: 'Run records', feedback: 'Feedback', news: 'What’s new' };
const TAB_WORD = { launch: 'Launch', checks: 'Checks', report: 'Report', live: 'Live', plan: 'Plan', settings: 'Settings' };
const line = (s, n) => hideKeys(String(s ?? '')).replace(/\s+/g, ' ').trim().slice(0, n);

// "Invoicely, Checks tab": where someone was, in the words the page uses.
export function placeOf({ view, tab } = {}, app = null) {
  const at = Object.hasOwn(VIEW_WORD, view) ? VIEW_WORD[view] : 'Home';
  if (!app || !['app', 'run'].includes(view)) return at;
  return view === 'run' ? `${app}, a run` : `${app}, ${Object.hasOwn(TAB_WORD, tab) ? TAB_WORD[tab] : 'Launch'} tab`;
}

// "Safari 18 on iPhone", from what the browser calls itself.
export function browserOf(ua) {
  const s = String(ua ?? '');
  const [, name, v] = [['Edge', /Edg\w*\/(\d+)/], ['Opera', /OPR\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/], ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+).*Safari/]]
    .map(([n, re]) => [re.test(s), n, re.exec(s)?.[1]]).find(([hit]) => hit) || [];
  const on = [['iPhone', /iPhone/], ['iPad', /iPad/], ['Android', /Android/], ['Windows', /Windows/], ['Mac', /Macintosh/], ['Linux', /Linux/]].find(([, re]) => re.test(s))?.[0];
  return name ? `${name} ${v}${on ? ` on ${on}` : ''}` : on || null;
}

export class Feedback {
  constructor(ctx, { now = () => Date.now() } = {}) {
    this.ctx = ctx;
    this.now = now;
    this.dir = path.join(ctx.config.dataDir, 'feedback');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.items = null; // every message, newest first (this server is the only writer)
    this.emails = { day: null, n: 0 };
    this.telling = Promise.resolve();
  }

  all() {
    this.items ||= fs.readdirSync(this.dir).filter((f) => f.endsWith('.json') && ID.test(f.slice(0, -5)))
      .map((f) => readJson(path.join(this.dir, f))).filter((x) => x?.id)
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return this.items;
  }

  file(id) {
    return path.join(this.dir, `${id}.json`);
  }

  get unread() {
    return this.all().filter((x) => !x.done).length;
  }

  // body: { text, email, where: { view, tab }, error }. `app` is the name of
  // the app they were on, from this server's records.
  add(user, body, { app = null, browser = '' } = {}) {
    const text = hideKeys(String(body?.text ?? '')).trim();
    if (!text) throw new HttpError(400, 'Write a few words first.');
    if (text.length > TEXT_CHARS) throw new HttpError(400, `That’s over ${TEXT_CHARS.toLocaleString('en-US')} characters. Shorten it a little.`);
    const typed = String(body?.email ?? '').trim();
    const email = typed ? cleanEmail(typed) : null;
    if (typed && !email) throw new HttpError(400, 'That email address doesn’t look right. Fix it, or leave it empty.');
    const now = this.now();
    if (this.all().filter((x) => x.uid === user.id && now - Date.parse(x.at) < DAY).length >= PER_DAY) throw new HttpError(429, 'That’s a lot of feedback for one day, thank you. Send the rest tomorrow.');
    const item = {
      id: randomId('fb_'),
      at: new Date(now).toISOString(),
      uid: user.id,
      login: user.login,
      email,
      text,
      place: placeOf(body?.where, app),
      error: line(body?.error, 300) || null,
      browser: browserOf(browser),
      done: false,
    };
    writeJson(this.file(item.id), item);
    this.all().unshift(item);
    // The sender doesn't wait for the email: their message is already saved.
    this.telling = this.tell(item).catch((e) => console.error('[liftoff-cloud] feedback email:', e?.message || e));
    return item;
  }

  // ---------- telling the admin ----------

  get mailTo() {
    const { config, signin } = this.ctx;
    return signin?.email ? config.feedbackEmail || config.legal?.email || null : null;
  }

  async tell(item) {
    const link = `${this.ctx.config.publicUrl}/#!feedback`;
    this.ctx.guard?.alertAdmins(`New feedback from someone using Liftoff.\n${link}`);
    const to = this.mailTo;
    if (!to) return;
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (this.emails.day !== day) this.emails = { day, n: 0 };
    if (this.emails.n >= EMAILS_PER_DAY) return;
    this.emails.n++;
    const first = line(item.text, 60);
    await this.ctx.signin.deliver({
      to,
      subject: `Liftoff feedback from ${item.login}: ${first}${item.text.length > first.length ? '…' : ''}`,
      text: [
        item.text,
        '',
        '--',
        `From: ${item.login}${item.email ? ` (${item.email})` : ''}`,
        `Page: ${item.place}`,
        item.error ? `Last error they saw: ${item.error}` : null,
        item.browser ? `Browser: ${item.browser}` : null,
        '',
        item.email ? 'Reply to this email to answer them.' : 'They left no email address, so there’s no way to reply.',
        `All feedback: ${link}`,
      ].filter((l) => l !== null).join('\n'),
      replyTo: item.email,
    });
  }

  // ---------- the admin's page ----------

  review() {
    return {
      unread: this.unread,
      total: this.all().length,
      emailTo: this.mailTo,
      items: this.all().slice(0, SHOWN).map(({ uid, ...x }) => x),
    };
  }

  setDone(id, done) {
    const item = this.all().find((x) => x.id === id);
    if (!item) throw new HttpError(404, 'That message isn’t here any more.');
    item.done = done;
    writeJson(this.file(item.id), item);
  }

  remove(id) {
    if (!this.all().some((x) => x.id === id)) return;
    fs.rmSync(this.file(id), { force: true });
    this.items = this.items.filter((x) => x.id !== id);
  }

  // Someone deleted their account: what they sent goes with it.
  forget(uid) {
    for (const x of this.all().filter((i) => i.uid === uid)) this.remove(x.id);
  }
}
