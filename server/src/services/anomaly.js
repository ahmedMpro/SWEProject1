// Delay and anomaly detection for buses on the road. Statistics over data the app already has; it only SUGGESTS.
// Nothing here ever alerts students: an admin reviews each item and decides what to publish.
import { config } from '../config.js';
import { haversine } from '../geo.js';
import { MINUTE_MS } from '../units.js';
import { insertRow } from '../db/rows.js';
import { routeGeometry, freshPosition } from './transit.js';
import { median } from './predict.js';

export const ANOMALY = {
  stopMaxMin: config.stopMaxMin,
  stopRadiusM: 80,
  offRoute: { count: 3, windowMin: 30 },
  dropouts: { count: 3, windowMin: 20 },
  slowMinMin: 5,
  slowSpreadFactor: 2,
  historyMin: 8,
  /** Stopped for more than this many times stopMaxMin: critical rather than a warning. */
  stopCriticalFactor: 2,
  /** Later than usual by more than this many minutes: critical rather than a warning. */
  slowCriticalMin: 15,
};
/** Slower than this (m/s) counts as standing still. */
const STOPPED_SPEED_MPS = 1;

const stoppedSince = new Map(); // tripId -> ms the bus was first seen stopped in the open (in memory is fine: it only delays a flag after a restart)

/** Record a finding once (dedupe_key): true when it is new. */
async function raise(db, a, now) {
  const r = await insertRow(
    db,
    'anomalies',
    {
      trip_id: a.trip_id,
      bus_id: a.bus_id,
      kind: a.kind,
      severity: a.severity,
      evidence: a.evidence,
      dedupe_key: a.key,
      detected_at: new Date(now).toISOString(),
      simulated: a.simulated ? 1 : 0,
    },
    'ON CONFLICT (dedupe_key) DO NOTHING',
  );
  return r.changes > 0;
}
const eventCount = async (db, tripId, kind, windowMin, now) =>
  (
    await db.get(
      'SELECT COUNT(*) AS c FROM gps_events WHERE trip_id = ? AND kind = ? AND ts >= ? AND ts <= ?',
      tripId,
      kind,
      new Date(now - windowMin * MINUTE_MS).toISOString(),
      new Date(now).toISOString(),
    )
  ).c;

/** Same-kind GPS events on this trip that point to a pattern rather than a one-off. */
const repeatedEvents = ({ eventKind, rule, kind, severity, keyPrefix, says }) => ({
  async detect({ db, trip, n, now }) {
    const count = await eventCount(db, trip.id, eventKind, rule.windowMin, now);
    if (count < rule.count) return null;
    return {
      kind,
      severity,
      key: `${keyPrefix}:${trip.id}`,
      evidence: `Bus ${n} ${says} ${count} times in ${rule.windowMin} min`,
    };
  },
});

/**
 * Each detector looks at one departed trip with a fresh position and returns a finding ({ kind, severity, key, evidence })
 * or null. They run in this order, and each finding is recorded before the next detector runs.
 */
