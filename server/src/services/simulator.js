// Campus Simulator, server side (docs/SIMULATOR.md).
//
// The simulator is a SEPARATE app (simulator/ workspace) that plays the outside world for demonstrations and QA: the GPS box
// on each bus, the bus leaving and arriving, and the road (traffic, breakdowns, detours, lost signal). It drives nothing by itself and
// nothing here runs on a timer: every change starts with a click in the simulator app.
//
// It reaches the system only through the doors a real bus uses, so everything downstream (live map, ETA, smart ETA,
// notifications, anomaly detection, admin monitor) reacts exactly as it would to a real bus:
//   * GPS:    POST /api/ingest/batch with a device key this module issues (marked simulated: its data is labelled 'demo')
//   * trips:  setTripStatus(), the trip state machine every status change goes through (admin pages, driver screen), in the
//             simulator's own name. The simulator does not use or need the driver screen, driver accounts or driver logins.
//   * new trips: checkOneOffTrip() + createTrip(), the same business rules an admin's one-off trip goes through
// This module adds only what an outside tool needs: a read-only picture of the world, and a feed of what the system did.
import { config } from '../config.js';
import { MAX_OFF_ROUTE_M } from '../geo.js';
import { bad, conflict, notFound, pad, ymd } from '../util.js';
import {
  getCampus,
  routeGeometry,
  checkOneOffTrip,
  createTrip,
  retireDemoTrips,
  setTripStatus,
  allowedActions,
  TRIP_ACTIONS,
  tripContext,
  tripView,
  openTripsByBus,
  busyWith,
} from './transit.js';
import { issueDeviceKey, GPS } from './gps.js';
import { audit } from './audit.js';
import { ANOMALY } from './anomaly.js';
import { MAX_SPEED } from '../patterns/etaStrategies.js';
import { SECOND_MS, MINUTE_MS } from '../units.js';

/** Who the audit log names for the simulator's own actions (issuing and releasing its keys). */
export const SIM_ACTOR = { id: null, name: 'Campus Simulator' };
const FEED_WINDOW_MS = 30 * MINUTE_MS; // the feed never reaches further back than this
const DEFAULT_FEED_LOOKBACK_MS = 10 * MINUTE_MS; // with no "since", the feed starts this far back
const MAX_BUSES = 50;
const MAX_NAMES = 5; // a notification row in the feed names at most this many recipients, then "and N more"
/**
 * The simulator app checks in (POST /heartbeat) every few seconds for the buses it holds. A simulator key not heard from for
 * this long was abandoned (tab closed, computer asleep): the server loop releases it, so the bus, its banner and a real phone
 * for it are never locked for ever.
 */
export const SIM_ABANDON_MIN = 5;
const aliveSince = (now) => new Date(now - SIM_ABANDON_MIN * MINUTE_MS).toISOString();

/**
 * True while simulated data is on the map: a simulator that is still checking in holds a bus, or a bus reported a simulated
 * position recently. The public overview turns this into data_mode 'demo': every student and admin page shows the "simulated
 * buses" banner (client Shell), and the landing page shows its "Simulated data" tag.
 */
export async function simulatedDataActive(db, now = Date.now()) {
  const since = new Date(now - config.staleAfterSec * SECOND_MS).toISOString();
  const row = await db.get(
    `SELECT (EXISTS (SELECT 1 FROM bus_device_keys WHERE simulated = 1 AND revoked_at IS NULL AND COALESCE(sim_seen_at, created_at) >= ?)
          OR EXISTS (SELECT 1 FROM bus_positions WHERE source = 'demo' AND ts >= ?)) AS on`,
    aliveSince(now),
    since,
  );
  return Boolean(row?.on);
}

/** The simulator app is still open for these buses. Returns the ones it really still holds (the rest were released or replaced). */
export async function simHeartbeat(db, buses) {
  const ids = busIdList(Array.isArray(buses) ? buses.join(',') : buses);
  if (!ids.length) return { held: [] };
  const rows = await db.all(
    'UPDATE bus_device_keys SET sim_seen_at = now() WHERE simulated = 1 AND revoked_at IS NULL AND bus_id = ANY(?) RETURNING bus_id',
    ids,
  );
  return { held: rows.map((r) => r.bus_id).sort((a, b) => a - b) };
}

