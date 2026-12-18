// Campus Simulator app (simulator/): the movement engine (pure) and its Arabic translations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPath, pointAt as serverPointAt, project, haversine, MAX_OFF_ROUTE_M } from '../src/geo.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const url = (p) => new URL(`file:///${path.join(root, p).replace(/\\/g, '/')}`);
const E = await import(url('simulator/src/engine.js'));
const { SCENARIOS, expectVars } = await import(url('simulator/src/scenarios.js'));
const { default: AR } = await import(url('client/src/ar.js'));

// A 3-point route ~2.2 km long with two stops, shaped like the server's /api/sim/trips/:id/geometry answer.
const pts = [
  { lat: 30.0, lng: 31.0 },
  { lat: 30.01, lng: 31.0 },
  { lat: 30.01, lng: 31.01 },
];
const sp = buildPath(pts);
const geom = {
  path: { points: sp.pts, cum: sp.cum, length: sp.length },
  stops: [
    { id: 1, name: 'A', dist: sp.cum[1], ...pts[1] },
    { id: 2, name: 'B', dist: sp.cum[2], ...pts[2] },
  ],
};
const world = (o = {}) => ({ moving: true, traffic: 'free', multiplier: 1, avgMps: 10, ...o });

test('SIMENG-01 pointAt matches the server geometry exactly', () => {
  for (const d of [-5, 0, 300, sp.cum[1], 1500, sp.length, sp.length + 9]) {
    assert.deepEqual(E.pointAt(geom.path, d), serverPointAt(sp, d));
  }
});

test('SIMENG-02 step: moves at route speed x traffic x multiplier, never while not moving', () => {
  let s = E.initialState(geom);
  assert.equal(E.step(geom, s, 1, world({ moving: false })).speed, 0);
  assert.equal(E.step(geom, s, 1, world({ traffic: 'standstill' })).speed, 0);
  const free = E.step(geom, s, 1, world());
  assert.equal(free.state.dist, 10);
  assert.equal(E.step(geom, s, 1, world({ traffic: 'heavy' })).state.dist, 3);
  assert.equal(E.step(geom, s, 1, world({ multiplier: 4 })).state.dist, 40, 'simulated time runs 4x');
  assert.equal(
    E.step(geom, s, 1, world({ multiplier: 4 })).speed,
    40,
    'reported as ground speed per real second, so ETAs stay consistent',
  );
  s = free.state;
  assert.equal(s.nextStop, 0);
});

test('SIMENG-03 step: stops at each collection point for the dwell time, then finishes at the end of the path', () => {
  let s = { ...E.initialState(geom), dist: geom.stops[0].dist - 5 };
  let r = E.step(geom, s, 1, world());
  assert.equal(r.state.dist, geom.stops[0].dist, 'never drives past a stop');
  assert.equal(r.state.dwellLeft, E.DWELL_SEC);
  assert.equal(r.state.nextStop, 1);
  r = E.step(geom, r.state, 1, world());
  assert.equal(r.speed, 0, 'dwelling');
  s = { ...r.state, dwellLeft: 0, dist: sp.length - 3, nextStop: 2 };
  r = E.step(geom, s, 1, world());
  assert.equal(r.state.arrived, true);
  assert.equal(r.state.dist, sp.length);
  assert.equal(E.step(geom, r.state, 1, world()).speed, 0, 'stays at the end');
});

test("SIMENG-04 fixFor: a detour lands off route by the server's own rule; normal fixes are on the line; speed capped", () => {
  const s = { ...E.initialState(geom), dist: 500 };
  const on = E.fixFor(geom, s, { speed: 10, detour: false, offRouteM: MAX_OFF_ROUTE_M, maxFixSpeed: 80, now: 0 });
  assert.equal(project(sp, on, 400).offRoute, false);
  const off = E.fixFor(geom, s, { speed: 10, detour: true, offRouteM: MAX_OFF_ROUTE_M, maxFixSpeed: 80, now: 0 });
  const pr = project(sp, off, 400);
  assert.equal(pr.offRoute, true, `a detour must be seen as off route (distance ${Math.round(pr.distance)} m)`);
  assert.ok(Math.abs(haversine(on, off) - (MAX_OFF_ROUTE_M + E.DETOUR_EXTRA_M)) < 2);
  assert.equal(
    E.fixFor(geom, s, { speed: 500, maxFixSpeed: 80, offRouteM: 500 }).speed_mps,
    79,
    'just under what the ingest accepts',
  );
  assert.equal(on.ts, new Date(0).toISOString());
});

