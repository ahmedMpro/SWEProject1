import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT, futureTrip } from './helper.js';
import { setTripStatus, ingestPosition, routeGeometry } from '../src/services/transit.js';
import { runAnomalyPass } from '../src/services/anomaly.js';
import { pointAt } from '../src/geo.js';

let t;
before(async () => {
  t = await boot();
});
after(async () => {
  await t.close();
});

const bus = () => t.db.get("SELECT * FROM buses WHERE number = '204'");
async function departNew() {
  const run = await t.db.get("SELECT id FROM trips WHERE bus_id = ? AND status = 'departed'", (await bus()).id);
  if (run) await setTripStatus(t.db, run.id, 'completed', null);
  await t.db.run('DELETE FROM anomalies');
  await t.db.run('DELETE FROM gps_events');
  await t.db.run('DELETE FROM stop_passages');
  await t.db.run('DELETE FROM bus_positions WHERE bus_id = ?', (await bus()).id);
  const trip = await futureTrip(t.db, '204', 1);
  await setTripStatus(t.db, trip.id, 'departed', null);
  const g = await routeGeometry(t.db, (await bus()).route_id);
  const T0 = Date.now() - 6 * 60000;
  const at = async (dist, sec, speed = 8) => {
    const p = pointAt(g.path, dist);
    await ingestPosition(t.db, {
      busId: (await bus()).id,
      lat: p.lat,
      lng: p.lng,
      speed,
      ts: new Date(T0 + sec * 1000).toISOString(),
    });
  };
  return { trip, g, T0, at };
}
const kinds = async () => (await t.db.all('SELECT kind FROM anomalies')).map((a) => a.kind);

test('ANOM-01 stopped too long in the open is flagged once; at a stop, at the terminal, or moving is not', async () => {
  const { trip, g, T0, at } = await departNew();
  const mid = (g.stops[1].dist + g.stops[2].dist) / 2;
  await at(mid, 0, 0);
  assert.equal(await runAnomalyPass(t.db, T0 + 1000), 0, 'just stopped');
  await at(mid, 300, 0);
  assert.equal(await runAnomalyPass(t.db, T0 + 301000), 1);
  assert.deepEqual(await kinds(), ['stopped_too_long']);
  assert.match((await t.db.get('SELECT evidence FROM anomalies')).evidence, /stopped for 5 min/);
  assert.equal(await runAnomalyPass(t.db, T0 + 302000), 0, 'dedupe: no repeat');
  await setTripStatus(t.db, trip.id, 'completed', null);

  // at a collection point
  const b = await departNew();
  await b.at(b.g.stops[1].dist, 0, 0);
  await runAnomalyPass(t.db, b.T0 + 1000);
  await b.at(b.g.stops[1].dist, 300, 0);
  const nb = await runAnomalyPass(t.db, b.T0 + 301000);
  assert.equal(
    nb,
    0,
    'dwelling at a stop is normal ' + JSON.stringify(await t.db.all('SELECT kind, evidence FROM anomalies')),
  );
  // at the terminal (campus at the start of the path)
  const c = await departNew();
  await c.at(0, 0, 0);
  await runAnomalyPass(t.db, c.T0 + 1000);
  await c.at(0, 300, 0);
  assert.equal(await runAnomalyPass(t.db, c.T0 + 301000), 0, 'waiting at the terminal is normal');
  // moving
  const d = await departNew();
  await d.at(mid, 0, 8);
  await runAnomalyPass(t.db, d.T0 + 1000);
  await d.at(mid + 100, 300, 8);
  assert.equal(await runAnomalyPass(t.db, d.T0 + 301000), 0);
});

test('ANOM-02 three off-route episodes within 30 min are flagged; old ones do not count', async () => {
  const { trip, g, T0, at } = await departNew();
  for (let i = 0; i < 3; i++) {
    const p = pointAt(g.path, g.stops[1].dist);
    await ingestPosition(t.db, {
      busId: (await bus()).id,
      lat: p.lat + 0.05,
      lng: p.lng,
      speed: 8,
      ts: new Date(T0 + (i * 60 + 10) * 1000).toISOString(),
    });
    await at(g.stops[1].dist + 50 * (i + 1), i * 60 + 40);
  }
  assert.equal(
    (await t.db.get("SELECT COUNT(*) AS c FROM gps_events WHERE kind = 'off_route'")).c,
    3,
    'ingest records each episode once',
  );
  assert.equal(await runAnomalyPass(t.db, T0 + 200000), 1);
  assert.deepEqual(await kinds(), ['repeat_off_route']);
  await t.db.run('DELETE FROM anomalies');
  await t.db.run('UPDATE gps_events SET ts = ?', new Date(Date.now() - 45 * 60000).toISOString());
  assert.equal(await runAnomalyPass(t.db, T0 + 200000), 0, 'episodes older than 30 min are ignored');
  await setTripStatus(t.db, trip.id, 'completed', null);
});

