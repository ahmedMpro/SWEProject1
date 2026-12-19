import { buildPath, project, validCoord, pointAt, haversine } from '../geo.js';
import { config } from '../config.js';
import { bad, conflict, notFound, nowIso, ymd, dayKey, localToIso, localHhmm } from '../util.js';
import { MINUTE_MS, SECOND_MS } from '../units.js';
import { insertRow } from '../db/rows.js';
import { audit } from './audit.js';
import { etaTo } from './eta.js';
import { expectedDepartureMs, minutesBetween } from './tripTime.js';
import { MAX_SPEED as MAX_SAMPLE_MPS } from '../patterns/etaStrategies.js';
import { eventBus } from '../patterns/eventBus.js';
import { TRIP_STATES, OPEN_TRIP_STATUSES, canMove, operatorActions } from '../patterns/tripStates.js';

/** The longest delay (minutes) anyone may report on a trip. */
export const MAX_DELAY_MIN = 240;
/** Seats of a trip open to students of other routes, unless the admin sets another number. */
export const DEFAULT_OUTSIDE_LIMIT = 10;
/** A one-off trip may be added at most this many days ahead. */
export const MAX_DAYS_AHEAD = 60;
/** A scheduled trip counts as overdue once its expected departure is this far in the past. */
const OVERDUE_AFTER_MS = MINUTE_MS;
/** A GPS fix stamped further ahead than this is refused. */
const MAX_CLOCK_SKEW_MS = MINUTE_MS;
/** The bus counts as at the end of its route within this many metres of it (the trip then completes itself). */
const END_OF_ROUTE_M = 60;
/** Speed samples come from fixes between these many seconds apart (closer is noise, further is a gap). */
const SPEED_SAMPLE_SEC = { min: 0.5, max: 120 };
/** Weight of the newest speed sample in the smoothed (exponential moving average) speed. */
const SPEED_EMA_WEIGHT = 0.3;
import { applyPrediction, recordPassages } from './predict.js';
import { crowdForTrip } from './crowd.js';

export async function getCampus(db) {
  return db.get('SELECT * FROM stops WHERE is_campus = 1 ORDER BY id LIMIT 1');
}

/** Ordered collection points of a route with their distance along the trip path (campus → stops → campus). */
export async function routeGeometry(db, routeId, direction = null) {
  const campus = await getCampus(db);
  const stops = await db.all(
    `SELECT s.*, rs.seq FROM route_stops rs JOIN stops s ON s.id = rs.stop_id WHERE rs.route_id = ? ORDER BY rs.seq`,
    routeId,
  );
  return geometryFrom(campus, stops, direction);
}

/** The pure part of routeGeometry: `stops` are the route's collection points in seq order. */
export function geometryFrom(campus, stops, direction = null) {
  // to_campus: collection points (last to first) then campus. from_campus: campus then collection points.
  // No direction (demo/legacy trips): campus, collection points, campus.
  if (direction === 'to_campus') stops = [...stops].reverse();
  const pts = [];
  if (campus && direction !== 'to_campus') pts.push(campus);
  pts.push(...stops);
  if (campus && direction !== 'from_campus') pts.push(campus);
  const path = buildPath(pts);
  const off = campus && direction !== 'to_campus' ? 1 : 0;
  const withDist = stops.map((s, i) => ({ ...s, dist: path.cum[i + off] ?? null }));
  return { campus, stops: withDist, path };
}

/**
 * Bulk lookups for rendering many trips at once (QA-PRF036). Instead of every tripView() reading its own bus, driver,
 * route, stops, GPS position and seat counts (5-10 queries per trip, hundreds per admin page), this reads each table once
 * for the whole list. Pass the result as the 4th argument of tripView(). Results are identical to the per-trip path.
 */
