// Student issue reports are a conversation, and "resolved" needs BOTH the transport team and the student.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, ADMIN, STUDENT } from './helper.js';

let t, admin, s1, s2;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  s1 = await loginAs(t.base, ...STUDENT);
  s2 = await loginAs(t.base, 'student', 'student2@campus.test', 'Student#12345');
});
after(async () => {
  await t.close();
});

const newReport = async (text = 'The bus air conditioning was broken this morning.') =>
  (await s1.post('/api/student/issues', { category: 'bus', description: text })).body.issue.id;
const mine = async (id) => (await s1.get('/api/student/issues')).body.issues.find((i) => i.id === id);
const review = (id, body) => admin.patch(`/api/admin/issues/${id}`, body);
const openCount = async () => (await admin.get('/api/admin/overview')).body.open_issues;

test('the student can reply to the admin, and both messages are in the thread on both sides', async () => {
  const id = await newReport();
  assert.equal((await review(id, { status: 'in_review', admin_note: 'Which bus was it?' })).status, 200);
  assert.deepEqual(
    (await mine(id)).messages.map((m) => [m.sender, m.body]),
    [['admin', 'Which bus was it?']],
  );
  const r = await s1.post(`/api/student/issues/${id}/messages`, { body: 'Bus 118, the 08:00 trip.' });
  assert.equal(r.status, 201);
  assert.deepEqual(
    r.body.issue.messages.map((m) => m.sender),
    ['admin', 'student'],
  );
  assert.equal(r.body.issue.waiting_for, 'admin');
  const row = (await admin.get('/api/admin/issues?status=in_review')).body.issues.find((i) => i.id === id);
  assert.deepEqual(
    row.messages.map((m) => m.body),
    ['Which bus was it?', 'Bus 118, the 08:00 trip.'],
  );
  assert.equal(row.admin_note, 'Which bus was it?'); // admin_note keeps mirroring the latest admin reply
  // the admins are told about the student's reply, the student about the admin's
  assert.ok(
    await t.db.get(
      "SELECT 1 AS x FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.role = 'admin' AND n.title = 'A student replied to their report'",
    ),
  );
  assert.ok((await s1.get('/api/student/notifications')).body.notifications.some((n) => /Which bus/.test(n.body)));
});

test('a reply is validated, belongs to the student, and is rate limited', async () => {
  const id = await newReport();
  assert.equal((await s1.post(`/api/student/issues/${id}/messages`, { body: '   ' })).status, 400);
  assert.equal((await s1.post(`/api/student/issues/${id}/messages`, { body: 'x'.repeat(501) })).status, 400);
  assert.equal((await s1.post(`/api/student/issues/${id}/messages`, {})).status, 400);
  assert.equal((await s2.post(`/api/student/issues/${id}/messages`, { body: 'Not my report' })).status, 404); // someone else's report
  assert.equal((await s2.post(`/api/student/issues/${id}/resolve`)).status, 404);
  assert.equal((await s1.post('/api/student/issues/999999/messages', { body: 'Nobody here' })).status, 404);
  assert.equal((await t.db.get('SELECT COUNT(*) AS c FROM issue_messages WHERE issue_id = ?', id)).c, 0);
  await t.db.run(
    "INSERT INTO issue_messages (issue_id, sender, body) SELECT ?, 'student', 'filler' FROM generate_series(1, 30)",
    id,
  );
  assert.equal((await s1.post(`/api/student/issues/${id}/messages`, { body: 'One too many' })).status, 429);
  await t.db.run("DELETE FROM issue_messages WHERE issue_id = ? AND body = 'filler'", id); // the hourly cap is per student: do not starve the later tests
});

