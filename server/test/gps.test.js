import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT, futureTrip } from './helper.js';
import { setTripStatus, getLastFix, tripView, routeGeometry } from '../src/services/transit.js';
import { screenFix, impossibleJump, GPS } from '../src/services/gps.js';
import { pointAt } from '../src/geo.js';

let t, admin, bus;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  bus = await t.db.get("SELECT * FROM buses WHERE number = '311'");
});
after(async () => {
  await t.close();
});

const anon = () => new Client(t.base);
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
// ~11 m per 0.0001 deg of latitude; the base point is arbitrary (no trip is running, so no route is involved).
const fix = (msAgo, i = 0, extra = {}) => ({
  ts: iso(msAgo),
  lat: 30.0 + i * 0.0001,
  lng: 31.0,
  speed_mps: 5,
  heading: 0,
  ...extra,
});
const send = (key, fixes) => anon().post('/api/ingest/batch', { fixes }, { headers: { 'X-Device-Key': key } });
async function newKey(b = bus) {
  const r = await admin.post(`/api/gps/buses/${b.id}/key`, { label: 'M2 test phone' });
  assert.equal(r.status, 201);
  return r.body.key;
}
const fixCount = async () => (await t.db.get('SELECT COUNT(*) AS c FROM gps_fixes WHERE bus_id = ?', bus.id)).c;

test('GPS-01 device keys: admin only, stored hashed, shown once, rotate and revoke', async () => {
  assert.equal((await anon().post(`/api/gps/buses/${bus.id}/key`, {})).status, 401);
  const student = await loginAs(t.base, ...STUDENT);
  assert.equal((await student.post(`/api/gps/buses/${bus.id}/key`, {})).status, 401);
  assert.equal((await admin.post('/api/gps/buses/99999/key', {})).status, 404);

  const k1 = await newKey();
  assert.match(k1, /^cmk_[\w-]{43}$/);
  const rows = await t.db.all('SELECT * FROM bus_device_keys WHERE bus_id = ?', bus.id);
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].key_hash, k1, 'the plain key is never stored');
  assert.ok(!JSON.stringify(rows).includes(k1));
  assert.equal(rows[0].key_hint, k1.slice(-4));
  assert.equal((await anon().get('/api/ingest/whoami', { headers: { 'X-Device-Key': k1 } })).body.bus_number, '311');

  const k2 = await newKey(); // rotate
  assert.notEqual(k1, k2);
  assert.equal(
    (await anon().get('/api/ingest/whoami', { headers: { 'X-Device-Key': k1 } })).status,
    401,
    'the old key stops working',
  );
  assert.equal((await anon().get('/api/ingest/whoami', { headers: { 'X-Device-Key': k2 } })).status, 200);
  assert.equal(
    (await t.db.get('SELECT COUNT(*) AS c FROM bus_device_keys WHERE bus_id = ? AND revoked_at IS NULL', bus.id)).c,
    1,
  );

  assert.equal((await admin.del(`/api/gps/buses/${bus.id}/key`)).status, 200);
  assert.equal((await anon().get('/api/ingest/whoami', { headers: { 'X-Device-Key': k2 } })).status, 401);
  assert.equal((await admin.del(`/api/gps/buses/${bus.id}/key`)).status, 409, 'nothing left to revoke');
  const actions = (
    await t.db.all("SELECT action FROM audit_log WHERE entity = 'bus' AND action LIKE 'gps.key.%' ORDER BY id")
  ).map((a) => a.action);
  assert.deepEqual(actions, ['gps.key.create', 'gps.key.rotate', 'gps.key.revoke']);
});