export async function tripContext(db, trips, now = Date.now()) {
  const ids = (k) => [...new Set(trips.map((t) => t[k]).filter((x) => x != null))];
  const busIds = ids('bus_id');
  const routeIds = ids('route_id');
  const driverIds = ids('driver_id');
  const tripIds = ids('id');
  const any = (sql, list) => (list.length ? db.all(sql, list) : []);
  const [campus, buses, drivers, routes, stops, positions, seats] = await Promise.all([
    getCampus(db),
    any('SELECT * FROM buses WHERE id = ANY(?)', busIds),
    any('SELECT id, name FROM drivers WHERE id = ANY(?)', driverIds), // no phone: trip views reach students (QA-SE005)
    any('SELECT * FROM routes WHERE id = ANY(?)', routeIds),
    any(
      'SELECT s.*, rs.seq, rs.route_id AS _route_id FROM route_stops rs JOIN stops s ON s.id = rs.stop_id WHERE rs.route_id = ANY(?) ORDER BY rs.route_id, rs.seq',
      routeIds,
    ),
    any('SELECT * FROM bus_positions WHERE bus_id = ANY(?)', busIds),
    any(
      `SELECT trip_id, COUNT(*) AS reserved, COUNT(*) FILTER (WHERE outside_route = 1) AS outside
         FROM reservations WHERE trip_id = ANY(?) AND status IN ('confirmed','completed') GROUP BY trip_id`,
      tripIds,
    ),
  ]);
  const byId = (rows, k = 'id') => new Map(rows.map((r) => [r[k], r]));
  const stopsByRoute = new Map();
  for (const { _route_id: rid, ...st } of stops) {
    if (!stopsByRoute.has(rid)) stopsByRoute.set(rid, []);
    stopsByRoute.get(rid).push(st);
  }
  const geoms = new Map();
  return {
    crowdMemo: new Map(),
    campus,
    buses: byId(buses),
    drivers: byId(drivers),
    routes: byId(routes),
    seats: byId(seats, 'trip_id'),
    positions: byId(positions, 'bus_id'),
    geometry(routeId, direction) {
      const key = `${routeId}|${direction ?? ''}`;
      if (!geoms.has(key)) geoms.set(key, geometryFrom(campus, stopsByRoute.get(routeId) ?? [], direction));
      return geoms.get(key);
    },
    position(busId) {
      const p = this.positions.get(busId);
      return p ? withAge(p, now) : null;
    },
  };
}

function withAge(p, now) {
  const age = Math.max(0, (now - new Date(p.ts).getTime()) / SECOND_MS);
  return { ...p, age_sec: Math.round(age), fresh: age <= config.staleAfterSec };
}

export async function seatInfo(db, trip, bus, ctx = null) {
  if (ctx) {
    const row = ctx.seats.get(trip.id);
    const reserved = row?.reserved ?? 0;
    const capacity = bus?.capacity ?? 0;
    return { capacity, reserved, available: Math.max(0, capacity - reserved), outside_reserved: row?.outside ?? 0 };
  }
  const [taken, outside] = await Promise.all([
    db.get("SELECT COUNT(*) AS c FROM reservations WHERE trip_id = ? AND status IN ('confirmed','completed')", trip.id),
    db.get(
      "SELECT COUNT(*) AS c FROM reservations WHERE trip_id = ? AND status IN ('confirmed','completed') AND outside_route=1",
      trip.id,
    ),
  ]);
  const capacity = bus?.capacity ?? 0;
  return { capacity, reserved: taken.c, available: Math.max(0, capacity - taken.c), outside_reserved: outside.c };
}

export async function freshPosition(db, busId, now = Date.now()) {
  const p = await db.get('SELECT * FROM bus_positions WHERE bus_id = ?', busId);
  return p ? withAge(p, now) : null;
}

/** The bus's latest GPS fix as { lat, lng, ts } (ts is an ISO string), or null when it has never reported one. Never estimated. */
export async function getLastFix(db, busId) {
  const p = await db.get('SELECT lat, lng, ts FROM bus_positions WHERE bus_id = ?', busId);
  return p ? { lat: p.lat, lng: p.lng, ts: new Date(p.ts).toISOString() } : null;
}

// TEMPORARY: crowd.js (M5) is not async yet. Until it is, tripView shows no crowd forecast (null = "no forecast") instead of failing for everyone.
let crowdWarned = false;
async function safeCrowd(db, trip, now, memo = null) {
  try {
    return (await crowdForTrip(db, trip, now, memo)) ?? null;
  } catch (e) {
    if (!crowdWarned) {
      crowdWarned = true;
      console.warn(
        `[transit] crowd forecast unavailable (${e?.message}); crowd.js (M5) is probably not converted to async yet`,
      );
    }
    return null;
  }
}

/** The bus fields every trip view shows. */
export const busSummary = (bus) =>
  bus && {
    id: bus.id,
    number: bus.number,
    plate: bus.plate,
    status: bus.status,
    status_note: bus.status_note,
    capacity: bus.capacity,
  };
/** The route fields every trip view shows. */
export const routeSummary = (route) => route && { id: route.id, code: route.code, name: route.name, area: route.area };

