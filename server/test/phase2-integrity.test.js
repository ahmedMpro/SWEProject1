// Final Phase II audit (Dec 2026): business-rule integrity under concurrency, and the gaps the audit found between checks
// that run at different moments (sign-in counters, a driver on two buses, capacity vs reservations, deactivation, bookable
// window, sessions after a credential change, the "next bus" recommendation). Every test here was first run against the
// unmodified code to see it fail (QA_Reports/Final_Phase_II_Audit/Logs/), then the fix was made.
//
// IDs: P2-AUTH-*  (6.1)  P2-DRV-* (6.2)  P2-CAP-* (6.3)  P2-DEACT-* (6.4)  P2-ASSIGN-* (6.5)  P2-BOOK-* (6.6)
//      P2-SESS-* (6.7)  P2-NEXT-* (6.8)  P2-RACE-* (6.9)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { boot, loginAs, Client, ADMIN, STUDENT, futureTrip, sameDayNow, createTrip, ymd } from './helper.js';
import { config } from '../src/config.js';
import { login, hashPassword } from '../src/services/auth.js';
import { setTripStatus } from '../src/services/transit.js';
import { reserve } from '../src/services/reservations.js';
import { nextDepartureOnRoute, bookableTrips } from '../src/services/board.js';
import { requestPasswordReset } from '../src/services/passwordReset.js';
import { chatContext } from '../src/services/chat.js';
import { settleNotifications } from '../src/services/notifier.js';
import { localHhmm } from '../src/util.js';

let t, admin, seedFleet;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  seedFleet = await t.db.all('SELECT id, driver_id, capacity, status FROM buses ORDER BY id');
});
/** Put every seeded bus back as it was (drivers first cleared: one driver per bus is a unique index, migration 414). */
async function restoreFleet() {
  await t.db.run('UPDATE buses SET driver_id = NULL');
  for (const b of seedFleet)
    await t.db.run(
      'UPDATE buses SET driver_id = ?, capacity = ?, status = ? WHERE id = ?',
      b.driver_id,
      b.capacity,
      b.status,
      b.id,
    );
}
after(async () => {
  await t.close();
});

const PW = 'Student#12345';
let seq = 0;
const routeId = async (code) => (await t.db.get('SELECT id FROM routes WHERE code = ?', code)).id;
const busOf = (number) => t.db.get('SELECT * FROM buses WHERE number = ?', number);
async function mkUser({ role = 'student', route = 'R1' } = {}) {
  const email = `p2-${role}-${++seq}@campus.test`;
  const id = (
    await t.db.run(
      'INSERT INTO users (role, email, name, password_hash, route_id) VALUES (?,?,?,?,?)',
      role,
      email,
      `P2 ${role} ${seq}`,
      hashPassword(PW),
      role === 'student' && route ? await routeId(route) : null,
    )
  ).id;
  return { id, email };
}
async function mkDriver({ login: withLogin = false } = {}) {
  const n = ++seq;
  const id = (
    await t.db.run(
      'INSERT INTO drivers (name, phone, license_no, active) VALUES (?,?,?,1)',
      `P2 Driver ${n}`,
      `+20 100 000 ${String(n).padStart(4, '0')}`,
      `P2-L-${n}`,
    )
  ).id;
  const username = `p2drv${n}`;
  if (withLogin)
    assert.equal(
      (await admin.put(`/api/driver/admin/drivers/${id}/login`, { username, password: 'Drive#12345' })).status,
      200,
    );
  return { id, username };
}
const isoAgo = (min) => new Date(Date.now() - min * 60000);
const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
/** A trip at an exact instant (minute precision) on a bus, on the bus's own route unless `routeId` is given. */
async function tripAtInstant(busNumber, at, opts = {}) {
  const bus = await busOf(busNumber);
  return createTrip(
    t.db,
    { busId: bus.id, routeId: bus.route_id, date: ymd(at), time: hm(at), source: 'manual', ...opts },
    null,
  );
}
async function tripOn(busNumber, daysAhead, time, opts = {}) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + daysAhead);
  const bus = await busOf(busNumber);
  return createTrip(
    t.db,
    { busId: bus.id, routeId: bus.route_id, date: ymd(d), time, source: 'manual', ...opts },
    null,
  );
}
const rejects = async (p) => {
  try {
    await p;
    return null;
  } catch (e) {
    return e;
  }
};
const seats = async (tripId) =>
  Number(
    (await t.db.get("SELECT COUNT(*) AS c FROM reservations WHERE trip_id = ? AND status = 'confirmed'", tripId)).c,
  );
const count = (arr, v) => arr.filter((x) => x === v).length;
/** Close every open trip so a test starts with idle buses and drivers (no data is deleted). */
const closeOpenTrips = () =>
  t.db.run(
    "UPDATE trips SET status = 'cancelled', completed_at = now() WHERE status IN ('scheduled','preparing','departed')",
  );

// ---------------------------------------------------------------- 6.1 failed sign-in counter under concurrency
test('P2-AUTH-01 student: 8 simultaneous wrong passwords count as 8 failures; the account locks exactly once', async () => {
  const u = await mkUser();
  const c = new Client(t.base);
  const out = await Promise.all(
    Array.from({ length: 8 }, () => c.post('/api/student/auth/login', { email: u.email, password: 'Wrong#12345' })),
  );
  const st = out.map((r) => r.status);
  assert.equal(count(st, 200), 0);
  assert.equal(count(st, 401), 4, `first four are plain failures, got ${st}`);
  assert.equal(count(st, 429), 4, `the 5th locks, the rest are refused as locked, got ${st}`);
  const row = await t.db.get('SELECT failed_logins, locked_until FROM users WHERE id = ?', u.id);
  assert.ok(row.locked_until && new Date(row.locked_until) > new Date(), 'locked');
  assert.equal(
    (await c.post('/api/student/auth/login', { email: u.email, password: PW })).status,
    429,
    'the right password waits for the lock',
  );
});