test('ANOM-03 three GPS silences longer than 90 s within 20 min are flagged', async () => {
  const { trip, g, T0, at } = await departNew();
  for (const [i, sec] of [0, 100, 200, 300].entries()) await at(g.stops[1].dist + i * 40, sec);
  assert.equal((await t.db.get("SELECT COUNT(*) AS c FROM gps_events WHERE kind = 'gap'")).c, 3);
  assert.equal(await runAnomalyPass(t.db, T0 + 301000), 1);
  assert.deepEqual(await kinds(), ['gps_dropouts']);
  await setTripStatus(t.db, trip.id, 'completed', null);
});

test('ANOM-04 much slower than usual needs history; without it nothing is guessed', async () => {
  const { trip, g, T0, at } = await departNew();
  const s = g.stops[1];
  await t.db.run('UPDATE trips SET actual_departure = ? WHERE id = ?', new Date(T0 - 300000).toISOString(), trip.id);
  await at(s.dist - 40, 0);
  await at(s.dist + 40, 40);
  const p = await t.db.get('SELECT * FROM stop_passages WHERE trip_id = ?', trip.id);
  assert.ok(p, 'passage recorded');
  assert.equal(await runAnomalyPass(t.db, T0 + 41000), 0, 'dormant without history');
  const hour = p.hour_bucket;
  for (let i = 0; i < 8; i++) {
    const old = (
      await t.db.run(
        "INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, status) VALUES (?,?,?,?, 'completed')",
        (await bus()).id,
        (await bus()).route_id,
        `2025-02-${10 + i}`,
        `2025-02-${10 + i}T08:00:00.000Z`,
      )
    ).id;
    await t.db.run(
      'INSERT INTO stop_passages (trip_id, route_id, stop_id, weekday, hour_bucket, scheduled_offset_min, actual_offset_min) VALUES (?,?,?,?,?,?,?)',
      old,
      (await bus()).route_id,
      s.id,
      2,
      hour,
      5,
      6 + (i % 2) * 0.5,
    );
  }
  await t.db.run('UPDATE stop_passages SET actual_offset_min = 20 WHERE trip_id = ?', trip.id);
  assert.equal(await runAnomalyPass(t.db, T0 + 41000), 1);
  assert.equal((await t.db.get('SELECT kind FROM anomalies')).kind, 'much_slower_than_usual');
  await setTripStatus(t.db, trip.id, 'completed', null);
});

test('ANOM-05 detection never notifies students; admin dismiss and publish are audited and persistent', async () => {
  const { trip, g, T0, at } = await departNew();
  const before = (await t.db.get('SELECT COUNT(*) AS c FROM notifications')).c;
  const mid = (g.stops[1].dist + g.stops[2].dist) / 2;
  await at(mid, 0, 0);
  await runAnomalyPass(t.db, T0 + 1000);
  await at(mid, 300, 0);
  await runAnomalyPass(t.db, T0 + 301000);
  assert.equal(
    (await t.db.get('SELECT COUNT(*) AS c FROM notifications')).c,
    before,
    'no student notification from detection alone',
  );

  const a = await loginAs(t.base, ...ADMIN);
  const list = (await a.get('/api/admin/anomalies')).body.anomalies;
  assert.equal(list.length, 1);
  assert.equal(list[0].bus_number, '204');
  assert.equal((await a.get('/api/admin/overview')).body.open_anomalies, 1);
  assert.equal((await a.patch(`/api/admin/anomalies/${list[0].id}`, { action: 'explode' })).status, 400);
  const pub = await a.patch(`/api/admin/anomalies/${list[0].id}`, { action: 'publish' });
  assert.equal(pub.status, 200);
  assert.equal(pub.body.draft.kind, 'delay');
  assert.equal(pub.body.draft.route_id, (await bus()).route_id);
  assert.match(pub.body.draft.body, /stopped for/);
  assert.equal(
    (await t.db.get('SELECT COUNT(*) AS c FROM notifications')).c,
    before,
    'publishing returns a draft; it does not alert anyone',
  );
  assert.equal(
    (await a.patch(`/api/admin/anomalies/${list[0].id}`, { action: 'dismiss' })).status,
    409,
    'already handled',
  );
  assert.equal((await a.get('/api/admin/anomalies')).body.anomalies.length, 0);
  assert.equal((await a.get('/api/admin/anomalies?status=published')).body.anomalies.length, 1);
  assert.ok(await t.db.get("SELECT 1 AS x FROM audit_log WHERE action = 'anomaly.publish'"));

  assert.equal((await new Client(t.base).get('/api/admin/anomalies')).status, 401);
  assert.equal((await loginAs(t.base, ...STUDENT).then((c) => c.get('/api/admin/anomalies'))).status, 401);
  await setTripStatus(t.db, trip.id, 'completed', null);
});