test('SIMENG-05 jumpBefore: about N minutes before the stop at the current speed, forward only', () => {
  const s = E.initialState(geom);
  const j = E.jumpBefore(geom, s, 1, 1, world());
  assert.equal(j.dist, geom.stops[1].dist - 60 * 10);
  assert.equal(j.nextStop, 1);
  assert.equal(
    E.jumpBefore(geom, { ...s, dist: geom.stops[1].dist - 100 }, 1, 1, world()),
    null,
    'already closer: no move backwards',
  );
  assert.ok(
    E.jumpBefore(geom, s, 1, 1, world({ traffic: 'standstill' })).dist > 0,
    'a standstill bus is placed as if traffic moves again',
  );
  assert.equal(E.jumpBefore(geom, s, 9, 1, world()), null);
});

test("SIMENG-05b nearestStop: distance to the closest collection point, matching the server's haversine", () => {
  const at = E.pointAt(geom.path, geom.stops[0].dist + 30);
  const n = E.nearestStop(geom, at);
  assert.equal(n.name, 'A');
  assert.ok(Math.abs(n.meters - 30) < 1);
  assert.ok(Math.abs(E.haversine(pts[0], pts[1]) - haversine(pts[0], pts[1])) < 1e-6);
  assert.equal(E.nearestStop({ stops: [] }, at), null);
});

test('SIMENG-06 scenarios: every step is a known op, every wait follows the server limits', () => {
  const settings = {
    stale_after_sec: 90,
    stop_max_min: 4,
    dropouts: { count: 3, windowMin: 20 },
    off_route_episodes: { count: 3, windowMin: 30 },
    eta_notice_sec: 300,
  };
  const ops = new Set(['ensureTrip', 'ensureDeparted', 'start', 'depart', 'set', 'jump', 'wait', 'clear']);
  for (const sc of SCENARIOS) {
    const steps = sc.steps(settings);
    assert.ok(steps.length, sc.id);
    for (const st of steps) assert.ok(ops.has(st.op), `${sc.id}: ${st.op}`);
  }
  const gps = SCENARIOS.find((x) => x.id === 'gps').steps(settings);
  assert.equal(gps.filter((x) => x.patch?.gpsLost === true).length, 3);
  assert.ok(
    gps.filter((x) => x.op === 'wait').some((w) => w.sec > 90),
    'each silence is longer than the stale limit, so it counts as a gap',
  );
  const jam = SCENARIOS.find((x) => x.id === 'traffic').steps(settings);
  assert.ok(
    jam.some((w) => w.op === 'wait' && w.sec > 4 * 60),
    'standing still longer than the anomaly limit',
  );
  assert.deepEqual(expectVars(settings), { eta: 5, stop: 4, gaps: 3, gapWin: 20, off: 3, offWin: 30 });
  // a bus must be in the open before it stands still, or the server never flags it (audit B2)
  for (const id of ['traffic', 'breakdown']) {
    const steps = SCENARIOS.find((x) => x.id === id).steps(settings);
    const stand = steps.findIndex((x) => x.patch?.traffic === 'standstill' || x.patch?.broken === true);
    assert.equal(steps[stand - 1].op, 'clear', `${id}: drive clear of the stops right before standing still`);
  }
});