test('P2-AUTH-02 admin: the same counter rule holds for administrator sign-in', async () => {
  const u = await mkUser({ role: 'admin' });
  const c = new Client(t.base);
  const out = await Promise.all(
    Array.from({ length: 8 }, () => c.post('/api/admin/auth/login', { email: u.email, password: 'Wrong#12345' })),
  );
  const st = out.map((r) => r.status);
  assert.equal(count(st, 401), 4, `got ${st}`);
  assert.equal(count(st, 429), 4, `got ${st}`);
  assert.equal((await c.post('/api/admin/auth/login', { email: u.email, password: PW })).status, 429);
});

test('P2-AUTH-03 driver: the same counter rule holds for driver sign-in', async () => {
  const d = await mkDriver({ login: true });
  const c = new Client(t.base);
  const out = await Promise.all(
    Array.from({ length: 8 }, () =>
      c.post('/api/driver/auth/login', { username: d.username, password: 'Wrong#12345' }),
    ),
  );
  const st = out.map((r) => r.status);
  assert.equal(count(st, 401), 4, `got ${st}`);
  assert.equal(count(st, 429), 4, `got ${st}`);
  const row = await t.db.get('SELECT locked_until FROM drivers WHERE id = ?', d.id);
  assert.ok(row.locked_until && new Date(row.locked_until) > new Date());
  assert.equal((await c.post('/api/driver/auth/login', { username: d.username, password: 'Drive#12345' })).status, 429);
});

test('P2-AUTH-04 a correct password racing the locking 5th wrong one never undoes the lock it was told about', async () => {
  const u = await mkUser();
  for (let i = 0; i < 12; i++) {
    await t.db.run('UPDATE users SET failed_logins = 4, locked_until = NULL WHERE id = ?', u.id);
    const [wrong, right] = await Promise.allSettled([
      login(t.db, 'student', u.email, 'Wrong#12345'),
      login(t.db, 'student', u.email, PW),
    ]);
    const row = await t.db.get('SELECT locked_until FROM users WHERE id = ?', u.id);
    const locked = row.locked_until && new Date(row.locked_until) > new Date();
    const wrongLocked = wrong.status === 'rejected' && wrong.reason.status === 429;
    if (wrongLocked) {
      assert.ok(locked, `round ${i}: the attempt was told "locked" but the account is not locked`);
      assert.equal(right.status, 'rejected', `round ${i}: signed in although the account had just been locked`);
      assert.equal(right.reason.status, 429);
    } else {
      assert.equal(right.status, 'fulfilled', `round ${i}`);
      assert.ok(!locked, `round ${i}`);
    }
  }
});

test('P2-AUTH-05 driver: a correct password racing the locking wrong one never clears the lock', async () => {
  for (let i = 0; i < 6; i++) {
    // a fresh account each round: the per-account rate limiter (10 refused attempts / 15 min) would otherwise answer 429 itself
    const d = await mkDriver({ login: true });
    await t.db.run('UPDATE drivers SET failed_logins = 4, locked_until = NULL WHERE id = ?', d.id);
    const [wrong, right] = await Promise.all([
      new Client(t.base).post('/api/driver/auth/login', { username: d.username, password: 'Wrong#12345' }),
      new Client(t.base).post('/api/driver/auth/login', { username: d.username, password: 'Drive#12345' }),
    ]);
    const row = await t.db.get('SELECT locked_until FROM drivers WHERE id = ?', d.id);
    const locked = row.locked_until && new Date(row.locked_until) > new Date();
    if (wrong.status === 429) {
      assert.ok(locked, `round ${i}: told "locked" but not locked`);
      assert.equal(right.status, 429, `round ${i}: signed in through a fresh lock`);
    } else {
      assert.equal(right.status, 200, `round ${i}`);
    }
  }
});

// ---------------------------------------------------------------- 6.2 one driver, one open trip
test('P2-DRV-01 a driver who is on the road with one bus cannot prepare or depart a trip of another bus', async () => {
  await closeOpenTrips();
  const x = (await busOf('204')).driver_id;
  const from = sameDayNow(120);
  const a = await futureTrip(t.db, '204', 10, { from }); // x drives it as bus 204's driver
  const b = await futureTrip(t.db, '207', 40, { from, driverId: x }); // and was also picked by hand for a bus 207 trip
  await setTripStatus(t.db, a.id, 'departed', null);
  const e1 = await rejects(setTripStatus(t.db, b.id, 'departed', null));
  assert.equal(e1?.status, 409, 'depart refused');
  assert.equal(e1.code, 'driver_busy');
  const e2 = await rejects(setTripStatus(t.db, b.id, 'preparing', null));
  assert.equal(e2?.status, 409, 'prepare refused');
  assert.equal(e2.code, 'driver_busy');
  await t.db.run('UPDATE trips SET delay_minutes = 30 WHERE id = ?', b.id); // a delayed trip is no exception
  assert.equal((await rejects(setTripStatus(t.db, b.id, 'departed', null)))?.code, 'driver_busy');
  // sequential trips are fine: finish the first, then the second departs
  await setTripStatus(t.db, a.id, 'completed', null);
  assert.equal((await setTripStatus(t.db, b.id, 'departed', null)).status, 'departed');
  await setTripStatus(t.db, b.id, 'completed', null);
});

