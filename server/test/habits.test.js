import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, STUDENT, ymd } from './helper.js';
import { findPatterns, suggestionsFor } from '../src/services/habits.js';
import { localToIso } from '../src/util.js';

let t, s;
before(async () => {
  t = await boot();
  s = await loginAs(t.base, ...STUDENT);
});
after(async () => {
  await t.close();
});

const user = () => t.db.get("SELECT * FROM users WHERE email = 'student@campus.test'");
const route = () => t.db.get("SELECT * FROM routes WHERE code = 'R1'");
const busId = async () => (await t.db.get("SELECT id FROM buses WHERE number = '207'")).id;
const dayBefore = (date, days) => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() - days);
  return ymd(d);
};
const past = (weeksAgo) => dayBefore(ymd(), weeksAgo * 7);

/** A completed trip at `time` (Cairo local) on `date`, inserted directly (independent of M2's createTrip). */
async function addTrip(date, time, status = 'completed') {
  return t.db.get(
    "INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, status, direction, source) VALUES (?,?,?,?,?,'to_campus','manual') RETURNING *",
    await busId(),
    (await route()).id,
    date,
    localToIso(date, time),
    status,
  );
}
/** a past completed reservation for the student, `weeksAgo` weeks before `ref` (a Cairo date) */
async function took(weeksAgo, time, ref = ymd(), userId) {
  const trip = await addTrip(dayBefore(ref, weeksAgo * 7), time);
  await t.db.run(
    "INSERT INTO reservations (user_id, trip_id, status) VALUES (?,?, 'completed')",
    userId ?? (await user()).id,
    trip.id,
  );
}
const clear = async () => {
  await t.db.run('DELETE FROM reservations');
  await t.db.run('DELETE FROM trips');
  await t.db.run('DELETE FROM suppressed_patterns');
};

test('PERS-01 a pattern needs 3 occurrences; 2 is not enough', async () => {
  await clear();
  await took(1, '07:45');
  await took(2, '07:45');
  assert.equal((await findPatterns(t.db, (await user()).id)).length, 0);
  await took(3, '07:45');
  const p = await findPatterns(t.db, (await user()).id);
  assert.equal(p.length, 1);
  assert.equal(p[0].count, 3);
  assert.equal(p[0].time, '07:45');
});

test('PERS-02 times within +-10 minutes group together; further apart do not', async () => {
  await clear();
  await took(1, '07:45');
  await took(2, '07:50');
  await took(3, '07:55');
  assert.equal((await findPatterns(t.db, (await user()).id)).length, 1);
  await clear();
  await took(1, '07:45');
  await took(2, '08:00');
  await took(3, '08:30');
  assert.equal((await findPatterns(t.db, (await user()).id)).length, 0);
});

test('PERS-05 day boundary: a 00:20 departure counts on its Cairo day and time, not the UTC one (22:20 the day before)', async () => {
  await clear();
  const ref = '2031-06-10'; // a Tuesday; "now" is 00:30 Cairo time, which is still Monday in UTC
  const now = new Date(localToIso(ref, '00:30')).getTime();
  assert.notEqual(new Date(now).toISOString().slice(0, 10), ref, 'fixture: the UTC date lags the Cairo date');
  for (const w of [1, 2, 3]) await took(w, '00:20', ref);
  const p = await findPatterns(t.db, (await user()).id, now);
  assert.equal(p.length, 1);
  assert.equal(p[0].time, '00:20');
  assert.equal(p[0].weekday, 2, 'Tuesday in Cairo');
  // a trip later today (Cairo) is not history yet
  await took(0, '07:00', ref);
  assert.equal((await findPatterns(t.db, (await user()).id, now))[0].count, 3);
});

test('PERS-06 week boundary: exactly 4 weeks back is inside the window, 5 weeks back is not', async () => {
  await clear();
  const ref = '2031-06-10';
  const now = new Date(localToIso(ref, '00:30')).getTime();
  await took(2, '08:00', ref);
  await took(3, '08:00', ref);
  await took(4, '08:00', ref);
  assert.equal((await findPatterns(t.db, (await user()).id, now))[0]?.count, 3, '4 weeks back is counted');
  await clear();
  await took(2, '08:00', ref);
  await took(3, '08:00', ref);
  await took(5, '08:00', ref);
  assert.equal((await findPatterns(t.db, (await user()).id, now)).length, 0, '5 weeks back is outside');
});

test("PERS-03 suggestion appears for today's matching upcoming trip with its reason; suppression and the setting hide it", async () => {
  await clear();
  const d = new Date(Date.now() + 30 * 60000);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (ymd(d) !== ymd()) return; // too close to midnight
  await took(1, time);
  await took(2, time);
  await took(3, time);
  const today = await addTrip(ymd(), time, 'scheduled');
  const r = await s.get('/api/student/suggestions');
  assert.equal(r.status, 200);
  assert.equal(r.body.enabled, true);
  assert.equal(r.body.items.length, 1);
  assert.equal(r.body.items[0].trip.id, today.id);
  assert.match(r.body.items[0].reason, /3 of the last 4/);
  assert.equal((await s.post('/api/student/suggestions/suppress', { pattern_key: r.body.items[0].key })).status, 200);
  assert.equal((await s.get('/api/student/suggestions')).body.items.length, 0, 'suppressed pattern is hidden');
});

test('PERS-04 student isolation and auth; a new student sees nothing', async () => {
  assert.equal((await new Client(t.base).get('/api/student/suggestions')).status, 401);
  assert.equal((await s.post('/api/student/suggestions/suppress', { pattern_key: '' })).status, 400);
  const u2 = await t.db.get("SELECT * FROM users WHERE email = 'student2@campus.test'");
  assert.deepEqual(await findPatterns(t.db, u2.id), [], 'no history, no filler');
  // suggestionsFor returns early (before touching the live board) when there are no patterns
  assert.deepEqual((await suggestionsFor(t.db, u2)).items, []);
});
