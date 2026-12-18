// The QA audit's business-rule gaps (section 5 of QA_Reports/Final_QA_Report.pdf), each replayed as its reproduction step.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, ADMIN, STUDENT, futureTrip, sameDayNow, ymd } from './helper.js';
import { createTrip } from '../src/services/transit.js';

let t, admin, student;
const NOW = sameDayNow(5 * 60); // the furthest test goes 270 min ahead
const hm = (minsAhead) => {
  const d = new Date(NOW + minsAhead * 60000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const today = () => ymd(new Date(NOW));
const bus = (n) => t.db.get('SELECT * FROM buses WHERE number = ?', n);
const route = (c) => t.db.get('SELECT * FROM routes WHERE code = ?', c);

before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  student = await loginAs(t.base, ...STUDENT);
});
after(async () => {
  await t.close();
});

test('QA-BR001 a trip cannot be scheduled on a bus that is out of service', async () => {
  const b = await bus('330'); // out of service in the seed
  const r = await admin.post('/api/admin/trips', { bus_id: b.id, route_id: b.route_id, date: today(), time: hm(30) });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'bus_out_of_service');
});

test('QA-BR003 a trip cannot depart without a driver; an unassigned trip takes the bus driver', async () => {
  const r1 = await route('R1');
  const nb = (
    await admin.post('/api/admin/buses', {
      number: 'QA-NODRV',
      plate: 'QA 001',
      capacity: 30,
      route_id: r1.id,
      status: 'waiting',
    })
  ).body.bus;
  const trip = await createTrip(t.db, { busId: nb.id, routeId: r1.id, date: today(), time: hm(20) }, null);
  assert.equal(trip.driver_id, null);
  const dep = await admin.patch(`/api/admin/trips/${trip.id}/status`, { status: 'departed' });
  assert.equal(dep.status, 409);
  assert.equal(dep.body.code, 'no_driver');
  assert.equal((await t.db.get('SELECT status FROM trips WHERE id = ?', trip.id)).status, 'scheduled');

  const b204 = await bus('204');
  const t2 = await futureTrip(t.db, '204', 25, { from: NOW });
  await t.db.run('UPDATE trips SET driver_id = NULL WHERE id = ?', t2.id);
  assert.equal((await admin.patch(`/api/admin/trips/${t2.id}/status`, { status: 'departed' })).status, 200);
  assert.equal(
    (await t.db.get('SELECT driver_id FROM trips WHERE id = ?', t2.id)).driver_id,
    b204.driver_id,
    'the bus driver is recorded on the trip',
  );
  await admin.patch(`/api/admin/trips/${t2.id}/status`, { status: 'cancelled' });
});

test('QA-BR005 a trip cannot be created on a route with no collection points', async () => {
  const empty = (await admin.post('/api/admin/routes', { code: 'QA-EMPTY', name: 'Empty' })).body.route;
  const b = await bus('207');
  const r = await admin.post('/api/admin/trips', { bus_id: b.id, route_id: empty.id, date: today(), time: hm(40) });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'route_has_no_stops');
});

test('QA-BR007 a trip cannot be dated in the past or far ahead (a typo in the year)', async () => {
  const b = await bus('207');
  const past = await admin.post('/api/admin/trips', {
    bus_id: b.id,
    route_id: b.route_id,
    date: '2020-01-01',
    time: '08:00',
  });
  assert.equal(past.status, 400);
  assert.equal(past.body.code, 'date_in_past');
  const far = await admin.post('/api/admin/trips', {
    bus_id: b.id,
    route_id: b.route_id,
    date: '2062-01-01',
    time: '08:00',
  });
  assert.equal(far.status, 400);
  assert.equal(far.body.code, 'date_too_far');
});

test('QA-BR008 the same bus cannot get two trips at the same time', async () => {
  const b = await bus('207');
  const body = { bus_id: b.id, route_id: b.route_id, date: today(), time: hm(90) };
  assert.equal((await admin.post('/api/admin/trips', body)).status, 201);
  const again = await admin.post('/api/admin/trips', { ...body, time: hm(95) });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'bus_clash');
});

