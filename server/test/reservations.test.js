import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT, futureTrip } from './helper.js';
import { setTripStatus } from '../src/services/transit.js';

let t, admin, s1, s2, s3;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  s1 = await loginAs(t.base, ...STUDENT);
  s2 = await loginAs(t.base, 'student', 'student2@campus.test', 'Student#12345');
  s3 = await loginAs(t.base, 'student', 'student3@campus.test', 'Student#12345');
});
after(async () => {
  await t.close();
});

const seatsOf = async (db, tripId) =>
  (await db.get("SELECT COUNT(*) AS c FROM reservations WHERE trip_id=? AND status='confirmed'", tripId)).c;

test('the last seat goes to exactly one of two simultaneous students', async () => {
  await t.db.run("UPDATE buses SET capacity = 1 WHERE number = '204'");
  const trip = await futureTrip(t.db, '204');
  const [a, b] = await Promise.all([
    s1.post('/api/student/reservations', { trip_id: trip.id }),
    s3.post('/api/student/reservations', { trip_id: trip.id }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  assert.equal(await seatsOf(t.db, trip.id), 1);
});

test('duplicate reservation by the same student is refused', async () => {
  const trip = await futureTrip(t.db, '207', 40);
  assert.equal((await s1.post('/api/student/reservations', { trip_id: trip.id })).status, 201);
  const again = await s1.post('/api/student/reservations', { trip_id: trip.id });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'duplicate');
});

test('a student cannot hold seats on two different buses at the same time', async () => {
  const a = await futureTrip(t.db, '207', 90);
  const b = await futureTrip(t.db, '156', 90);
  const c = await futureTrip(t.db, '156', 120);
  // Simultaneous requests for two buses at the same time: exactly one wins.
  const [x, y] = await Promise.all([
    s2.post('/api/student/reservations', { trip_id: a.id }),
    s2.post('/api/student/reservations', { trip_id: b.id }),
  ]);
  assert.deepEqual([x.status, y.status].sort(), [201, 409]);
  const lost = x.status === 409 ? x : y;
  assert.equal(lost.body.code, 'time_clash');
  // A different departure time is fine, and cancelling the first frees the slot.
  assert.equal((await s2.post('/api/student/reservations', { trip_id: c.id })).status, 201);
  const won = x.status === 201 ? x : y;
  assert.equal((await s2.del(`/api/student/reservations/${won.body.reservation.id}`)).status, 200);
  const loserTrip = x.status === 409 ? a : b;
  assert.equal((await s2.post('/api/student/reservations', { trip_id: loserTrip.id })).status, 201);
});

test('cancelling a reservation releases the seat for someone else', async () => {
  await t.db.run("UPDATE buses SET capacity = 1 WHERE number = '118'");
  const trip = await futureTrip(t.db, '118');
  const first = await s2.post('/api/student/reservations', { trip_id: trip.id });
  assert.equal(first.status, 201);
  assert.equal((await s3.post('/api/student/reservations', { trip_id: trip.id })).status, 409);
  assert.equal((await s2.del(`/api/student/reservations/${first.body.reservation.id}`)).status, 200);
  assert.equal(await seatsOf(t.db, trip.id), 0);
  assert.equal((await s3.post('/api/student/reservations', { trip_id: trip.id })).status, 201);
});

test("a student cannot cancel someone else's reservation", async () => {
  const trip = await futureTrip(t.db, '156', 50);
  const r = await s2.post('/api/student/reservations', { trip_id: trip.id });
  assert.equal(r.status, 201);
  assert.equal((await s1.del(`/api/student/reservations/${r.body.reservation.id}`)).status, 404);
  assert.equal(await seatsOf(t.db, trip.id), 1);
});

test('outside-route seats can be switched off or limited by the admin', async () => {
  const trip = await futureTrip(t.db, '311', 60); // R2 trip; student1 is assigned to R1 => outside route
  assert.equal((await admin.patch(`/api/admin/trips/${trip.id}`, { allow_outside: false })).status, 200);
  assert.equal((await s1.post('/api/student/reservations', { trip_id: trip.id })).status, 403);
  assert.equal(
    (await admin.patch(`/api/admin/trips/${trip.id}`, { allow_outside: true, outside_limit: 1 })).status,
    200,
  );
  const ok = await s1.post('/api/student/reservations', { trip_id: trip.id });
  assert.equal(ok.status, 201);
  assert.equal(
    (await t.db.get('SELECT outside_route FROM reservations WHERE id = ?', ok.body.reservation.id)).outside_route,
    1,
  );
  assert.equal((await s3.post('/api/student/reservations', { trip_id: trip.id })).status, 409); // limit reached
  // a student assigned to R2 is not outside-route and is not blocked by the limit
  assert.equal((await s2.post('/api/student/reservations', { trip_id: trip.id })).status, 201);
});

test('reservations close once the bus has left, and cancelled trips refuse seats', async () => {
  const trip = await futureTrip(t.db, '204', 90);
  await setTripStatus(t.db, trip.id, 'departed', null);
  assert.equal((await s2.post('/api/student/reservations', { trip_id: trip.id })).status, 409);
  const trip2 = await futureTrip(t.db, '207', 100);
  await setTripStatus(t.db, trip2.id, 'cancelled', null);
  assert.equal((await s2.post('/api/student/reservations', { trip_id: trip2.id })).status, 409);
});

test('reservations refuse out-of-service buses and inactive routes', async () => {
  const trip = await futureTrip(t.db, '204', 170);
  try {
    await t.db.run("UPDATE buses SET status = 'out_of_service' WHERE number = '204'");
    const busResponse = await s1.post('/api/student/reservations', { trip_id: trip.id });
    assert.equal(busResponse.status, 409);
    assert.equal(busResponse.body.code, 'out_of_service');

    await t.db.run("UPDATE buses SET status = 'active' WHERE number = '204'");
    await t.db.run("UPDATE routes SET active = 0 WHERE code = 'R1'");
    const routeResponse = await s1.post('/api/student/reservations', { trip_id: trip.id });
    assert.equal(routeResponse.status, 409);
    assert.match(routeResponse.body.error, /route is not active/i);
  } finally {
    await t.db.run("UPDATE buses SET status = 'active' WHERE number = '204'");
    await t.db.run("UPDATE routes SET active = 1 WHERE code = 'R1'");
  }
});

test('a student cannot cancel a reservation after the trip has departed', async () => {
  const trip = await futureTrip(t.db, '207', 210);
  const reserved = await s3.post('/api/student/reservations', { trip_id: trip.id });
  assert.equal(reserved.status, 201);

  await setTripStatus(t.db, trip.id, 'departed', null);
  const cancelled = await s3.del(`/api/student/reservations/${reserved.body.reservation.id}`);
  assert.equal(cancelled.status, 409);
  assert.match(cancelled.body.error, /bus has already left/i);
  assert.equal(
    (await t.db.get('SELECT status FROM reservations WHERE id = ?', reserved.body.reservation.id)).status,
    'confirmed',
  );
});

test('collection point must belong to the trip route', async () => {
  const trip = await futureTrip(t.db, '156', 70); // R3
  const r1stop = (
    await t.db.get(
      "SELECT stop_id AS id FROM route_stops rs JOIN routes r ON r.id = rs.route_id WHERE r.code='R1' LIMIT 1",
    )
  ).id;
  assert.equal((await s3.post('/api/student/reservations', { trip_id: trip.id, stop_id: r1stop })).status, 400);
});

test('admin reservation override cannot exceed physical capacity', async () => {
  await t.db.run("UPDATE buses SET capacity = 2 WHERE number = '204'");
  const trip = await futureTrip(t.db, '204', 120);
  // Keep this test focused on bus capacity, not another test's same-time reservations.
  await t.db.run(
    'DELETE FROM reservations WHERE trip_id IN (SELECT id FROM trips WHERE scheduled_departure = ?)',
    trip.scheduled_departure,
  );
  const students = (await admin.get('/api/admin/students')).body.students;
  const [a, b, c] = students;
  assert.equal((await admin.post('/api/admin/reservations', { user_id: a.id, trip_id: trip.id })).status, 201);
  assert.equal((await admin.post('/api/admin/reservations', { user_id: b.id, trip_id: trip.id })).status, 201);
  const over = await admin.post('/api/admin/reservations', { user_id: c.id, trip_id: trip.id });
  assert.equal(over.status, 409);
  assert.equal(over.body.code, 'full');
  // admin cancel frees a seat and notifies the student
  const list = (await admin.get(`/api/admin/reservations?trip_id=${trip.id}`)).body.reservations;
  assert.equal((await admin.del(`/api/admin/reservations/${list[0].id}`)).status, 200);
  assert.equal(await seatsOf(t.db, trip.id), 1);
  assert.ok(await t.db.get("SELECT 1 AS x FROM notifications WHERE kind='reservation' AND title LIKE '%cancelled%'"));
});

test('capacity cannot be lowered below seats already reserved', async () => {
  const trip = await futureTrip(t.db, '207', 130);
  const busId = (await t.db.get("SELECT id FROM buses WHERE number='207'")).id;
  await s1.post('/api/student/reservations', { trip_id: trip.id });
  await s2.post('/api/student/reservations', { trip_id: trip.id });
  const res = await admin.put(`/api/admin/buses/${busId}`, { capacity: 1 });
  assert.equal(res.status, 409);
});

test('trip cancellation releases every seat and tells affected students', async () => {
  const trip = await futureTrip(t.db, '156', 140);
  await s1.post('/api/student/reservations', { trip_id: trip.id });
  assert.equal((await admin.patch(`/api/admin/trips/${trip.id}/status`, { status: 'cancelled' })).status, 200);
  assert.equal(await seatsOf(t.db, trip.id), 0);
  const notes = (await s1.get('/api/student/notifications')).body.notifications;
  assert.ok(notes.some((n) => /cancelled/i.test(n.title)));
});
