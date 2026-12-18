import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, ymd } from './helper.js';
import { crowdLevel, levelOf, crowdForTrip, clearCrowdCache } from '../src/services/crowd.js';
import { tripView } from '../src/services/transit.js';
import { localToIso } from '../src/util.js';

let t;
before(async () => {
  t = await boot();
});
after(async () => {
  await t.close();
});

const route = () => t.db.get("SELECT * FROM routes WHERE code = 'R1'");
const bus = (n = '207') => t.db.get('SELECT * FROM buses WHERE number = ?', n);
const uid = async () => (await t.db.get("SELECT id FROM users WHERE email = 'student@campus.test'")).id;
const dayBefore = (date, days) => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() - days);
  return ymd(d);
};

/** A trip inserted directly (independent of M2's createTrip). `time` is Cairo local. */
async function addTrip(date, time, { status = 'completed', busNumber = '207' } = {}) {
  const b = await bus(busNumber);
  return t.db.get(
    "INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, status, source) VALUES (?,?,?,?,?,'manual') RETURNING *",
    b.id,
    (await route()).id,
    date,
    localToIso(date, time),
    status,
  );
}
/** a completed trip `weeks` weeks before `ref`, same weekday, with `pct` of the seats booked */
async function history(time, weeks, pct, ref = ymd()) {
  const trip = await addTrip(dayBefore(ref, weeks * 7), time);
  const n = Math.round(((await bus()).capacity * pct) / 100);
  const u = await uid();
  for (let i = 0; i < n; i++)
    await t.db.run("INSERT INTO reservations (user_id, trip_id, status) VALUES (?,?, 'completed')", u, trip.id);
  return trip;
}

test('CROWD-01 level thresholds at the edges (39 / 40 / 75 / 76 %)', () => {
  assert.equal(levelOf(39), 'low');
  assert.equal(levelOf(40), 'medium');
  assert.equal(levelOf(75), 'medium');
  assert.equal(levelOf(76), 'high');
});

test('CROWD-02 fewer than 3 samples returns null; 3 or more give a level, the sample count and the typical percentage', async () => {
  await history('08:00', 1, 90);
  await history('08:00', 2, 90);
  const wd = new Date().getDay();
  assert.equal(await crowdLevel(t.db, (await route()).id, wd, '08:00'), null);
  await history('08:00', 3, 90);
  const c = await crowdLevel(t.db, (await route()).id, wd, '08:00');
  assert.equal(c.level, 'high');
  assert.equal(c.samples, 3);
  assert.ok(c.typical_pct >= 88 && c.typical_pct <= 92);
  assert.equal(await crowdLevel(t.db, (await route()).id, wd, '08:30'), null, 'a different time never mixes in');
  assert.equal(await crowdLevel(t.db, (await route()).id, (wd + 1) % 7, '08:00'), null, 'nor a different weekday');
});

test('CROWD-03 trips older than 8 weeks are ignored', async () => {
  await history('13:00', 9, 90);
  await history('13:00', 10, 90);
  await history('13:00', 11, 90);
  assert.equal(await crowdLevel(t.db, (await route()).id, new Date().getDay(), '13:00'), null);
});

test('CROWD-05 day and week boundaries use the Cairo day: a 00:15 departure, exactly 8 weeks back still counts', async () => {
  const ref = '2031-06-10'; // Tuesday; at 00:30 Cairo time the UTC date is still Monday
  const now = new Date(localToIso(ref, '00:30')).getTime();
  assert.notEqual(new Date(now).toISOString().slice(0, 10), ref, 'fixture: the UTC date lags the Cairo date');
  for (const w of [6, 7, 8]) await history('00:15', w, 50, ref);
  const c = await crowdLevel(t.db, (await route()).id, 2, '00:15', now);
  assert.equal(c?.samples, 3, 'grouped by Cairo weekday and Cairo time, 8 weeks back included');
  assert.equal(await crowdLevel(t.db, (await route()).id, 1, '22:15', now), null, 'never by the UTC weekday/time');
  await history('00:45', 7, 50, ref);
  await history('00:45', 8, 50, ref);
  await history('00:45', 9, 50, ref);
  assert.equal(
    await crowdLevel(t.db, (await route()).id, 2, '00:45', now),
    null,
    '9 weeks back is outside the 8-week window',
  );
});

test('CROWD-04 a quieter departure within 90 minutes is suggested; reservations stay the source of truth', async () => {
  await history('09:00', 1, 20);
  await history('09:00', 2, 20);
  await history('09:00', 3, 20);
  const today = ymd();
  const busy = await addTrip(today, '08:00', { status: 'scheduled' });
  const quiet = await addTrip(today, '09:00', { status: 'scheduled', busNumber: '204' });
  clearCrowdCache(t.db);
  const c = await crowdForTrip(t.db, busy);
  assert.equal(c.level, 'high');
  assert.equal(c.quieter_alternative.time, '09:00');
  assert.equal(c.quieter_alternative.level, 'low');
  assert.equal(c.quieter_alternative.trip_id, quiet.id);
  assert.equal((await crowdForTrip(t.db, quiet)).quieter_alternative, null, 'nothing quieter than low');
});

test('CROWD-06 tripView carries the crowd level', async () => {
  const busy = await t.db.get(
    "SELECT * FROM trips WHERE service_date = ? AND status = 'scheduled' ORDER BY scheduled_departure LIMIT 1",
    ymd(),
  );
  const view = await tripView(t.db, busy.id);
  assert.equal(view.crowd.level, 'high');
  assert.equal(typeof view.seats.reserved, 'number', 'the live booked numbers are still reported separately');
});