test('P2-DRV-02 a trip given to a driver by hand is refused while that driver drives another bus', async () => {
  await closeOpenTrips();
  const b204 = await busOf('204');
  const from = sameDayNow(120);
  const a = await futureTrip(t.db, '204', 10, { from });
  const c = await futureTrip(t.db, '156', 50, { from, driverId: b204.driver_id });
  await setTripStatus(t.db, a.id, 'preparing', null); // "preparing" already counts as busy
  assert.equal((await rejects(setTripStatus(t.db, c.id, 'preparing', null)))?.code, 'driver_busy');
  await setTripStatus(t.db, a.id, 'scheduled', null); // undo preparing frees the driver
  assert.equal((await setTripStatus(t.db, c.id, 'preparing', null)).status, 'preparing');
  assert.equal(
    (await rejects(setTripStatus(t.db, a.id, 'departed', null)))?.code,
    'driver_busy',
    'now the other way round',
  );
  await closeOpenTrips();
});

test('P2-DRV-03 two simultaneous departures of one driver on two buses: exactly one wins (repeated)', async () => {
  const x = (await busOf('204')).driver_id;
  for (let i = 0; i < 5; i++) {
    await closeOpenTrips();
    const from = sameDayNow(120);
    const a = await futureTrip(t.db, '204', 10 + i, { from });
    const b = await futureTrip(t.db, '207', 40 + i, { from, driverId: x });
    const r = await Promise.all(
      [a, b].map((y) => admin.patch(`/api/admin/trips/${y.id}/status`, { status: 'departed' })),
    );
    assert.deepEqual(r.map((y) => y.status).sort(), [200, 409], `round ${i}`);
    const open = await t.db.all("SELECT id FROM trips WHERE id IN (?, ?) AND status = 'departed'", a.id, b.id);
    assert.equal(open.length, 1, `round ${i}: one driver is on the road with ${open.length} buses`);
  }
  await closeOpenTrips();
});

test('P2-DRV-04 the driver app gets the same refusal (driver_busy) and the admin page too', async () => {
  await closeOpenTrips();
  const d = await mkDriver({ login: true });
  const b118 = await busOf('118');
  await t.db.run('UPDATE buses SET driver_id = ? WHERE id = ?', d.id, b118.id);
  try {
    const drv = new Client(t.base);
    assert.equal(
      (await drv.post('/api/driver/auth/login', { username: d.username, password: 'Drive#12345' })).status,
      200,
    );
    const from = sameDayNow(120);
    const a = await futureTrip(t.db, '118', 10, { from });
    const b = await futureTrip(t.db, '311', 45, { from, driverId: d.id });
    assert.equal((await drv.post(`/api/driver/trips/${a.id}/depart`)).status, 200);
    // the driver screen already shows the trip as blocked, with no Start/Depart button (like bus_busy)
    const shown = (await drv.get('/api/driver/trips')).body.trips.find((x) => x.id === b.id);
    assert.equal(shown.blocked, 'driver_busy');
    assert.deepEqual(shown.actions, []);
    assert.equal(shown.busy_with.bus, '118');
    const r = await drv.post(`/api/driver/trips/${b.id}/start`);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'driver_busy');
    const r2 = await admin.patch(`/api/admin/trips/${b.id}/status`, { status: 'departed' });
    assert.equal(r2.status, 409);
    assert.equal(r2.body.code, 'driver_busy');
  } finally {
    await closeOpenTrips();
    await restoreFleet();
  }
});

test('P2-DRV-05 a deactivated driver cannot be shown on the road', async () => {
  await closeOpenTrips();
  const b118 = await busOf('118');
  const a = await futureTrip(t.db, '118', 15, { from: sameDayNow(120) });
  await t.db.run('UPDATE drivers SET active = 0 WHERE id = ?', b118.driver_id);
  try {
    const e = await rejects(setTripStatus(t.db, a.id, 'departed', null));
    assert.equal(e?.status, 409);
    assert.equal(e.code, 'driver_inactive');
  } finally {
    await t.db.run('UPDATE drivers SET active = 1 WHERE id = ?', b118.driver_id);
  }
  await closeOpenTrips();
});

// ---------------------------------------------------------------- 6.5 driver assignment consistency
test("P2-ASSIGN-01 moving a driver clears them from their old bus's upcoming trips; hand-picked trip drivers are kept", async () => {
  await closeOpenTrips();
  const b207 = await busOf('207');
  const b118 = await busOf('118');
  const moved = b207.driver_id;
  const manual = (await busOf('330')).driver_id;
  const other = (await busOf('311')).driver_id;
  const t1 = await tripOn('207', 1, '08:00'); // follows the bus driver
  const t2 = await tripOn('207', 1, '10:00', { driverId: manual }); // picked by hand
  const t3 = await tripOn('118', 1, '08:30'); // follows the bus driver
  const t4 = await tripOn('118', 1, '11:00', { driverId: other }); // picked by hand
  const r = await admin.post(`/api/admin/drivers/${moved}/assign`, { bus_id: b118.id });
  assert.equal(r.status, 200);
  const d = async (id) => (await t.db.get('SELECT driver_id FROM trips WHERE id = ?', id)).driver_id;
  assert.equal(await d(t1.id), null, 'old bus: no longer names the driver who moved away');
  assert.equal(await d(t2.id), manual, 'old bus: hand-picked driver kept');
  assert.equal(await d(t3.id), moved, 'new bus: follows the new bus driver');
  assert.equal(await d(t4.id), other, 'new bus: hand-picked driver kept');
  assert.deepEqual(
    r.body.left_without_driver.map((x) => x.number),
    ['207'],
  );
  await closeOpenTrips();
  await restoreFleet();
});

test('P2-ASSIGN-02 a driver whose bus is preparing to leave cannot be moved to another bus', async () => {
  await closeOpenTrips();
  const b204 = await busOf('204');
  const b118 = await busOf('118');
  const a = await futureTrip(t.db, '204', 10, { from: sameDayNow(120) });
  await setTripStatus(t.db, a.id, 'preparing', null);
  const r = await admin.post(`/api/admin/drivers/${b204.driver_id}/assign`, { bus_id: b118.id });
  assert.equal(r.status, 409);
  assert.equal((await busOf('204')).driver_id, b204.driver_id, 'nothing changed');
  await closeOpenTrips();
});

