// M3: seat lock under real concurrency (SELECT ... FOR UPDATE in reserve()), seat release, and report totals on PostgreSQL.
// Trips are inserted directly and reserve()/cancelReservation() are called in parallel, so each call is its own transaction
// on its own pool connection. This keeps the test independent of other members' services (createTrip, tripView, notify).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, ADMIN } from './helper.js';
import { reserve, cancelReservation } from '../src/services/reservations.js';

let t, admin;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
});
after(async () => {
  await t.close();
});

/** A scheduled trip on `busNumber`, `minutesAhead` from now, with the bus capacity set to `capacity`. */
async function trip(busNumber, capacity, minutesAhead = 60) {
  const bus = await t.db.get('SELECT * FROM buses WHERE number = ?', busNumber);
  await t.db.run('UPDATE buses SET capacity = ? WHERE id = ?', capacity, bus.id);
  const at = new Date(Date.now() + minutesAhead * 60000);
  const local = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
  return t.db.get(
    "INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, source) VALUES (?,?,?,?,'manual') RETURNING *",
    bus.id,
    bus.route_id,
    local,
    at.toISOString(),
  );
}
/** n students assigned to `routeId` (so they are not outside-route). */
async function students(n, routeId, tag) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(
      await t.db.get(
        'INSERT INTO users (role, email, name, password_hash, route_id) VALUES (?,?,?,?,?) RETURNING *',
        'student',
        `m3-${tag}-${i}@campus.test`,
        `M3 test student ${i}`,
        'x',
        routeId,
      ),
    );
  }
  return out;
}
const confirmed = async (tripId) =>
  (await t.db.get("SELECT COUNT(*) AS c FROM reservations WHERE trip_id = ? AND status = 'confirmed'", tripId)).c;
const settle = (promises) =>
  Promise.allSettled(promises).then((rs) => ({
    ok: rs.filter((r) => r.status === 'fulfilled'),
    failed: rs.filter((r) => r.status === 'rejected').map((r) => r.reason),
  }));

test('N simultaneous reservations on k seats: exactly k succeed, the rest are refused as full', async () => {
  const N = 12;
  const k = 3;
  const tr = await trip('204', k);
  const crowd = await students(N, tr.route_id, 'n');
  const { ok, failed } = await settle(crowd.map((user) => reserve(t.db, { user, tripId: tr.id })));
  assert.equal(ok.length, k, failed.map((e) => e.message).join('; '));
  assert.equal(failed.length, N - k);
  assert.ok(
    failed.every((e) => e.status === 409 && e.code === 'full'),
    failed.map((e) => e.message).join('; '),
  );
  assert.equal(await confirmed(tr.id), k);
});

test('the race holds on repeated runs (no lucky timing)', async () => {
  for (let round = 0; round < 5; round++) {
    const tr = await trip('311', 2, 70 + round);
    const crowd = await students(8, tr.route_id, `rep${round}`);
    const { ok } = await settle(crowd.map((user) => reserve(t.db, { user, tripId: tr.id })));
    assert.equal(ok.length, 2, `round ${round}`);
    assert.equal(await confirmed(tr.id), 2, `round ${round}`);
  }
});

test('admin overrides racing students still never exceed physical capacity', async () => {
  const tr = await trip('207', 2);
  const crowd = await students(6, tr.route_id, 'mix');
  const { ok } = await settle(
    crowd.map((user, i) =>
      i % 2
        ? reserve(t.db, { user, tripId: tr.id, madeBy: 'student' })
        : reserve(t.db, { user, tripId: tr.id, override: true, actor: null }),
    ),
  );
  assert.equal(ok.length, 2);
  assert.equal(await confirmed(tr.id), 2);
});

test('the same student double-clicking gets one seat, not two', async () => {
  const tr = await trip('156', 40);
  const [user] = await students(1, tr.route_id, 'dbl');
  const { ok, failed } = await settle([1, 2, 3].map(() => reserve(t.db, { user, tripId: tr.id })));
  assert.equal(ok.length, 1);
  assert.ok(failed.every((e) => e.code === 'duplicate'));
  assert.equal(await confirmed(tr.id), 1);
});