export const ANOMALY_DETECTORS = [
  // 1. stopped too long, away from any collection point or the campus
  {
    async detect({ db, trip, pos, n, now }) {
      const geom = await routeGeometry(db, trip.route_id, trip.direction);
      const nearStop = [...geom.stops, ...(geom.campus ? [geom.campus] : [])].some(
        (s) => haversine({ lat: pos.lat, lng: pos.lng }, { lat: s.lat, lng: s.lng }) <= ANOMALY.stopRadiusM,
      );
      const stopped = pos.speed_mps != null && pos.speed_mps < STOPPED_SPEED_MPS && !nearStop;
      if (!stopped) {
        stoppedSince.delete(trip.id);
        return null;
      }
      const since = stoppedSince.get(trip.id) ?? new Date(pos.ts).getTime();
      stoppedSince.set(trip.id, since);
      const mins = (now - since) / MINUTE_MS;
      if (mins <= ANOMALY.stopMaxMin) return null;
      return {
        kind: 'stopped_too_long',
        severity: mins > ANOMALY.stopMaxMin * ANOMALY.stopCriticalFactor ? 'critical' : 'warning',
        key: `stopped:${trip.id}:${Math.floor(since / MINUTE_MS)}`,
        evidence: `Bus ${n} has been stopped for ${Math.round(mins)} min away from any collection point`,
      };
    },
  },
  // 2. repeated off-route episodes
  repeatedEvents({
    eventKind: 'off_route',
    rule: ANOMALY.offRoute,
    kind: 'repeat_off_route',
    severity: 'warning',
    keyPrefix: 'offroute',
    says: 'left its route',
  }),
  // 3. GPS dropouts
  repeatedEvents({
    eventKind: 'gap',
    rule: ANOMALY.dropouts,
    kind: 'gps_dropouts',
    severity: 'info',
    keyPrefix: 'gaps',
    says: 'lost its GPS signal',
  }),
  // 4. much slower than usual (dormant until there is history: never guessed)
  {
    async detect({ db, trip, n }) {
      const last = await db.get('SELECT * FROM stop_passages WHERE trip_id = ? ORDER BY id DESC LIMIT 1', trip.id);
      if (!last) return null;
      const hist = (
        await db.all(
          "SELECT actual_offset_min AS a FROM stop_passages WHERE route_id = ? AND stop_id = ? AND hour_bucket = ? AND trip_id != ? AND source <> 'simulator'",
          trip.route_id,
          last.stop_id,
          last.hour_bucket,
          trip.id,
        )
      ).map((r) => r.a);
      if (hist.length < ANOMALY.historyMin) return null;
      const med = median(hist);
      const spread = Math.sqrt(hist.reduce((s, x) => s + (x - med) ** 2, 0) / hist.length);
      const late = last.actual_offset_min - med;
      if (late <= Math.max(ANOMALY.slowMinMin, ANOMALY.slowSpreadFactor * spread)) return null;
      const stop = await db.get('SELECT name FROM stops WHERE id = ?', last.stop_id);
      return {
        kind: 'much_slower_than_usual',
        severity: late > ANOMALY.slowCriticalMin ? 'critical' : 'warning',
        key: `slow:${trip.id}`,
        evidence: `Bus ${n} reached ${stop?.name ?? 'a collection point'} ${Math.round(late)} min later than usual`,
      };
    },
  },
];

/** Run in the periodic server pass. Returns how many NEW anomalies were recorded. */
export async function runAnomalyPass(db, now = Date.now()) {
  let created = 0;
  const trips = await db.all("SELECT * FROM trips WHERE status = 'departed'");
  const live = new Set(trips.map((t) => t.id));
  for (const id of stoppedSince.keys()) if (!live.has(id)) stoppedSince.delete(id);

  for (const trip of trips) {
    const pos = await freshPosition(db, trip.bus_id, now);
    if (!pos || !pos.fresh) {
      stoppedSince.delete(trip.id);
      continue;
    }
    const bus = await db.get('SELECT number FROM buses WHERE id = ?', trip.bus_id);
    // simulated = the position the finding is based on came from the Campus Simulator (admins see a "Simulated bus" badge)
    const base = { trip_id: trip.id, bus_id: trip.bus_id, simulated: pos.source === 'demo' };
    const ctx = { db, trip, pos, n: bus.number, now };
    for (const detector of ANOMALY_DETECTORS) {
      const finding = await detector.detect(ctx);
      if (finding && (await raise(db, { ...base, ...finding }, now))) created++;
    }
  }
  return created;
}

export const anomalyList = async (db, status = 'open') =>
  db.all(
    `SELECT a.*, b.number AS bus_number, r.id AS route_id, r.code AS route_code, r.name AS route_name
   FROM anomalies a LEFT JOIN buses b ON b.id = a.bus_id LEFT JOIN trips t ON t.id = a.trip_id LEFT JOIN routes r ON r.id = t.route_id
   ${status === 'all' ? '' : 'WHERE a.status = ?'} ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, a.id DESC`,
    ...(status === 'all' ? [] : [status]),
  );

/** A pre-filled service-update form for the admin to edit; nothing is sent to students from here. */
export const draftFor = (a) => ({
  kind: 'delay',
  route_id: a.route_id ?? null,
  trip_id: a.trip_id ?? null,
  title: `Bus ${a.bus_number} may be delayed`,
  body: `${a.evidence}. We are looking into it and will update you.`,
});
