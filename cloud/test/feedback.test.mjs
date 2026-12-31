// Send feedback: a message from someone using Liftoff is saved for the admin,
// emailed when the server can send email, and gone with their account.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipDirectory } from '../lib/archive.mjs';
import { browserOf, placeOf } from '../lib/feedback.mjs';
import { FIXTURES, signIn, startTest } from './helpers.mjs';

const ADMIN = { LIFTOFF_ADMIN_LOGINS: 'you' };
const EMAIL = { LIFTOFF_SIGNIN_EMAIL_KEY: 're_test', LIFTOFF_SIGNIN_EMAIL_FROM: 'Liftoff <signin@liftoff.test>', LIFTOFF_LEGAL_EMAIL: 'owner@liftoff.test' };

function resend() {
  const r = { mail: [], status: 200 };
  r.fetch = async (url, opts) => {
    assert.equal(String(url), 'https://api.resend.com/emails');
    if (r.status === 200) r.mail.push(JSON.parse(opts.body));
    return new Response('{}', { status: r.status });
  };
  return r;
}
const files = (srv) => fs.readdirSync(path.join(srv.dataDir, 'feedback'));

test('feedback is saved with where the person was, and the admin reads it, marks it done and deletes it', async (t) => {
  const srv = await startTest({ env: ADMIN });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  await me.call('POST', '/api/import/zip?name=a.zip', zipDirectory(path.join(FIXTURES, 'next-saas')), { 'content-type': 'application/zip' });
  assert.deepEqual((await me.get('/api/me')).body.feedback, { unread: 0 });

  let r = await me.post('/api/feedback', {
    text: '  I pressed Verify and nothing happened.\nMy key is sk_live_51Habcdefghijklmnop  ',
    email: 'Sam@Example.com',
    where: { view: 'app', slug: 'invoicely', tab: 'checks' },
    error: 'Stripe refused sk_test_abcdefghijklmnop',
  });
  assert.equal(r.status, 200, r.text);
  assert.equal((await me.get('/api/me')).body.feedback.unread, 1);

  r = await me.get('/api/feedback');
  assert.equal(r.body.emailTo, null, 'no email without a way to send it');
  const [x] = r.body.items;
  assert.equal(x.text, 'I pressed Verify and nothing happened.\nMy key is [key removed]');
  assert.equal(x.email, 'sam@example.com');
  assert.equal(x.login, 'you');
  assert.equal(x.place, 'Invoicely, Checks tab');
  assert.equal(x.error, 'Stripe refused [key removed]');
  assert.equal(x.uid, undefined);

  r = await me.post(`/api/feedback/${x.id}`, { done: true });
  assert.equal(r.body.unread, 0);
  assert.equal(r.body.items[0].done, true);
  // Another start reads the same messages from disk.
  srv.ctx.feedback.items = null;
  assert.equal((await me.get('/api/feedback')).body.items[0].done, true);
  assert.equal((await me.post('/api/feedback/fb_nothere1', { done: true })).status, 404);
  assert.equal((await me.del(`/api/feedback/${x.id}`)).body.total, 0);
  assert.deepEqual(files(srv), []);

  // Nothing to send, a bad address, and too much.
  assert.equal((await me.post('/api/feedback', { text: '   ' })).status, 400);
  assert.match((await me.post('/api/feedback', { text: 'hi', email: 'nope' })).body.error, /email address/);
  assert.equal((await me.post('/api/feedback', { text: 'x'.repeat(4001) })).status, 400);
});

test('only admins read feedback, and nobody sends it signed out', async (t) => {
  const srv = await startTest();
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  assert.equal((await me.post('/api/feedback', { text: 'hello' })).status, 200);
  assert.equal((await me.get('/api/me')).body.feedback, null);
  const id = files(srv)[0].slice(0, -5);
  assert.equal((await me.get('/api/feedback')).status, 404);
  assert.equal((await me.post(`/api/feedback/${id}`, { done: true })).status, 404);
  assert.equal((await me.del(`/api/feedback/${id}`)).status, 404);
  const out = await fetch(`${srv.base}/api/feedback`, { method: 'POST', headers: { origin: srv.base, 'content-type': 'application/json' }, body: '{"text":"hi"}' });
  assert.equal(out.status, 401);
  assert.equal(files(srv).length, 1);

  // Deleting the account takes what they sent with it.
  assert.equal((await me.call('DELETE', '/api/me', { confirm: 'you' })).status, 200);
  assert.deepEqual(files(srv), []);
});

