import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, STUDENT, futureTrip, sameDayNow } from './helper.js';
import { setTripStatus } from '../src/services/transit.js';
import { runReminderPass, previewReminder } from '../src/services/reminders.js';
import { dayKey, pad } from '../src/util.js';

let t, s;
before(async () => {
  t = await boot();
  s = await loginAs(t.base, ...STUDENT);
});
after(async () => {
  await t.close();
});

const user = async () => await t.db.get("SELECT * FROM users WHERE email = 'student@campus.test'");
// Classes and trips are created relative to NOW, which stays inside today even when the suite runs late in the evening (QA-TST001).
const NOW = sameDayNow();
const hm = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const addClass = async (minsAhead, title = 'Anatomy', day = dayKey()) => {
  const start = NOW + minsAhead * 60000;
  return (
    await t.db.run(
      'INSERT INTO class_sessions (user_id, title, day, start, "end") VALUES (?,?,?,?,?)',
      (await user()).id,
      title,
      day,
      hm(start),
      hm(start + 3600000),
    )
  ).id;
};
const clearClasses = async () => await t.db.run('DELETE FROM class_sessions');
const clearTrips = async () =>
  await t.db.run("UPDATE trips SET status = 'cancelled' WHERE status IN ('scheduled','preparing')");

test('REM-01 preview: no timetable, then a class', async () => {
  await clearClasses();
  const none = await s.post('/api/student/reminders/preview', {});
  assert.equal(none.status, 200);
  assert.equal(none.body.empty, 'no_timetable');
  assert.equal((await new Client(t.base).post('/api/student/reminders/preview', {})).status, 401);
});

test('REM-02 recommends the latest bus that still arrives before class, labelled as an estimate', async () => {
  await clearClasses();
  await clearTrips();
  await addClass(120);
  const early = await futureTrip(t.db, '207', 20, { direction: 'to_campus', from: NOW });
  const late = await futureTrip(t.db, '204', 40, { direction: 'to_campus', from: NOW });
  const tooLate = await futureTrip(t.db, '207', 110, { direction: 'to_campus', from: NOW });
  const p = await previewReminder(t.db, await user(), NOW);
  assert.equal(p.recommendation.kind, 'bus');
  assert.equal(
    p.recommendation.trip_id,
    late.id,
    'the latest qualifying trip, not the early one or the one that arrives too late',
  );
  assert.notEqual(p.recommendation.trip_id, tooLate.id);
  assert.equal(p.recommendation.live, false);
  assert.match(p.text, /not live|مش مباشر/);
  void early;
});

test('REM-03 cancelled bus is never recommended; none available says so honestly', async () => {
  await clearClasses();
  await clearTrips();
  await addClass(30);
  const trip = await futureTrip(t.db, '207', 15, { direction: 'to_campus', from: NOW });
  await setTripStatus(t.db, trip.id, 'cancelled', null);
  await t.db.run("UPDATE users SET lang = 'en' WHERE id = ?", (await user()).id);
  const p = await previewReminder(t.db, await user(), NOW);
  assert.equal(p.recommendation.kind, 'none');
  assert.match(p.text, /No bus on your route gets you there before/);
});

test('REM-04 no saved route asks the student to set one', async () => {
  await clearClasses();
  await clearTrips();
  await addClass(60);
  await t.db.run('UPDATE users SET route_id = NULL, stop_id = NULL WHERE id = ?', (await user()).id);
  assert.equal((await previewReminder(t.db, await user(), NOW)).recommendation.kind, 'no_route');
  await t.db.run(
    "UPDATE users SET route_id = (SELECT id FROM routes WHERE code='R1'), stop_id = (SELECT stop_id FROM route_stops WHERE route_id=(SELECT id FROM routes WHERE code='R1') AND seq=3) WHERE id = ?",
    (await user()).id,
  );
});

test('REM-05 one email per class per day; opt-out and unselected days get nothing', async () => {
  await clearClasses();
  await clearTrips();
  const id = await addClass(40);
  const count = async () => (await t.db.get('SELECT COUNT(*) AS c FROM email_outbox')).c;
  const before = await count();
  await t.db.run('UPDATE users SET email_reminders = 0 WHERE id = ?', (await user()).id);
  assert.equal(await runReminderPass(t.db, NOW), 0);
  await t.db.run(
    "UPDATE users SET email_reminders = 1, email_lead_minutes = 90, email_days = 'sun,mon,tue,wed,thu,fri,sat' WHERE id = ?",
    (await user()).id,
  );
  const notToday = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].filter((d) => d !== dayKey()).join(',');
  await t.db.run('UPDATE users SET email_days = ? WHERE id = ?', notToday, (await user()).id);
  assert.equal(await runReminderPass(t.db, NOW), 0, 'today is not a selected day');
  await t.db.run("UPDATE users SET email_days = 'sun,mon,tue,wed,thu,fri,sat' WHERE id = ?", (await user()).id);
  assert.equal(await runReminderPass(t.db, NOW), 1);
  assert.equal(await runReminderPass(t.db, NOW), 0, 'dedupe');
  assert.equal(await count(), before + 1);
  assert.equal(
    (
      await t.db.get(
        "SELECT COUNT(*) AS c FROM notifications WHERE kind='reminder' AND dedupe_key LIKE ?",
        `rem:${(await user()).id}:${id}:%`,
      )
    ).c,
    1,
  );
});

test('REM-06 test email is recorded (outbox) and rate-limited to 3 per hour; profile saves days and language', async () => {
  for (let i = 0; i < 3; i++) {
    const r = await s.post('/api/student/reminders/test', {});
    assert.equal(r.status, 200);
    assert.equal(r.body.provider, 'outbox');
    assert.equal(r.body.status, 'skipped');
  }
  assert.equal((await s.post('/api/student/reminders/test', {})).status, 429);
  const ok = await s.put('/api/student/profile', { email_days: ['sun', 'tue'], lang: 'en' });
  assert.deepEqual(ok.body.user.email_days, ['sun', 'tue']);
  assert.equal((await s.put('/api/student/profile', { email_days: ['funday'] })).status, 400);
});

test('REM-07 with no class left today the preview shows the next class on a later day without inventing a bus', async () => {
  await clearClasses();
  const tomorrow = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][(new Date().getDay() + 1) % 7];
  await t.db.run(
    'INSERT INTO class_sessions (user_id, title, day, start, "end") VALUES (?,?,?,?,?)',
    (await user()).id,
    'Pharmacology',
    tomorrow,
    '09:00',
    '10:00',
  );
  await t.db.run("UPDATE users SET lang = 'en' WHERE id = ?", (await user()).id);
  const p = await previewReminder(t.db, await user());
  assert.equal(p.recommendation.kind, 'later');
  assert.equal(p.class.title, 'Pharmacology');
  assert.match(p.text, /worked out on the day/);
  assert.doesNotMatch(p.text, /Bus \d/, 'no bus is named for a day we have no live data for');
});