/** Everything the UI needs about one trip. `ctx` (from tripContext) makes it read nothing per trip except live ETA/crowd. */
export async function tripView(db, tripOrId, now = Date.now(), ctx = null) {
  const trip = typeof tripOrId === 'object' ? tripOrId : await db.get('SELECT * FROM trips WHERE id = ?', tripOrId);
  if (!trip) return null;
  const [bus, driver, route, geom, pos] = ctx
    ? [
        ctx.buses.get(trip.bus_id),
        trip.driver_id ? (ctx.drivers.get(trip.driver_id) ?? null) : null,
        ctx.routes.get(trip.route_id),
        ctx.geometry(trip.route_id, trip.direction),
        ctx.position(trip.bus_id),
      ]
    : await Promise.all([
        db.get('SELECT * FROM buses WHERE id = ?', trip.bus_id),
        trip.driver_id ? db.get('SELECT id, name FROM drivers WHERE id = ?', trip.driver_id) : null,
        db.get('SELECT * FROM routes WHERE id = ?', trip.route_id),
        routeGeometry(db, trip.route_id, trip.direction),
        freshPosition(db, trip.bus_id, now),
      ]);
  const expected = expectedDepartureMs(trip);
  const overdue = (trip.status === 'scheduled' || trip.status === 'preparing') && expected < now - OVERDUE_AFTER_MS;
  const [stops, seats, crowd] = await Promise.all([
    Promise.all(
      geom.stops.map(async (s) => ({
        id: s.id,
        name: s.name,
        lat: s.lat,
        lng: s.lng,
        seq: s.seq,
        eta: await applyPrediction(db, trip, s.id, etaTo(trip, geom, route, pos, s.dist, now), now),
      })),
    ),
    seatInfo(db, trip, bus, ctx),
    safeCrowd(db, trip, now, ctx?.crowdMemo),
  ]);
  return {
    id: trip.id,
    status: trip.status,
    direction: trip.direction ?? null,
    source: trip.source,
    service_date: trip.service_date,
    scheduled_departure: trip.scheduled_departure,
    expected_departure: new Date(expected).toISOString(),
    actual_departure: trip.actual_departure,
    delay_minutes: trip.delay_minutes,
    overdue_minutes: overdue ? minutesBetween(expected, now) : 0,
    allow_outside: !!trip.allow_outside,
    outside_limit: trip.outside_limit,
    off_route: !!trip.off_route,
    progress: geom.path.length ? Math.min(1, (trip.progress_m || 0) / geom.path.length) : 0,
    route: routeSummary(route),
    bus: busSummary(bus),
    driver,
    position: pos && {
      lat: pos.lat,
      lng: pos.lng,
      age_sec: pos.age_sec,
      fresh: pos.fresh,
      source: pos.source,
      speed_mps: pos.speed_mps,
    },
    seats,
    crowd,
    stops,
    campus: geom.campus && { id: geom.campus.id, name: geom.campus.name, lat: geom.campus.lat, lng: geom.campus.lng },
  };
}

/** ETA of a trip's arrival at campus (the end of its path), with the same honest kinds as any other stop. */
export async function campusEta(db, trip, now = Date.now()) {
  const [route, geom, pos] = await Promise.all([
    db.get('SELECT * FROM routes WHERE id = ?', trip.route_id),
    routeGeometry(db, trip.route_id, trip.direction),
    freshPosition(db, trip.bus_id, now),
  ]);
  return etaTo(trip, geom, route, pos, geom.path.length, now);
}

// ---------------- trips & status ----------------

// The statuses, their transitions and what entering each one writes live in patterns/tripStates.js (State pattern).

/**
 * A bus runs ONE trip at a time: at most one of its trips is "preparing" or "departed" (an open trip). Every path that opens a
 * trip goes through setTripStatus, which refuses a second one; migration 410's unique index is the guarantee under a race.
 */
export { OPEN_TRIP_STATUSES };

/** The bus's open trip other than `exceptId` ({ id, status, scheduled_departure }), or null. */
export async function openTripOfBus(db, busId, exceptId = 0) {
  return (
    (await db.get(
      "SELECT id, status, scheduled_departure FROM trips WHERE bus_id = ? AND id <> ? AND status IN ('preparing','departed') ORDER BY id LIMIT 1",
      busId,
      exceptId,
    )) ?? null
  );
}

/** The open trip of every bus that has one: Map busId -> { id, status, scheduled_departure } (one read for a whole list). */
export async function openTripsByBus(db) {
  const rows = await db.all(
    "SELECT bus_id, id, status, scheduled_departure FROM trips WHERE status IN ('preparing','departed') ORDER BY id",
  );
  const out = new Map();
  for (const r of rows)
    if (!out.has(r.bus_id))
      out.set(r.bus_id, { id: r.id, status: r.status, scheduled_departure: r.scheduled_departure });
  return out;
}

/** The bus's other open trip as the operator screens show it ({ id, status, time }), or null when there is none. */
export function busyWith(open, tripId) {
  return open && open.id !== tripId
    ? { id: open.id, status: open.status, time: localHhmm(open.scheduled_departure) }
    : null;
}

/** The sentence a refused start/depart gets: which trip holds the bus and what to do about it. */
function busBusyMessage(busNumber, other) {
  const time = localHhmm(other.scheduled_departure);
  return other.status === 'departed'
    ? `Bus ${busNumber} is still on the road with its ${time} trip. Complete that trip first`
    : `Bus ${busNumber} is getting ready for its ${time} trip. Depart that trip, or undo "preparing to leave" on it, first`;
}

