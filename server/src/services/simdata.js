// SIMULATED history (M2). Generates plausible recorded tracks and weeks of past trips and stores them in the database, so the demo
// replays stored data and the smart ETA has history to learn from. Nothing here is real: tracks carry source 'simulated', past trips
// carry source 'demo', and their stop_passages carry source 'demo' (the ETA then says "Learned from N past trips (simulated history)").
import { pointAt, DEFAULT_ROUTE_SPEED_KMH } from '../geo.js';
import { insertRow } from '../db/rows.js';
import { routeGeometry } from './transit.js';
import { localToIso, ymd, dayKey } from '../util.js';
import { SECOND_MS, MINUTE_MS, DAY_MS, kmhToMps } from '../units.js';

export const SIM = {
  dwellS: 25, // time spent at each collection point
  stepS: 5, // one point every 5 s
  variants: [
    // [label, speed factor against the route's average speed]
    ['normal', 1.0],
    ['rush hour', 0.72],
    ['light traffic', 1.15],
  ],
  weeks: 8, // how far back the past trips go (matches the smart ETA's window)
  rush: [
    [7, 9],
    [16, 18],
  ], // hours that run with the slow variant
};

/** Deterministic pseudo-random in [0,1) so the same database always gets the same history. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Build one track: distance along the path for every `stepS`, with dwell at each stop and a little speed noise. */
export function buildTrack(geom, avgKmh, factor, seed) {
  const rnd = rng(seed);
  const avg = kmhToMps(avgKmh) * factor;
  const L = geom.path.length;
  const stops = geom.stops
    .map((s) => s.dist)
    .filter((d) => d != null)
    .sort((a, b) => a - b);
  const pts = [];
  let t = 0;
  let d = 0;
  let next = 0;
  let dwell = 0;
  while (d < L && t < 4 * 3600) {
    const moving = dwell <= 0;
    const speed = moving ? Math.max(1.5, avg * (0.8 + 0.4 * rnd())) : 0;
    pts.push({ offset_s: t, dist_m: d, speed_mps: Math.round(speed * 100) / 100 });
    if (moving) {
      d = Math.min(L, d + speed * SIM.stepS);
      if (next < stops.length && d >= stops[next]) {
        d = stops[next];
        next += 1;
        dwell = SIM.dwellS;
      }
    } else dwell -= SIM.stepS;
    t += SIM.stepS;
  }
  pts.push({ offset_s: t, dist_m: L, speed_mps: 0 });
  return pts.map((p) => ({ ...p, ...pointAt(geom.path, p.dist_m) }));
}

/** Distance along the path `elapsedS` seconds into a track (linear between points; the end of the track holds the final distance). */
export function trackDistAt(points, elapsedS) {
  if (!points.length) return 0;
  if (elapsedS <= points[0].offset_s) return points[0].dist_m;
  const last = points.at(-1);
  if (elapsedS >= last.offset_s) return last.dist_m;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].offset_s <= elapsedS) lo = mid;
    else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  const f = (elapsedS - a.offset_s) / (b.offset_s - a.offset_s || 1);
  return a.dist_m + (b.dist_m - a.dist_m) * f;
}

/** Time (seconds into the track) at which it first reaches `dist` metres. */
export function trackTimeAt(points, dist) {
  const p = points.find((x) => x.dist_m >= dist);
  return p ? p.offset_s : points.at(-1).offset_s;
}

export async function simHistoryExists(db) {
  return (await db.get('SELECT COUNT(*)::int AS n FROM sim_tracks')).n > 0;
}

async function insertPoints(db, trackId, pts) {
  for (let i = 0; i < pts.length; i += 400) {
    const chunk = pts.slice(i, i + 400);
    const sql = `INSERT INTO sim_track_points (track_id, offset_s, dist_m, lat, lng, speed_mps) VALUES ${chunk.map(() => '(?,?,?,?,?,?)').join(',')}`;
    await db.run(sql, ...chunk.flatMap((p) => [trackId, p.offset_s, p.dist_m, p.lat, p.lng, p.speed_mps]));
  }
}

/**
 * Create the simulated tracks (every active route, both directions, three traffic variants) and `weeks` of past completed trips
 * with their stop passages. Idempotent: does nothing when tracks already exist unless `force` (which first removes the old simulated data).
 * Returns { tracks, trips, passages } or { skipped: true }.
 */