test('P2-ASSIGN-03 the bus form cannot give a bus a driver who already drives another bus', async () => {
  const b204 = await busOf('204');
  const b207 = await busOf('207');
  const put = await admin.put(`/api/admin/buses/${b207.id}`, { driver_id: b204.driver_id });
  assert.equal(put.status, 409);
  assert.equal(put.body.code, 'driver_has_bus');
  assert.equal((await busOf('207')).driver_id, b207.driver_id, 'unchanged');
  const post = await admin.post('/api/admin/buses', {
    number: 'P2X1',
    plate: 'P2 111',
    capacity: 30,
    driver_id: b204.driver_id,
  });
  assert.equal(post.status, 409);
  assert.equal(post.body.code, 'driver_has_bus');
  // keeping the bus's own driver while editing other fields is fine
  assert.equal(
    (await admin.put(`/api/admin/buses/${b207.id}`, { driver_id: b207.driver_id, capacity: b207.capacity })).status,
    200,
  );
});

test("P2-ASSIGN-04 changing a bus's driver in the bus form updates the trips that follow the bus, not hand-picked ones", async () => {
  await closeOpenTrips();
  const n = await mkDriver();
  const b207 = await busOf('207');
  const manual = (await busOf('330')).driver_id;
  const t1 = await tripOn('207', 1, '08:00');
  const t2 = await tripOn('207', 1, '10:00', { driverId: manual });
  assert.equal((await admin.put(`/api/admin/buses/${b207.id}`, { driver_id: n.id })).status, 200);
  assert.equal((await t.db.get('SELECT driver_id FROM trips WHERE id = ?', t1.id)).driver_id, n.id);
  assert.equal((await t.db.get('SELECT driver_id FROM trips WHERE id = ?', t2.id)).driver_id, manual);
  await closeOpenTrips();
  await restoreFleet();
});

test("P2-ASSIGN-05 a bus's driver cannot be changed or removed while that bus is preparing or on the road", async () => {
  await closeOpenTrips();
  const n = await mkDriver();
  const b207 = await busOf('207');
  const a = await futureTrip(t.db, '207', 10, { from: sameDayNow(120) });
  await setTripStatus(t.db, a.id, 'departed', null);
  const r = await admin.put(`/api/admin/buses/${b207.id}`, { driver_id: n.id });
  assert.equal(r.status, 409);
  assert.equal((await admin.put(`/api/admin/buses/${b207.id}`, { driver_id: null })).status, 409);
  assert.equal((await busOf('207')).driver_id, b207.driver_id);
  await closeOpenTrips();
});

test('P2-ASSIGN-06 a driver cannot be deactivated while their bus is preparing to leave', async () => {
  await closeOpenTrips();
  const b204 = await busOf('204');
  const a = await futureTrip(t.db, '204', 10, { from: sameDayNow(120) });
  await setTripStatus(t.db, a.id, 'preparing', null);
  const r = await admin.put(`/api/admin/drivers/${b204.driver_id}`, { active: false });
  assert.equal(r.status, 409);
  assert.equal((await t.db.get('SELECT active FROM drivers WHERE id = ?', b204.driver_id)).active, 1);
  await closeOpenTrips();
});

// ---------------------------------------------------------------- 6.3 capacity reduction vs reservations
test('P2-CAP-01 lowering capacity while a student reserves never leaves more seats taken than the bus has (repeated)', async () => {
  await closeOpenTrips();
  const bus = await busOf('204');
  const s = await mkUser({ route: 'R1' });
  const fillers = [await mkUser({ route: 'R1' }), await mkUser({ route: 'R1' })];
  const student = await loginAs(t.base, 'student', s.email, PW);
  try {
    for (let i = 0; i < 8; i++) {
      await closeOpenTrips();
      await t.db.run('UPDATE buses SET capacity = 3 WHERE id = ?', bus.id);
      const trip = await futureTrip(t.db, '204', 30 + i * 2);
      for (const f of fillers)
        await t.db.run('INSERT INTO reservations (user_id, trip_id) VALUES (?, ?)', f.id, trip.id);
      const [cap, res] = await Promise.all([
        admin.put(`/api/admin/buses/${bus.id}`, { capacity: 2 }),
        student.post('/api/student/reservations', { trip_id: trip.id }),
      ]);
      const capacity = (await busOf('204')).capacity;
      const taken = await seats(trip.id);
      assert.ok(
        taken <= capacity,
        `round ${i}: ${taken} seats taken on a ${capacity}-seat bus (capacity ${cap.status}, reserve ${res.status})`,
      );
      assert.ok(
        [200, 409].includes(cap.status) && [201, 409].includes(res.status),
        `round ${i}: ${cap.status}/${res.status}`,
      );
      assert.ok(!(cap.status === 200 && res.status === 201), `round ${i}: both succeeded`);
    }
  } finally {
    await closeOpenTrips();
    await restoreFleet();
  }
});

// ---------------------------------------------------------------- 6.4 deactivation during a reservation
test('P2-DEACT-01 a request authenticated just before deactivation cannot reserve a seat', async () => {
  await closeOpenTrips();
  const s = await mkUser({ route: 'R1' });
  const stale = await t.db.get('SELECT * FROM users WHERE id = ?', s.id); // what requireRole loaded before the office acted
  const trip = await futureTrip(t.db, '204', 30);
  await t.db.run('UPDATE users SET active = 0 WHERE id = ?', s.id);
  const e = await rejects(reserve(t.db, { user: stale, tripId: trip.id }));
  assert.equal(e?.status, 409, 'refused');
  assert.equal(e.code, 'account_inactive');
  assert.equal(await seats(trip.id), 0);
  // an admin reservation for a student who was deactivated in between is refused the same way
  const e2 = await rejects(reserve(t.db, { user: stale, tripId: trip.id, madeBy: 'admin', override: true }));
  assert.equal(e2?.code, 'account_inactive');
});