test('cancelling frees the seat, and exactly one of the waiting students gets it', async () => {
  const tr = await trip('118', 1);
  const [first, ...waiting] = await students(6, tr.route_id, 'cancel');
  const r = await reserve(t.db, { user: first, tripId: tr.id });
  await assert.rejects(reserve(t.db, { user: waiting[0], tripId: tr.id }), (e) => e.code === 'full');
  // two cancels at once: one succeeds, the other is refused (row lock), so nothing happens twice
  const c = await settle([1, 2].map(() => cancelReservation(t.db, r.id, { user: first })));
  assert.equal(c.ok.length, 1);
  assert.equal(c.failed[0].status, 409);
  assert.equal(await confirmed(tr.id), 0);
  const { ok } = await settle(waiting.map((user) => reserve(t.db, { user, tripId: tr.id })));
  assert.equal(ok.length, 1);
  assert.equal(await confirmed(tr.id), 1);
});

test('report totals on a fixed fixture are exactly what the data says', async () => {
  const day = '2031-03-02';
  const bus = await t.db.get("SELECT * FROM buses WHERE number = '204'");
  const at = (hh) => `${day}T${hh}:00:00.000Z`;
  const add = async (status, delay, hh) =>
    (
      await t.db.run(
        "INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, status, delay_minutes, source) VALUES (?,?,?,?,?,?,'manual')",
        bus.id,
        bus.route_id,
        day,
        at(hh),
        status,
        delay,
      )
    ).id;
  const a = await add('completed', 5, '06');
  await add('completed', 0, '07');
  const c = await add('cancelled', 0, '08');
  await add('scheduled', 10, '09');
  const users = (await t.db.all("SELECT id FROM users WHERE role = 'student' ORDER BY id LIMIT 3")).map((u) => u.id);
  await t.db.run("INSERT INTO reservations (user_id, trip_id, status) VALUES (?,?,'completed')", users[0], a);
  await t.db.run("INSERT INTO reservations (user_id, trip_id, status) VALUES (?,?,'completed')", users[1], a);
  await t.db.run("INSERT INTO reservations (user_id, trip_id, status) VALUES (?,?,'cancelled')", users[2], c);

  const res = await admin.get(`/api/admin/reports?from=${day}&to=${day}`);
  assert.equal(res.status, 200);
  const rep = res.body;
  assert.deepEqual(
    {
      trips: rep.summary.trips,
      completed: rep.summary.completed,
      cancelled: rep.summary.cancelled,
      delayed: rep.summary.delayed_trips,
      avg: rep.summary.avg_delay_min,
      active: rep.summary.reservations_active,
      resCancelled: rep.summary.reservations_cancelled,
    },
    { trips: 4, completed: 2, cancelled: 1, delayed: 2, avg: 7.5, active: 2, resCancelled: 1 },
  );
  const route = rep.routes.find((x) => x.id === bus.route_id);
  assert.deepEqual(
    [route.trips, route.completed, route.cancelled, route.delayed_trips, route.avg_delay_min, route.reservations],
    [4, 2, 1, 2, 7.5, 2],
  );
  // routes without trips report 0 (a number), not null
  assert.ok(
    rep.routes
      .filter((x) => x.id !== bus.route_id)
      .every((x) => x.trips === 0 && x.completed === 0 && x.cancelled === 0),
  );
  const b = rep.buses.find((x) => x.id === bus.id);
  // 3 trips not cancelled x capacity seats offered, 2 reserved
  assert.equal(b.seats_reserved, 2);
  assert.equal(b.utilisation_pct, Math.round((2 / (3 * bus.capacity)) * 1000) / 10);
  assert.deepEqual(rep.daily, [{ date: day, trips: 4, cancelled: 1, delayed: 2, reservations: 2 }]);
});