test('QA-BR009 one driver cannot drive two buses at the same time (create and edit)', async () => {
  const b204 = await bus('204');
  const b311 = await bus('311');
  assert.equal(
    (await admin.post('/api/admin/trips', { bus_id: b204.id, route_id: b204.route_id, date: today(), time: hm(120) }))
      .status,
    201,
  );
  const clash = await admin.post('/api/admin/trips', {
    bus_id: b311.id,
    route_id: b311.route_id,
    driver_id: b204.driver_id,
    date: today(),
    time: hm(120),
  });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.code, 'driver_clash');
  const ok = await admin.post('/api/admin/trips', {
    bus_id: b311.id,
    route_id: b311.route_id,
    date: today(),
    time: hm(150),
  });
  assert.equal(ok.status, 201);
  const moved = await admin.patch(`/api/admin/trips/${ok.body.trip.id}`, { driver_id: b204.driver_id, time: hm(125) });
  assert.equal(moved.status, 409, 'editing a trip onto a busy driver is refused too');
});

test('QA-BR006 switching a route off warns first, then tells its students, who can still save their settings', async () => {
  const r2 = await route('R2');
  const s2 = await loginAs(t.base, 'student', 'student2@campus.test', 'Student#12345'); // student2 rides R2
  const first = await admin.put(`/api/admin/routes/${r2.id}`, { active: false });
  assert.equal(first.status, 409);
  assert.equal(first.body.code, 'route_has_students');
  assert.equal(first.body.details.students, 1);
  assert.equal((await route('R2')).active, 1, 'nothing changed without confirmation');
  const ok = await admin.put(`/api/admin/routes/${r2.id}`, { active: false, confirm: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.notified, 1);
  assert.ok(
    await t.db.get(
      "SELECT 1 AS x FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = 'student2@campus.test' AND n.title = 'Your route is no longer running'",
    ),
  );
  assert.equal((await s2.put('/api/student/profile', { walk_minutes: 9 })).status, 200, 'not locked out of settings');
  assert.equal(
    (await student.put('/api/student/profile', { route_id: r2.id, stop_id: null })).status,
    400,
    'nobody can newly pick the inactive route',
  );
  await admin.put(`/api/admin/routes/${r2.id}`, { active: true });
});

test('QA-BR002 moving a driver says which bus is left without one', async () => {
  const b118 = await bus('118');
  const spare = (
    await admin.post('/api/admin/buses', { number: 'QA-SPARE', plate: 'QA 002', capacity: 30, status: 'waiting' })
  ).body.bus;
  const r = await admin.post(`/api/admin/drivers/${b118.driver_id}/assign`, { bus_id: spare.id });
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.body.left_without_driver.map((x) => x.number),
    ['118'],
  );
  assert.ok(typeof r.body.left_without_driver[0].upcoming_trips === 'number');
});

test('QA-BR002b a driver cannot be moved while their bus, or the bus they would take, is on the road', async () => {
  const b204 = await bus('204');
  const spare = (
    await admin.post('/api/admin/buses', { number: 'QA-SPARE2', plate: 'QA-SPARE2', capacity: 30, status: 'waiting' })
  ).body.bus;
  const onRoad = await futureTrip(t.db, '204', 5);
  await t.db.run("UPDATE trips SET status = 'departed' WHERE id = ?", onRoad.id);
  try {
    const away = await admin.post(`/api/admin/drivers/${b204.driver_id}/assign`, { bus_id: spare.id });
    assert.equal(away.status, 409);
    assert.match(away.body.error, /on a trip with bus 204/);
    const other = (
      await t.db.get('SELECT id FROM drivers WHERE active = 1 AND id <> ? ORDER BY id LIMIT 1', b204.driver_id)
    ).id;
    const onto = await admin.post(`/api/admin/drivers/${other}/assign`, { bus_id: b204.id });
    assert.equal(onto.status, 409);
    assert.match(onto.body.error, /This bus is on a trip/);
    assert.equal((await bus('204')).driver_id, b204.driver_id, 'nothing changed');
  } finally {
    await t.db.run("UPDATE trips SET status = 'completed' WHERE id = ?", onRoad.id);
  }
});

