import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT, futureTrip } from './helper.js';
import { setTripStatus, ingestPosition, routeGeometry, tripView } from '../src/services/transit.js';
import {
  correctionFactor,
  clearPredictionCache,
  applyPrediction,
  accuracyReport,
  median,
} from '../src/services/predict.js';
import { pointAt } from '../src/geo.js';

let t;
before(async () => {
  t = await boot();
});
after(async () => {
  await t.close();
});

const route = () => t.db.get("SELECT * FROM routes WHERE code = 'R1'");
const stopId = async () =>
  (await t.db.get('SELECT stop_id AS id FROM route_stops WHERE route_id = ? AND seq = 3', (await route()).id)).id;
const seed = async (n, ratio, { weekday = 3, hour = 8, source = 'device', stop = null } = {}) => {
  stop ??= await stopId();
  for (let i = 0; i < n; i++) {
    const trip = (
      await t.db.run(
        "INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, status) VALUES ((SELECT id FROM buses LIMIT 1), ?, ?, ?, 'completed')",
        (await route()).id,
        `2025-01-${String(i + 1).padStart(2, '0')}`,
        `2025-01-${String(i + 1).padStart(2, '0')}T08:00:00.000Z`,
      )
    ).id;
    await t.db.run(
      'INSERT INTO stop_passages (trip_id, route_id, stop_id, weekday, hour_bucket, scheduled_offset_min, actual_offset_min, source) VALUES (?,?,?,?,?,?,?,?)',
      trip,
      (await route()).id,
      stop,
      weekday,
      hour,
      10,
      10 * ratio,
      source,
    );
  }
  clearPredictionCache(t.db);
};
const clean = async () => {
  await t.db.run('DELETE FROM stop_passages');
  await t.db.run(
    "DELETE FROM trips WHERE source != 'schedule' AND status = 'completed' AND service_date >= '2025-01-01' AND service_date < '2026-01-01'",
  );
  clearPredictionCache(t.db);
};

test('PRED-01 median ratio, clamped to [0.7, 1.6]', async () => {
  assert.equal(median([3, 1, 2]), 2);
  await seed(8, 1.25);
  assert.equal((await correctionFactor(t.db, (await route()).id, await stopId(), 3, 8)).factor, 1.25);
  await clean();
  await seed(8, 3);
  assert.equal((await correctionFactor(t.db, (await route()).id, await stopId(), 3, 8)).factor, 1.6, 'upper clamp');
  await clean();
  await seed(8, 0.2);
  assert.equal((await correctionFactor(t.db, (await route()).id, await stopId(), 3, 8)).factor, 0.7, 'lower clamp');
  await clean();
});

test('PRED-02 fewer than 8 samples gives nothing; same hour on other weekdays widens the pool', async () => {
  await seed(7, 1.2);
  assert.equal(await correctionFactor(t.db, (await route()).id, await stopId(), 3, 8), null);
  await seed(1, 1.2, { weekday: 4 });
  assert.equal(
    (await correctionFactor(t.db, (await route()).id, await stopId(), 3, 8))?.n,
    8,
    '7 on Wednesday + 1 on Thursday, same hour',
  );
  assert.equal(
    await correctionFactor(t.db, (await route()).id, await stopId(), 3, 9),
    null,
    'a different hour never mixes',
  );
  await clean();
});

test('PRED-03 prediction only on LIVE ETAs: stale or scheduled ETAs are untouched (NFR-09)', async () => {
  const trip = { route_id: (await route()).id, scheduled_departure: new Date(2026, 0, 7, 8, 0).toISOString() }; // a Wednesday, 08:00 local
  await seed(8, 1.5, { weekday: 3, hour: 8 });
  const live = await applyPrediction(t.db, trip, await stopId(), {
    kind: 'live',
    seconds: 600,
    arrival: 'x',
    basis: 'b',
  });
  assert.equal(live.predicted.seconds, 900);
  assert.equal(live.predicted.samples, 8);
  assert.equal(live.predicted_basis, 'Learned from 8 past trips');
  for (const kind of ['stale', 'scheduled', 'estimate', 'passed', 'unavailable']) {
    const e = { kind, seconds: 600, arrival: 'x', basis: 'b' };
    assert.deepEqual(await applyPrediction(t.db, trip, await stopId(), e), e, kind);
  }
  await clean();
  await seed(8, 1.5, { source: 'demo', weekday: 3, hour: 8 });
  assert.match(
    (await applyPrediction(t.db, trip, await stopId(), { kind: 'live', seconds: 600 })).predicted_basis,
    /simulated history/,
  );
  await clean();
});

async function runTripToStop() {
  const bus = await t.db.get("SELECT * FROM buses WHERE number = '204'");
  const run = await t.db.get("SELECT id FROM trips WHERE bus_id = ? AND status = 'departed'", bus.id);
  if (run) await setTripStatus(t.db, run.id, 'completed', null);
  const trip = await futureTrip(t.db, '204', 1);
  await setTripStatus(t.db, trip.id, 'departed', null);
  const g = await routeGeometry(t.db, bus.route_id);
  return {
    bus,
    trip,
    g,
    at: async (d, sec) => {
      const p = pointAt(g.path, d);
      await ingestPosition(t.db, {
        busId: bus.id,
        lat: p.lat,
        lng: p.lng,
        speed: 10,
        ts: new Date(Date.now() + sec * 1000).toISOString(),
      });
    },
  };
}