test('P2-DEACT-02 deactivating a student while they reserve never leaves them a confirmed seat (repeated)', async () => {
  await closeOpenTrips();
  for (let i = 0; i < 6; i++) {
    const s = await mkUser({ route: 'R1' });
    const c = await loginAs(t.base, 'student', s.email, PW);
    const trip = await futureTrip(t.db, '204', 20 + i * 3);
    const [del, res] = await Promise.all([
      admin.del(`/api/admin/students/${s.id}`),
      c.post('/api/student/reservations', { trip_id: trip.id }),
    ]);
    assert.equal(del.status, 200, `round ${i}`);
    assert.ok([201, 401, 409].includes(res.status), `round ${i}: ${res.status}`);
    const left = await t.db.get(
      "SELECT COUNT(*) AS c FROM reservations r JOIN trips t ON t.id = r.trip_id WHERE r.user_id = ? AND r.status = 'confirmed' AND t.status IN ('scheduled','preparing')",
      s.id,
    );
    assert.equal(Number(left.c), 0, `round ${i}: an inactive student still holds a seat`);
  }
  await closeOpenTrips();
});

// ---------------------------------------------------------------- 6.6 booking eligibility = bookableTrips
test('P2-BOOK-01 a trip that left more than 60 minutes ago (unreported) can no longer be reserved; 59 minutes still can', async () => {
  await closeOpenTrips();
  const s = await mkUser({ route: 'R1' });
  const c = await loginAs(t.base, 'student', s.email, PW);
  const old = await tripAtInstant('204', isoAgo(62));
  const recent = await tripAtInstant('207', isoAgo(58));
  const listed = (await c.get('/api/student/bookable')).body.trips.map((x) => x.id);
  assert.ok(!listed.includes(old.id));
  assert.ok(listed.includes(recent.id));
  const r1 = await c.post('/api/student/reservations', { trip_id: old.id });
  assert.equal(r1.status, 409);
  assert.equal(r1.body.code, 'not_bookable');
  assert.equal((await c.post('/api/student/reservations', { trip_id: recent.id })).status, 201);
});

test('P2-BOOK-02 the delay counts: a trip 90 minutes past its timetable but 40 minutes late is still bookable', async () => {
  await closeOpenTrips();
  const s = await mkUser({ route: 'R1' });
  const c = await loginAs(t.base, 'student', s.email, PW);
  const late = await tripAtInstant('204', isoAgo(90));
  await t.db.run('UPDATE trips SET delay_minutes = 40 WHERE id = ?', late.id);
  assert.ok((await c.get('/api/student/bookable')).body.trips.some((x) => x.id === late.id));
  assert.equal((await c.post('/api/student/reservations', { trip_id: late.id })).status, 201);
});

test('P2-BOOK-03 only the first two service days are open to students, exactly as the Reserve page lists them', async () => {
  await closeOpenTrips();
  const s = await mkUser({ route: 'R1' });
  const c = await loginAs(t.base, 'student', s.email, PW);
  const days = [await tripOn('204', 1, '09:00'), await tripOn('204', 2, '09:10'), await tripOn('204', 3, '09:20')];
  const listed = (await c.get('/api/student/bookable')).body.trips.map((x) => x.id);
  assert.deepEqual(
    days.map((d) => listed.includes(d.id)),
    [true, true, false],
  );
  for (const d of days) {
    const r = await c.post('/api/student/reservations', { trip_id: d.id });
    assert.equal(
      r.status === 201,
      listed.includes(d.id),
      `trip on ${d.service_date}: reserve ${r.status} but listed=${listed.includes(d.id)}`,
    );
    if (r.status !== 201) assert.equal(r.body.code, 'not_bookable');
  }
  // the transport office may still place a student on a later trip (override, documented)
  const a = await admin.post('/api/admin/reservations', { user_id: s.id, trip_id: days[2].id });
  assert.equal(a.status, 201);
});

test('P2-BOOK-04 trips of a switched-off route are neither listed nor reservable', async () => {
  await closeOpenTrips();
  const s = await mkUser({ route: 'R1' });
  const c = await loginAs(t.base, 'student', s.email, PW);
  const r1 = await routeId('R1');
  const trip = await tripOn('204', 1, '09:30');
  await t.db.run('UPDATE routes SET active = 0 WHERE id = ?', r1);
  try {
    assert.ok(!(await c.get('/api/student/bookable')).body.trips.some((x) => x.id === trip.id), 'not listed');
    assert.equal((await c.post('/api/student/reservations', { trip_id: trip.id })).status, 409);
    assert.ok(!(await bookableTrips(t.db)).some((x) => x.id === trip.id));
  } finally {
    await t.db.run('UPDATE routes SET active = 1 WHERE id = ?', r1);
  }
});

// ---------------------------------------------------------------- 6.7 sessions end when the credentials change
test('P2-SESS-01 changing the password signs out every other session of that student; the current one continues', async () => {
  const s = await mkUser();
  const here = await loginAs(t.base, 'student', s.email, PW);
  const there = await loginAs(t.base, 'student', s.email, PW);
  assert.equal(
    (await here.post('/api/student/auth/change-password', { current_password: PW, new_password: 'Changed#2026' }))
      .status,
    200,
  );
  assert.equal((await there.get('/api/student/auth/me')).status, 401, 'the other device is signed out');
  assert.equal((await here.get('/api/student/auth/me')).status, 200, 'the device that changed it stays signed in');
});

