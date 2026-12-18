import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, futureTrip } from './helper.js';
import { etaTo } from '../src/services/eta.js';
import { setTripStatus, ingestPosition, routeGeometry, tripView } from '../src/services/transit.js';
import { pointAt } from '../src/geo.js';

// ETA edge cases (M2, Sprint 3): GPS paused / silent, off route, bus not started, trip finished.
const NOW = Date.parse('2026-03-02T08:00:00.000Z');
const geom = { stops: [{ dist: 1000 }, { dist: 2000 }], path: { length: 3000 } };
const route = { avg_speed_kmh: 36 }; // 10 m/s
const trip = (o = {}) => ({
  status: 'departed',
  progress_m: 500,
  speed_mps: 10,
  off_route: 0,
  delay_minutes: 0,
  scheduled_departure: new Date(NOW - 60000).toISOString(),
  ...o,
});
const fresh = { fresh: true, age_sec: 5 };
const eta = (tr, pos, dist = 2000) => etaTo(tr, geom, route, pos, dist, NOW);

test('ETA-E1 GPS paused: a silent bus gets no number and says when it was last seen', () => {
  const e = eta(trip(), { fresh: false, age_sec: 300 });
  assert.equal(e.kind, 'stale');
  assert.equal(e.reason, 'gps_stale');
  assert.equal(e.seconds, null);
  assert.equal(e.arrival, null);
  assert.equal(e.last_seen_sec, 300);
  assert.equal(e.basis, 'Last GPS fix 5 min ago, ETA paused');
  assert.equal(eta(trip(), { fresh: false, age_sec: 95 }).basis, 'Last GPS fix 2 min ago, ETA paused');
  assert.equal(eta(trip(), { fresh: false, age_sec: 4500 }).basis, 'Last GPS fix 75 min ago, ETA paused');
  assert.equal(eta(trip(), { fresh: true, age_sec: 20 }).kind, 'live', 'fresh again: live again');
});

test('ETA-E2 off route: the countdown stops instead of running on progress the bus is no longer making', () => {
  const e = eta(trip({ off_route: 1 }), fresh);
  assert.equal(e.kind, 'stale');
  assert.equal(e.reason, 'off_route');
  assert.equal(e.seconds, null);
  assert.equal(e.arrival, null);
  assert.match(e.basis, /away from its route/);
  assert.equal(eta(trip({ off_route: 0 }), fresh).kind, 'live', 'back on the line: live');
  assert.equal(
    eta(trip({ off_route: 1 }), { fresh: false, age_sec: 200 }).reason,
    'gps_stale',
    'silence is reported first',
  );
});

test('ETA-E3 bus not started: a planned time, never live, even when the parked bus is sending GPS', () => {
  const planned = new Date(NOW + 10 * 60000).toISOString();
  const s = eta(trip({ status: 'scheduled', scheduled_departure: planned }), fresh);
  assert.equal(s.kind, 'scheduled');
  assert.equal(s.reason, 'not_started');
  assert.ok(s.seconds >= 600, 'counts from the planned departure');
  assert.match(s.basis, /not live/);
  const delayed = eta(trip({ status: 'scheduled', scheduled_departure: planned, delay_minutes: 5 }), fresh);
  assert.ok(delayed.seconds >= s.seconds + 299, 'a delay moves it');
  const p = eta(trip({ status: 'preparing' }), fresh);
  assert.equal(p.kind, 'estimate');
  assert.equal(p.reason, 'not_started');
  // a bus still "preparing" long after its time gets no made-up countdown (it showed "about 30 min" for hours)
  const stuck = eta(
    trip({ status: 'preparing', scheduled_departure: new Date(NOW - 16 * 60000).toISOString() }),
    fresh,
  );
  assert.equal(stuck.kind, 'overdue');
  assert.equal(stuck.reason, 'overdue');
  assert.equal(stuck.seconds, null);
  assert.match(stuck.basis, /has not left/);
  const withinGrace = eta(
    trip({ status: 'preparing', scheduled_departure: new Date(NOW - 14 * 60000).toISOString() }),
    fresh,
  );
  assert.equal(withinGrace.kind, 'estimate', 'a few minutes late while getting ready is normal');
  const delayedPrep = eta(
    trip({ status: 'preparing', scheduled_departure: new Date(NOW - 20 * 60000).toISOString(), delay_minutes: 10 }),
    fresh,
  );
  assert.equal(delayedPrep.kind, 'estimate', 'an announced delay moves the grace with it');
  const late = eta(trip({ status: 'scheduled', scheduled_departure: new Date(NOW - 20 * 60000).toISOString() }), fresh);
  assert.equal(late.kind, 'overdue');
  assert.equal(late.reason, 'overdue');
  assert.equal(late.seconds, null, 'an unreported departure gets no invented time');
});