/** Recompute a bus's operating status from its trips (on_trip / delayed / waiting). Out-of-service is never changed here. */
export async function refreshBusStatus(db, busId) {
  const bus = await db.get('SELECT * FROM buses WHERE id = ?', busId);
  if (!bus || bus.status === 'out_of_service') return;
  const live = await db.get("SELECT * FROM trips WHERE bus_id = ? AND status = 'departed' LIMIT 1", busId);
  let status = 'waiting';
  if (live) status = live.delay_minutes > 0 ? 'delayed' : 'on_trip';
  else {
    const delayed = await db.get(
      "SELECT 1 AS x FROM trips WHERE bus_id = ? AND status IN ('scheduled','preparing') AND delay_minutes > 0 AND service_date = ?",
      busId,
      ymd(),
    );
    if (delayed) status = 'delayed';
  }
  await db.run('UPDATE buses SET status = ? WHERE id = ?', status, busId);
}

/** Advisory-lock namespace for "one open trip per driver" (pg_advisory_xact_lock(DRIVER_TRIP_LOCK, driverId)). */
const DRIVER_TRIP_LOCK = 4202;

/**
 * Serialise everything that decides whether a driver may be on the road: opening one of their trips (setTripStatus) and
 * deactivating them (services/drivers.js). Transaction-scoped; always the LAST lock taken (after trip, bus and driver rows),
 * so it cannot be part of a deadlock.
 */
export const lockDriverTrips = (db, driverId) =>
  db.get('SELECT pg_advisory_xact_lock(?, ?) AS locked', DRIVER_TRIP_LOCK, driverId);

/** The trip (other than `exceptId`) this driver is preparing or driving now, or null. The driver of a trip is COALESCE(trip, bus). */
export async function openTripOfDriver(db, driverId, exceptId = 0) {
  return (
    (await db.get(
      `SELECT t.id, t.status, t.scheduled_departure, b.number FROM trips t JOIN buses b ON b.id = t.bus_id
     WHERE t.id <> ? AND t.status IN ('preparing','departed') AND COALESCE(t.driver_id, b.driver_id) = ? LIMIT 1`,
      exceptId,
      driverId,
    )) ?? null
  );
}

/**
 * Final Phase II audit (6.2): one driver drives one bus at a time. The schedule check (checkOneOffTrip, driver_clash) only looks
 * at timetabled times, so a delayed trip, a trip given to a driver by hand, or two buses sharing a driver could still put one
 * person "on the road" twice. This runs when a trip opens (-> preparing / departed), inside setTripStatus's transaction,
 * under lockDriverTrips: two openings for the same driver queue there and the second sees the first's trip once it commits.
 * A deactivated driver cannot open a trip either.
 */
async function checkDriverFree(db, driverId, tripId) {
  await lockDriverTrips(db, driverId);
  if (!(await db.get('SELECT active FROM drivers WHERE id = ?', driverId))?.active) {
    throw conflict(
      "This trip's driver is deactivated. Assign an active driver to the bus or the trip first",
      'driver_inactive',
    );
  }
  const other = await openTripOfDriver(db, driverId, tripId);
  if (!other) return;
  const time = localHhmm(other.scheduled_departure);
  throw conflict(
    other.status === 'departed'
      ? `This driver is on the road with bus ${other.number} (${time} trip). Complete that trip first, or give this trip another driver`
      : `This driver is getting bus ${other.number} ready for its ${time} trip. Depart or undo that trip first, or give this trip another driver`,
    'driver_busy',
  );
}

/** The checks before a trip opens (-> preparing / departed): the bus is in service and free, and so is the driver. */
async function checkCanOpen(db, trip, bus, driverId) {
  if (bus.status === 'out_of_service') throw conflict('Bus is out of service');
  // Not only a departed trip: a trip left "preparing" while the bus drove another one kept telling students it was about to leave.
  const other = await openTripOfBus(db, trip.bus_id, trip.id);
  if (other) throw conflict(busBusyMessage(bus.number, other), 'bus_busy');
  if (driverId != null) await checkDriverFree(db, driverId, trip.id);
}