/**
 * Server loop (leader only): release every simulator key not heard from for SIM_ABANDON_MIN. Same effect as Release in the app:
 * the key stops working, its unfinished simulated trips are closed quietly, and the audit log says why. Returns how many.
 */
export async function releaseAbandonedSimKeys(db, now = Date.now()) {
  const stale = await db.all(
    `SELECT k.id, k.bus_id, b.number FROM bus_device_keys k JOIN buses b ON b.id = k.bus_id
     WHERE k.simulated = 1 AND k.revoked_at IS NULL AND COALESCE(k.sim_seen_at, k.created_at) < ?`,
    aliveSince(now),
  );
  for (const k of stale) {
    const r = await db.run('UPDATE bus_device_keys SET revoked_at = now() WHERE id = ? AND revoked_at IS NULL', k.id);
    if (!r.changes) continue; // released by the app at the same moment
    await retireDemoTrips(db, k.bus_id);
    await audit(db, {
      actor: SIM_ACTOR,
      action: 'gps.key.release',
      entity: 'bus',
      id: k.bus_id,
      detail: `Bus ${k.number}: the simulator was not heard from for ${SIM_ABANDON_MIN} min`,
    });
  }
  return stale.length;
}

/** The limits the system applies, so the simulator app shows real thresholds instead of guessing them. */
export function simSettings() {
  return {
    stale_after_sec: config.staleAfterSec, // no fix for longer than this: ETA paused, GPS gap recorded
    stop_max_min: ANOMALY.stopMaxMin, // stopped this long away from a stop: anomaly
    stop_radius_m: ANOMALY.stopRadiusM, // ...where "away" means further than this from every stop and the campus
    off_route_m: MAX_OFF_ROUTE_M, // further than this from the route line: off route
    off_route_episodes: ANOMALY.offRoute, // { count, windowMin } episodes that raise "repeatedly off route"
    dropouts: ANOMALY.dropouts, // { count, windowMin } GPS gaps that raise "GPS dropouts"
    max_fix_speed_mps: GPS.maxReportedSpeedMps, // a fix reporting more than this is refused
    max_eta_speed_mps: MAX_SPEED, // the live ETA never believes a faster speed
    max_batch: GPS.maxBatch,
    eta_notice_sec: 300, // "about N min away" when the live ETA to a student's stop is at most this
    abandon_min: SIM_ABANDON_MIN, // a held bus the app stops checking in for is released after this
    client_origin: config.clientOrigin, // where the student and admin screens are, for the "open" links
  };
}

/**
 * What stops this bus from being driven, read from the database, so the simulator says so before a button is refused:
 * no_route, route_inactive, route_no_stops (no trip can be added), no_driver (Depart is refused: nobody may be shown on the road
 * without a named driver), out_of_service (nothing can start).
 */
function busBlockers(b, route, stopCount) {
  const out = [];
  if (b.status === 'out_of_service') out.push('out_of_service');
  if (!b.route_id) out.push('no_route');
  else if (route && !route.active) out.push('route_inactive');
  else if (!stopCount) out.push('route_no_stops');
  if (!b.driver_id) out.push('no_driver');
  return out;
}

/** What a student sees for a trip right now: the ETA at every collection point, from the same tripView the student app uses. */
const studentView = (v) =>
  v && {
    progress: v.progress,
    off_route: v.off_route,
    position: v.position,
    stops: v.stops.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.eta.kind,
      reason: s.eta.reason ?? null,
      seconds: s.eta.seconds,
      arrival: s.eta.arrival ?? null,
      basis: s.eta.basis,
      predicted_seconds: s.eta.predicted?.seconds ?? null,
    })),
  };