test('SIMENG-08 clearOfStops: only in the open, never while dwelling or within the stop radius (+ margin)', () => {
  const st = E.initialState(geom, 0);
  const near = E.pointAt(geom.path, geom.stops[0].dist - 50); // 50 m before stop A
  const far = E.pointAt(geom.path, geom.stops[0].dist / 2);
  assert.equal(E.clearOfStops(geom, st, near, 80), false);
  assert.equal(E.clearOfStops(geom, { ...st, dwellLeft: 5 }, far, 80), false, 'stopped to let students on');
  assert.equal(E.clearOfStops(geom, st, far, 80), true);
  assert.equal(
    E.clearOfStops(geom, st, E.pointAt(geom.path, geom.stops[0].dist - (80 + E.CLEAR_MARGIN_M - 5)), 80),
    false,
    'inside the margin',
  );
});

test('SIMENG-09 pickTrip: the trip on the road, else preparing, else a timetable trip within 30 min; never one hours away', () => {
  const now = Date.parse('2026-11-19T10:00:00Z');
  const at = (min) => new Date(now + min * 60000).toISOString();
  const bus = (trips) => ({ trips });
  assert.equal(
    E.pickTrip(
      bus([
        { id: 1, status: 'scheduled', scheduled_departure: at(10) },
        { id: 2, status: 'departed', scheduled_departure: at(-40) },
      ]),
      now,
    ).id,
    2,
  );
  assert.equal(
    E.pickTrip(
      bus([
        { id: 1, status: 'scheduled', scheduled_departure: at(10) },
        { id: 2, status: 'preparing', scheduled_departure: at(60) },
      ]),
      now,
    ).id,
    2,
  );
  assert.equal(
    E.pickTrip(
      bus([
        { id: 1, status: 'completed', scheduled_departure: at(-5) },
        { id: 3, status: 'scheduled', scheduled_departure: at(20) },
      ]),
      now,
    ).id,
    3,
  );
  assert.equal(
    E.pickTrip(bus([{ id: 4, status: 'scheduled', scheduled_departure: at(240) }]), now),
    null,
    'hours away: offer a simulated trip instead',
  );
  assert.equal(E.pickTrip(bus([]), now), null);
});

test('SIMENG-07 every string the simulator shows has an Arabic translation', () => {
  const dir = path.join(root, 'simulator/src');
  const keys = new Set();
  const unq = (s) => s.replace(/\\'/g, "'");
  for (const f of fs.readdirSync(dir).filter((x) => /\.jsx?$/.test(x))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) keys.add(unq(m[1]));
    for (const m of src.matchAll(/\b(?:you|act)\([^,]+,\s*'((?:[^'\\]|\\.)*)'/g)) keys.add(unq(m[1]));
    for (const m of src.matchAll(/\b(?:label|title|what|expect):\s*'((?:[^'\\]|\\.)*)'/g)) keys.add(unq(m[1]));
    // errors the simulator raises itself are shown in the log, translated
    for (const m of src.matchAll(/new Error\('((?:[^'\\]|\\.)*)'/g)) keys.add(unq(m[1]));
    for (const m of src.matchAll(/\bdropBus\([^,]+,\s*'((?:[^'\\]|\\.)*)'/g)) keys.add(unq(m[1]));
    // display maps (TRAFFIC_LABEL, TRIP_ACTION, FILTERS...): every phrase or capitalised word in them
    for (const blk of src.matchAll(/const [A-Z_]+ = (\{[\s\S]*?\}|\[[\s\S]*?\]);\n/g)) {
      for (const m of blk[1].matchAll(/'((?:[^'\\]|\\.)*)'/g))
        if (/ /.test(m[1]) || /^[A-Z][a-z]/.test(m[1])) keys.add(unq(m[1]));
    }
    // a message picked by a ternary: cond ? 'One thing' : 'Another'
    for (const m of src.matchAll(/\?\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'/g))
      for (const k of [m[1], m[2]]) if (/ /.test(k) && k.trim() === k) keys.add(unq(k)); // ' class-name' is CSS, not text
  }
  assert.ok(keys.size > 100, `found ${keys.size} strings`);
  const missing = [...keys].filter((k) => AR[k] == null);
  assert.deepEqual(missing, [], `missing Arabic for:\n${missing.join('\n')}`);
});