/** Move one trip to `next` (inside setTripStatus's transaction). Returns { updated, bus, changed }. */
async function transition(db, tripId, next, actor) {
  // Trip, then bus: the bus row is locked before the "one open trip per bus" check, so two trips of the same bus cannot both
  // pass it at once (refreshBusStatus below writes the bus row in this same order anyway).
  // FOR UPDATE: two requests changing the same trip (admin + driver) are serialised, so the state machine cannot be bypassed.
  const trip = await db.get('SELECT * FROM trips WHERE id = ? FOR UPDATE', tripId);
  if (!trip) throw notFound('Trip not found');
  if (trip.status === next) return { updated: trip, bus: null, changed: false };
  if (!canMove(trip.status, next)) throw conflict(`Cannot change a ${trip.status} trip to ${next}`);
  const bus = await db.get('SELECT * FROM buses WHERE id = ? FOR UPDATE', trip.bus_id);
  // The trip's own driver, or the bus's driver for a trip nobody was picked for (the same rule as everywhere: COALESCE).
  const driverId = trip.driver_id ?? bus.driver_id ?? null;
  const state = TRIP_STATES[next];
  if (state.opens) await checkCanOpen(db, trip, bus, driverId);
  await state.enter(db, trip, { driverId });
  await refreshBusStatus(db, trip.bus_id);
  const updated = await db.get('SELECT * FROM trips WHERE id = ?', trip.id);
  if (actor)
    await audit(db, { actor, action: `trip.${next}`, entity: 'trip', id: trip.id, detail: `Bus ${bus.number}` });
  return { updated, bus, changed: true };
}

/** The unique index (migration 410) caught a race the checks could not see: the same sentence the checks would give. */
async function busBusyRace(db, tripId) {
  const t = await db.get(
    'SELECT t.bus_id, b.number FROM trips t JOIN buses b ON b.id = t.bus_id WHERE t.id = ?',
    tripId,
  );
  const other = t && (await openTripOfBus(db, t.bus_id, tripId));
  return conflict(other ? busBusyMessage(t.number, other) : 'This bus is already on another trip', 'bus_busy');
}

export async function setTripStatus(db, tripId, next, actor = null, { silent = false } = {}) {
  // The event is emitted AFTER the transaction commits: observers must never announce a change that was rolled back.
  const { updated, bus, changed } = await db
    .tx(() => transition(db, tripId, next, actor))
    .catch(async (e) => {
      if (e?.code === '23505' && e?.constraint === 'trips_one_open_per_bus') throw await busBusyRace(db, tripId);
      throw e;
    });
  if (changed && !silent) eventBus.emit('trip.status', { db, trip: updated, bus });
  return updated;
}

/**
 * What can be done with a trip right now, by whoever operates the bus (the driver screen, the Campus Simulator):
 * start (→ preparing), depart (→ departed), complete (→ completed), unprepare (preparing → back to scheduled: "not leaving
 * yet", the way out of a trip prepared by mistake). `busyElsewhere` = ANOTHER trip of this bus is preparing or departed.
 * Pure; setTripStatus re-checks everything when it runs.
 */
export function allowedActions(trip, bus, busyElsewhere) {
  return operatorActions(trip, bus, busyElsewhere); // each status answers for itself (patterns/tripStates.js)
}

/** The status each operator action leads to. */
export const TRIP_ACTIONS = { start: 'preparing', depart: 'departed', complete: 'completed', unprepare: 'scheduled' };

export async function setTripDelay(db, tripId, minutes, actor) {
  const { trip, updated } = await db.tx(async () => {
    const trip = await db.get('SELECT * FROM trips WHERE id = ? FOR UPDATE', tripId);
    if (!trip) throw notFound('Trip not found');
    if (['completed', 'cancelled'].includes(trip.status)) throw conflict('Trip is already finished');
    await db.run('UPDATE trips SET delay_minutes = ? WHERE id = ?', minutes, tripId);
    await refreshBusStatus(db, trip.bus_id);
    await audit(db, { actor, action: 'trip.delay', entity: 'trip', id: tripId, detail: `${minutes} min` });
    return { trip, updated: await db.get('SELECT * FROM trips WHERE id = ?', tripId) };
  });
  if (minutes !== trip.delay_minutes) eventBus.emit('trip.delay', { db, trip, minutes });
  return updated;
}

/** Advisory-lock namespace for GPS ingest (pg_advisory_xact_lock(INGEST_LOCK, busId)): one fix at a time per bus. */
const INGEST_LOCK = 4201;

/** Minutes either side of a departure in which the same bus or the same driver cannot start another trip (QA-BR008/009). */
export const TRIP_CLASH_MIN = 15;
/**
 * QA-BR004 (decided 19 Nov 2026): a bus MAY be lent to a route other than its own, but only when it is not busy there or
 * anywhere else: no other departure of that bus on a DIFFERENT route within LEND_GAP_MIN (about one run). The same route
 * keeps the shorter TRIP_CLASH_MIN. Lending is recorded (audit log, "lent from" in the admin lists), never silent.
 */
export const LEND_GAP_MIN = 60;

/** [from, to] as ISO instants, `minutes` either side of `atMs`. */
const windowAround = (atMs, minutes) => [
  new Date(atMs - minutes * MINUTE_MS).toISOString(),
  new Date(atMs + minutes * MINUTE_MS).toISOString(),
];

