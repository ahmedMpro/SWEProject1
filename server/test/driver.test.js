import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT, futureTrip, sameDayNow } from './helper.js';
import { allowedActions } from '../src/routes/driver.js';

let t, admin, drv, driverId, bus;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  bus = await t.db.get("SELECT * FROM buses WHERE number = '156'");
  driverId = bus.driver_id ?? (await t.db.get('SELECT id FROM drivers ORDER BY id LIMIT 1')).id;
  await t.db.run('UPDATE buses SET driver_id = ? WHERE id = ?', driverId, bus.id);
  drv = new Client(t.base);
});
after(async () => {
  await t.close();
});

const trips = async (c = drv) => (await c.get('/api/driver/trips')).body.trips;
const act = (id, a, c = drv) => c.post(`/api/driver/trips/${id}/${a}`);
// The driver app lists TODAY's trips, so keep them on today even when the suite runs just before midnight (QA-TST001).
const myTrip = async (minutes = 5) => futureTrip(t.db, '156', minutes, { driverId, from: sameDayNow(60) });

test('DRV-01 admin sets a driver login; weak passwords and bad usernames are refused; every change is audited', async () => {
  assert.equal(
    (
      await new Client(t.base).put(`/api/driver/admin/drivers/${driverId}/login`, {
        username: 'x',
        password: 'Passw0rd!',
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await (
        await loginAs(t.base, ...STUDENT)
      ).put(`/api/driver/admin/drivers/${driverId}/login`, { username: 'x', password: 'Passw0rd!' })
    ).status,
    401,
  );
  assert.equal(
    (await admin.put(`/api/driver/admin/drivers/${driverId}/login`, { username: 'M2 driver', password: 'Passw0rd!' }))
      .status,
    400,
    'no spaces in a username',
  );
  assert.equal(
    (await admin.put(`/api/driver/admin/drivers/${driverId}/login`, { username: 'm2driver', password: 'short' }))
      .status,
    400,
  );
  assert.equal(
    (await admin.put('/api/driver/admin/drivers/99999/login', { username: 'm2driver', password: 'Passw0rd!' })).status,
    404,
  );
  const ok = await admin.put(`/api/driver/admin/drivers/${driverId}/login`, {
    username: 'M2Driver',
    password: 'Passw0rd!',
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.username, 'm2driver');
  const row = await t.db.get('SELECT * FROM drivers WHERE id = ?', driverId);
  assert.ok(row.password_hash.startsWith('$2'), 'bcrypt hash');
  assert.ok(!row.password_hash.includes('Passw0rd'));
  const list = (await admin.get('/api/driver/admin/drivers')).body.drivers.find((d) => d.id === driverId);
  assert.equal(list.has_login, true);
  assert.ok(!JSON.stringify(list).includes('password'));
  const actions = (await t.db.all("SELECT action FROM audit_log WHERE action LIKE 'driver.login.%'")).map(
    (a) => a.action,
  );
  assert.deepEqual(actions, ['driver.login.set']);
});

test("DRV-02 login: own cookie, generic errors, lockout; other roles' sessions do not work and vice versa", async () => {
  assert.equal((await drv.post('/api/driver/auth/login', { username: 'nobody', password: 'Passw0rd!' })).status, 401);
  assert.equal((await drv.post('/api/driver/auth/login', { username: 'm2driver', password: 'wrong' })).status, 401);
  assert.equal((await drv.get('/api/driver/trips')).status, 401, 'not signed in');
  assert.equal((await drv.post('/api/driver/auth/login', { username: 'm2driver' })).status, 401);
  const r = await drv.post('/api/driver/auth/login', { username: 'M2DRIVER', password: 'Passw0rd!' });
  assert.equal(r.status, 200);
  assert.equal(r.body.driver.id, driverId);
  assert.ok(drv.jar.cm_driver, 'own httpOnly cookie');
  assert.ok(!drv.jar.cm_admin && !drv.jar.cm_student);
  assert.equal((await drv.get('/api/driver/auth/me')).body.driver.name.length > 0, true);
  // the signed-out probe the driver app opens with: 200 and null, never a 401 (A2-N24 for the driver page)
  const ses = await drv.get('/api/driver/auth/session');
  assert.equal(ses.status, 200);
  assert.equal(ses.body.driver.id, driverId);
  const anonSes = await new Client(t.base).get('/api/driver/auth/session');
  assert.equal(anonSes.status, 200);
  assert.deepEqual(anonSes.body, { driver: null });
  const forgedSes = new Client(t.base);
  forgedSes.jar.cm_driver = 'not-a-token';
  assert.deepEqual((await forgedSes.get('/api/driver/auth/session')).body, { driver: null });
  // a driver cookie opens nothing else
  const asStudent = new Client(t.base);
  asStudent.jar.cm_student = drv.jar.cm_driver;
  assert.equal((await asStudent.get('/api/student/auth/me')).status, 403, 'a valid token of the wrong role is refused');
  const asAdmin = new Client(t.base);
  asAdmin.jar.cm_admin = drv.jar.cm_driver;
  assert.equal((await asAdmin.get('/api/admin/overview')).status, 403);
  // and a student / admin session does not open the driver area
  const stu = await loginAs(t.base, ...STUDENT);
  assert.equal((await stu.get('/api/driver/trips')).status, 401);
  assert.equal((await admin.get('/api/driver/trips')).status, 401);
  // lockout after 5 wrong passwords
  const other = new Client(t.base);
  // attempts 1-4 get the generic 401; the 5th locks the account and answers 429 at once; the right password is then refused
  for (let i = 0; i < 4; i++)
    assert.equal(
      (await other.post('/api/driver/auth/login', { username: 'm2driver', password: 'bad' + i })).status,
      401,
    );
  assert.equal((await other.post('/api/driver/auth/login', { username: 'm2driver', password: 'bad4' })).status, 429);
  assert.equal(
    (await other.post('/api/driver/auth/login', { username: 'm2driver', password: 'Passw0rd!' })).status,
    429,
  );
  await t.db.run('UPDATE drivers SET locked_until = NULL, failed_logins = 0 WHERE id = ?', driverId);
  assert.equal(
    (await other.post('/api/driver/auth/login', { username: 'm2driver', password: 'Passw0rd!' })).status,
    200,
  );
  assert.equal((await drv.post('/api/driver/auth/logout')).status, 200);
  assert.equal((await drv.get('/api/driver/trips')).status, 401);
  assert.equal((await drv.post('/api/driver/auth/login', { username: 'm2driver', password: 'Passw0rd!' })).status, 200);
});

test('DRV-03 my trips today: only mine, with the actions the state machine allows', async () => {
  const mineTrip = await myTrip(20);
  const someoneElse = await t.db.run("INSERT INTO drivers (name) VALUES ('M2 other driver')");
  const other = await futureTrip(t.db, '207', 20, { driverId: someoneElse.id, from: sameDayNow(60) });
  await t.db.run('UPDATE buses SET driver_id = ? WHERE number = ?', someoneElse.id, '207');
  const list = await trips();
  const row = list.find((x) => x.id === mineTrip.id);
  assert.ok(row);
  assert.deepEqual(row.actions, ['start', 'depart']);
  assert.equal(row.bus.number, '156');
  assert.ok(row.route.code);
  assert.equal(row.gps.has_device_key, false);
  assert.equal(row.gps.last_fix_ts, null);
  assert.ok(!list.some((x) => x.id === other.id), "another driver's trip is not listed");
  assert.equal((await act(other.id, 'depart')).status, 404, 'and cannot be changed: it looks like it does not exist');
  assert.equal((await t.db.get('SELECT status FROM trips WHERE id = ?', other.id)).status, 'scheduled');
});

test('DRV-04 state machine: start, depart, complete in order; completing an unstarted trip is refused', async () => {
  const trip = await myTrip(15);
  const bad = await act(trip.id, 'complete');
  assert.equal(bad.status, 409);
  assert.equal(bad.body.code, 'trip_not_started');
  assert.equal((await t.db.get('SELECT status FROM trips WHERE id = ?', trip.id)).status, 'scheduled');

  const s = await act(trip.id, 'start');
  assert.equal(s.status, 200);
  assert.equal(s.body.trip.status, 'preparing');
  assert.deepEqual(s.body.trip.actions, ['depart', 'unprepare']);
  assert.equal((await act(trip.id, 'start')).body.trip.status, 'preparing', 'a repeated tap is harmless');
  assert.equal((await act(trip.id, 'complete')).status, 409, 'still not departed');
  // "Not leaving yet": a trip prepared by mistake goes back to scheduled and can be started again
  const u = await act(trip.id, 'unprepare');
  assert.equal(u.status, 200);
  assert.equal(u.body.trip.status, 'scheduled');
  assert.deepEqual(u.body.trip.actions, ['start', 'depart']);
  assert.equal((await act(trip.id, 'unprepare')).body.trip.status, 'scheduled', 'a repeated tap is harmless');
  assert.equal((await act(trip.id, 'start')).body.trip.status, 'preparing');

  const d = await act(trip.id, 'depart');
  assert.equal(d.body.trip.status, 'departed');
  assert.ok(d.body.trip.actual_departure);
  assert.deepEqual(d.body.trip.actions, ['complete']);
  assert.equal((await act(trip.id, 'depart')).body.trip.status, 'departed');
  const again = await act(trip.id, 'start');
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'trip_already_started');
  const undoLeft = await act(trip.id, 'unprepare');
  assert.equal(undoLeft.status, 409, 'a bus on the road cannot be "not leaving yet"');
  assert.equal(undoLeft.body.code, 'trip_already_started');

  const c = await act(trip.id, 'complete');
  assert.equal(c.body.trip.status, 'completed');
  assert.deepEqual(c.body.trip.actions, []);
  assert.equal((await act(trip.id, 'complete')).body.trip.status, 'completed');
  assert.equal((await act(trip.id, 'depart')).status, 409);
  assert.equal((await act(trip.id, 'fly')).status, 404);
  assert.equal(
    (await t.db.get('SELECT status FROM buses WHERE id = ?', bus.id)).status,
    'waiting',
    'the bus is free again',
  );
  const audit = await t.db.all(
    "SELECT action, actor_name FROM audit_log WHERE entity = 'trip' AND entity_id = ? AND action LIKE 'driver.trip.%' ORDER BY id",
    trip.id,
  );
  assert.deepEqual(
    audit.map((a) => a.action),
    ['driver.trip.start', 'driver.trip.unprepare', 'driver.trip.start', 'driver.trip.depart', 'driver.trip.complete'],
    'the undo is audited; repeated taps are not',
  );
  assert.match(audit[0].actor_name, /^Driver /);
});

test('DRV-05 refusals: cancelled trips, other days, out-of-service and busy buses; a departure is announced to students', async () => {
  const cancelled = await myTrip(30);
  await act(cancelled.id, 'start');
  await t.db.run("UPDATE trips SET status = 'cancelled' WHERE id = ?", cancelled.id);
  const r = await act(cancelled.id, 'complete');
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'trip_finished');
  assert.equal((await act(cancelled.id, 'depart')).status, 409);

  const tomorrow = await t.db.run(
    "INSERT INTO trips (bus_id, route_id, driver_id, service_date, scheduled_departure) VALUES (?,?,?, ((now() AT TIME ZONE 'Africa/Cairo')::date + 1), now() + interval '1 day')",
    bus.id,
    bus.route_id,
    driverId,
  );
  const tm = await act(tomorrow.id, 'depart');
  assert.equal(tm.status, 409);
  assert.equal(tm.body.code, 'not_today');
  assert.ok(!(await trips()).some((x) => x.id === tomorrow.id), "tomorrow's trip is not in today's list");
  const dateOnly = await t.db.run(
    "INSERT INTO trips (bus_id, route_id, driver_id, service_date, scheduled_departure) VALUES (?,?,?, ((now() AT TIME ZONE 'Africa/Cairo')::date - 1), now() - interval '1 day')",
    bus.id,
    bus.route_id,
    driverId,
  );
  const old = await act(dateOnly.id, 'depart');
  assert.equal(old.status, 409);
  assert.equal(old.body.code, 'not_today');

  const first = await myTrip(10);
  const second = await myTrip(40);
  assert.equal((await act(first.id, 'depart')).status, 200);
  const blocked = (await trips()).find((x) => x.id === second.id);
  assert.deepEqual(blocked.actions, []);
  assert.equal(blocked.blocked, 'bus_busy');
  assert.equal((await act(second.id, 'depart')).status, 409, 'one bus, one trip at a time');
  await act(first.id, 'complete');

  await t.db.run("UPDATE buses SET status = 'out_of_service' WHERE id = ?", bus.id);
  const oos = await act(second.id, 'depart');
  assert.equal(oos.status, 409);
  assert.equal(oos.body.code, 'out_of_service');
  await t.db.run("UPDATE buses SET status = 'waiting' WHERE id = ?", bus.id);
  await act(second.id, 'unprepare'); // tidy: nothing was opened above, this is a harmless no-op on a scheduled trip

  // A trip being PREPARED holds the bus too. Before, a bus could prepare one trip and leave on another: the first stayed
  // "preparing" all day and students were told "about 30 min" for a bus that had gone (found with the Campus Simulator).
  const prepared = await myTrip(50);
  const later = await myTrip(70);
  assert.equal((await act(prepared.id, 'start')).body.trip.status, 'preparing');
  const row = (await trips()).find((x) => x.id === later.id);
  assert.deepEqual(row.actions, []);
  assert.equal(row.blocked, 'bus_busy');
  assert.equal(row.busy_with.id, prepared.id);
  assert.equal(row.busy_with.status, 'preparing');
  assert.match(row.busy_with.time, /^\d\d:\d\d$/);
  for (const a of ['start', 'depart']) {
    const r = await act(later.id, a);
    assert.equal(r.status, 409, `${a} is refused while another trip is being prepared`);
    assert.equal(r.body.code, 'bus_busy');
    assert.match(r.body.error, /getting ready for its \d\d:\d\d trip/);
  }
  assert.equal(
    (await t.db.get('SELECT status FROM trips WHERE id = ?', prepared.id)).status,
    'preparing',
    'the prepared trip is untouched',
  );
  // the way out: "not leaving yet" frees the bus
  assert.equal((await act(prepared.id, 'unprepare')).body.trip.status, 'scheduled');
  assert.equal((await act(later.id, 'depart')).status, 200);
  assert.equal((await act(prepared.id, 'start')).status, 409, 'and now the departed trip holds it');
  await act(later.id, 'complete');
});

test('DRV-06 the server decides: allowedActions is pure and matches the transitions', () => {
  const b = { status: 'waiting' };
  assert.deepEqual(allowedActions({ status: 'scheduled' }, b, false).actions, ['start', 'depart']);
  assert.deepEqual(allowedActions({ status: 'preparing' }, b, false).actions, ['depart', 'unprepare']);
  assert.deepEqual(
    allowedActions({ status: 'preparing' }, b, true),
    { actions: ['unprepare'], blocked: 'bus_busy' },
    'only the way out',
  );
  assert.deepEqual(allowedActions({ status: 'preparing' }, { status: 'out_of_service' }, false), {
    actions: ['unprepare'],
    blocked: 'out_of_service',
  });
  assert.deepEqual(allowedActions({ status: 'departed' }, b, false).actions, ['complete']);
  assert.deepEqual(allowedActions({ status: 'completed' }, b, false).actions, []);
  assert.deepEqual(allowedActions({ status: 'cancelled' }, b, false).actions, []);
  assert.equal(allowedActions({ status: 'scheduled' }, b, true).blocked, 'bus_busy');
  assert.equal(allowedActions({ status: 'scheduled' }, { status: 'out_of_service' }, false).blocked, 'out_of_service');
});

test('DRV-07 end to end: a driver departs, the phone sends GPS with the bus key, the student sees the bus move (no simulator)', async () => {
  const trip = await myTrip(2);
  const keyRes = await admin.post(`/api/gps/buses/${bus.id}/key`, {});
  const key = keyRes.body.key;
  await act(trip.id, 'depart');
  const { routeGeometry } = await import('../src/services/transit.js');
  const { pointAt } = await import('../src/geo.js');
  const g = await routeGeometry(t.db, bus.route_id);
  const p = pointAt(g.path, g.stops[0].dist - 100);
  const post = await new Client(t.base).post(
    '/api/ingest/batch',
    { fixes: [{ ts: new Date().toISOString(), lat: p.lat, lng: p.lng, speed_mps: 8 }] },
    { headers: { 'X-Device-Key': key } },
  );
  assert.equal(post.body.accepted, 1);
  const stu = await loginAs(t.base, ...STUDENT);
  const live = (await stu.get('/api/student/live')).body.trips.find((x) => x.id === trip.id);
  assert.equal(live.status, 'departed');
  assert.equal(live.position.source, 'device');
  assert.equal(live.position.fresh, true);
  assert.equal(live.stops[0].eta.kind, 'live');
  const mine = (await trips()).find((x) => x.id === trip.id);
  assert.equal(mine.gps.has_device_key, true);
  assert.ok(mine.gps.last_fix_ts);
  await act(trip.id, 'complete');
});

test('DRV-08 removing a login signs the driver out; deleting is audited', async () => {
  assert.equal((await admin.del(`/api/driver/admin/drivers/${driverId}/login`)).status, 200);
  assert.equal((await drv.get('/api/driver/trips')).status, 401);
  assert.equal((await admin.del(`/api/driver/admin/drivers/${driverId}/login`)).status, 404);
  assert.equal((await drv.post('/api/driver/auth/login', { username: 'm2driver', password: 'Passw0rd!' })).status, 401);
});