test('feedback is emailed to the owner, with the sender to reply to, and never fails because of it', async (t) => {
  const mail = resend();
  const srv = await startTest({ env: { ...ADMIN, ...EMAIL }, fetch: mail.fetch });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  const send = async (body) => {
    const r = await me.post('/api/feedback', body);
    await srv.ctx.feedback.telling;
    return r;
  };
  await send({ text: 'Where do I add\nmy key?', email: 'sam@example.com', where: { view: 'accounts' } });
  const [m] = mail.mail;
  assert.deepEqual(m.to, ['owner@liftoff.test']);
  assert.equal(m.reply_to, 'sam@example.com');
  assert.equal(m.subject, 'Liftoff feedback from you: Where do I add my key?');
  assert.match(m.text, /^Where do I add\nmy key\?\n[^]*Page: Accounts\n[^]*#!feedback$/);
  assert.equal(srv.ctx.signin.sentToday(), 1, 'it counts toward the day’s emails');

  await send({ text: 'no address' });
  assert.equal(mail.mail[1].reply_to, undefined);
  assert.equal((await me.get('/api/feedback')).body.emailTo, 'owner@liftoff.test');
  srv.ctx.config.feedbackEmail = 'inbox@liftoff.test';
  await send({ text: 'to the inbox' });
  assert.deepEqual(mail.mail[2].to, ['inbox@liftoff.test']);

  mail.status = 500;
  assert.equal((await send({ text: 'still saved' })).status, 200);
  assert.equal(files(srv).length, 4);
});

test('one person can’t flood it: 20 messages a day each, and at most 20 emails', async (t) => {
  const clock = { t: Date.parse('2026-12-31T10:00:00Z') };
  const mail = resend();
  const srv = await startTest({ env: { ...ADMIN, ...EMAIL }, fetch: mail.fetch, watch: { now: () => clock.t } });
  t.after(() => srv.stop());
  const fb = srv.ctx.feedback;
  const from = (id) => ({ id, login: id });
  for (let i = 0; i < 20; i++) fb.add(from('u_aaaaaa'), { text: `message ${i}` });
  assert.throws(() => fb.add(from('u_aaaaaa'), { text: 'one more' }), { status: 429 });
  fb.add(from('u_bbbbbb'), { text: 'someone else' });
  await fb.telling;
  assert.equal(mail.mail.length, 20);
  assert.equal(fb.review().total, 21);
  clock.t += 86_400_000 + 1;
  fb.add(from('u_aaaaaa'), { text: 'the next day' });
  await fb.telling;
  assert.equal(mail.mail.length, 21);
});

test('where someone was and what with, in words', () => {
  assert.equal(browserOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'), 'Chrome 140 on Mac');
  assert.equal(browserOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'), 'Safari 18 on iPhone');
  assert.equal(browserOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0'), 'Edge 140 on Windows');
  assert.equal(browserOf('node'), null);
  assert.equal(placeOf({ view: 'run' }, 'Greenrow'), 'Greenrow, a run');
  assert.equal(placeOf({ view: 'app', tab: 'toString' }, 'Greenrow'), 'Greenrow, Launch tab');
  assert.equal(placeOf({ view: 'app' }), 'App page');
  assert.equal(placeOf({ view: 'constructor' }), 'Home');
  assert.equal(placeOf(), 'Home');
});

test('the button is on every page, apart from Help and Pilot, and draws messages as text', () => {
  const read = (f) => fs.readFileSync(path.join(import.meta.dirname, '..', 'public', f), 'utf8');
  const js = read('cloud.js');
  assert.match(js, /topbarEnd:.*'Feedback'\)\)/);
  assert.match(js, /foot:.*'Send feedback'\)/);
  assert.match(js, /h\('p', \{ class: 'fb-text' \}, x\.text\)/);
  assert.match(read('help.js'), /Board\.openFeedback\?\.\(\)/);
});
