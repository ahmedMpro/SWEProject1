// Campus Simulator API (routes/sim.js, services/simulator.js). The simulator plays the outside world through the real doors:
// GPS via /api/ingest/batch with a simulated device key, trip changes via the trip state machine (no driver account involved),
// new trips via the one-off trip rules.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT, futureTrip } from './helper.js';
import { config } from '../src/config.js';
import { routeGeometry, setTripStatus } from '../src/services/transit.js';
import { pointAt } from '../src/geo.js';
import { releaseAbandonedSimKeys, SIM_ABANDON_MIN } from '../src/services/simulator.js';
import { runAnomalyPass } from '../src/services/anomaly.js';
import { runNotificationPass } from '../src/services/notifier.js';
import { correctionFactor, clearPredictionCache } from '../src/services/predict.js';

const KEY = process.env.SIM_KEY;
let t, admin, bus;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  bus = await t.db.get("SELECT * FROM buses WHERE number = '311'");
  // a clean bus: nothing left running on it from the seed
  for (const r of await t.db.all(
    "SELECT id FROM trips WHERE bus_id = ? AND status IN ('scheduled','preparing','departed')",
    bus.id,
  ))
    await setTripStatus(t.db, r.id, 'cancelled', null, { silent: true });
});
after(async () => {
  await t.close();
});

const sim = (key = KEY) => {
  const c = new Client(t.base);
  const h = key == null ? {} : { 'X-Sim-Key': key };
  return {
    get: (p) => c.get(`/api/sim${p}`, { headers: h }),
    post: (p, b) => c.post(`/api/sim${p}`, b, { headers: h }),
  };
};
const ingest = (key, fixes) =>
  new Client(t.base).post('/api/ingest/batch', { fixes }, { headers: { 'X-Device-Key': key } });
const settle = () => new Promise((r) => setTimeout(r, 150)); // trip events notify asynchronously (Observer)
// Trips are for today only: skip the trip tests in the last minutes before midnight.
const lateNight = () => {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes() > 24 * 60 - 20;
};

test('SIM-01 the API is off without SIM_KEY (plain 404), and refuses a missing or wrong key', async () => {
  const saved = config.simKey;
  config.simKey = '';
  try {
    assert.equal((await sim().get('/hello')).status, 404);
  } finally {
    config.simKey = saved;
  }
  assert.equal((await sim(null).get('/hello')).status, 401);
  assert.equal((await sim('wrong-key-wrong-key-wrong').get('/world')).status, 401);
  assert.equal((await sim(`${KEY}x`).get('/world')).status, 401);
  assert.equal((await sim().get('/hello')).status, 200);
  const student = await loginAs(t.base, ...STUDENT);
  assert.equal((await student.get('/api/sim/world')).status, 401, 'a signed-in user without the key gets nothing');
  const noCsrf = await new Client(t.base).post(
    '/api/sim/buses/1/release',
    {},
    { csrf: false, headers: { 'X-Sim-Key': KEY } },
  );
  assert.equal(noCsrf.status, 403, 'POSTs still need the CSRF header');
});

test('SIM-02 world: routes with their stops, buses with driver, key state and trips, and the limits the system applies', async () => {
  const r = await sim().get('/world');
  assert.equal(r.status, 200);
  const w = r.body;
  assert.ok(w.campus?.lat);
  assert.ok(w.routes.length && w.routes.every((x) => Array.isArray(x.stops)));
  const b = w.buses.find((x) => x.number === '311');
  assert.equal(b.route_id, bus.route_id);
  assert.ok(b.driver?.name, 'the driver the simulator will play');
  assert.deepEqual(Object.keys(b.key).sort(), ['held', 'hint', 'last_used_at', 'real_key', 'seen_age_sec']);
  assert.ok(Array.isArray(b.blockers));
  assert.equal(w.settings.stale_after_sec, config.staleAfterSec);
  assert.equal(w.settings.stop_max_min, config.stopMaxMin);
  assert.equal(w.settings.off_route_m, 500);
  assert.ok(!JSON.stringify(w).includes('key_hash'), 'no secrets');
});

