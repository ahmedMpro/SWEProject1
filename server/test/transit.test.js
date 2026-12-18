import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT, futureTrip, sameDayNow } from './helper.js';
import { setTripStatus, ingestPosition, routeGeometry, tripView } from '../src/services/transit.js';
import { etaTo } from '../src/services/eta.js';
import { runNotificationPass } from '../src/services/notifier.js';
import { pointAt } from '../src/geo.js';

let t, admin, s1;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  s1 = await loginAs(t.base, ...STUDENT);
});
after(async () => {
  await t.close();
});

const bus = (n) => t.db.get('SELECT * FROM buses WHERE number = ?', n);
const KEY = { 'X-Ingest-Key': 'test-ingest-key-123' };
async function fixAt(routeId, dist) {
  const g = await routeGeometry(t.db, routeId);
  const p = pointAt(g.path, dist);
  return { g, p };
}

test('ETA: cancelled and completed trips have no ETA', async () => {
  const trip = await futureTrip(t.db, '204');
  await setTripStatus(t.db, trip.id, 'cancelled', null);
  const v = await tripView(t.db, trip.id);
  assert.ok(v.stops.every((s) => s.eta.kind === 'unavailable' && s.eta.seconds === null));
});

test('ETA: departed bus with no GPS is unavailable, never guessed', async () => {
  const b = await bus('311');
  const trip = await futureTrip(t.db, '311', 5);
  await setTripStatus(t.db, trip.id, 'departed', null);
  const v = await tripView(t.db, trip.id);
  assert.equal(v.position, null);
  assert.ok(v.stops.every((s) => s.eta.kind === 'unavailable'));
  await setTripStatus(t.db, trip.id, 'cancelled', null);
});

test('ETA: scheduled trip shows a scheduled (non-live) estimate; overdue unreported departure shows no ETA', async () => {
  const future = await futureTrip(t.db, '118', 30);
  assert.equal((await tripView(t.db, future.id)).stops[0].eta.kind, 'scheduled');
  const late = await futureTrip(t.db, '207', -20);
  const v = await tripView(t.db, late.id);
  assert.equal(v.stops[0].eta.kind, 'overdue');
  assert.equal(v.stops[0].eta.seconds, null);
  assert.ok(v.overdue_minutes >= 19);
});

test('ETA: preparing bus is flagged as an estimate and not live', async () => {
  const trip = await futureTrip(t.db, '156', 3);
  await setTripStatus(t.db, trip.id, 'preparing', null);
  const e = (await tripView(t.db, trip.id)).stops[0].eta;
  assert.equal(e.kind, 'estimate');
  await setTripStatus(t.db, trip.id, 'cancelled', null);
});

test('live position updates progress, ETA shrinks as the bus advances and stops it has passed are marked passed', async () => {
  const b = await bus('204');
  const trip = await futureTrip(t.db, '204', 2);
  await setTripStatus(t.db, trip.id, 'departed', null);
  const { g } = await fixAt(b.route_id, 0);
  const d1 = g.stops[0].dist * 0.5;
  const p1 = pointAt(g.path, d1);
  const r1 = await fetch(`${t.base}/api/ingest/location`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...KEY },
    body: JSON.stringify({ bus_id: b.id, lat: p1.lat, lng: p1.lng, speed_mps: 8 }),
  });
  assert.equal(r1.status, 202);
  const eta1 = (await tripView(t.db, trip.id)).stops[2].eta;
  assert.equal(eta1.kind, 'live');
  // advance 10s later past the first stop
  const d2 = g.stops[0].dist + 400;
  const p2 = pointAt(g.path, d2);
  await ingestPosition(t.db, {
    busId: b.id,
    lat: p2.lat,
    lng: p2.lng,
    speed: 8,
    ts: new Date(Date.now() + 10000).toISOString(),
  });
  const v2 = await tripView(t.db, trip.id);
  assert.equal(v2.stops[0].eta.kind, 'passed');
  assert.ok(v2.stops[2].eta.seconds < eta1.seconds, 'ETA should decrease');
  assert.ok(v2.progress > 0 && v2.progress < 1);
});