/** The departure of this bus that would clash with one at `atMs` on `routeId`, or null. */
async function busBusyTrip(db, { busId, routeId, atMs, selfId = 0 }) {
  const [lo, hi] = windowAround(atMs, LEND_GAP_MIN);
  const near = await db.all(
    `SELECT t.id, t.route_id, t.scheduled_departure, r.code FROM trips t JOIN routes r ON r.id = t.route_id
     WHERE t.bus_id = ? AND t.id <> ? AND t.status IN ('scheduled','preparing','departed') AND t.scheduled_departure BETWEEN ? AND ?`,
    busId,
    selfId,
    lo,
    hi,
  );
  return (
    near.find((t) => {
      const gap = Math.abs(new Date(t.scheduled_departure).getTime() - atMs) / MINUTE_MS;
      return t.route_id === routeId ? gap <= TRIP_CLASH_MIN : gap < LEND_GAP_MIN;
    }) ?? null
  );
}

/**
 * Business rules for a one-off trip an administrator adds or moves (QA-BR001, 005, 007, 008, 009). Schedules have their own
 * clash check; generated trips come from those. Throws a 409/400 with a sentence the admin can act on.
 */
export async function checkOneOffTrip(
  db,
  { busId, routeId, driverId, date, time, selfId = 0 },
  { today = ymd() } = {},
) {
  const bus = await usableBus(db, busId);
  await checkRouteHasStops(db, routeId);
  checkDateWindow(date, today);
  const at = new Date(localToIso(date, time)).getTime();
  await checkBusFree(db, { bus, routeId, at, selfId });
  await checkDriverFreeAt(db, { driverId: driverId ?? bus.driver_id ?? null, busId, at, selfId });
  return bus;
}

async function usableBus(db, busId) {
  const bus = await db.get('SELECT * FROM buses WHERE id = ?', busId);
  if (!bus) throw bad('Bus not found');
  if (bus.status === 'out_of_service')
    throw conflict(
      `Bus ${bus.number} is out of service. Put it back in service before giving it a departure`,
      'bus_out_of_service',
    );
  return bus;
}

async function checkRouteHasStops(db, routeId) {
  const stops = (await db.get('SELECT COUNT(*) AS c FROM route_stops WHERE route_id = ?', routeId)).c;
  if (stops === 0)
    throw conflict(
      'This route has no collection points yet. Add at least one before scheduling a trip on it',
      'route_has_no_stops',
    );
}

function checkDateWindow(date, today) {
  if (date < today) throw bad('The date is in the past. Check the year and day', 'date_in_past');
  const limit = new Date(`${today}T12:00:00`);
  limit.setDate(limit.getDate() + MAX_DAYS_AHEAD);
  if (date > ymd(limit))
    throw bad(`The date is more than ${MAX_DAYS_AHEAD} days ahead. Check the year`, 'date_too_far');
}

async function checkBusFree(db, { bus, routeId, at, selfId }) {
  const busClash = await busBusyTrip(db, { busId: bus.id, routeId, atMs: at, selfId });
  if (busClash?.route_id === routeId)
    throw conflict(`Bus ${bus.number} already has a trip within ${TRIP_CLASH_MIN} minutes of that time`, 'bus_clash');
  if (busClash)
    throw conflict(
      `Bus ${bus.number} is busy on route ${busClash.code} within ${LEND_GAP_MIN} minutes of that time, so it cannot be lent to this route then`,
      'bus_busy_elsewhere',
    );
}

/** The driver (the trip's, else the bus's) must not drive another bus within TRIP_CLASH_MIN of `at`. */
async function checkDriverFreeAt(db, { driverId, busId, at, selfId }) {
  if (driverId == null) return;
  const [lo, hi] = windowAround(at, TRIP_CLASH_MIN);
  const d = await db.get(
    `SELECT t.id, b.number FROM trips t JOIN buses b ON b.id = t.bus_id
     WHERE COALESCE(t.driver_id, b.driver_id) = ? AND t.id <> ? AND t.bus_id <> ? AND t.status IN ('scheduled','preparing','departed')
     AND t.scheduled_departure BETWEEN ? AND ? LIMIT 1`,
    driverId,
    selfId,
    busId,
    lo,
    hi,
  );
  if (d)
    throw conflict(
      `This driver is already driving bus ${d.number} within ${TRIP_CLASH_MIN} minutes of that time`,
      'driver_clash',
    );
}