test('SIM-03 take over: a real key is only replaced on request; the simulated key feeds the real ingest door, labelled simulated', async () => {
  const real = await admin.post(`/api/gps/buses/${bus.id}/key`, { label: 'real phone' });
  assert.equal(real.status, 201);
  const refused = await sim().post(`/buses/${bus.id}/take-over`, {});
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'real_key_active');
  const r = await sim().post(`/buses/${bus.id}/take-over`, { replace_real: true });
  assert.equal(r.status, 201);
  assert.equal(r.body.device.simulated, 1);
  assert.equal(
    (await new Client(t.base).get('/api/ingest/whoami', { headers: { 'X-Device-Key': real.body.key } })).status,
    401,
    'the real key was replaced',
  );

  const p = await t.db.get('SELECT * FROM stops WHERE is_campus = 1');
  const out = await ingest(r.body.key, [{ ts: new Date().toISOString(), lat: p.lat, lng: p.lng, speed_mps: 0 }]);
  assert.equal(out.body.accepted, 1);
  assert.equal((await t.db.get('SELECT source FROM bus_positions WHERE bus_id = ?', bus.id)).source, 'demo');
  assert.equal(
    (await t.db.get('SELECT simulated FROM gps_fixes WHERE bus_id = ? ORDER BY ts DESC LIMIT 1', bus.id)).simulated,
    1,
    'raw history is labelled too',
  );
  assert.equal(
    (await new Client(t.base).get('/api/public/overview')).body.data_mode,
    'demo',
    'every screen shows the simulated banner',
  );
  const dev = (await admin.get('/api/gps/devices')).body.devices.find((d) => d.number === '311');
  assert.equal(dev.data, 'simulated');
  const w = (await sim().get('/world')).body.buses.find((x) => x.number === '311');
  assert.deepEqual([w.key.held, w.key.real_key], [true, false]);
  assert.equal(w.position.simulated, true);
  bus.simKey = r.body.key;
});