test('PRED-04 crossing a stop records a passage and completes the logged ETA sample', async () => {
  const { trip, g, at } = await runTripToStop();
  const s3 = g.stops[2];
  await t.db.run(
    'UPDATE trips SET actual_departure = ? WHERE id = ?',
    new Date(Date.now() - 20 * 60000).toISOString(),
    trip.id,
  );
  await t.db.run(
    'INSERT INTO eta_samples (trip_id, stop_id, predicted_at, live_eta_min, predicted_eta_min) VALUES (?,?,?,?,NULL)',
    trip.id,
    s3.id,
    new Date().toISOString(),
    3,
  );
  await at(s3.dist - 500, -3);
  await at(s3.dist - 50, -2);
  assert.equal(
    (await t.db.get('SELECT COUNT(*) AS c FROM stop_passages WHERE trip_id = ? AND stop_id = ?', trip.id, s3.id)).c,
    0,
    'not yet',
  );
  await at(s3.dist + 40, 0);
  const p = await t.db.get('SELECT * FROM stop_passages WHERE trip_id = ? AND stop_id = ?', trip.id, s3.id);
  assert.ok(p, 'passage recorded');
  assert.ok(p.actual_offset_min > 0 && p.scheduled_offset_min > 0);
  await at(s3.dist + 60, 1);
  assert.equal(
    (await t.db.get('SELECT COUNT(*) AS c FROM stop_passages WHERE trip_id = ? AND stop_id = ?', trip.id, s3.id)).c,
    1,
    'only the first crossing counts',
  );
  assert.ok(
    (await t.db.get('SELECT actual_arrival_at FROM eta_samples WHERE trip_id = ? AND stop_id = ?', trip.id, s3.id))
      .actual_arrival_at,
  );
  await setTripStatus(t.db, trip.id, 'completed', null);
});

test('PRED-05 tripView shows a prediction with fresh GPS, and none once the GPS is stale', async () => {
  const { bus, trip, g, at } = await runTripToStop();
  const s3 = g.stops[2];
  const d = new Date(trip.scheduled_departure);
  await seed(8, 1.3, { weekday: d.getDay(), hour: d.getHours(), stop: s3.id });
  await at(s3.dist - 6000, 0);
  await at(s3.dist - 5990, 1);
  await t.db.run('UPDATE trips SET speed_mps = 10 WHERE id = ?', trip.id);
  let eta = (await tripView(t.db, trip.id)).stops.find((s) => s.id === s3.id).eta;
  assert.equal(eta.kind, 'live');
  assert.ok(eta.predicted, 'predicted present');
  assert.ok(eta.predicted.seconds > eta.seconds);
  await t.db.run(
    'UPDATE bus_positions SET ts = ? WHERE bus_id = ?',
    new Date(Date.now() - 5 * 60000).toISOString(),
    bus.id,
  );
  eta = (await tripView(t.db, trip.id)).stops.find((s) => s.id === s3.id).eta;
  assert.equal(eta.kind, 'stale');
  assert.equal(eta.predicted, undefined);
  await setTripStatus(t.db, trip.id, 'completed', null);
  await clean();
});

test('PRED-06 accuracy report math; empty when nothing is complete; admin only', async () => {
  await t.db.run('DELETE FROM eta_samples');
  assert.deepEqual((await accuracyReport(t.db)).routes, []);
  const trip = (await t.db.get('SELECT id FROM trips LIMIT 1')).id;
  const at = new Date(Date.now() - 3600000);
  const ins = async (live, pred, actualMin) =>
    t.db.run(
      'INSERT INTO eta_samples (trip_id, stop_id, predicted_at, live_eta_min, predicted_eta_min, actual_arrival_at) VALUES (?,?,?,?,?,?)',
      trip,
      await stopId(),
      at.toISOString(),
      live,
      pred,
      new Date(at.getTime() + actualMin * 60000).toISOString(),
    );
  await ins(10, 8, 8.5);
  await ins(10, 9, 9.5);
  await ins(5, null, 6);
  const r = (await accuracyReport(t.db)).routes[0];
  assert.equal(r.samples, 3);
  assert.equal(r.compared, 2, 'only samples with a prediction are compared');
  assert.equal(r.gps_only_error_min, 1);
  assert.equal(r.predicted_error_min, 0.5);
  assert.equal(r.improvement_pct, 50);
  const a = await loginAs(t.base, ...ADMIN);
  assert.equal((await a.get('/api/admin/eta-accuracy')).body.routes.length, 1);
  assert.equal((await loginAs(t.base, ...STUDENT).then((c) => c.get('/api/admin/eta-accuracy'))).status, 401);
  assert.equal((await new Client(t.base).get('/api/admin/eta-accuracy')).status, 401);
});