export async function generateSimHistory(db, { weeks = SIM.weeks, force = false, now = Date.now() } = {}) {
  if (await simHistoryExists(db)) {
    if (!force) return { skipped: true };
    await removeSimHistory(db);
  }
  const routes = await db.all('SELECT * FROM routes WHERE active = 1 ORDER BY id');
  const tracks = new Map(); // `${routeId}|${direction}|${label}` -> { id, points }
  let seed = 7;
  for (const r of routes) {
    for (const direction of [null, 'from_campus', 'to_campus']) {
      // null = the round trip the demo simulator drives
      const geom = await routeGeometry(db, r.id, direction);
      if (!geom.path.length) continue;
      for (const [label, factor] of SIM.variants) {
        const points = buildTrack(geom, r.avg_speed_kmh ?? DEFAULT_ROUTE_SPEED_KMH, factor, (seed += 31));
        const ins = await db.run(
          'INSERT INTO sim_tracks (route_id, direction, label, speed_factor, duration_s) VALUES (?,?,?,?,?)',
          r.id,
          direction,
          label,
          factor,
          points.at(-1).offset_s,
        );
        await insertPoints(db, ins.id, points);
        tracks.set(`${r.id}|${direction}|${label}`, {
          id: ins.id,
          points,
          geom,
          avg: kmhToMps(r.avg_speed_kmh ?? DEFAULT_ROUTE_SPEED_KMH),
        });
      }
    }
  }

  // Past trips from the real schedules, each driven by one of the tracks (rush hours use the slow one, otherwise mostly normal).
  const schedules = await db.all(
    'SELECT s.*, b.number AS bus_number FROM schedules s JOIN buses b ON b.id = s.bus_id JOIN routes r ON r.id = s.route_id WHERE s.active = 1 AND r.active = 1',
  );
  const rnd = rng(99);
  let trips = 0;
  let passages = 0;
  await db.tx(async () => {
    for (let back = 1; back <= weeks * 7; back++) {
      const day = new Date(now - back * DAY_MS);
      const date = ymd(day);
      for (const s of schedules) {
        if (!s.days.split(',').includes(dayKey(day))) continue;
        const hour = Number(s.depart_time.slice(0, 2));
        const direction = s.direction ?? null;
        const rush = SIM.rush.some(([a, b]) => hour >= a && hour < b);
        const label = rush ? 'rush hour' : rnd() < 0.2 ? 'light traffic' : 'normal';
        const tk = tracks.get(`${s.route_id}|${direction}|${label}`);
        if (!tk) continue;
        const dep = localToIso(date, s.depart_time);
        const depMs = new Date(dep).getTime();
        const done = new Date(depMs + tk.points.at(-1).offset_s * SECOND_MS).toISOString();
        const t = await insertRow(db, 'trips', {
          bus_id: s.bus_id,
          route_id: s.route_id,
          driver_id: s.driver_id,
          service_date: date,
          scheduled_departure: dep,
          direction,
          status: 'completed',
          actual_departure: dep,
          completed_at: done,
          source: 'demo',
        });
        trips += 1;
        const weekday = new Date(dep).getDay();
        const hb = new Date(dep).getHours();
        for (const st of tk.geom.stops) {
          if (st.dist == null) continue;
          const scheduled = st.dist / tk.avg / 60;
          const actual = trackTimeAt(tk.points, st.dist) / 60;
          if (scheduled < 0.5 || actual <= 0) continue;
          const created = new Date(depMs + actual * MINUTE_MS).toISOString();
          await insertRow(
            db,
            'stop_passages',
            {
              trip_id: t.id,
              route_id: s.route_id,
              stop_id: st.id,
              weekday,
              hour_bucket: hb,
              scheduled_offset_min: scheduled,
              actual_offset_min: actual,
              source: 'demo',
              created_at: created,
            },
            'ON CONFLICT (trip_id, stop_id) DO NOTHING',
          );
          passages += 1;
        }
      }
    }
  });
  return { tracks: tracks.size, trips, passages };
}

/** Remove everything generateSimHistory made (tracks cascade to their points; past demo trips cascade to their passages). */
export async function removeSimHistory(db) {
  await db.run('DELETE FROM sim_tracks');
  await db.run(
    "DELETE FROM trips WHERE source = 'demo' AND status = 'completed' AND schedule_id IS NULL AND actual_departure = scheduled_departure",
  );
}

/** The stored tracks for a route/direction, each with its points, for the simulator to replay. */
export async function loadTracks(db, routeId, direction = null) {
  const rows = await db.all(
    'SELECT * FROM sim_tracks WHERE route_id = ? AND (direction IS NOT DISTINCT FROM ?) ORDER BY id',
    routeId,
    direction,
  );
  const out = [];
  for (const r of rows)
    out.push({
      ...r,
      points: await db.all(
        'SELECT offset_s, dist_m, lat, lng, speed_mps FROM sim_track_points WHERE track_id = ? ORDER BY offset_s',
        r.id,
      ),
    });
  return out;
}
