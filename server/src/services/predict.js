// Smart ETA: learn from our own past trips how much the GPS-based ETA is off, and measure whether it helps.
// Plain statistics (a median ratio), no ML library. History from the simulator is always labelled as simulated.
import { SECOND_MS, MINUTE_MS, DAY_MS, WEEK_MS, kmhToMps } from '../units.js';
import { DEFAULT_ROUTE_SPEED_KMH } from '../geo.js';
import { insertRow } from '../db/rows.js';
const WEEKS = 8;
const MIN_SAMPLES = 8;
export const CLAMP = [0.7, 1.6];
const TTL = MINUTE_MS;
/** A live ETA for the same trip and stop is logged at most once per this many minutes. */
const SAMPLE_EVERY_MIN = 2;
/** The accuracy report looks back this many days. */
const ACCURACY_DAYS = 14;

export const median = (xs) => {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const clamp = (x) => Math.min(CLAMP[1], Math.max(CLAMP[0], x));
const slot = (iso) => {
  const d = new Date(iso);
  return { weekday: d.getDay(), hour: d.getHours() };
};

/** Called by ingestPosition: remember when a trip first crosses each collection point. */
export async function recordPassages(db, { trip, route, geom, prevProgress, progress, t, source }) {
  if (!trip.actual_departure) return;
  const avg = kmhToMps(route?.avg_speed_kmh ?? DEFAULT_ROUTE_SPEED_KMH);
  const { weekday, hour } = slot(trip.scheduled_departure);
  const src = ['demo', 'driver', 'simulator'].includes(source) ? source : 'device';
  for (const s of geom.stops) {
    if (s.dist == null || s.dist <= prevProgress || s.dist > progress) continue;
    const scheduled = s.dist / avg / 60;
    const actual = (t - new Date(trip.actual_departure).getTime()) / MINUTE_MS;
    if (scheduled < 0.5 || actual <= 0) continue;
    await insertRow(
      db,
      'stop_passages',
      {
        trip_id: trip.id,
        route_id: trip.route_id,
        stop_id: s.id,
        weekday,
        hour_bucket: hour,
        scheduled_offset_min: scheduled,
        actual_offset_min: actual,
        source: src,
      },
      'ON CONFLICT (trip_id, stop_id) DO NOTHING',
    );
    await db.run(
      'UPDATE eta_samples SET actual_arrival_at = ? WHERE trip_id = ? AND stop_id = ? AND actual_arrival_at IS NULL',
      new Date(t).toISOString(),
      trip.id,
      s.id,
    );
  }
}

const caches = new WeakMap();
/** median(actual/scheduled) over the last 8 weeks: same weekday + hour first, then the same hour on any weekday. Needs >= 8 samples. */
export async function correctionFactor(db, routeId, stopId, weekday, hour, now = Date.now()) {
  let cache = caches.get(db);
  if (!cache) caches.set(db, (cache = new Map()));
  const key = `${routeId}|${stopId}|${weekday}|${hour}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL) return hit.v;
  const since = new Date(now - WEEKS * WEEK_MS).toISOString();
  // never 'simulator': a live Campus Simulator run can skip ahead and run at 2x/4x, so its times teach nothing (migration 409)
  const rows = await db.all(
    "SELECT weekday, scheduled_offset_min AS s, actual_offset_min AS a, source FROM stop_passages WHERE route_id = ? AND stop_id = ? AND hour_bucket = ? AND created_at >= ? AND source <> 'simulator'",
    routeId,
    stopId,
    hour,
    since,
  );
  let use = rows.filter((r) => r.weekday === weekday);
  if (use.length < MIN_SAMPLES) use = rows;
  let v = null;
  if (use.length >= MIN_SAMPLES) {
    const raw = median(use.map((r) => r.a / r.s));
    v = { factor: clamp(raw), n: use.length, simulated: use.some((r) => r.source === 'demo') };
  }
  cache.set(key, { at: now, v });
  return v;
}
export const clearPredictionCache = (db) => caches.delete(db);

/** Adds `predicted` and `predicted_basis` to a LIVE ETA. Stale, scheduled or missing ETAs are returned unchanged (NFR-09). */
export async function applyPrediction(db, trip, stopId, eta, now = Date.now()) {
  if (!eta || eta.kind !== 'live' || eta.seconds == null) return eta;
  const { weekday, hour } = slot(trip.scheduled_departure);
  const f = await correctionFactor(db, trip.route_id, stopId, weekday, hour, now);
  if (!f) return eta;
  const seconds = Math.round(eta.seconds * f.factor);
  return {
    ...eta,
    predicted: {
      seconds,
      arrival: new Date(now + seconds * SECOND_MS).toISOString(),
      factor: Math.round(f.factor * 100) / 100,
      samples: f.n,
    },
    predicted_basis: f.simulated
      ? `Learned from ${f.n} past trips (simulated history)`
      : `Learned from ${f.n} past trips`,
  };
}

/** Log (at most once per trip + stop per 2 minutes) what we told students, to measure accuracy later. */
export async function recordEtaSamples(db, views, now = Date.now()) {
  const nowIso = new Date(now).toISOString();
  const recent = new Date(now - SAMPLE_EVERY_MIN * MINUTE_MS).toISOString();
  for (const v of views) {
    if (v.status !== 'departed' || v.position?.source === 'demo') continue; // a simulated bus says nothing about ETA accuracy
    for (const s of v.stops) {
      if (s.eta.kind !== 'live' || s.eta.seconds == null) continue;
      if (
        await db.get(
          'SELECT 1 AS x FROM eta_samples WHERE trip_id = ? AND stop_id = ? AND predicted_at > ?',
          v.id,
          s.id,
          recent,
        )
      )
        continue;
      await db.run(
        'INSERT INTO eta_samples (trip_id, stop_id, predicted_at, live_eta_min, predicted_eta_min) VALUES (?,?,?,?,?)',
        v.id,
        s.id,
        nowIso,
        s.eta.seconds / 60,
        s.eta.predicted ? s.eta.predicted.seconds / 60 : null,
      );
    }
  }
}

/** Mean absolute error (minutes) of plain GPS ETA vs predicted ETA over the last 14 days, per route. Only samples that have both are compared. */
export async function accuracyReport(db, now = Date.now()) {
  const since = new Date(now - ACCURACY_DAYS * DAY_MS).toISOString();
  const rows = await db.all(
    `SELECT r.id AS route_id, r.code, r.name, e.predicted_at, e.live_eta_min, e.predicted_eta_min, e.actual_arrival_at
     FROM eta_samples e JOIN trips t ON t.id = e.trip_id JOIN routes r ON r.id = t.route_id
     WHERE e.actual_arrival_at IS NOT NULL AND e.predicted_at >= ?`,
    since,
  );
  const by = new Map();
  for (const x of rows) {
    const actual = (new Date(x.actual_arrival_at) - new Date(x.predicted_at)) / MINUTE_MS;
    if (actual < 0) continue;
    const g = by.get(x.route_id) ?? {
      route_id: x.route_id,
      code: x.code,
      name: x.name,
      samples: 0,
      compared: 0,
      live: 0,
      pred: 0,
    };
    g.samples++;
    if (x.predicted_eta_min != null) {
      g.compared++;
      g.live += Math.abs(x.live_eta_min - actual);
      g.pred += Math.abs(x.predicted_eta_min - actual);
    }
    by.set(x.route_id, g);
  }
  const round = (n) => Math.round(n * 10) / 10;
  return {
    routes: [...by.values()]
      .map((g) => {
        const live = g.compared ? g.live / g.compared : null;
        const pred = g.compared ? g.pred / g.compared : null;
        return {
          route_id: g.route_id,
          code: g.code,
          name: g.name,
          samples: g.samples,
          compared: g.compared,
          gps_only_error_min: live == null ? null : round(live),
          predicted_error_min: pred == null ? null : round(pred),
          improvement_pct: live ? Math.round(((live - pred) / live) * 100) : null,
        };
      })
      .sort((a, b) => a.code.localeCompare(b.code)),
  };
}