export async function createTrip(
  db,
  {
    busId,
    routeId,
    driverId,
    date,
    time,
    source = 'manual',
    scheduleId = null,
    allowOutside = 1,
    outsideLimit = DEFAULT_OUTSIDE_LIMIT,
    direction = null,
  },
  actor,
) {
  const bus = await db.get('SELECT * FROM buses WHERE id = ?', busId);
  if (!bus) throw bad('Bus not found');
  const route = await db.get('SELECT * FROM routes WHERE id = ?', routeId);
  if (!route) throw bad('Route not found');
  if (!route.active) throw bad('Route is inactive');
  const r = await insertRow(db, 'trips', {
    schedule_id: scheduleId,
    bus_id: busId,
    route_id: routeId,
    driver_id: driverId ?? bus.driver_id ?? null,
    service_date: date,
    scheduled_departure: localToIso(date, time),
    source,
    allow_outside: allowOutside,
    outside_limit: outsideLimit,
    direction,
  });
  if (actor)
    await audit(db, { actor, action: 'trip.create', entity: 'trip', id: r.id, detail: `Bus ${bus.number} ${time}` });
  return db.get('SELECT * FROM trips WHERE id = ?', r.id);
}

/**
 * A simulated trip (source 'demo', created by the Campus Simulator) that nothing drives any more would keep its bus "on another
 * trip" and block a real driver: one from an earlier day, or one whose bus no longer has a simulator key. Cancel those quietly
 * (no student notification). `busId` limits it to one bus. Returns how many were cancelled.
 */
export async function retireDemoTrips(db, busId = null) {
  const stale = await db.all(
    `SELECT t.id FROM trips t WHERE t.source = 'demo' AND t.status IN ('scheduled','preparing','departed')
       AND (t.service_date < ? OR NOT EXISTS (SELECT 1 FROM bus_device_keys k WHERE k.bus_id = t.bus_id AND k.simulated = 1 AND k.revoked_at IS NULL))
       ${busId == null ? '' : 'AND t.bus_id = ?'}`,
    ymd(),
    ...(busId == null ? [] : [busId]),
  );
  for (const t of stale) await setTripStatus(db, t.id, 'cancelled', null, { silent: true });
  return stale.length;
}

/**
 * QA-UI044: a departure nobody ran on an earlier day stays "scheduled" for ever and fills the trip lists with "822 min late".
 * Once its service day is over it can no longer run, so cancel it quietly (any seats are released; students are not
 * notified about a bus from yesterday). Trips still "departed" are left alone: whether they finished needs a person.
 * Returns how many were closed.
 */
export async function closeMissedTrips(db, today = ymd()) {
  const stale = await db.all(
    "SELECT id FROM trips WHERE status IN ('scheduled','preparing') AND service_date < ?",
    today,
  );
  for (const t of stale) await setTripStatus(db, t.id, 'cancelled', null, { silent: true });
  if (stale.length)
    await audit(db, {
      actor: null,
      action: 'trips.close_missed',
      entity: 'trip',
      id: null,
      detail: `${stale.length} departure(s) before ${today} were never run`,
    });
  return stale.length;
}

/** Create the day's trips from active schedules. Idempotent. */
export async function ensureTrips(db, date = ymd()) {
  await retireDemoTrips(db);
  const dow = dayKey(new Date(`${date}T12:00:00`));
  const rows = await db.all(
    `SELECT s.*, r.active AS route_active FROM schedules s JOIN routes r ON r.id = s.route_id
     WHERE s.active = 1 AND s.bus_id IS NOT NULL`,
  );
  let created = 0;
  for (const s of rows) {
    if (!s.route_active || !s.days.split(',').includes(dow)) continue;
    const bus = await db.get('SELECT * FROM buses WHERE id = ?', s.bus_id);
    const r = await insertRow(
      db,
      'trips',
      {
        schedule_id: s.id,
        bus_id: s.bus_id,
        route_id: s.route_id,
        driver_id: s.driver_id ?? bus?.driver_id ?? null,
        service_date: date,
        scheduled_departure: localToIso(date, s.depart_time),
        source: 'schedule',
        direction: s.direction,
      },
      'ON CONFLICT (schedule_id, service_date) DO NOTHING',
    );
    created += r.changes;
  }
  return created;
}

// ---------------- positions ----------------

/** Who the audit log names when a trip completes itself because its bus reached the end of the route. */
export const END_OF_ROUTE_ACTOR = { id: null, name: 'System (the bus reached the end of its route)' };

/**
 * Record a GPS fix. Validates coordinates and ordering, updates the latest position and,
 * if the bus is on a departed trip, the monotonic progress and a smoothed speed.
 * `source` 'simulator' = a Campus Simulator key: the position is stored as simulated ('demo') and its stop passages as
 * 'simulator', which the smart ETA never learns from (the simulator can skip ahead and run faster than real time).
 */