test('P2-SESS-02 a password reset signs out every existing session', async () => {
  const s = await mkUser();
  const c = await loginAs(t.base, 'student', s.email, PW);
  const { token } = await requestPasswordReset(t.db, 'student', s.email);
  assert.equal(
    (await new Client(t.base).post('/api/student/auth/reset-password', { token, new_password: 'Reset#20261' })).status,
    200,
  );
  assert.equal((await c.get('/api/student/auth/me')).status, 401);
  assert.equal(
    (await new Client(t.base).post('/api/student/auth/login', { email: s.email, password: 'Reset#20261' })).status,
    200,
  );
});

test('P2-SESS-03 reactivating a student does not bring their old sessions back', async () => {
  const s = await mkUser();
  const c = await loginAs(t.base, 'student', s.email, PW);
  assert.equal((await admin.del(`/api/admin/students/${s.id}`)).status, 200);
  assert.equal((await c.get('/api/student/auth/me')).status, 401);
  assert.equal((await admin.post(`/api/admin/students/${s.id}/reactivate`)).status, 200);
  assert.equal((await c.get('/api/student/auth/me')).status, 401, 'the old cookie stays dead');
  assert.equal((await loginAs(t.base, 'student', s.email, PW).then((x) => x.get('/api/student/auth/me'))).status, 200);
});

test('P2-SESS-04 an administrator who changes their password signs out their other sessions', async () => {
  const u = await mkUser({ role: 'admin' });
  const here = await loginAs(t.base, 'admin', u.email, PW);
  const there = await loginAs(t.base, 'admin', u.email, PW);
  assert.equal(
    (await here.post('/api/admin/auth/change-password', { current_password: PW, new_password: 'Changed#2026' })).status,
    200,
  );
  assert.equal((await there.get('/api/admin/auth/me')).status, 401);
  assert.equal((await here.get('/api/admin/auth/me')).status, 200);
});

test("P2-SESS-05 replacing or removing a driver's sign-in ends the sessions made with the old one", async () => {
  const d = await mkDriver({ login: true });
  const drv = new Client(t.base);
  assert.equal(
    (await drv.post('/api/driver/auth/login', { username: d.username, password: 'Drive#12345' })).status,
    200,
  );
  assert.equal(
    (await admin.put(`/api/driver/admin/drivers/${d.id}/login`, { username: d.username, password: 'Drive#99999' }))
      .status,
    200,
  );
  assert.equal((await drv.get('/api/driver/trips')).status, 401, 'new password: the old session ends');
  const drv2 = new Client(t.base);
  assert.equal(
    (await drv2.post('/api/driver/auth/login', { username: d.username, password: 'Drive#99999' })).status,
    200,
  );
  assert.equal((await admin.del(`/api/driver/admin/drivers/${d.id}/login`)).status, 200);
  assert.equal(
    (await admin.put(`/api/driver/admin/drivers/${d.id}/login`, { username: d.username, password: 'Drive#99999' }))
      .status,
    200,
  );
  assert.equal(
    (await drv2.get('/api/driver/trips')).status,
    401,
    'removed then set again (even to the same password): old session stays dead',
  );
});

test('P2-SESS-06 a session issued before this change (no version in the token) still works until something changes', async () => {
  const s = await mkUser();
  const c = new Client(t.base);
  c.jar[config.cookieNames.student] = jwt.sign({ sub: s.id, role: 'student' }, config.jwtSecret, {
    expiresIn: '1h',
    issuer: 'campus-motion',
  });
  assert.equal((await c.get('/api/student/auth/me')).status, 200);
});

// ---------------------------------------------------------------- 6.8 next bus on my route
test('P2-NEXT-01 next departure: none, tomorrow, cancelled, out-of-service bus, delay, inactive route', async () => {
  await closeOpenTrips();
  const r2 = await routeId('R2');
  assert.equal(await nextDepartureOnRoute(t.db, r2), null, 'no trips at all');
  const tomorrow = await tripOn('311', 1, '08:00');
  assert.equal((await nextDepartureOnRoute(t.db, r2))?.id, tomorrow.id, 'a valid trip tomorrow');
  const cancelled = await tripOn('311', 1, '07:00');
  await setTripStatus(t.db, cancelled.id, 'cancelled', null, { silent: true });
  assert.equal((await nextDepartureOnRoute(t.db, r2))?.id, tomorrow.id, 'a cancelled trip is skipped');
  const b118 = await busOf('118');
  const broken = await tripOn('118', 1, '07:30');
  await t.db.run("UPDATE buses SET status = 'out_of_service' WHERE id = ?", b118.id);
  try {
    assert.equal((await nextDepartureOnRoute(t.db, r2))?.id, tomorrow.id, 'a trip of an out-of-service bus is skipped');
  } finally {
    await t.db.run("UPDATE buses SET status = 'waiting' WHERE id = ?", b118.id);
  }
  await setTripStatus(t.db, broken.id, 'cancelled', null, { silent: true });
  const late = await tripAtInstant('311', isoAgo(10));
  await t.db.run('UPDATE trips SET delay_minutes = 30 WHERE id = ?', late.id);
  const n = await nextDepartureOnRoute(t.db, r2);
  assert.equal(n?.id, late.id, 'a delayed trip that has not left yet is the next bus');
  assert.equal(n.delay_minutes, 30);
  assert.equal(new Date(n.expected_departure).getTime(), new Date(late.scheduled_departure).getTime() + 30 * 60000);
  await setTripStatus(t.db, late.id, 'cancelled', null, { silent: true });
  await t.db.run('UPDATE routes SET active = 0 WHERE id = ?', r2);
  try {
    assert.equal(await nextDepartureOnRoute(t.db, r2), null, 'a switched-off route has no next bus');
  } finally {
    await t.db.run('UPDATE routes SET active = 1 WHERE id = ?', r2);
  }
  await closeOpenTrips();
  assert.equal(await nextDepartureOnRoute(t.db, r2), null, 'no eligible departure');
});