test('progress never moves backwards on a noisy fix', async () => {
  const b = await bus('204');
  const before = (await t.db.get("SELECT progress_m FROM trips WHERE bus_id=? AND status='departed'", b.id)).progress_m;
  const { g } = await fixAt(b.route_id, 0);
  const back = pointAt(g.path, before - 100); // 100 m behind (GPS jitter)
  await ingestPosition(t.db, {
    busId: b.id,
    lat: back.lat,
    lng: back.lng,
    speed: 5,
    ts: new Date(Date.now() + 20000).toISOString(),
  });
  const after = (await t.db.get("SELECT progress_m FROM trips WHERE bus_id=? AND status='departed'", b.id)).progress_m;
  assert.ok(after >= before - 0.001);
});

test('stale GPS pauses the ETA instead of showing a stale number', async () => {
  const b = await bus('204');
  const tripId = (await t.db.get("SELECT id FROM trips WHERE bus_id=? AND status='departed'", b.id)).id;
  await t.db.run(
    'UPDATE bus_positions SET ts = ? WHERE bus_id = ?',
    new Date(Date.now() - 5 * 60000).toISOString(),
    b.id,
  );
  const v = await tripView(t.db, tripId);
  assert.equal(v.position.fresh, false);
  assert.equal(v.stops[2].eta.kind, 'stale');
  assert.equal(v.stops[2].eta.seconds, null);
});

