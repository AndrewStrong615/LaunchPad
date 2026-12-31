// What's new: short updates the person who runs Liftoff writes for the people
// using it. Each shows once, as a pop-up on Home (cloud.js), to everyone whose
// account is older than the update.
//
//   news/<id>.json   the title, the changes (one a line) and when it went out
//
// Admins write them on the What's new page. How far someone has read is
// prefs.newsSeen on their account (lib/app.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { randomId } from './crypto.mjs';
import { HttpError } from './http.mjs';
import { readJson, writeJson } from './store.mjs';

const ID = /^nw_[a-z0-9]{6,20}$/;
const TITLE_CHARS = 80;
const TEXT_CHARS = 2000;
const LINES = 10;
// Updates in one pop-up, for someone who's been away; and in the list behind
// the What's new link.
const FRESH = 3;
const LISTED = 10;

// The form starts with this while nothing has ever been published. It's only
// a suggestion: nobody sees it until an admin publishes it.
export const starter = (assistant) => ({
  title: 'New this week',
  text: [
    'Sample report: See a full launch report for a made-up app at https://getliftoff.app/sample.',
    'Feedback: Stuck, or missing something? The Feedback button at the top goes to a real person.',
    `Liftoff Help: The chat at the foot of the page answers questions about Liftoff. ${assistant} still does the work on your code.`,
  ].join('\n'),
});

export class News {
  constructor(ctx, { now = () => Date.now() } = {}) {
    this.ctx = ctx;
    this.now = now;
    this.dir = path.join(ctx.config.dataDir, 'news');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.items = null; // every update, newest first (this server is the only writer)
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

  // What the form sent, tidied: one change a line, without list marks.
  clean(body) {
    const title = String(body?.title ?? '').replace(/\s+/g, ' ').trim();
    const lines = String(body?.text ?? '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim().replace(/^[-*•](\s+|$)/, '')).filter(Boolean);
    const text = lines.join('\n');
    if (!title) throw new HttpError(400, 'Give the update a title.');
    if (title.length > TITLE_CHARS) throw new HttpError(400, `Keep the title under ${TITLE_CHARS} characters.`);
    if (!lines.length) throw new HttpError(400, 'Write at least one change.');
    if (lines.length > LINES) throw new HttpError(400, `That’s ${lines.length} changes. Keep it to ${LINES}, so people read them.`);
    if (text.length > TEXT_CHARS) throw new HttpError(400, `Keep the changes under ${TEXT_CHARS.toLocaleString('en-US')} characters.`);
    return { title, text };
  }

  publish(body) {
    const item = { id: randomId('nw_'), at: new Date(this.now()).toISOString(), ...this.clean(body) };
    writeJson(this.file(item.id), item);
    this.all();
    this.items = [item, ...this.items.filter((x) => x.id !== item.id)];
    return item;
  }

  // Fixing a typo keeps the date, so nobody gets the pop-up twice.
  edit(id, body) {
    const item = this.all().find((x) => x.id === id);
    if (!item) throw new HttpError(404, 'That update isn’t here any more.');
    Object.assign(item, this.clean(body));
    writeJson(this.file(id), item);
  }

  remove(id) {
    if (!this.all().some((x) => x.id === id)) return;
    fs.rmSync(this.file(id), { force: true });
    this.items = this.items.filter((x) => x.id !== id);
  }

  // For this person: updates since they last looked, or since they joined.
  view(user, seen) {
    const since = [seen, user.createdAt].filter(Boolean).sort().at(-1) || '';
    return { any: this.all().length > 0, fresh: this.all().filter((x) => x.at > since).slice(0, FRESH) };
  }

  // Where newsSeen moves once they've closed the pop-up with `id` on top.
  // Never back, and never past an update that came out while it was open.
  seenAfter(id, seen) {
    const at = this.all().find((x) => x.id === id)?.at || null;
    return at && at > (seen || '') ? at : seen;
  }

  list() {
    return { items: this.all().slice(0, LISTED) };
  }

  review() {
    return { items: this.all(), starter: this.all().length ? null : starter(this.ctx.config.assistant) };
  }
}