test("GPS-02 a bad, missing, malformed or other bus's key is refused (no cookie, no CSRF header needed for a valid one)", async () => {
  const key = await newKey();
  for (const h of [
    {},
    { 'X-Device-Key': 'nope' },
    { 'X-Device-Key': `${key}x` },
    { 'X-Device-Key': 'cmk_' + 'A'.repeat(43) },
  ]) {
    assert.equal((await anon().post('/api/ingest/batch', { fixes: [fix(5000)] }, { headers: h })).status, 401);
  }
  assert.equal(
    (await anon().post('/api/ingest/batch', { fixes: [fix(5000)] }, { csrf: false, headers: { 'X-Device-Key': key } }))
      .status,
    200,
  );
  // the old shared ingest key is not a device key
  assert.equal(
    (
      await anon().post(
        '/api/ingest/batch',
        { fixes: [fix(5000)] },
        { headers: { 'X-Device-Key': 'test-ingest-key-123' } },
      )
    ).status,
    401,
  );
});

test('GPS-03 a batch moves the bus: latest position, history, getLastFix', async () => {
  await t.db.run('DELETE FROM gps_fixes WHERE bus_id = ?', bus.id);
  await t.db.run('DELETE FROM bus_positions WHERE bus_id = ?', bus.id);
  assert.equal(await getLastFix(t.db, bus.id), null, 'no fix yet: null, never a guess');
  const key = await newKey();
  const fixes = [fix(50000, 0), fix(40000, 1), fix(30000, 2), fix(20000, 3), fix(10000, 4)];
  const r = await send(key, fixes);
  assert.equal(r.status, 200);
  assert.equal(r.body.received, 5);
  assert.equal(r.body.accepted, 5);
  assert.equal(r.body.rejected, 0);
  assert.equal(r.body.latest_ts, fixes[4].ts);
  const last = await getLastFix(t.db, bus.id);
  assert.equal(last.ts, fixes[4].ts);
  assert.equal(last.lat, fixes[4].lat);
  const pos = await t.db.get('SELECT * FROM bus_positions WHERE bus_id = ?', bus.id);
  assert.equal(pos.source, 'device');
  assert.equal(await fixCount(), 5);
  const log = await t.db.get('SELECT * FROM gps_ingest_log WHERE bus_id = ? ORDER BY id DESC LIMIT 1', bus.id);
  assert.equal(log.accepted, 5);
  assert.equal(log.error, null);
});

test('GPS-04 re-sending a batch is idempotent (duplicates counted, nothing stored twice)', async () => {
  await t.db.run('DELETE FROM gps_fixes WHERE bus_id = ?', bus.id);
  await t.db.run('DELETE FROM bus_positions WHERE bus_id = ?', bus.id);
  const key = await newKey();
  const fixes = [fix(30000, 0), fix(20000, 1), fix(10000, 2)];
  assert.equal((await send(key, fixes)).body.accepted, 3);
  const again = await send(key, fixes);
  assert.equal(again.body.accepted, 0);
  assert.equal(again.body.duplicates, 3);
  assert.equal(await fixCount(), 3);
  const mixed = await send(key, [...fixes, fix(5000, 3)]);
  assert.equal(mixed.body.duplicates, 3);
  assert.equal(mixed.body.accepted, 1);
  assert.equal(await fixCount(), 4);
});

test("GPS-05 out-of-order: a shuffled batch is applied oldest first; fixes older than the bus's latest are history only", async () => {
  await t.db.run('DELETE FROM gps_fixes WHERE bus_id = ?', bus.id);
  await t.db.run('DELETE FROM bus_positions WHERE bus_id = ?', bus.id);
  const key = await newKey();
  const a = fix(60000, 0);
  const b = fix(50000, 1);
  const c = fix(40000, 2);
  const r = await send(key, [c, a, b]); // newest first
  assert.equal(r.body.accepted, 3);
  assert.equal((await getLastFix(t.db, bus.id)).ts, c.ts, 'the newest fix wins, whatever the order');
  const late = fix(55000, 9); // arrives after c was applied, but happened before it
  const r2 = await send(key, [late]);
  assert.equal(r2.body.accepted, 0);
  assert.equal(r2.body.out_of_order, 1);
  assert.equal((await getLastFix(t.db, bus.id)).ts, c.ts, 'the bus did not jump back');
  assert.equal(await fixCount(), 4, 'kept as history');
});