test("QA-SE005 students never receive a driver's personal phone number", async () => {
  const trip = await futureTrip(t.db, '204', 200, { from: NOW });
  const v = await student.get(`/api/student/trips/${trip.id}`);
  assert.equal(v.status, 200);
  assert.ok(v.body.trip.driver?.name, 'the driver is still named');
  assert.ok(!JSON.stringify(v.body).includes('"phone"'), 'no phone field anywhere in the trip view');
  assert.ok(!JSON.stringify((await student.get('/api/student/live')).body).includes('"phone"'));
});

test('QA-D003 / QA-D005 driver phone must look like a phone and be unique, licence unique', async () => {
  const bad = await admin.post('/api/admin/drivers', { name: 'QA Bad Phone', phone: 'not-a-phone-number!!!' });
  assert.equal(bad.status, 400);
  assert.equal(
    (await admin.post('/api/admin/drivers', { name: 'QA One', phone: '+20 155 000 1111', license_no: 'QA-L-1' }))
      .status,
    201,
  );
  assert.equal(
    (await admin.post('/api/admin/drivers', { name: 'QA Two', phone: '+201550001111' })).status,
    409,
    'same number written differently',
  );
  assert.equal((await admin.post('/api/admin/drivers', { name: 'QA Three', license_no: 'qa-l-1' })).status, 409);
});

test('QA-UI044 departures nobody ran on an earlier day are closed; departed trips and today are left alone', async () => {
  const { closeMissedTrips } = await import('../src/services/transit.js');
  const b = await bus('207');
  const y = new Date(NOW - 86400000);
  const yesterday = ymd(y);
  const missed = await createTrip(t.db, { busId: b.id, routeId: b.route_id, date: yesterday, time: '07:30' }, null);
  const todays = await futureTrip(t.db, '207', 170, { from: NOW });
  assert.ok((await closeMissedTrips(t.db, today())) >= 1);
  assert.equal((await t.db.get('SELECT status FROM trips WHERE id = ?', missed.id)).status, 'cancelled');
  assert.equal((await t.db.get('SELECT status FROM trips WHERE id = ?', todays.id)).status, 'scheduled');
  assert.equal(await closeMissedTrips(t.db, today()), 0, 'idempotent');
});

test('QA-BR004 a bus may be lent to another route only when it is free there and at home; lending is recorded', async () => {
  const b = await bus('204');
  const r2 = await route('R2'); // 204 runs R1 at 07:15, 08:30, 10:00, 13:30 … Sun–Thu (standard timetable)
  const busy = await admin.post('/api/admin/schedules', {
    route_id: r2.id,
    bus_id: b.id,
    depart_time: '10:30',
    days: ['sun'],
  });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.code, 'bus_busy_elsewhere', '30 min after its own 10:00 run');
  const lent = await admin.post('/api/admin/schedules', {
    route_id: r2.id,
    bus_id: b.id,
    depart_time: '11:30',
    days: ['sun'],
  });
  assert.equal(lent.status, 201);
  assert.equal(lent.body.schedule.lent_from, 'R1');
  assert.ok(
    await t.db.get("SELECT 1 AS x FROM audit_log WHERE action = 'schedule.create' AND detail LIKE '%lent from R1%'"),
  );
  const own = (await admin.get('/api/admin/schedules')).body.schedules.find(
    (s) => s.bus_id === b.id && s.route_id === b.route_id,
  );
  assert.equal(own.lent_from, null);
  const oos = await admin.post('/api/admin/schedules', {
    route_id: r2.id,
    bus_id: (await bus('330')).id,
    depart_time: '11:30',
    days: ['sun'],
  });
  assert.equal(oos.status, 409);
  assert.equal(oos.body.code, 'bus_out_of_service');

  // one-off trips: busy on its own route within 60 min -> refused; free -> allowed and audited
  const home = await futureTrip(t.db, '207', 200, { from: NOW });
  const b207 = await bus('207');
  const clash = await admin.post('/api/admin/trips', {
    bus_id: b207.id,
    route_id: r2.id,
    date: home.service_date,
    time: hm(230),
  });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.code, 'bus_busy_elsewhere');
  const ok = await admin.post('/api/admin/trips', {
    bus_id: b207.id,
    route_id: r2.id,
    date: home.service_date,
    time: hm(270),
  });
  assert.equal(ok.status, 201);
  assert.ok(
    await t.db.get("SELECT 1 AS x FROM audit_log WHERE action = 'trip.lend' AND entity_id = ?", ok.body.trip.id),
  );
  const list = (await admin.get(`/api/admin/trips?date=${home.service_date}`)).body.trips;
  assert.equal(list.find((x) => x.id === ok.body.trip.id).lent_from, 'R1');
});