test('P2-NEXT-02 the dashboard and the AI assistant give the same next bus, with its expected (delayed) time', async () => {
  await closeOpenTrips();
  const r2 = await routeId('R2');
  const trip = await tripOn('311', 1, '08:00');
  await t.db.run('UPDATE trips SET delay_minutes = 15 WHERE id = ?', trip.id);
  const s = await mkUser({ route: 'R2' });
  const c = await loginAs(t.base, 'student', s.email, PW);
  const live = (await c.get('/api/student/live')).body;
  assert.equal(live.my_next?.id, trip.id);
  assert.equal(live.my_next.delay_minutes, 15);
  const expected = new Date(new Date(trip.scheduled_departure).getTime() + 15 * 60000).toISOString();
  assert.equal(new Date(live.my_next.expected_departure).toISOString(), expected);
  const ctx = await chatContext(t.db, await t.db.get('SELECT * FROM users WHERE id = ?', s.id));
  assert.equal(ctx.next_departure_on_my_route?.trip_id, trip.id);
  assert.equal(ctx.next_departure_on_my_route.departs, localHhmm(expected), 'the assistant is told the expected time');
  assert.equal(ctx.next_departure_on_my_route.delay_minutes, 15);
  assert.equal((await nextDepartureOnRoute(t.db, r2))?.id, trip.id);
  await closeOpenTrips();
});

// ---------------------------------------------------------------- 6.9 other races
test('P2-RACE-01 two different reset links of one account used at the same instant: one works, the other is refused (no 500)', async () => {
  for (let i = 0; i < 3; i++) {
    const s = await mkUser();
    const a = (await requestPasswordReset(t.db, 'student', s.email)).token;
    const b = (await requestPasswordReset(t.db, 'student', s.email)).token;
    const r = await Promise.all(
      [a, b].map((token, k) =>
        new Client(t.base).post('/api/student/auth/reset-password', { token, new_password: `Twice#2026${k}` }),
      ),
    );
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 400], `round ${i}: ${r.map((x) => x.status)}`);
  }
});

test('P2-RACE-02 the same reset link used three times at once works exactly once', async () => {
  const s = await mkUser();
  const { token } = await requestPasswordReset(t.db, 'student', s.email);
  const r = await Promise.all(
    [1, 2, 3].map(() =>
      new Client(t.base).post('/api/student/auth/reset-password', { token, new_password: 'Thrice#2026' }),
    ),
  );
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 400, 400]);
});

test('P2-RACE-03 three simultaneous "departed" clicks: one change, one notification per student', async () => {
  await closeOpenTrips();
  const s = await mkUser({ route: 'R1' });
  const c = await loginAs(t.base, 'student', s.email, PW);
  const trip = await futureTrip(t.db, '204', 20);
  assert.equal((await c.post('/api/student/reservations', { trip_id: trip.id })).status, 201);
  const r = await Promise.all(
    [1, 2, 3].map(() => admin.patch(`/api/admin/trips/${trip.id}/status`, { status: 'departed' })),
  );
  assert.deepEqual(
    r.map((x) => x.status),
    [200, 200, 200],
  );
  await settleNotifications();
  const n = await t.db.get(
    "SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND trip_id = ? AND kind = 'departure'",
    s.id,
    trip.id,
  );
  assert.equal(Number(n.c), 1);
  assert.equal(
    Number(
      (await t.db.get("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'trip.departed' AND entity_id = ?", trip.id))
        .c,
    ),
    1,
  );
  await closeOpenTrips();
});

test('P2-RACE-04 an admin cancelling while the driver departs: no error, and a cancelled trip keeps no seats', async () => {
  for (let i = 0; i < 4; i++) {
    await closeOpenTrips();
    const d = await mkDriver({ login: true });
    const b204 = await busOf('204');
    await t.db.run('UPDATE buses SET driver_id = ? WHERE id = ?', d.id, b204.id);
    const drv = new Client(t.base);
    await drv.post('/api/driver/auth/login', { username: d.username, password: 'Drive#12345' });
    const s = await mkUser({ route: 'R1' });
    const trip = await futureTrip(t.db, '204', 20 + i, { from: sameDayNow(120) });
    await t.db.run('INSERT INTO reservations (user_id, trip_id) VALUES (?, ?)', s.id, trip.id);
    const [a, b] = await Promise.all([
      admin.patch(`/api/admin/trips/${trip.id}/status`, { status: 'cancelled' }),
      drv.post(`/api/driver/trips/${trip.id}/depart`),
    ]);
    assert.ok(a.status < 500 && b.status < 500, `round ${i}: ${a.status}/${b.status}`);
    const st = (await t.db.get('SELECT status FROM trips WHERE id = ?', trip.id)).status;
    assert.ok(['cancelled', 'departed'].includes(st));
    if (st === 'cancelled') assert.equal(await seats(trip.id), 0, `round ${i}`);
    await closeOpenTrips();
    await restoreFleet();
  }
  await closeOpenTrips();
});

test('P2-RACE-05 a failed status change announces nothing (events only after commit)', async () => {
  await closeOpenTrips();
  const s = await mkUser({ route: 'R1' });
  const trip = await futureTrip(t.db, '204', 25, { from: sameDayNow(120) });
  await t.db.run('INSERT INTO reservations (user_id, trip_id) VALUES (?, ?)', s.id, trip.id);
  await t.db.run("UPDATE buses SET status = 'out_of_service' WHERE number = '204'");
  try {
    const r = await admin.patch(`/api/admin/trips/${trip.id}/status`, { status: 'departed' });
    assert.equal(r.status, 409);
  } finally {
    await t.db.run("UPDATE buses SET status = 'waiting' WHERE number = '204'");
  }
  await settleNotifications();
  assert.equal(Number((await t.db.get('SELECT COUNT(*) AS c FROM notifications WHERE trip_id = ?', trip.id)).c), 0);
  await closeOpenTrips();
});