test('GPS-06 noise is rejected and COUNTED by reason, never stored, never silently dropped', async () => {
  await t.db.run('DELETE FROM gps_fixes WHERE bus_id = ?', bus.id);
  await t.db.run('DELETE FROM bus_positions WHERE bus_id = ?', bus.id);
  const key = await newKey();
  assert.equal((await send(key, [fix(60000, 0)])).body.accepted, 1);
  const noisy = [
    fix(50000, 1), // good
    fix(45000, 0, { lat: 30.2 }), // ~22 km away 5 s later: impossible speed
    fix(40000, 2, { accuracy_m: 500 }), // poor accuracy
    { ...fix(35000, 3), lat: 95 }, // invalid coordinate
    { ...fix(30000, 3), lat: 0, lng: 0 }, // null island
    { ...fix(25000, 3), ts: 'yesterday-ish' }, // invalid timestamp
    { ...fix(20000, 3), lat: '30.0' }, // number sent as text
    { ...fix(15000, 3), speed_mps: -4 }, // negative speed
    { ...fix(-3600000, 3) }, // an hour in the future
    fix(2 * 24 * 3600 * 1000, 3), // two days old
    fix(5000, 4), // good
  ];
  const r = await send(key, noisy);
  assert.equal(r.status, 200);
  assert.equal(r.body.received, 11);
  assert.equal(r.body.accepted, 2);
  assert.deepEqual(r.body.rejected_by_reason, {
    invalid: 5,
    future: 1,
    too_old: 1,
    poor_accuracy: 1,
    impossible_speed: 1,
  });
  assert.equal(r.body.rejected, 9);
  assert.equal(r.body.accepted + r.body.rejected, 11, 'every fix is accounted for');
  assert.equal(await fixCount(), 3, 'the jump and the other noise were not stored');
  const log = await t.db.get('SELECT * FROM gps_ingest_log WHERE bus_id = ? ORDER BY id DESC LIMIT 1', bus.id);
  assert.deepEqual(
    [log.rejected_invalid, log.rejected_future, log.rejected_old, log.rejected_accuracy, log.rejected_speed],
    [5, 1, 1, 1, 1],
  );
  const pos = await getLastFix(t.db, bus.id);
  assert.ok(Math.abs(pos.lat - 30.0004) < 1e-9, 'the bus is where the last GOOD fix put it');
});

test('GPS-07 body validation: empty, oversized and non-list batches are 400 and logged as batch errors', async () => {
  const key = await newKey();
  const before = (await t.db.get('SELECT COUNT(*) AS c FROM gps_ingest_log WHERE error IS NOT NULL')).c;
  assert.equal((await send(key, [])).status, 400);
  assert.equal((await send(key, 'nope')).status, 400);
  assert.equal((await anon().post('/api/ingest/batch', {}, { headers: { 'X-Device-Key': key } })).status, 400);
  const many = Array.from({ length: GPS.maxBatch + 1 }, (_, i) => fix(100000 - i * 100, i % 50));
  assert.equal((await send(key, many)).status, 400);
  assert.equal((await t.db.get('SELECT COUNT(*) AS c FROM gps_ingest_log WHERE error IS NOT NULL')).c, before + 4);
  const max = Array.from({ length: GPS.maxBatch }, (_, i) =>
    fix(1000000 - i * 1000, 0, { lat: 30 + (i % 2) * 0.00001 }),
  );
  assert.equal((await send(key, max)).status, 200, 'a full-size batch fits the body limit');
});