test('SIM-04 a simulated trip runs through the driver rules and the real ingest; the feed shows what the system did', async (tc) => {
  if (lateNight()) return tc.skip('too close to midnight for a same-day trip');
  // a student on this route with a stop, so the trip has an audience
  await t.db.run(
    "UPDATE users SET route_id = ?, stop_id = (SELECT stop_id FROM route_stops WHERE route_id = ? ORDER BY seq LIMIT 1), notif_departure = 1, notif_eta = 1 WHERE email = 'student@campus.test'",
    bus.route_id,
    bus.route_id,
  );
  const since = new Date(Date.now() - 1000).toISOString();
  const created = await sim().post(`/buses/${bus.id}/trips`, { in_minutes: 2, direction: 'from_campus' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const trip = created.body.trip;
  assert.equal(trip.source, 'demo');
  assert.equal(trip.direction, 'from_campus');
  const clash = await sim().post(`/buses/${bus.id}/trips`, { in_minutes: 3 });
  assert.equal(clash.status, 409, 'the one-off trip rules apply (same bus within 15 min)');

  assert.equal((await sim().post(`/trips/${trip.id}/fly`, {})).status, 404);
  assert.equal((await sim().post(`/trips/${trip.id}/complete`, {})).status, 409, 'the trip state machine applies');
  assert.equal((await sim().post(`/trips/${trip.id}/start`, {})).body.trip.status, 'preparing');
  assert.equal((await sim().post(`/trips/${trip.id}/depart`, {})).body.trip.status, 'departed');
  await settle();

  // drive: a fix at the start, then skip ahead 2 km (a simulator key may), then run to the end
  await t.db.run('DELETE FROM bus_positions WHERE bus_id = ?', bus.id); // SIM-03's parked fix is newer than these
  const g = await routeGeometry(t.db, bus.route_id, 'from_campus');
  const at = (d, msAgo) => {
    const p = pointAt(g.path, d);
    return { ts: new Date(Date.now() - msAgo).toISOString(), lat: p.lat, lng: p.lng, speed_mps: 10 };
  };
  assert.equal((await ingest(bus.simKey, [at(10, 6000), at(60, 3000)])).body.accepted, 2);
  const skip = await ingest(bus.simKey, [at(Math.min(2000, g.path.length / 2), 0)]);
  assert.equal(skip.body.accepted, 1, 'no impossible-jump refusal for a simulator key');
  const mid = await t.db.get('SELECT progress_m, speed_mps FROM trips WHERE id = ?', trip.id);
  assert.ok(mid.progress_m > 500);
  assert.ok(
    mid.speed_mps == null || mid.speed_mps <= 60,
    `a skip-ahead must not poison the observed speed (got ${mid.speed_mps})`,
  );
  await new Promise((r) => setTimeout(r, 1100));
  const end = await ingest(bus.simKey, [at(g.path.length, 0)]);
  assert.equal(end.body.accepted, 1);
  assert.equal(
    (await t.db.get('SELECT status FROM trips WHERE id = ?', trip.id)).status,
    'completed',
    'reaching the end completes it, as for a real device',
  );

  const feed = await sim().get(`/feed?buses=${bus.id}&since=${encodeURIComponent(since)}`);
  assert.equal(feed.status, 200);
  const ev = feed.body.events;
  const notes = ev.filter((e) => e.type === 'notification');
  assert.ok(
    notes.some((n) => /is preparing to leave/.test(n.title) && n.recipients >= 1),
    JSON.stringify(notes),
  );
  assert.ok(notes.some((n) => /has left the university/.test(n.title)));
  const trips = ev.filter((e) => e.type === 'trip');
  assert.ok(
    trips.some((e) => e.action === 'trip.departed' && e.actor === 'Campus Simulator'),
    'the audit log names the simulator, not a driver',
  );
  assert.ok(!trips.some((e) => e.action.startsWith('driver.')), 'no driver action is involved');
  assert.ok(trips.some((e) => e.action === 'trip.create' && e.actor === 'Campus Simulator'));
  assert.ok(
    ev.some((e) => e.type === 'stop_reached'),
    'stop passages are recorded',
  );
  assert.deepEqual(
    ev.map((e) => e.at),
    [...ev.map((e) => e.at)].sort(),
    'oldest first',
  );
  const passage = await t.db.get('SELECT source FROM stop_passages WHERE trip_id = ? LIMIT 1', trip.id);
  assert.equal(passage.source, 'simulator', 'kept apart from the history the smart ETA learns from');
  assert.equal(
    (await t.db.get('SELECT simulated FROM gps_fixes WHERE bus_id = ? ORDER BY ts DESC LIMIT 1', bus.id)).simulated,
    1,
  );
  // notifications about a simulated bus say so (A2)
  assert.ok(
    notes.filter((n) => !n.to_admins).every((n) => n.title.startsWith('Simulated: ')),
    JSON.stringify(notes.map((n) => n.title)),
  );
  assert.ok(
    notes.every((n) => Array.isArray(n.names) && n.names.length <= 5),
    'at most 5 names per row',
  );
  // the end-of-route completion is audited, so it shows in the log (A7)
  assert.ok(
    trips.some((e) => e.action === 'trip.completed' && /end of its route/.test(e.actor)),
    JSON.stringify(trips),
  );
});

test('SIM-05 the simulator can only drive buses it holds; feed input is checked', async () => {
  const other = await t.db.get("SELECT * FROM buses WHERE number = '204'");
  const tr = await t.db.get(
    "SELECT id FROM trips WHERE bus_id = ? AND status IN ('scheduled','preparing') LIMIT 1",
    other.id,
  );
  if (tr) {
    const r = await sim().post(`/trips/${tr.id}/start`, {});
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'not_held');
  }
  assert.equal((await sim().post(`/buses/${other.id}/trips`, { in_minutes: 5 })).body.code, 'not_held');
  assert.equal((await sim().post(`/buses/${other.id}/release`, {})).status, 409);
  assert.equal((await sim().get('/feed?buses=abc')).status, 400);
  assert.equal((await sim().get('/feed?buses=1&since=yesterday-ish')).status, 400);
  assert.deepEqual((await sim().get('/feed?buses=')).body.events, []);
  assert.equal((await sim().get('/trips/999999/geometry')).status, 404);
});

test('SIM-06 geometry: the path a trip follows, with the distance of every stop along it', async (tc) => {
  if (lateNight()) return tc.skip('too close to midnight for a same-day trip');
  const created = await sim().post(`/buses/${bus.id}/trips`, { in_minutes: 40, direction: 'to_campus' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const g = (await sim().get(`/trips/${created.body.trip.id}/geometry`)).body;
  assert.equal(g.direction, 'to_campus');
  assert.equal(g.path.points.length, g.path.cum.length);
  assert.ok(g.path.length > 0);
  const last = g.path.points.at(-1);
  assert.deepEqual([last.lat, last.lng], [g.campus.lat, g.campus.lng], 'to campus ends at the campus');
  assert.ok(g.stops.every((s, i) => i === 0 || s.dist > g.stops[i - 1].dist));
  bus.pendingTrip = created.body.trip.id;
});

test('SIM-07 release: the key stops working, unfinished simulated trips are cancelled quietly, the bus is free again', async () => {
  const notesBefore = (await t.db.get('SELECT COUNT(*) AS c FROM notifications')).c;
  const r = await sim().post(`/buses/${bus.id}/release`, {});
  assert.equal(r.status, 200);
  if (bus.pendingTrip) {
    assert.ok(r.body.cancelled_trips >= 1);
    assert.equal((await t.db.get('SELECT status FROM trips WHERE id = ?', bus.pendingTrip)).status, 'cancelled');
  }
  await settle();
  assert.equal(
    (await t.db.get('SELECT COUNT(*) AS c FROM notifications')).c,
    notesBefore,
    'no student is told about a simulator clean-up',
  );
  assert.equal((await ingest(bus.simKey, [{ ts: new Date().toISOString(), lat: 30, lng: 31 }])).status, 401);
  await t.db.run("UPDATE bus_positions SET ts = now() - interval '10 minutes' WHERE source = 'demo'");
  assert.equal(
    (await new Client(t.base).get('/api/public/overview')).body.data_mode,
    'live',
    'no simulated data on the map any more',
  );
  const actions = (
    await t.db.all(
      "SELECT action FROM audit_log WHERE entity = 'bus' AND entity_id = ? AND action LIKE 'gps.key.%' ORDER BY id",
      bus.id,
    )
  ).map((a) => a.action);
  assert.deepEqual(actions.slice(-2), ['gps.key.simulate', 'gps.key.release']);
});

test('SIM-08 batches of one bus arriving at the same time never make an on-route bus look off route', async (tc) => {
  if (lateNight()) return tc.skip('too close to midnight for a same-day trip');
  const b = await t.db.get("SELECT * FROM buses WHERE number = '156'");
  for (const r of await t.db.all(
    "SELECT id FROM trips WHERE bus_id = ? AND status IN ('scheduled','preparing','departed')",
    b.id,
  ))
    await setTripStatus(t.db, r.id, 'cancelled', null, { silent: true });
  await t.db.run('DELETE FROM bus_positions WHERE bus_id = ?', b.id);
  const key = (await sim().post(`/buses/${b.id}/take-over`, { replace_real: true })).body.key;
  const trip = (await sim().post(`/buses/${b.id}/trips`, { in_minutes: 1, direction: 'from_campus' })).body.trip;
  assert.equal((await sim().post(`/trips/${trip.id}/depart`, {})).body.trip.status, 'departed');
  const g = await routeGeometry(t.db, b.route_id, 'from_campus');
  const base = Date.now() - 20000;
  // 16 one-fix batches, 150 m apart (a fast bus), all sent at once: the server may receive them in any order
  const batches = Array.from({ length: 16 }, (_, i) => {
    const p = pointAt(g.path, 100 + i * 150);
    return [{ ts: new Date(base + i * 1000).toISOString(), lat: p.lat, lng: p.lng, speed_mps: 30 }];
  });
  const out = await Promise.all(batches.reverse().map((f) => ingest(key, f)));
  assert.ok(out.every((r) => r.status === 200));
  const off = (await t.db.get("SELECT COUNT(*) AS c FROM gps_events WHERE trip_id = ? AND kind = 'off_route'", trip.id))
    .c;
  assert.equal(off, 0, 'an older fix processed after a newer one is out of order, not off route');
  const row = await t.db.get('SELECT progress_m, off_route FROM trips WHERE id = ?', trip.id);
  assert.equal(row.off_route, 0);
  assert.ok(row.progress_m > 100, 'progress still moves forward');
  await sim().post(`/buses/${b.id}/release`, {});
});

test('SIM-09 the simulator needs no driver account: it works when the bus driver has no sign-in at all', async (tc) => {
  if (lateNight()) return tc.skip('too close to midnight for a same-day trip');
  const b = await t.db.get("SELECT * FROM buses WHERE number = '204'");
  for (const r of await t.db.all(
    "SELECT id FROM trips WHERE bus_id = ? AND status IN ('scheduled','preparing','departed')",
    b.id,
  ))
    await setTripStatus(t.db, r.id, 'cancelled', null, { silent: true });
  await t.db.run('UPDATE drivers SET username = NULL, password_hash = NULL WHERE id = ?', b.driver_id);
  await sim().post(`/buses/${b.id}/take-over`, { replace_real: true });
  const trip = (await sim().post(`/buses/${b.id}/trips`, { in_minutes: 1 })).body.trip;
  assert.equal((await sim().post(`/trips/${trip.id}/start`, {})).body.trip.status, 'preparing');
  assert.equal((await sim().post(`/trips/${trip.id}/depart`, {})).body.trip.status, 'departed');
  assert.equal((await sim().post(`/trips/${trip.id}/depart`, {})).status, 200, 'pressing it twice is not an error');
  assert.equal((await sim().post(`/trips/${trip.id}/complete`, {})).body.trip.status, 'completed');
  await sim().post(`/buses/${b.id}/release`, {});
});

const cleanBus = async (number) => {
  const b = await t.db.get('SELECT * FROM buses WHERE number = ?', number);
  for (const r of await t.db.all(
    "SELECT id FROM trips WHERE bus_id = ? AND status IN ('scheduled','preparing','departed')",
    b.id,
  ))
    await setTripStatus(t.db, r.id, 'cancelled', null, { silent: true });
  await t.db.run('DELETE FROM bus_positions WHERE bus_id = ?', b.id);
  return b;
};

test('SIM-10 a held bus stays held while the app checks in; one not heard from is released by the server (audit A3)', async (tc) => {
  if (lateNight()) return tc.skip('too close to midnight for a same-day trip');
  const b = await cleanBus('311');
  await t.db.run("UPDATE bus_positions SET ts = now() - interval '10 minutes' WHERE source = 'demo'");
  const key = (await sim().post(`/buses/${b.id}/take-over`, { replace_real: true })).body.key;
  const trip = (await sim().post(`/buses/${b.id}/trips`, { in_minutes: 30 })).body.trip;
  assert.deepEqual(
    (await sim().post('/heartbeat', { buses: [b.id, 999999] })).body.held,
    [b.id],
    'only the buses it really holds',
  );
  assert.equal((await sim().post('/heartbeat', { buses: ['x'] })).status, 400);
  assert.equal(await releaseAbandonedSimKeys(t.db), 0, 'still checking in');
  assert.equal((await new Client(t.base).get('/api/public/overview')).body.data_mode, 'demo');

  await t.db.run(
    `UPDATE bus_device_keys SET sim_seen_at = now() - interval '${SIM_ABANDON_MIN + 1} minutes' WHERE bus_id = ? AND revoked_at IS NULL`,
    b.id,
  );
  assert.ok((await sim().get('/world')).body.buses.find((x) => x.id === b.id).key.seen_age_sec >= SIM_ABANDON_MIN * 60);
  assert.equal(
    (await new Client(t.base).get('/api/public/overview')).body.data_mode,
    'live',
    'a silent simulator no longer keeps the banner on',
  );

  assert.equal(await releaseAbandonedSimKeys(t.db), 1);
  assert.equal(
    (await ingest(key, [{ ts: new Date().toISOString(), lat: 30, lng: 31 }])).status,
    401,
    'the key stops working',
  );
  assert.equal(
    (await t.db.get('SELECT status FROM trips WHERE id = ?', trip.id)).status,
    'cancelled',
    'its simulated trip is closed',
  );
  assert.match(
    (
      await t.db.get(
        "SELECT detail FROM audit_log WHERE action = 'gps.key.release' AND entity_id = ? ORDER BY id DESC LIMIT 1",
        b.id,
      )
    ).detail,
    /not heard from/,
  );
  assert.deepEqual((await sim().post('/heartbeat', { buses: [b.id] })).body.held, [], 'the app learns it lost the bus');
  assert.equal((await sim().post(`/buses/${b.id}/release`, {})).body.code, 'not_held');
});

test('SIM-11 the world says what blocks a bus and what students see; notices and findings about a simulated bus are labelled, never e-mailed', async (tc) => {
  if (lateNight()) return tc.skip('too close to midnight for a same-day trip');
  const b = await cleanBus('311');
  await t.db.run('UPDATE buses SET driver_id = NULL WHERE id = ?', b.id);
  try {
    const w = (await sim().get('/world')).body.buses.find((x) => x.id === b.id);
    assert.ok(w.blockers.includes('no_driver'), JSON.stringify(w.blockers));
  } finally {
    await t.db.run('UPDATE buses SET driver_id = ? WHERE id = ?', b.driver_id, b.id);
  }
  assert.ok(!(await sim().get('/world')).body.buses.find((x) => x.id === b.id).blockers.includes('no_driver'));

  const g = await routeGeometry(t.db, b.route_id, 'from_campus');
  const stop = g.stops[0];
  await t.db.run(
    "UPDATE users SET route_id = ?, stop_id = ?, notif_departure = 1, notif_eta = 1, email_reminders = 1, walk_minutes = 0 WHERE email = 'student@campus.test'",
    b.route_id,
    stop.id,
  );
  const student = await t.db.get("SELECT id FROM users WHERE email = 'student@campus.test'");
  const mails = async () => (await t.db.get('SELECT COUNT(*) AS c FROM email_outbox WHERE user_id = ?', student.id)).c;
  const mailBefore = await mails();

  const key = (await sim().post(`/buses/${b.id}/take-over`, { replace_real: true })).body.key;
  const trip = (await sim().post(`/buses/${b.id}/trips`, { in_minutes: 1, direction: 'from_campus' })).body.trip;
  await sim().post(`/trips/${trip.id}/depart`, {});
  await settle();
  const near = pointAt(g.path, Math.max(20, stop.dist - 150));
  const start = pointAt(g.path, 10);
  await ingest(key, [
    { ts: new Date(Date.now() - 3000).toISOString(), lat: start.lat, lng: start.lng, speed_mps: 8 },
    { ts: new Date().toISOString(), lat: near.lat, lng: near.lng, speed_mps: 8 },
  ]);

  const view = (await sim().get('/world')).body.buses
    .find((x) => x.id === b.id)
    .trips.find((x) => x.id === trip.id).student_view;
  assert.equal(view.stops.length, g.stops.length, 'every collection point, as the student app gets them');
  assert.equal(view.stops.find((s) => s.id === stop.id).kind, 'live');

  await runNotificationPass(t.db);
  const notes = await t.db.all(
    'SELECT kind, title FROM notifications WHERE trip_id = ? AND user_id = ?',
    trip.id,
    student.id,
  );
  assert.ok(
    notes.some((n) => n.kind === 'eta' && /^Simulated: Bus \S+ is about \d+ min away$/.test(n.title)),
    JSON.stringify(notes),
  );
  assert.ok(notes.some((n) => /^Simulated: .* has left the university$/.test(n.title)));
  assert.equal(await mails(), mailBefore, 'nothing about a simulated bus is e-mailed');

  for (let i = 0; i < 3; i++)
    await t.db.run(
      "INSERT INTO gps_events (bus_id, trip_id, kind, ts) VALUES (?,?,'off_route', now() - interval '1 second')",
      b.id,
      trip.id,
    ); // a moment ago: the pass counts up to Date.now() (whole ms), now() has microseconds
  await runAnomalyPass(t.db);
  assert.equal(
    (await t.db.get("SELECT simulated FROM anomalies WHERE trip_id = ? AND kind = 'repeat_off_route'", trip.id))
      .simulated,
    1,
  );
  assert.equal(
    (await admin.get('/api/admin/anomalies')).body.anomalies.find((a) => a.trip_id === trip.id).simulated,
    1,
    'the admin list carries the label',
  );
  await sim().post(`/buses/${b.id}/release`, {});
  await t.db.run("UPDATE users SET email_reminders = 0 WHERE email = 'student@campus.test'");
});

test('SIM-12 the smart ETA never learns from a live simulator run (audit A1)', async () => {
  const b = await t.db.get('SELECT id, route_id FROM buses WHERE route_id IS NOT NULL LIMIT 1');
  const route = b.route_id;
  const tripIds = [];
  for (let i = 0; i < 10; i++) {
    // ten finished trips on a past day, only to hang passages on (removed afterwards)
    tripIds.push(
      (
        await t.db.run(
          "INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, status, source) VALUES (?,?, '2026-01-04', ?, 'cancelled', 'demo')",
          b.id,
          route,
          new Date(Date.UTC(2026, 0, 4, 1, i)).toISOString(),
        )
      ).id,
    );
  }
  const STOP = 990001;
  const HOUR = 3;
  const DAY = 0;
  const add = (source, ratio) =>
    Promise.all(
      tripIds.map((id) =>
        t.db.run(
          'INSERT INTO stop_passages (trip_id, route_id, stop_id, weekday, hour_bucket, scheduled_offset_min, actual_offset_min, source) VALUES (?,?,?,?,?,?,?,?)',
          id,
          route,
          STOP,
          DAY,
          HOUR,
          10,
          10 * ratio,
          source,
        ),
      ),
    );
  try {
    await add('simulator', 0.3); // a skip-ahead run at 4x: absurdly fast
    clearPredictionCache(t.db);
    assert.equal(await correctionFactor(t.db, route, STOP, DAY, HOUR), null, 'simulator passages are not history');
    await t.db.run('DELETE FROM stop_passages WHERE stop_id = ?', STOP);
    await add('demo', 1.2); // seeded history, recorded at real speed
    clearPredictionCache(t.db);
    const f = await correctionFactor(t.db, route, STOP, DAY, HOUR);
    assert.equal(f.factor, 1.2);
    assert.equal(f.simulated, true, 'still labelled simulated history');
  } finally {
    await t.db.run('DELETE FROM trips WHERE id = ANY(?)', tripIds);
    clearPredictionCache(t.db);
  }
});

test('SIM-13 inherited object keys are not trip actions: driver and simulator both answer 404 "Unknown action"', async () => {
  const b = await t.db.get("SELECT * FROM buses WHERE number = '207'");
  assert.equal((await sim().post(`/buses/${b.id}/take-over`, { replace_real: true })).status, 201);
  const trip = await futureTrip(t.db, '207', 30);
  const d = await t.db.get('SELECT id FROM drivers WHERE active = 1 AND username IS NULL ORDER BY id LIMIT 1');
  await t.db.run('UPDATE trips SET driver_id = ? WHERE id = ?', d.id, trip.id);
  const set = await admin.put(`/api/driver/admin/drivers/${d.id}/login`, {
    username: 'protokeys',
    password: 'Drive#2026x',
  });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const drv = new Client(t.base);
  assert.equal(
    (await drv.post('/api/driver/auth/login', { username: 'protokeys', password: 'Drive#2026x' })).status,
    200,
  );
  for (const action of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    for (const r of [
      await drv.post(`/api/driver/trips/${trip.id}/${action}`),
      await sim().post(`/trips/${trip.id}/${action}`),
    ]) {
      assert.equal(r.status, 404, `${action}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.error, 'Unknown action');
    }
  }
  assert.equal(
    (await t.db.get('SELECT status FROM trips WHERE id = ?', trip.id)).status,
    'scheduled',
    'nothing changed',
  );
});
