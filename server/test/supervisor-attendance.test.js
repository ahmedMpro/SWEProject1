// BUS_SUPERVISOR attendance and headcount (docs/BUS_SUPERVISOR_PLAN.md §2.2, §5.2).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, ADMIN, SUPERVISOR, ymd } from './helper.js';

let t, sup, admin;
const bus = (n) => t.db.get('SELECT * FROM buses WHERE number = ?', n);
const trip = async (number, status, { date = ymd() } = {}) => {
  const b = await bus(number);
  if (['preparing', 'departed'].includes(status))
    await t.db.run(
      "UPDATE trips SET status = 'completed', completed_at = now() WHERE bus_id = ? AND status IN ('preparing','departed')",
      b.id,
    );
  return (
    await t.db.run(
      'INSERT INTO trips (bus_id, route_id, driver_id, service_date, scheduled_departure, status) VALUES (?,?,?,?,?,?)',
      b.id,
      b.route_id,
      b.driver_id,
      date,
      new Date().toISOString(),
      status,
    )
  ).id;
};
const students = () => t.db.all("SELECT id FROM users WHERE role = 'student' ORDER BY id");
const seat = async (tripId, userId, status = 'confirmed') =>
  (await t.db.run('INSERT INTO reservations (user_id, trip_id, status) VALUES (?,?,?)', userId, tripId, status)).id;
const mark = (tripId, rid, status) => sup.patch(`/api/supervisor/trips/${tripId}/reservations/${rid}`, { status });

before(async () => {
  t = await boot();
  sup = await loginAs(t.base, ...SUPERVISOR);
  admin = await loginAs(t.base, ...ADMIN);
});
after(async () => {
  await t.close();
});

test('SUP-ATT-01 manifest lists names and student numbers, never emails', async () => {
  const id = await trip('204', 'preparing');
  const [s1, s2] = await students();
  await seat(id, s1.id);
  await seat(id, s2.id);
  const r = await sup.get(`/api/supervisor/trips/${id}/manifest`);
  assert.equal(r.status, 200);
  assert.equal(r.body.reservations.length, 2);
  assert.equal(r.body.summary.expected, 2);
  assert.equal(r.body.can_mark, true);
  for (const x of r.body.reservations) {
    assert.ok(x.student_name);
    assert.equal(x.student_email, undefined);
    assert.equal(x.email, undefined);
  }
});

test('SUP-ATT-02 boarded, no-show and undo; seat counts do not move when a student boards', async () => {
  const id = await trip('204', 'departed');
  const [s1, s2] = await students();
  const r1 = await seat(id, s1.id);
  const r2 = await seat(id, s2.id);
  const before = (await sup.get(`/api/supervisor/trips/${id}`)).body.trip.seats.reserved;
  assert.equal((await mark(id, r1, 'completed')).body.reservation.status, 'completed');
  assert.equal((await mark(id, r1, 'completed')).status, 200, 'a double click is harmless');
  assert.equal(
    (await sup.get(`/api/supervisor/trips/${id}`)).body.trip.seats.reserved,
    before,
    'a boarded student still holds the seat',
  );
  assert.equal((await mark(id, r2, 'no_show')).body.reservation.status, 'no_show');
  const row = await t.db.get('SELECT * FROM reservations WHERE id = ?', r1);
  assert.ok(row.checked_by && row.checked_at);
  assert.equal((await mark(id, r2, 'confirmed')).body.reservation.status, 'confirmed', 'undo');
  assert.equal((await t.db.get('SELECT checked_at FROM reservations WHERE id = ?', r2)).checked_at, null);
  assert.ok((await t.db.all("SELECT 1 AS x FROM audit_log WHERE action = 'reservation.attendance'")).length >= 3);
  assert.equal((await mark(id, r1, 'cancelled')).status, 400);
});

test('SUP-ATT-03 attendance is closed for a scheduled, future or cancelled-seat case', async () => {
  const [s1] = await students();
  const sched = await trip('207', 'scheduled');
  const r = await seat(sched, s1.id);
  assert.equal((await mark(sched, r, 'completed')).status, 409);
  const tomorrow = new Date(Date.now() + 86400000);
  const later = await trip('207', 'scheduled', { date: ymd(tomorrow) });
  const r2 = await seat(later, s1.id);
  await t.db.run("UPDATE trips SET status = 'preparing' WHERE id = ?", later);
  assert.equal((await mark(later, r2, 'completed')).status, 409, 'not today');
  await t.db.run("UPDATE trips SET status = 'scheduled' WHERE id = ?", later);
  const live = await trip('207', 'preparing');
  const r3 = await seat(live, s1.id, 'cancelled');
  assert.equal((await mark(live, r3, 'completed')).status, 409);
  assert.equal((await mark(live, 999999, 'completed')).status, 404);
});

test('SUP-ATT-04 concurrent marks and an admin cancel end in exactly one state, never a 500', async () => {
  const id = await trip('204', 'preparing');
  const [, , s3] = await students();
  const rid = await seat(id, s3.id);
  const results = await Promise.all([
    mark(id, rid, 'completed'),
    mark(id, rid, 'no_show'),
    admin.del(`/api/admin/reservations/${rid}`),
  ]);
  for (const r of results) assert.ok(r.status < 500, `status ${r.status}`);
  const final = (await t.db.get('SELECT status FROM reservations WHERE id = ?', rid)).status;
  assert.ok(['completed', 'no_show', 'cancelled'].includes(final));
});

test('SUP-ATT-05 headcount: validated, capped, stored', async () => {
  const id = await trip('204', 'departed');
  assert.equal((await sup.put(`/api/supervisor/trips/${id}/headcount`, { count: -1 })).status, 400);
  assert.equal(
    (await sup.put(`/api/supervisor/trips/${id}/headcount`, { count: 500 })).status,
    400,
    'above twice the capacity',
  );
  const r = await sup.put(`/api/supervisor/trips/${id}/headcount`, { count: 31 });
  assert.equal(r.status, 200);
  assert.equal(r.body.trip.observed_headcount, 31);
  assert.ok(await t.db.get("SELECT 1 AS x FROM audit_log WHERE action = 'trip.headcount'"));
});
