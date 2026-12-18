import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, STUDENT } from './helper.js';
import { notify, unreadCount } from '../src/services/notifier.js';

let t, s, other, uid, otherId;
before(async () => {
  t = await boot();
  s = await loginAs(t.base, ...STUDENT);
  other = await loginAs(t.base, 'student', 'student2@campus.test', 'Student#12345');
  uid = (await t.db.get("SELECT id FROM users WHERE email = 'student@campus.test'")).id;
  otherId = (await t.db.get("SELECT id FROM users WHERE email = 'student2@campus.test'")).id;
  for (let i = 1; i <= 45; i++)
    await notify(t.db, uid, { kind: 'update', title: `M4 test ${i}`, body: 'b', key: `m4-${i}` });
  await notify(t.db, otherId, { kind: 'update', title: 'M4 other', body: 'b', key: 'm4-other' });
});
after(async () => {
  await t.close();
});

test('NOTIF-01 auth required', async () => {
  assert.equal((await new Client(t.base).get('/api/student/notifications')).status, 401);
  assert.equal((await new Client(t.base).post('/api/student/notifications/read', {})).status, 401);
});

test('NOTIF-02 pages are newest first, never overlap, and end with a null cursor', async () => {
  const seen = [];
  let before = null;
  let pages = 0;
  do {
    const r = await s.get(`/api/student/notifications?limit=20${before ? `&before=${before}` : ''}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.notifications.length <= 20);
    seen.push(...r.body.notifications.map((n) => n.id));
    before = r.body.next_before;
    pages++;
    assert.ok(pages < 10, 'cursor must terminate');
  } while (before);
  assert.equal(pages, 3);
  assert.equal(seen.length, 45);
  assert.equal(new Set(seen).size, 45, 'no notification appears twice');
  assert.deepEqual(
    seen,
    [...seen].sort((a, b) => b - a),
    'newest first',
  );
  assert.equal(
    seen.every((id) => id),
    true,
  );
});

test('NOTIF-03 the default page is 20 and limit is validated', async () => {
  const r = await s.get('/api/student/notifications');
  assert.equal(r.body.notifications.length, 20);
  assert.ok(r.body.next_before);
  assert.equal((await s.get('/api/student/notifications?limit=0')).status, 400);
  assert.equal((await s.get('/api/student/notifications?limit=51')).status, 400);
  assert.equal((await s.get('/api/student/notifications?limit=abc')).status, 400);
  assert.equal((await s.get('/api/student/notifications?before=abc')).status, 400);
  assert.equal((await s.get('/api/student/notifications?limit=50')).body.notifications.length, 45);
});

test('NOTIF-04 only my own notifications are listed', async () => {
  const mine = await s.get('/api/student/notifications?limit=50');
  assert.equal(
    mine.body.notifications.some((n) => n.title === 'M4 other'),
    false,
  );
  const theirs = await other.get('/api/student/notifications');
  assert.deepEqual(
    theirs.body.notifications.map((n) => n.title),
    ['M4 other'],
  );
  assert.equal(theirs.body.next_before, null);
});

test('NOTIF-05 mark some as read, then all; another student is never affected', async () => {
  assert.equal(await unreadCount(t.db, uid), 45);
  const first = (await s.get('/api/student/notifications?limit=3')).body.notifications.map((n) => n.id);
  const some = await s.post('/api/student/notifications/read', { ids: first });
  assert.equal(some.body.unread, 42);
  // trying to read someone else's notification id changes nothing
  const foreign = (await t.db.get('SELECT id FROM notifications WHERE user_id = ?', otherId)).id;
  assert.equal((await s.post('/api/student/notifications/read', { ids: [foreign] })).body.unread, 42);
  assert.equal((await t.db.get('SELECT read FROM notifications WHERE id = ?', foreign)).read, 0);

  const all = await s.post('/api/student/notifications/read', {});
  assert.equal(all.body.unread, 0);
  assert.equal(
    (await s.get('/api/student/notifications')).body.notifications.every((n) => n.read === true),
    true,
  );
  assert.equal(await unreadCount(t.db, otherId), 1, 'the other student still has an unread notification');
  assert.equal((await s.post('/api/student/notifications/read', { ids: ['x'] })).status, 400);
});
