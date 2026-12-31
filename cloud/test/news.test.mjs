// What's new: an admin's update shows once to each person who was already here
// when it came out, and only admins write them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { signIn, startTest } from './helpers.mjs';

const ADMIN = { LIFTOFF_ADMIN_LOGINS: 'you' };
const fresh = async (me) => (await me.get('/api/me')).body.news.fresh.map((x) => x.title);

test('an update shows until it is closed, and a fixed typo does not show it again', async (t) => {
  const clock = { t: Date.now() + 1000 };
  const srv = await startTest({ env: ADMIN, watch: { now: () => clock.t } });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  assert.deepEqual((await me.get('/api/me')).body.news, { any: false, fresh: [] });
  // The suggestion is only for the form.
  assert.match((await me.get('/api/news/all')).body.starter.text, /^Sample report: /);

  let r = await me.post('/api/news', { title: '  First  one ', text: '- Reports: shorter\n\n  * Faster scans  ' });
  assert.equal(r.status, 200);
  const first = r.body.items[0];
  assert.equal(first.title, 'First one');
  assert.equal(first.text, 'Reports: shorter\nFaster scans');
  assert.equal(r.body.starter, null);
  assert.deepEqual(await fresh(me), ['First one']);

  // One published while the pop-up is open is still new after it's closed.
  clock.t += 1000;
  const second = (await me.post('/api/news', { title: 'Second', text: 'More' })).body.items[0];
  assert.equal((await me.post('/api/news/seen', { id: first.id })).status, 200);
  assert.deepEqual(await fresh(me), ['Second']);
  await me.post('/api/news/seen', { id: second.id });
  assert.deepEqual(await fresh(me), []);
  // Never back: an older one, or one that's gone.
  await me.post('/api/news/seen', { id: first.id });
  await me.post('/api/news/seen', { id: 'nw_nothere1' });
  assert.deepEqual(await fresh(me), []);

  // Other settings don't forget it.
  await me.post('/api/me/prefs', { theme: 'dark' });
  assert.deepEqual(await fresh(me), []);
  assert.equal((await me.get('/api/me')).body.prefs.theme, 'dark');

  assert.equal((await me.post(`/api/news/${second.id}`, { title: 'Second, fixed', text: 'More' })).body.items[0].title, 'Second, fixed');
  assert.deepEqual(await fresh(me), []);
  // It's all still there after a restart.
  srv.ctx.news.items = null;
  assert.deepEqual((await me.get('/api/news')).body.items.map((x) => x.title), ['Second, fixed', 'First one']);
  assert.equal((await me.del(`/api/news/${second.id}`)).body.items.length, 1);
  assert.equal((await me.post(`/api/news/${second.id}`, { title: 'a', text: 'b' })).status, 404);
});

test('new accounts skip what came out before them, and a long absence shows the latest three', async (t) => {
  const srv = await startTest({ env: ADMIN });
  t.after(() => srv.stop());
  const { news } = srv.ctx;
  for (const [i, at] of ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01'].entries()) {
    news.now = () => Date.parse(at);
    news.publish({ title: `n${i}`, text: 'x' });
  }
  const titles = (user, seen) => news.view(user, seen).fresh.map((x) => x.title);
  assert.deepEqual(titles({ createdAt: '2026-03-15T00:00:00.000Z' }, null), ['n3']);
  assert.deepEqual(titles({ createdAt: '2026-05-01T00:00:00.000Z' }, null), []);
  assert.deepEqual(titles({ createdAt: '2025-01-01T00:00:00.000Z' }, null), ['n3', 'n2', 'n1']);
});

test('only admins write updates; anyone signed in can read them', async (t) => {
  const srv = await startTest({ env: { LIFTOFF_ADMIN_LOGINS: 'someone-else' } });
  t.after(() => srv.stop());
  const me = await signIn(srv.base);
  const { id } = srv.ctx.news.publish({ title: 'Hello', text: 'x' });
  assert.equal((await me.post('/api/news', { title: 'a', text: 'b' })).status, 404);
  assert.equal((await me.post(`/api/news/${id}`, { title: 'a', text: 'b' })).status, 404);
  assert.equal((await me.del(`/api/news/${id}`)).status, 404);
  assert.equal((await me.get('/api/news/all')).status, 404);
  assert.deepEqual((await me.get('/api/news')).body.items.map((x) => x.title), ['Hello']);
  assert.equal((await fetch(`${srv.base}/api/news`)).status, 401);
});

test('an update needs a title and a few short changes', async (t) => {
  const srv = await startTest({ env: ADMIN });
  t.after(() => srv.stop());
  for (const bad of [{ text: 'x' }, { title: 'x' }, { title: 'x', text: ' \n- \n' }, { title: 'x'.repeat(81), text: 'x' }, { title: 'x', text: 'x\n'.repeat(11) }, { title: 'x', text: 'x'.repeat(2001) }]) {
    assert.throws(() => srv.ctx.news.publish(bad), { status: 400 }, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(srv.ctx.news.all().length, 0);
});