const busIdList = (raw) => {
  const ids = String(raw ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .map(Number);
  if (ids.some((n) => !Number.isInteger(n) || n < 1)) throw bad('buses must be a comma-separated list of bus ids');
  if (ids.length > MAX_BUSES) throw bad(`At most ${MAX_BUSES} buses`);
  return [...new Set(ids)];
};

const UNFINISHED = ['scheduled', 'preparing', 'departed'];
const isSimHeld = (b) => b.key_id != null && b.key_simulated === 1;

function loadSimWorld(db, today) {
  return Promise.all([
    getCampus(db),
    db.all('SELECT id, code, name, active, avg_speed_kmh FROM routes ORDER BY code'),
    db.all(
      `SELECT rs.route_id, rs.seq, s.id, s.name, s.lat, s.lng FROM route_stops rs JOIN stops s ON s.id = rs.stop_id ORDER BY rs.route_id, rs.seq`,
    ),
    db.all(
      `SELECT b.id, b.number, b.plate, b.status, b.route_id, b.driver_id, d.name AS driver_name,
              k.id AS key_id, k.simulated AS key_simulated, k.key_hint, k.last_used_at, COALESCE(k.sim_seen_at, k.created_at) AS sim_seen_at,
              p.lat, p.lng, p.speed_mps, p.ts AS position_ts, p.source AS position_source
       FROM buses b
       LEFT JOIN drivers d ON d.id = b.driver_id
       LEFT JOIN bus_device_keys k ON k.bus_id = b.id AND k.revoked_at IS NULL
       LEFT JOIN bus_positions p ON p.bus_id = b.id
       ORDER BY b.number`,
    ),
    db.all(
      `SELECT t.id, t.bus_id, t.route_id, t.driver_id, t.status, t.direction, t.source, t.scheduled_departure, t.delay_minutes,
              t.actual_departure, t.completed_at, t.progress_m, t.speed_mps, t.off_route, r.code AS route_code, d.name AS driver_name
       FROM trips t JOIN routes r ON r.id = t.route_id LEFT JOIN drivers d ON d.id = t.driver_id
       WHERE t.service_date = ? AND t.status <> 'cancelled' ORDER BY t.scheduled_departure, t.id`,
      today,
    ),
    openTripsByBus(db), // the trip each bus is preparing or driving: a bus runs one at a time
  ]);
}

// The student's view of every unfinished trip of a bus the simulator holds (a handful of trips: bulk-loaded once).
async function heldTripViews(db, buses, trips, now) {
  const heldIds = new Set(buses.filter(isSimHeld).map((b) => b.id));
  const watched = trips.filter((t) => heldIds.has(t.bus_id) && UNFINISHED.includes(t.status));
  const views = new Map();
  if (!watched.length) return views;
  const full = await db.all(
    'SELECT * FROM trips WHERE id = ANY(?)',
    watched.map((t) => t.id),
  );
  const ctx = await tripContext(db, full, now);
  for (const t of full) views.set(t.id, studentView(await tripView(db, t, now, ctx)));
  return views;
}

function simTripOut(t, b, { openBy, views }) {
  const busy = busyWith(openBy.get(b.id), t.id);
  const { actions, blocked } = allowedActions(t, b, Boolean(busy));
  // Depart needs a named driver (the trip's, else the bus's): say so before the button is refused
  const needsDriver = actions.includes('depart') && t.driver_id == null && b.driver_id == null;
  return {
    ...t,
    off_route: Boolean(t.off_route),
    actions,
    blocked: blocked ?? (needsDriver ? 'no_driver' : null),
    busy_with: busy,
    student_view: views.get(t.id) ?? null,
  };
}

function simBusOut(b, ctx) {
  const { routeById, stopCount, trips, age } = ctx;
  return {
    id: b.id,
    number: b.number,
    plate: b.plate,
    status: b.status,
    route_id: b.route_id,
    driver: b.driver_id ? { id: b.driver_id, name: b.driver_name } : null,
    blockers: busBlockers(b, routeById.get(b.route_id), stopCount(b.route_id)),
    // held = this bus's GPS is the simulator's right now; real_key = a real device would be replaced by taking it over;
    // seen_age_sec = how long ago the simulator holding it last checked in
    key: {
      held: isSimHeld(b),
      real_key: b.key_id != null && b.key_simulated !== 1,
      hint: b.key_hint,
      last_used_at: b.last_used_at,
      seen_age_sec: b.key_simulated === 1 ? age(b.sim_seen_at) : null,
    },
    position: b.position_ts
      ? {
          lat: b.lat,
          lng: b.lng,
          speed_mps: b.speed_mps,
          ts: b.position_ts,
          simulated: b.position_source === 'demo',
          age_sec: age(b.position_ts),
        }
      : null,
    trips: trips.filter((t) => t.bus_id === b.id).map((t) => simTripOut(t, b, ctx)),
  };
}

/** Everything the simulator app draws and controls: campus, routes with stops, buses with their key, position and today's trips. */
export async function simWorld(db) {
  const [campus, routes, stops, buses, trips, openBy] = await loadSimWorld(db, ymd());
  const now = Date.now();
  const views = await heldTripViews(db, buses, trips, now);
  const ctx = {
    routeById: new Map(routes.map((r) => [r.id, r])),
    stopCount: (routeId) => stops.filter((s) => s.route_id === routeId).length,
    trips,
    openBy,
    views,
    age: (ts) => (ts ? Math.max(0, Math.round((now - new Date(ts).getTime()) / SECOND_MS)) : null),
  };
  return {
    server_time: new Date(now).toISOString(),
    settings: simSettings(),
    campus: campus ? { id: campus.id, name: campus.name, lat: campus.lat, lng: campus.lng } : null,
    routes: routes.map((r) => ({
      ...r,
      stops: stops.filter((s) => s.route_id === r.id).map(({ route_id, ...s }) => s),
    })),
    buses: buses.map((b) => simBusOut(b, ctx)),
  };
}

/** The path a trip follows (campus and collection points in its direction), with the distance of every stop along it. */
export async function simTripGeometry(db, tripId) {
  const trip = await db.get('SELECT id, route_id, direction FROM trips WHERE id = ?', tripId);
  if (!trip) throw notFound('Trip not found');
  const g = await routeGeometry(db, trip.route_id, trip.direction);
  return {
    trip_id: trip.id,
    direction: trip.direction,
    path: { points: g.path.pts.map((p) => ({ lat: p.lat, lng: p.lng })), cum: g.path.cum, length: g.path.length },
    stops: g.stops.map((s) => ({ id: s.id, name: s.name, lat: s.lat, lng: s.lng, dist: s.dist })),
    campus: g.campus ? { id: g.campus.id, name: g.campus.name, lat: g.campus.lat, lng: g.campus.lng } : null,
  };
}

async function heldBus(db, busId) {
  const bus = await db.get(
    `SELECT b.*, k.simulated AS key_simulated FROM buses b
     LEFT JOIN bus_device_keys k ON k.bus_id = b.id AND k.revoked_at IS NULL WHERE b.id = ?`,
    busId,
  );
  if (!bus) throw notFound('Bus not found');
  if (bus.key_simulated !== 1) throw conflict(`Take over bus ${bus.number} in the simulator first`, 'not_held');
  return bus;
}

/**
 * Give the bus's GPS to the simulator: a new device key, marked simulated. The plain key is returned once; the simulator
 * sends its fixes with it. A real device's key is replaced only when `replaceReal` is set (that device then stops working).
 */
export async function simTakeOver(db, busId, { replaceReal = false } = {}) {
  const k = await db.get('SELECT simulated FROM bus_device_keys WHERE bus_id = ? AND revoked_at IS NULL', busId);
  if (k && k.simulated !== 1 && !replaceReal) {
    throw conflict(
      'This bus has a real GPS device key. Taking it over replaces that key, and the real device stops working until an admin issues a new one',
      'real_key_active',
    );
  }
  const out = await issueDeviceKey(db, SIM_ACTOR, { busId, label: 'Campus Simulator', simulated: true });
  await db.run('UPDATE bus_device_keys SET sim_seen_at = now() WHERE id = ?', out.device.id);
  return out;
}

/** Give the bus back: revoke the simulator's key and quietly cancel the simulated trips nothing will drive now. */
export async function simRelease(db, busId) {
  const bus = await db.get('SELECT id, number FROM buses WHERE id = ?', busId);
  if (!bus) throw notFound('Bus not found');
  const r = await db.run(
    'UPDATE bus_device_keys SET revoked_at = now() WHERE bus_id = ? AND simulated = 1 AND revoked_at IS NULL',
    busId,
  );
  if (!r.changes) throw conflict(`Bus ${bus.number} is not held by the simulator`, 'not_held');
  const cancelled = await retireDemoTrips(db, busId);
  await audit(db, {
    actor: SIM_ACTOR,
    action: 'gps.key.release',
    entity: 'bus',
    id: busId,
    detail: `Bus ${bus.number}`,
  });
  return { cancelled_trips: cancelled };
}

/**
 * A one-off simulated trip on the bus's own route, departing in `inMinutes`. It goes through the same rules as an admin's
 * one-off trip (no clash with the bus's other departures or its driver's, route has stops, bus in service) and is labelled
 * source 'demo'. Students on the route see it, and are notified about it, like any other trip.
 */
export async function simCreateTrip(db, busId, { inMinutes, direction }) {
  const bus = await heldBus(db, busId);
  if (!bus.route_id)
    throw conflict(`Bus ${bus.number} has no route. Give it a route in the admin pages first`, 'no_route');
  const dep = new Date(Date.now() + inMinutes * MINUTE_MS);
  if (dep.getSeconds() || dep.getMilliseconds()) dep.setMinutes(dep.getMinutes() + 1, 0, 0); // whole minutes, never earlier than asked
  const date = ymd(dep);
  if (date !== ymd())
    throw conflict('That departure would be tomorrow. Simulated trips are for today only', 'not_today');
  const time = `${pad(dep.getHours())}:${pad(dep.getMinutes())}`;
  await checkOneOffTrip(db, { busId, routeId: bus.route_id, driverId: null, date, time });
  return createTrip(db, { busId, routeId: bus.route_id, date, time, source: 'demo', direction }, SIM_ACTOR);
}

/**
 * Start (→ preparing), depart (→ departed), complete (→ completed) or unprepare (preparing → scheduled) a trip of a bus the simulator holds. Goes straight through
 * the trip state machine (setTripStatus), so every rule applies (allowed transitions, bus in service, not on another trip, a
 * named driver on board before it is shown on the road) and students are notified as for any trip. The audit log names the
 * Campus Simulator. Pressing the same action twice is not an error.
 */
export async function simTripAction(db, tripId, action) {
  // own keys only: "constructor", "toString" etc. are inherited from Object and are not actions
  const next = Object.hasOwn(TRIP_ACTIONS, action) ? TRIP_ACTIONS[action] : null;
  if (!next) throw notFound('Unknown action');
  const trip = await db.get('SELECT id, bus_id, status, service_date FROM trips WHERE id = ?', tripId);
  if (!trip) throw notFound('Trip not found');
  await heldBus(db, trip.bus_id);
  if (trip.service_date !== ymd()) throw conflict("Only today's trips can be changed", 'not_today');
  if (trip.status !== next) await setTripStatus(db, tripId, next, SIM_ACTOR);
  return db.get('SELECT * FROM trips WHERE id = ?', tripId);
}

function feedEvent({ type, shape }, r) {
  return {
    type,
    id: `${type}:${r.id}`,
    at: new Date(r.at).toISOString(),
    bus_id: r.bus_id ?? null,
    trip_id: r.trip_id ?? null,
    ...shape(r),
  };
}

const REJECTED_TOTAL = 'rejected_invalid + rejected_future + rejected_old + rejected_accuracy + rejected_speed';

// Each kind of feed event: where its rows come from (buses = ids, since = at) and the fields it adds.
const FEED_SOURCES = [
  {
    type: 'notification',
    rows: (db, ids, at) =>
      db.all(
        `SELECT MIN(n.id) AS id, MIN(n.created_at) AS at, t.bus_id, n.trip_id, n.kind, n.title, n.body, COUNT(*) AS recipients,
                (array_agg(u.name ORDER BY u.name))[1:${MAX_NAMES}] AS names, bool_or(u.role = 'admin') AS to_admins
         FROM notifications n JOIN trips t ON t.id = n.trip_id JOIN users u ON u.id = n.user_id
         WHERE t.bus_id = ANY(?) AND n.created_at >= ? GROUP BY t.bus_id, n.trip_id, n.kind, n.title, n.body`,
        ids,
        at,
      ),
    shape: (r) => ({
      kind: r.kind,
      title: r.title,
      body: r.body,
      recipients: Number(r.recipients),
      names: r.names ?? [],
      to_admins: Boolean(r.to_admins),
    }),
  },
  {
    type: 'trip',
    rows: (db, ids, at) =>
      db.all(
        `SELECT a.id, a.ts AS at, t.bus_id, a.entity_id AS trip_id, a.actor_name, a.action, a.detail
         FROM audit_log a JOIN trips t ON a.entity = 'trip' AND t.id = a.entity_id WHERE t.bus_id = ANY(?) AND a.ts >= ?`,
        ids,
        at,
      ),
    shape: (r) => ({ actor: r.actor_name, action: r.action, detail: r.detail }),
  },
  {
    type: 'stop_reached',
    rows: (db, ids, at) =>
      db.all(
        `SELECT sp.id, sp.created_at AS at, t.bus_id, sp.trip_id, s.name AS stop_name, sp.scheduled_offset_min, sp.actual_offset_min, sp.source
         FROM stop_passages sp JOIN trips t ON t.id = sp.trip_id JOIN stops s ON s.id = sp.stop_id WHERE t.bus_id = ANY(?) AND sp.created_at >= ?`,
        ids,
        at,
      ),
    shape: (r) => ({
      stop: r.stop_name,
      late_min: Math.round((r.actual_offset_min - r.scheduled_offset_min) * 10) / 10,
    }),
  },
  {
    type: 'gps_event',
    rows: (db, ids, at) =>
      db.all('SELECT id, ts AS at, bus_id, trip_id, kind FROM gps_events WHERE bus_id = ANY(?) AND ts >= ?', ids, at),
    shape: (r) => ({ kind: r.kind }),
  },
  {
    type: 'gps_refused',
    rows: (db, ids, at) =>
      db.all(
        `SELECT id, received_at AS at, bus_id, fixes, accepted, error, ${REJECTED_TOTAL} AS rejected
         FROM gps_ingest_log WHERE bus_id = ANY(?) AND received_at >= ? AND (error IS NOT NULL OR ${REJECTED_TOTAL} > 0)`,
        ids,
        at,
      ),
    shape: (r) => ({ fixes: r.fixes, accepted: r.accepted, rejected: Number(r.rejected), error: r.error }),
  },
  {
    type: 'anomaly',
    rows: (db, ids, at) =>
      db.all(
        'SELECT id, detected_at AS at, bus_id, trip_id, kind, severity, evidence, status FROM anomalies WHERE bus_id = ANY(?) AND detected_at >= ?',
        ids,
        at,
      ),
    shape: (r) => ({ kind: r.kind, severity: r.severity, evidence: r.evidence, status: r.status }),
  },
  {
    type: 'service_update',
    rows: (db, ids, at) =>
      db.all(
        `SELECT su.id, su.created_at AS at, su.kind, su.title, su.message, su.route_id, su.bus_id, su.trip_id
         FROM service_updates su WHERE su.created_at >= ? AND (su.bus_id = ANY(?) OR su.route_id IS NULL
           OR su.route_id IN (SELECT route_id FROM buses WHERE id = ANY(?) AND route_id IS NOT NULL)
           OR su.trip_id IN (SELECT id FROM trips WHERE bus_id = ANY(?)))`,
        at,
        ids,
        ids,
        ids,
      ),
    shape: (r) => ({ kind: r.kind, title: r.title, message: r.message, route_id: r.route_id }),
  },
];

/**
 * What the system did, for the buses the simulator holds, since `since`: notifications sent (grouped per message), trip
 * changes from the audit log (the simulator's, a driver's, and an admin's delay or cancellation), stops reached, GPS gaps and off-route
 * episodes, refused fixes, anomalies raised and service updates published. Read only, newest last. The simulator never
 * creates any of these: they are the system's own reactions.
 */
export async function simFeed(db, { buses, since }) {
  const ids = busIdList(buses);
  const now = Date.now();
  let from = since ? new Date(since).getTime() : now - DEFAULT_FEED_LOOKBACK_MS;
  if (!Number.isFinite(from)) throw bad('since must be a date-time');
  from = Math.max(from, now - FEED_WINDOW_MS);
  const at = new Date(from).toISOString();
  const out = { server_time: new Date(now).toISOString(), events: [] };
  if (!ids.length) return out;
  const batches = await Promise.all(FEED_SOURCES.map((src) => src.rows(db, ids, at)));
  FEED_SOURCES.forEach((src, i) => {
    for (const r of batches[i]) out.events.push(feedEvent(src, r));
  });
  out.events.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  return out;
}