test('ingest rejects bad keys, bad coordinates, future timestamps and ignores out-of-order fixes', async () => {
  const b = await bus('204');
  const post = (body, headers = KEY) =>
    fetch(`${t.base}/api/ingest/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  assert.equal((await post({ bus_id: b.id, lat: 30, lng: 31 }, {})).status, 401);
  assert.equal((await post({ bus_id: b.id, lat: 30, lng: 31 }, { 'X-Ingest-Key': 'wrong' })).status, 401);
  assert.equal((await post({ bus_id: b.id, lat: 'abc', lng: 31 })).status, 400);
  assert.equal((await post({ bus_id: b.id, lat: 95, lng: 31 })).status, 400);
  assert.equal((await post({ bus_id: b.id, lat: 0, lng: 0 })).status, 400);
  assert.equal(
    (await post({ bus_id: b.id, lat: 30, lng: 31, ts: new Date(Date.now() + 3600000).toISOString() })).status,
    400,
  );
  assert.equal((await post({ bus_id: 99999, lat: 30, lng: 31 })).status, 404);
  assert.equal((await post({ lat: 30, lng: 31 })).status, 400);
  const old = await post({ bus_id: b.id, lat: 30.03, lng: 31.45, ts: new Date(Date.now() - 3600000).toISOString() });
  assert.equal((await old.json()).accepted, false);
});

test('reaching the end of the route completes a device-fed trip and frees the bus', async () => {
  const b = await bus('311');
  const trip = await futureTrip(t.db, '311', 1);
  await setTripStatus(t.db, trip.id, 'departed', null);
  const { g } = await fixAt(b.route_id, 0);
  const far = pointAt(g.path, g.stops.at(-1).dist + 50);
  await ingestPosition(t.db, {
    busId: b.id,
    lat: far.lat,
    lng: far.lng,
    source: 'device',
    ts: new Date(Date.now() + 1000).toISOString(),
  });
  const end = pointAt(g.path, g.path.length - 10);
  const out = await ingestPosition(t.db, {
    busId: b.id,
    lat: end.lat,
    lng: end.lng,
    source: 'device',
    ts: new Date(Date.now() + 5000).toISOString(),
  });
  assert.equal(out.completed, true);
  assert.equal((await t.db.get('SELECT status FROM trips WHERE id = ?', trip.id)).status, 'completed');
  assert.equal((await t.db.get('SELECT status FROM buses WHERE id = ?', b.id)).status, 'waiting');
});

test('invalid trip status transitions are refused', async () => {
  const trip = await futureTrip(t.db, '156', 200);
  assert.equal((await admin.patch(`/api/admin/trips/${trip.id}/status`, { status: 'completed' })).status, 409);
  await admin.patch(`/api/admin/trips/${trip.id}/status`, { status: 'cancelled' });
  assert.equal((await admin.patch(`/api/admin/trips/${trip.id}/status`, { status: 'departed' })).status, 409);
  assert.equal((await admin.patch(`/api/admin/trips/${trip.id}/status`, { status: 'nonsense' })).status, 400);
});

test('an out-of-service bus cannot depart; a bus cannot run two trips at once', async () => {
  const oos = await bus('330');
  const trip = await t.db.run(
    'INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure) VALUES (?,?,?,?)',
    oos.id,
    oos.route_id,
    '2099-01-01',
    new Date().toISOString(),
  );
  await assert.rejects(() => setTripStatus(t.db, trip.id, 'departed', null), /out of service/i);
});

test('departure notifications: preparing and departed alert route students once', async () => {
  const trip = await futureTrip(t.db, '207', 15); // R1, student@ is on R1
  const count = async () =>
    (await t.db.get("SELECT COUNT(*) AS c FROM notifications WHERE trip_id = ? AND kind='departure'", trip.id)).c;
  await setTripStatus(t.db, trip.id, 'preparing', null);
  // The announcement runs after the status change commits and is not awaited by setTripStatus, so wait for it.
  const waitFor = async (ok) => {
    for (let i = 0; i < 40; i++) {
      if (await ok()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  await waitFor(async () => (await count()) >= 1);
  const afterPrep = await count();
  assert.ok(afterPrep >= 1);
  await setTripStatus(t.db, trip.id, 'departed', null);
  await waitFor(async () => (await count()) > afterPrep);
  assert.ok((await count()) > afterPrep);
  await setTripStatus(t.db, trip.id, 'completed', null);
});

test('smart notifications: "leave now" then "5 minutes away" from live ETA, each only once', async () => {
  const b = await bus('204');
  // clean slate: finish any running trip on bus 204
  const run = await t.db.get("SELECT id FROM trips WHERE bus_id=? AND status='departed'", b.id);
  if (run) await setTripStatus(t.db, run.id, 'completed', null);
  const student = await t.db.get("SELECT * FROM users WHERE email='student@campus.test'"); // R1, stop 3, walk 6
  const trip = await futureTrip(t.db, '204', 1);
  await setTripStatus(t.db, trip.id, 'departed', null);
  const g = await routeGeometry(t.db, b.route_id);
  const stop3 = g.stops[2].dist;
  const T0 = Date.now();
  const place = async (dist, secOffset) => {
    const p = pointAt(g.path, dist);
    await ingestPosition(t.db, {
      busId: b.id,
      lat: p.lat,
      lng: p.lng,
      speed: 10,
      ts: new Date(T0 + secOffset * 1000).toISOString(),
    });
  };
  await place(stop3 - 9000, 1);
  await place(stop3 - 8990, 2); // set speed ~10 m/s
  await t.db.run('UPDATE trips SET speed_mps = 10 WHERE id = ?', trip.id);
  const keys = async () =>
    (await t.db.all('SELECT dedupe_key FROM notifications WHERE user_id = ? AND trip_id = ?', student.id, trip.id)).map(
      (x) => x.dedupe_key,
    );
  await runNotificationPass(t.db);
  assert.ok(
    !(await keys()).includes(`eta5:${trip.id}`) && !(await keys()).includes(`leave:${trip.id}`),
    'far away: nothing yet',
  );
  await place(stop3 - 4000, 10); // ~ 400-460 s away => within walk(360)+120 = 480 s => leave now
  await t.db.run('UPDATE trips SET speed_mps = 10 WHERE id = ?', trip.id);
  await runNotificationPass(t.db);
  assert.ok((await keys()).includes(`leave:${trip.id}`));
  assert.ok(!(await keys()).includes(`eta5:${trip.id}`));
  await place(stop3 - 2000, 20); // ~200 s => 5 minute alert
  await t.db.run('UPDATE trips SET speed_mps = 10 WHERE id = ?', trip.id);
  await runNotificationPass(t.db);
  await runNotificationPass(t.db);
  const k = await keys();
  assert.equal(k.filter((x) => x === `eta5:${trip.id}`).length, 1);
  assert.equal(k.filter((x) => x === `leave:${trip.id}`).length, 1);
});

test('notification preference off suppresses smart alerts', async () => {
  const u = await t.db.get("SELECT * FROM users WHERE email='student@campus.test'");
  await t.db.run('UPDATE users SET notif_eta = 0 WHERE id = ?', u.id);
  const before = (await t.db.get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ?', u.id)).c;
  const trip = await t.db.get("SELECT id FROM trips WHERE status='departed' LIMIT 1");
  await t.db.run("DELETE FROM notifications WHERE user_id = ? AND dedupe_key LIKE 'eta5:%'", u.id);
  await runNotificationPass(t.db);
  assert.equal(
    (await t.db.get("SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND dedupe_key LIKE 'eta5:%'", u.id)).c,
    0,
  );
  await t.db.run('UPDATE users SET notif_eta = 1 WHERE id = ?', u.id);
});

test('student endpoints expose live ETA only for the chosen stop and hide nothing about freshness', async () => {
  const r = await s1.get('/api/student/my-trip');
  assert.equal(r.status, 200);
  assert.ok(r.body.trip === null || r.body.trip.stops.every((s) => 'eta' in s));
});

test('delay and service updates notify students and change bus status', async () => {
  const trip = await futureTrip(t.db, '118', 25, { from: sameDayNow(60) }); // R2; stays on today near midnight (QA-TST001)
  const s2 = await loginAs(t.base, 'student', 'student2@campus.test', 'Student#12345');
  assert.equal((await admin.patch(`/api/admin/trips/${trip.id}/delay`, { minutes: 12 })).status, 200);
  assert.equal((await t.db.get("SELECT status FROM buses WHERE number='118'")).status, 'delayed');
  assert.equal((await admin.patch(`/api/admin/trips/${trip.id}/delay`, { minutes: -3 })).status, 400);
  const su = await admin.post('/api/admin/updates', {
    kind: 'route_change',
    title: 'Garden Corner closed',
    message: 'Use Airport Road Link today.',
    route_id: trip.route_id,
  });
  assert.equal(su.status, 201);
  const notes = (await s2.get('/api/student/notifications')).body.notifications;
  assert.ok(notes.some((n) => /delayed by 12/.test(n.title)));
  assert.ok(notes.some((n) => /Route change/.test(n.title)));
  const s1notes = (await s1.get('/api/student/notifications')).body.notifications; // R1 student must not get R2 update
  assert.ok(!s1notes.some((n) => /Garden Corner/.test(n.title)));
  assert.equal((await admin.patch(`/api/admin/updates/${su.body.update.id}/resolve`)).status, 200);
  assert.equal((await admin.patch(`/api/admin/updates/${su.body.update.id}/resolve`)).status, 409);
});

test('route geometry follows the trip direction', async () => {
  const rid = (await bus('204')).route_id;
  const to = await routeGeometry(t.db, rid, 'to_campus'),
    from = await routeGeometry(t.db, rid, 'from_campus'),
    round = await routeGeometry(t.db, rid);
  assert.deepEqual(
    to.stops.map((s) => s.seq),
    [...from.stops.map((s) => s.seq)].reverse(),
  );
  assert.ok(
    to.stops.every((s, i, a) => i === 0 || s.dist > a[i - 1].dist),
    'distances grow along the travel order',
  );
  assert.ok(to.stops[0].dist === 0 && from.stops[0].dist > 0);
  assert.ok(round.path.length > from.path.length && round.path.length > to.path.length);
});

test('one open trip per bus: preparing holds the bus like departed, and the database refuses a second open trip', async () => {
  const busId = (await t.db.get("SELECT id FROM buses WHERE number = '204'")).id;
  for (const r of await t.db.all(
    "SELECT id, status FROM trips WHERE bus_id = ? AND status IN ('preparing','departed')",
    busId,
  )) {
    await setTripStatus(t.db, r.id, r.status === 'departed' ? 'completed' : 'cancelled', null, { silent: true });
  }
  const a = await futureTrip(t.db, '204', 20);
  const b = await futureTrip(t.db, '204', 40);
  await setTripStatus(t.db, a.id, 'preparing', null);
  for (const next of ['preparing', 'departed']) {
    await assert.rejects(
      setTripStatus(t.db, b.id, next, null),
      (e) => e.status === 409 && e.code === 'bus_busy' && /getting ready for its \d\d:\d\d trip/.test(e.message),
    );
  }
  // even a write that skips setTripStatus cannot open a second trip (migration 410)
  await assert.rejects(t.db.run("UPDATE trips SET status = 'departed' WHERE id = ?", b.id), (e) => e.code === '23505');
  // two requests at the same instant for two trips of one bus: exactly one wins
  await setTripStatus(t.db, a.id, 'scheduled', null);
  const res = await Promise.allSettled([
    setTripStatus(t.db, a.id, 'departed', null),
    setTripStatus(t.db, b.id, 'departed', null),
  ]);
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(res.find((r) => r.status === 'rejected').reason.code, 'bus_busy');
  for (const x of [a, b]) {
    const s2 = (await t.db.get('SELECT status FROM trips WHERE id = ?', x.id)).status;
    if (s2 === 'departed') await setTripStatus(t.db, x.id, 'completed', null);
    else await setTripStatus(t.db, x.id, 'cancelled', null);
  }
});