test('ETA-E4 trip finished: completed and cancelled trips have no ETA whatever the GPS says', () => {
  for (const [status, reason, basis] of [
    ['completed', 'finished', 'Trip completed'],
    ['cancelled', 'cancelled', 'Trip cancelled'],
  ]) {
    const e = eta(trip({ status }), fresh);
    assert.equal(e.kind, 'unavailable');
    assert.equal(e.reason, reason);
    assert.equal(e.basis, basis);
    assert.equal(e.seconds, null);
  }
});

test('ETA-E5 departed with no GPS ever received says "no live data" and shows no time', () => {
  const e = eta(trip(), null);
  assert.equal(e.kind, 'unavailable');
  assert.equal(e.reason, 'no_gps');
  assert.match(e.basis, /^No live data/);
  assert.equal(e.seconds, null);
});

test('ETA-E6 a stop the bus has already passed, and a stop without coordinates', () => {
  assert.equal(eta(trip({ progress_m: 1500 }), fresh, 1000).kind, 'passed');
  assert.equal(eta(trip({ progress_m: 1500 }), fresh, 1000).reason, 'passed');
  const e = etaTo(trip(), geom, route, fresh, null, NOW);
  assert.equal(e.reason, 'no_coords');
  assert.equal(e.kind, 'unavailable');
});

test('ETA-E7 live ETA reports why it is live', () => {
  const e = eta(trip(), fresh);
  assert.equal(e.kind, 'live');
  assert.equal(e.reason, 'gps_live');
  assert.equal(e.seconds, 180, '(2000 - 500) m at the observed 10 m/s = 150 s, plus 30 s at the stop in between');
});

// ---- the same cases through the real pipeline: GPS fixes in, tripView out ----
let t;
before(async () => {
  t = await boot();
});
after(async () => {
  await t.close();
});

test('ETA-E8 end to end: live, then paused when the GPS goes quiet, then paused off route, then live again', async () => {
  const b = await t.db.get("SELECT * FROM buses WHERE number = '204'");
  const tr = await futureTrip(t.db, '204', 1);
  await setTripStatus(t.db, tr.id, 'departed', null);
  const g = await routeGeometry(t.db, b.route_id);
  const s2 = g.stops[1];
  const eta2 = async () => (await tripView(t.db, tr.id)).stops.find((s) => s.id === s2.id).eta;
  assert.equal((await eta2()).reason, 'no_gps', 'before the first fix');

  const at = async (d, msAgo, dLat = 0) => {
    const p = pointAt(g.path, d);
    await ingestPosition(t.db, {
      busId: b.id,
      lat: p.lat + dLat,
      lng: p.lng,
      speed: 10,
      ts: new Date(Date.now() - msAgo).toISOString(),
    });
  };
  await at(s2.dist - 3000, 20000);
  await at(s2.dist - 2900, 10000);
  let e = await eta2();
  assert.equal(e.kind, 'live');
  assert.equal(e.reason, 'gps_live');

  await t.db.run(
    'UPDATE bus_positions SET ts = ? WHERE bus_id = ?',
    new Date(Date.now() - 4 * 60000).toISOString(),
    b.id,
  );
  e = await eta2();
  assert.equal(e.kind, 'stale');
  assert.equal(e.reason, 'gps_stale');
  assert.equal(e.last_seen_sec >= 239 && e.last_seen_sec <= 245, true);
  assert.equal(e.basis, 'Last GPS fix 4 min ago, ETA paused');

  await at(s2.dist - 2800, 2000, 0.03); // ~3 km sideways: off the route line
  assert.equal((await t.db.get('SELECT off_route FROM trips WHERE id = ?', tr.id)).off_route, 1);
  e = await eta2();
  assert.equal(e.kind, 'stale');
  assert.equal(e.reason, 'off_route');

  await at(s2.dist - 2700, 1000); // back on the line
  e = await eta2();
  assert.equal(e.kind, 'live');
  await setTripStatus(t.db, tr.id, 'completed', null);
  assert.equal((await eta2()).reason, 'finished');
});
