// Crowd forecast: how full a departure usually is, from SEAT RESERVATIONS of completed trips.
// Limitation (also shown in the UI): walk-on riders are not counted, so this is "how booked", not "how crowded".
import { pad, ymd } from '../util.js';
import { median } from './predict.js';
import { MINUTE_MS, WEEK_MS } from '../units.js';

export const CROWD = { weeks: 8, minSamples: 3, lowBelow: 40, highAbove: 75, altWindowMin: 90 };
const RANK = { low: 0, medium: 1, high: 2 };
export const levelOf = (pct) => (pct < CROWD.lowBelow ? 'low' : pct > CROWD.highAbove ? 'high' : 'medium');
const hm = (iso) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const mins = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));

/** { level, samples, typical_pct } for (route, weekday 0-6, HH:MM), or null with fewer than 3 samples. */
export async function crowdLevel(db, routeId, weekday, time, now = Date.now(), memo = null) {
  // service_date is the Cairo day, so the window starts on the Cairo day too (not the UTC date, which lags after midnight)
  const since = ymd(new Date(now - CROWD.weeks * WEEK_MS));
  // memo (one request only): every departure on a route shares the same history rows, so read them once (QA-PRF036)
  const key = `${routeId}|${since}`;
  if (memo && !memo.has(key)) memo.set(key, routeHistory(db, routeId, since));
  const trips = await (memo ? memo.get(key) : routeHistory(db, routeId, since));
  const pcts = trips
    .filter(
      (x) =>
        new Date(`${x.service_date}T12:00:00`).getDay() === weekday &&
        hm(x.scheduled_departure) === time &&
        x.capacity > 0,
    )
    .map((x) => (x.booked / x.capacity) * 100);
  if (pcts.length < CROWD.minSamples) return null;
  const typical = median(pcts);
  return { level: levelOf(typical), samples: pcts.length, typical_pct: Math.round(typical) };
}

function routeHistory(db, routeId, since) {
  return db.all(
    `SELECT t.id, t.scheduled_departure, t.service_date, b.capacity,
       (SELECT COUNT(*) FROM reservations rs WHERE rs.trip_id = t.id AND rs.status IN ('confirmed','completed')) AS booked
     FROM trips t JOIN buses b ON b.id = t.bus_id
     WHERE t.route_id = ? AND t.status = 'completed' AND t.service_date >= ?`,
    routeId,
    since,
  );
}

const caches = new WeakMap();
/** crowd for a trip, with the nearest quieter departure on the same route/day (+-90 min) when there is one. Cached 5 minutes. Async. */
export async function crowdForTrip(db, trip, now = Date.now(), memo = null) {
  let cache = caches.get(db);
  if (!cache) caches.set(db, (cache = new Map()));
  const d = new Date(trip.scheduled_departure);
  const time = hm(trip.scheduled_departure);
  const key = `${trip.route_id}|${trip.service_date}|${time}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < 5 * MINUTE_MS) return hit.v;
  const base = await crowdLevel(db, trip.route_id, d.getDay(), time, now, memo);
  let v = null;
  if (base) {
    v = { ...base, quieter_alternative: null };
    if (base.level !== 'low') {
      const dayKey = `day|${trip.route_id}|${trip.service_date}`;
      const load = () =>
        db.all(
          "SELECT id, scheduled_departure, status FROM trips WHERE route_id = ? AND service_date = ? AND status IN ('scheduled','preparing')",
          trip.route_id,
          trip.service_date,
        );
      if (memo && !memo.has(dayKey)) memo.set(dayKey, load());
      const today = (await (memo ? memo.get(dayKey) : load())).filter((o) => o.id !== trip.id);
      const cands = [];
      for (const o of today) {
        const ot = hm(o.scheduled_departure);
        const gap = Math.abs(mins(ot) - mins(time));
        if (gap === 0 || gap > CROWD.altWindowMin) continue;
        const c = await crowdLevel(db, trip.route_id, d.getDay(), ot, now, memo);
        if (c && RANK[c.level] < RANK[base.level]) cands.push({ time: ot, level: c.level, trip_id: o.id, gap });
      }
      cands.sort((a, b) => a.gap - b.gap || a.time.localeCompare(b.time));
      if (cands[0]) v.quieter_alternative = { time: cands[0].time, level: cands[0].level, trip_id: cands[0].trip_id };
    }
  }
  cache.set(key, { at: now, v });
  return v;
}
export const clearCrowdCache = (db) => caches.delete(db);