test('P2-RACE-06 the same schedule saved twice at the same instant is created once', async () => {
  const bus = await busOf('156');
  for (let i = 0; i < 3; i++) {
    const body = {
      route_id: bus.route_id,
      bus_id: bus.id,
      depart_time: `0${5 + i}:4${i}`,
      days: ['sun', 'mon', 'tue', 'wed', 'thu'],
    };
    const r = await Promise.all([admin.post('/api/admin/schedules', body), admin.post('/api/admin/schedules', body)]);
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409], `round ${i}`);
    const n = await t.db.get(
      'SELECT COUNT(*) AS c FROM schedules WHERE bus_id = ? AND depart_time = ?',
      bus.id,
      body.depart_time,
    );
    assert.equal(Number(n.c), 1, `round ${i}`);
  }
});

test('P2-RACE-07 moving a driver, departing their bus and editing the bus at the same instant: never a deadlock or a 500', async () => {
  for (let i = 0; i < 6; i++) {
    await closeOpenTrips();
    const from = sameDayNow(120);
    const d = await mkDriver();
    const b207 = await busOf('207');
    const b118 = await busOf('118');
    await t.db.run('UPDATE buses SET driver_id = ? WHERE id = ?', d.id, b207.id); // d drives 207; 207's seed driver is busless meanwhile
    const tA = await futureTrip(t.db, '207', 10 + i, { from }); // follows the bus: driver d
    const tB = await futureTrip(t.db, '118', 40 + i, { from });
    await futureTrip(t.db, '207', 90 + i, { from });
    const r = await Promise.all([
      admin.post(`/api/admin/drivers/${d.id}/assign`, { bus_id: b118.id }),
      admin.patch(`/api/admin/trips/${tA.id}/status`, { status: 'departed' }),
      admin.patch(`/api/admin/trips/${tB.id}/status`, { status: 'preparing' }),
      admin.put(`/api/admin/buses/${b207.id}`, { capacity: b207.capacity }),
      admin.post('/api/admin/trips', {
        bus_id: b118.id,
        route_id: b118.route_id,
        date: ymd(new Date(from)),
        time: hm(new Date(from + (120 + i) * 60000)),
      }),
    ]);
    assert.ok(
      r.every((x) => x.status < 500),
      `round ${i}: ${r.map((x) => x.status)}`,
    );
    // whatever won, one driver is on at most one open trip
    const open = await t.db.all(
      `SELECT COALESCE(t.driver_id, b.driver_id) AS d, COUNT(*) AS c FROM trips t JOIN buses b ON b.id = t.bus_id
       WHERE t.status IN ('preparing','departed') GROUP BY 1 HAVING COUNT(*) > 1`,
    );
    assert.deepEqual(open, [], `round ${i}`);
    await closeOpenTrips();
    await restoreFleet(); // the move may or may not have happened
  }
});

test('P2-DB-01 the database itself refuses one driver on two buses (migration 414)', async () => {
  const b204 = await busOf('204');
  const b207 = await busOf('207');
  const e = await rejects(t.db.run('UPDATE buses SET driver_id = ? WHERE id = ?', b204.driver_id, b207.id));
  assert.equal(e?.code, '23505');
  assert.equal(e.constraint, 'uq_buses_driver');
  assert.equal((await busOf('207')).driver_id, b207.driver_id);
});

// The older /api/public reset endpoints (not used by the app's pages, still reachable) share the token table with the
// hardened /api/<role>/auth flow. They must obey the same rules.
test('P2-SESS-07 the public reset endpoint ends old sessions and clears the lockout, like the role reset', async () => {
  const s = await mkUser();
  const c = await loginAs(t.base, 'student', s.email, PW);
  await t.db.run('UPDATE users SET failed_logins = 3 WHERE id = ?', s.id);
  const { token } = await requestPasswordReset(t.db, 'student', s.email);
  const r = await new Client(t.base).post('/api/public/reset-password', { token, password: 'Public#2026' });
  assert.equal(r.status, 200);
  assert.equal((await c.get('/api/student/auth/me')).status, 401, 'old session ended');
  assert.equal((await t.db.get('SELECT failed_logins FROM users WHERE id = ?', s.id)).failed_logins, 0);
});

test('P2-RACE-08 the public reset endpoint: one link used three times at once works once', async () => {
  const s = await mkUser();
  const { token } = await requestPasswordReset(t.db, 'student', s.email);
  const r = await Promise.all(
    [1, 2, 3].map((k) => new Client(t.base).post('/api/public/reset-password', { token, password: `Public#202${k}` })),
  );
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 400, 400]);
});

test('P2-SESS-08 a link issued before the student was deactivated cannot be used on the public endpoint', async () => {
  const s = await mkUser();
  const { token } = await requestPasswordReset(t.db, 'student', s.email);
  assert.equal((await admin.del(`/api/admin/students/${s.id}`)).status, 200);
  assert.equal(
    (await new Client(t.base).post('/api/public/reset-password', { token, password: 'Public#2026' })).status,
    400,
  );
});

test('P2-SESS-09 the public forgot-password request obeys the per-account hourly limit (3 links)', async () => {
  const s = await mkUser();
  for (let i = 0; i < 4; i++) {
    const r = await new Client(t.base).post('/api/public/forgot-password', { email: s.email });
    assert.equal(r.status, 200); // same answer whatever happens (no account discovery)
  }
  const n = await t.db.get('SELECT COUNT(*) AS c FROM password_reset_tokens WHERE user_id = ?', s.id);
  assert.ok(Number(n.c) <= 3, `${n.c} links in an hour`);
});