test('GPS-08 pure helpers: screenFix and impossibleJump', () => {
  const now = Date.now();
  assert.equal(screenFix({ ts: new Date(now).toISOString(), lat: 30, lng: 31 }, now).t, now);
  assert.equal(screenFix(null).reason, 'invalid');
  assert.equal(screenFix({ ts: now, lat: 30, lng: 31, accuracy_m: GPS.maxAccuracyM + 1 }, now).reason, 'accuracy');
  assert.equal(
    screenFix({ ts: now, lat: 30, lng: 31, accuracy_m: GPS.maxAccuracyM }, now).t,
    now,
    'the limit itself is allowed',
  );
  assert.equal(screenFix({ ts: now + GPS.futureSkewMs + 1000, lat: 30, lng: 31 }, now).reason, 'future');
  const prev = { lat: 30, lng: 31, ts: new Date(now - 5000).toISOString() };
  assert.equal(impossibleJump(prev, { t: now, lat: 30.001, lng: 31 }), false, '110 m in 5 s is fine');
  assert.equal(impossibleJump(prev, { t: now, lat: 30.01, lng: 31 }), true, '1.1 km in 5 s is not');
  assert.equal(impossibleJump(prev, { t: now - 5000, lat: 31, lng: 31 }), false, 'same instant: never a speed');
  assert.equal(
    impossibleJump(prev, { t: now, lat: 30.0005, lng: 31 }),
    false,
    'jitter under the minimum jump is ignored',
  );
});

test('GPS-09 a device-fed trip gets a LIVE ETA from the batch, and none before the first fix', async () => {
  const b = await t.db.get("SELECT * FROM buses WHERE number = '204'");
  const run = await t.db.get("SELECT id FROM trips WHERE bus_id = ? AND status = 'departed'", b.id);
  if (run) await setTripStatus(t.db, run.id, 'completed', null);
  await t.db.run('DELETE FROM bus_positions WHERE bus_id = ?', b.id);
  const trip = await futureTrip(t.db, '204', 1);
  await setTripStatus(t.db, trip.id, 'departed', null);
  const before = await tripView(t.db, trip.id);
  assert.equal(before.position, null);
  assert.ok(
    before.stops.every((s) => s.eta.kind === 'unavailable' && s.eta.seconds === null),
    'no GPS yet: no invented time',
  );

  const key = (await admin.post(`/api/gps/buses/${b.id}/key`, {})).body.key;
  const g = await routeGeometry(t.db, b.route_id);
  const stop = g.stops[2];
  const fixes = [stop.dist - 3000, stop.dist - 2900, stop.dist - 2800].map((d, i) => {
    const p = pointAt(g.path, d);
    return { ts: iso(30000 - i * 10000), lat: p.lat, lng: p.lng, speed_mps: 10 };
  });
  assert.equal((await send(key, fixes)).body.accepted, 3);
  const view = await tripView(t.db, trip.id);
  assert.equal(view.position.source, 'device');
  assert.equal(view.position.fresh, true);
  const eta = view.stops.find((s) => s.id === stop.id).eta;
  assert.equal(eta.kind, 'live');
  assert.ok(view.progress > 0);
  await setTripStatus(t.db, trip.id, 'cancelled', null);
});

test('GPS-10 admin overview tells real devices from the simulator and counts batches and rejects', async () => {
  const r = await admin.get('/api/gps/devices');
  assert.equal(r.status, 200);
  const d = r.body.devices.find((x) => x.number === '311');
  assert.equal(d.has_key, true);
  assert.equal(d.data, 'real');
  assert.ok(d.batches_24h >= 1 && d.fixes_24h >= 1);
  assert.ok(d.batch_errors_24h >= 4);
  assert.ok(d.rejected_24h >= 9);
  assert.ok(d.last_used_at, 'last used is recorded');
  assert.ok(!JSON.stringify(r.body).includes('key_hash'), 'hashes never leave the server');
  await t.db.run("UPDATE bus_positions SET source = 'demo' WHERE bus_id = ?", bus.id);
  assert.equal((await admin.get('/api/gps/devices')).body.devices.find((x) => x.number === '311').data, 'simulated');
  const none = (await admin.get('/api/gps/devices')).body.devices.find((x) => x.number === '330');
  assert.equal(none.data, 'none');
  assert.equal(none.has_key, false);
  assert.equal((await anon().get('/api/gps/devices')).status, 401);
  assert.equal((await (await loginAs(t.base, ...STUDENT)).get('/api/gps/devices')).status, 401);
});