test('QA-D003 the database itself refuses a duplicate driver phone or licence', async () => {
  await t.db.run("INSERT INTO drivers (name, phone, license_no) VALUES ('DB One', '+20 122 000 7777', 'DB-LIC-7')");
  await assert.rejects(
    t.db.run("INSERT INTO drivers (name, phone) VALUES ('DB Two', '+201220007777')"),
    (e) => e.code === '23505',
  );
  await assert.rejects(
    t.db.run("INSERT INTO drivers (name, license_no) VALUES ('DB Three', 'db-lic-7')"),
    (e) => e.code === '23505',
  );
});

test('bus status: an admin chooses in/out of service; "on a trip" and "delayed" only come from real trips', async () => {
  const b = await bus('207');
  const fake = await admin.put(`/api/admin/buses/${b.id}`, { status: 'on_trip' });
  assert.equal(fake.status, 400);
  assert.equal(fake.body.code, 'status_automatic');
  assert.equal((await admin.put(`/api/admin/buses/${b.id}`, { status: 'delayed' })).status, 400);
  const back = await admin.put(`/api/admin/buses/${b.id}`, { status: 'waiting' });
  assert.equal(back.status, 200);
  assert.notEqual(back.body.bus.status, 'on_trip', 'no departed trip, so the bus is not shown as on a trip');
});

test('student home names the next bus on their route when none is due soon', async () => {
  const s2 = await loginAs(t.base, 'student', 'student2@campus.test', 'Student#12345'); // R2
  const r2 = await route('R2');
  await t.db.run(
    "UPDATE trips SET status = 'cancelled' WHERE route_id = ? AND status IN ('scheduled','preparing')",
    r2.id,
  );
  const b = await bus('118');
  const later = new Date(Date.now() + 26 * 3600000); // tomorrow, far outside the live board window
  const trip = await createTrip(
    t.db,
    { busId: b.id, routeId: r2.id, date: ymd(later), time: `${String(later.getHours()).padStart(2, '0')}:00` },
    null,
  );
  const live = (await s2.get('/api/student/live')).body;
  assert.ok(!live.trips.some((x) => x.route.id === r2.id));
  assert.equal(live.my_next?.id, trip.id);
  assert.equal(live.my_next.bus_number, '118');
});

test('Reserve lists departures hours ahead (next two service days), not only the live-board window', async () => {
  await t.db.run("UPDATE trips SET status = 'cancelled' WHERE status IN ('scheduled','preparing')");
  const b = await bus('204');
  const far = new Date(Date.now() + 6.5 * 3600000); // like 01:00 -> 07:30
  const pad = (n) => String(n).padStart(2, '0');
  const morning = await createTrip(
    t.db,
    { busId: b.id, routeId: b.route_id, date: ymd(far), time: `${pad(far.getHours())}:${pad(far.getMinutes())}` },
    null,
  );
  const live = (await student.get('/api/student/live')).body.trips;
  assert.ok(!live.some((x) => x.id === morning.id), 'outside the live board window');
  const book = await student.get('/api/student/bookable');
  assert.equal(book.status, 200);
  assert.ok(
    book.body.trips.some((x) => x.id === morning.id),
    'but open for reservation',
  );
  assert.equal((await student.post('/api/student/reservations', { trip_id: morning.id })).status, 201);
  // a departure three service days away is not listed (keeps the page short)
  const nextDay = new Date(Date.now() + 2 * 86400000);
  await createTrip(t.db, { busId: b.id, routeId: b.route_id, date: ymd(nextDay), time: '07:30' }, null); // the next service day
  const later = new Date(Date.now() + 6 * 86400000);
  const tooFar = await createTrip(t.db, { busId: b.id, routeId: b.route_id, date: ymd(later), time: '07:30' }, null);
  assert.ok(!(await student.get('/api/student/bookable')).body.trips.some((x) => x.id === tooFar.id));
});