test('resolved needs both sides: admin first, then the student', async () => {
  const id = await newReport();
  const before = await openCount();
  const a = (await review(id, { status: 'resolved', admin_note: 'Serviced the unit.' })).body.issue;
  assert.equal(a.status, 'in_review'); // not closed yet
  assert.equal(a.admin_resolved, true);
  assert.equal(a.waiting_for, 'student');
  assert.ok(
    (await s1.get('/api/student/notifications')).body.notifications.some((x) =>
      /marked your report as resolved/.test(x.title),
    ),
    'the student is asked to confirm',
  );
  assert.equal(await openCount(), before - 1, 'a report waiting only for the student is not open work for the admins');
  const done = (await s1.post(`/api/student/issues/${id}/resolve`)).body.issue;
  assert.equal(done.status, 'resolved');
  assert.equal(done.waiting_for, null);
});

test('resolved needs both sides: student first, then the admin', async () => {
  const id = await newReport();
  const s = (await s1.post(`/api/student/issues/${id}/resolve`)).body.issue;
  assert.equal(s.status, 'open');
  assert.equal(s.student_resolved, true);
  assert.equal(s.waiting_for, 'admin');
  assert.equal((await s1.post(`/api/student/issues/${id}/resolve`)).status, 200); // pressing it twice changes nothing
  // the admin sending only a reply does not close it, and does not undo the student's flag
  const noted = (await review(id, { admin_note: 'Looking into it.' })).body.issue;
  assert.equal(noted.status, 'open');
  assert.equal(noted.student_resolved, true);
  const closed = (await review(id, { status: 'resolved' })).body.issue;
  assert.equal(closed.status, 'resolved');
  assert.equal(closed.waiting_for, null);
  assert.ok(
    (await s1.get('/api/student/notifications')).body.notifications.some((n) => n.title === 'Your report was resolved'),
  );
});

test('a student reply reopens a report the admin had flagged as resolved', async () => {
  const id = await newReport();
  await review(id, { status: 'resolved' });
  const r = (await s1.post(`/api/student/issues/${id}/messages`, { body: 'It is still not fixed.' })).body.issue;
  assert.equal(r.admin_resolved, false);
  assert.equal(r.student_resolved, false);
  assert.equal(r.status, 'in_review');
  assert.equal(r.waiting_for, 'admin');
  assert.equal((await review(id, { status: 'resolved' })).body.issue.status, 'in_review'); // the student has to confirm again
});

test('once resolved by both the thread is locked; only the admin can reopen it', async () => {
  const id = await newReport();
  await review(id, { status: 'resolved' });
  await s1.post(`/api/student/issues/${id}/resolve`);
  assert.equal((await mine(id)).status, 'resolved');
  const late = await s1.post(`/api/student/issues/${id}/messages`, { body: 'One more thing' });
  assert.equal(late.status, 409);
  assert.equal(late.body.code, 'issue_closed');
  assert.equal((await s1.post(`/api/student/issues/${id}/resolve`)).status, 409);
  assert.equal((await review(id, { status: 'resolved', admin_note: 'Anything else?' })).status, 409); // reply without reopening
  const re = await review(id, { status: 'in_review', admin_note: 'Reopened: the student wrote again by phone.' });
  assert.equal(re.status, 200);
  assert.equal(re.body.issue.admin_resolved, false);
  assert.equal(re.body.issue.student_resolved, false);
  assert.equal((await s1.post(`/api/student/issues/${id}/messages`, { body: 'Thanks for reopening' })).status, 201);
});

test('a dismissed report is closed to the student too', async () => {
  const id = await newReport();
  await review(id, { status: 'dismissed', admin_note: 'Not something we can change.' });
  assert.equal((await s1.post(`/api/student/issues/${id}/messages`, { body: 'Please reconsider' })).status, 409);
  assert.equal((await mine(id)).waiting_for, null);
});

test('the admin cannot post an invalid status or a reply that is too long', async () => {
  const id = await newReport();
  assert.equal((await review(id, { status: 'done' })).status, 400);
  assert.equal((await review(id, { admin_note: 'x'.repeat(501) })).status, 400);
});