export async function ingestPosition(
  db,
  { busId, lat, lng, speed = null, heading = null, ts = null, source = 'device' },
) {
  if (!validCoord(lat, lng)) throw bad('Invalid coordinates');
  const bus = await db.get('SELECT * FROM buses WHERE id = ?', busId);
  if (!bus) throw notFound('Bus not found');
  const t = fixTime(ts);
  return db.tx(async () => {
    // One fix at a time per bus. Two batches of the same bus processed side by side (a slow remote database, a phone
    // re-sending) could otherwise apply an OLDER fix after a newer one: it would be compared with the newer progress and
    // wrongly counted as off route. A transaction-scoped advisory lock (released at commit) never blocks other buses and
    // takes no row lock, so it cannot deadlock with a trip status change.
    await db.get('SELECT pg_advisory_xact_lock(?, ?) AS locked', INGEST_LOCK, busId);
    const prev = await db.get('SELECT * FROM bus_positions WHERE bus_id = ?', busId);
    if (prev && t < new Date(prev.ts).getTime()) return { accepted: false, reason: 'out_of_order' };
    // 'simulator' = a Campus Simulator key: the position is stored as simulated ('demo')
    await storePosition(db, { busId, lat, lng, speed, heading, t, source: source === 'simulator' ? 'demo' : source });
    const trip = await db.get("SELECT * FROM trips WHERE bus_id = ? AND status = 'departed' LIMIT 1", busId);
    let completed = false;
    if (trip) {
      if (prev && t - new Date(prev.ts).getTime() > config.staleAfterSec * SECOND_MS)
        await gpsEvent(db, trip, 'gap', t);
      completed = await advanceTrip(db, { trip, prev, lat, lng, t, source });
    }
    if (completed) await setTripStatus(db, trip.id, 'completed', END_OF_ROUTE_ACTOR);
    return { accepted: true, trip_id: trip?.id ?? null, completed };
  });
}

/** The fix's time in ms (now when it carries none); a malformed or future time is refused. */
function fixTime(ts, now = Date.now()) {
  const t = ts ? new Date(ts).getTime() : now;
  if (!Number.isFinite(t)) throw bad('Invalid timestamp');
  if (t > now + MAX_CLOCK_SKEW_MS) throw bad('Timestamp is in the future');
  return t;
}

/** The bus's latest position (one row per bus). */
function storePosition(db, { busId, lat, lng, speed, heading, t, source }) {
  return insertRow(
    db,
    'bus_positions',
    { bus_id: busId, lat, lng, speed_mps: speed, heading, ts: new Date(t).toISOString(), source },
    'ON CONFLICT(bus_id) DO UPDATE SET lat=excluded.lat, lng=excluded.lng, speed_mps=excluded.speed_mps, heading=excluded.heading, ts=excluded.ts, source=excluded.source',
  );
}

const gpsEvent = (db, trip, kind, t) =>
  insertRow(db, 'gps_events', { bus_id: trip.bus_id, trip_id: trip.id, kind, ts: new Date(t).toISOString() });

/**
 * Move a departed trip along its route with this fix: monotonic progress, a smoothed speed, an off-route flag and the stop
 * passages the smart ETA learns from. Returns true when the bus has reached the end of its route.
 */
async function advanceTrip(db, { trip, prev, lat, lng, t, source }) {
  const geom = await routeGeometry(db, trip.route_id, trip.direction);
  const before = trip.progress_m || 0;
  const pr = project(geom.path, { lat, lng }, before);
  if (!pr) return false;
  const progress = pr.offRoute ? trip.progress_m : Math.max(before, pr.progress);
  await db.run(
    'UPDATE trips SET progress_m = ?, speed_mps = ?, off_route = ? WHERE id = ?',
    progress,
    smoothedSpeed(trip, prev, pr.progress, t),
    pr.offRoute ? 1 : 0,
    trip.id,
  );
  if (pr.offRoute && !trip.off_route) await gpsEvent(db, trip, 'off_route', t);
  if (!pr.offRoute && progress > before)
    await recordPassages(db, {
      trip,
      route: await db.get('SELECT * FROM routes WHERE id = ?', trip.route_id),
      geom,
      prevProgress: before,
      progress,
      t,
      source,
    });
  return progress >= geom.path.length - END_OF_ROUTE_M;
}

/** The trip's speed after this fix: an exponential moving average of the distance driven per second between fixes. */
function smoothedSpeed(trip, prev, progress, t) {
  const ema = trip.speed_mps;
  if (!prev || progress <= (trip.progress_m || 0)) return ema;
  const dt = (t - new Date(prev.ts).getTime()) / SECOND_MS;
  const sample = dt > SPEED_SAMPLE_SEC.min && dt < SPEED_SAMPLE_SEC.max ? (progress - trip.progress_m) / dt : null;
  // A sample no bus can drive (a simulator skip-ahead, or the return from a detour) must not poison the speed the ETA uses.
  if (sample == null || sample > MAX_SAMPLE_MPS) return ema;
  return ema == null ? sample : ema * (1 - SPEED_EMA_WEIGHT) + sample * SPEED_EMA_WEIGHT;
}

export { pointAt, haversine };
