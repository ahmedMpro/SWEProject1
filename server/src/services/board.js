import { tripView, tripContext } from './transit.js';
import { ymd } from '../util.js';
import { expectedDepartureMs } from './tripTime.js';
import { MINUTE_MS, HOUR_MS, DAY_MS, WEEK_MS } from '../units.js';

const ORDER = { departed: 0, preparing: 1, scheduled: 2 };
/** A scheduled trip is on the live board from an hour before (overdue, unreported) to this long after its departure. */
const BOARD_AHEAD_MIN = 150;

/** Trips a student cares about right now: moving, about to leave, or scheduled soon (or overdue and unreported). */
export async function liveBoard(db, now = Date.now()) {
  const rows = await db.all(
    "SELECT * FROM trips WHERE service_date = ? AND status IN ('scheduled','preparing','departed')",
    ymd(new Date(now)),
  );
  const picked = rows.filter((t) => {
    if (t.status !== 'scheduled') return true;
    const dep = expectedDepartureMs(t);
    return dep > now - HOUR_MS && dep < now + BOARD_AHEAD_MIN * MINUTE_MS;
  });
  const ctx = await tripContext(db, picked, now); // one bulk read for the whole board (QA-PRF036)
  const views = await Promise.all(picked.map((t) => tripView(db, t, now, ctx)));
  return views.sort(
    (a, b) => ORDER[a.status] - ORDER[b.status] || a.expected_departure.localeCompare(b.expected_departure),
  );
}

/**
 * Which trips a student can reserve: ONE rule, used both to list them (bookableTrips, the Reserve page) and to accept a
 * reservation (isBookable, services/reservations.js), so the backend never accepts a trip the page would not offer, nor
 * refuses one it offers (Final Phase II audit, 6.6). The rule itself is unchanged from the Reserve page:
 *   - status scheduled or preparing, bus not out of service, route active;
 *   - not left yet: expected departure (timetable + delay) later than now - BOOKING_GRACE_MIN (an unreported departure stays
 *     open for 60 minutes, like the live board);
 *   - timetabled before now + BOOKING_HORIZON_DAYS;
 *   - on the first BOOKING_SERVICE_DAYS service days that have such trips (today's rest + the next one, e.g. Sunday after a
 *     Thursday evening). The live board's 2.5-hour window is for tracking, not booking: at 01:00 it is empty although the
 *     07:30 buses are open for reservations.
 * The transport office's own reservations (override) are not limited by it; see reserve().
 */
export const BOOKING_GRACE_MIN = 60;
export const BOOKING_HORIZON_DAYS = 8;
export const BOOKING_SERVICE_DAYS = 2;
const BOOKABLE_FROM = 'FROM trips t JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id';
const BOOKABLE_WHERE = `t.status IN ('scheduled','preparing') AND b.status <> 'out_of_service' AND r.active = 1
       AND t.scheduled_departure + make_interval(mins => COALESCE(t.delay_minutes, 0)) > ?
       AND t.scheduled_departure < ?`;
const windowArgs = (now) => [
  new Date(now - BOOKING_GRACE_MIN * MINUTE_MS).toISOString(),
  new Date(now + BOOKING_HORIZON_DAYS * DAY_MS).toISOString(),
];

/** The service days currently open for booking (at most `serviceDays`, earliest first). */
async function bookableDays(db, now, serviceDays) {
  return (
    await db.all(
      `SELECT DISTINCT t.service_date ${BOOKABLE_FROM} WHERE ${BOOKABLE_WHERE} ORDER BY t.service_date LIMIT ?`,
      ...windowArgs(now),
      serviceDays,
    )
  ).map((x) => x.service_date);
}

export async function bookableTrips(db, now = Date.now(), serviceDays = BOOKING_SERVICE_DAYS) {
  const rows = await db.all(
    `SELECT t.* ${BOOKABLE_FROM} WHERE ${BOOKABLE_WHERE} ORDER BY t.scheduled_departure`,
    ...windowArgs(now),
  );
  const days = await bookableDays(db, now, serviceDays);
  const picked = rows.filter((t) => days.includes(t.service_date));
  const ctx = await tripContext(db, picked, now);
  return Promise.all(picked.map((t) => tripView(db, t, now, ctx)));
}

/** True when trip `tripId` is one bookableTrips(db, now) lists. */
export async function isBookable(db, tripId, now = Date.now(), serviceDays = BOOKING_SERVICE_DAYS) {
  const row = await db.get(
    `SELECT t.service_date ${BOOKABLE_FROM} WHERE t.id = ? AND ${BOOKABLE_WHERE}`,
    tripId,
    ...windowArgs(now),
  );
  return Boolean(row) && (await bookableDays(db, now, serviceDays)).includes(row.service_date);
}

/**
 * The next departure on a route a student can actually catch, in the coming 7 days: what the dashboard and the AI assistant
 * say instead of "no bus" when the live board has nothing on the route (e.g. "Tomorrow 07:30, bus 501").
 * Final Phase II audit (6.8): only a trip that will really run counts (scheduled or preparing, route active, bus in service;
 * cancelled and completed trips never match), and it is judged by its EXPECTED departure (timetable + delay), so a delayed
 * bus that has not left yet is still the next one and is reported at the time it will actually leave.
 * Returns { id, scheduled_departure, expected_departure, delay_minutes, service_date, direction, bus_number } or null.
 */
export async function nextDepartureOnRoute(db, routeId, now = Date.now()) {
  if (!routeId) return null;
  const at = new Date(now);
  const row = await db.get(
    `SELECT t.id, t.scheduled_departure, COALESCE(t.delay_minutes, 0) AS delay_minutes, t.service_date, t.direction, b.number AS bus_number
     FROM trips t JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id
     WHERE t.route_id = ? AND r.active = 1 AND b.status <> 'out_of_service' AND t.status IN ('scheduled','preparing')
       AND t.scheduled_departure + make_interval(mins => COALESCE(t.delay_minutes, 0)) > ?
       AND t.scheduled_departure + make_interval(mins => COALESCE(t.delay_minutes, 0)) < ?
     ORDER BY t.scheduled_departure + make_interval(mins => COALESCE(t.delay_minutes, 0)), t.id LIMIT 1`,
    routeId,
    at.toISOString(),
    new Date(now + WEEK_MS).toISOString(),
  );
  if (!row) return null;
  const expected = new Date(expectedDepartureMs(row)).toISOString();
  return { ...row, expected_departure: expected };
}

export async function activeUpdates(db, routeId = null) {
  return db.all(
    `SELECT su.*, r.code AS route_code, r.name AS route_name, b.number AS bus_number
     FROM service_updates su LEFT JOIN routes r ON r.id = su.route_id LEFT JOIN buses b ON b.id = su.bus_id
     WHERE su.active = 1 ${routeId ? 'AND (su.route_id IS NULL OR su.route_id = ?)' : ''} ORDER BY su.id DESC`,
    ...(routeId ? [routeId] : []),
  );
}

export async function routeCatalog(db) {
  const routes = await db.all('SELECT * FROM routes ORDER BY code');
  const campus = await db.get('SELECT * FROM stops WHERE is_campus = 1 LIMIT 1');
  return {
    campus,
    routes: await Promise.all(
      routes.map(async (r) => ({
        ...r,
        stops: await db.all(
          'SELECT s.id, s.name, s.lat, s.lng, s.area, rs.seq FROM route_stops rs JOIN stops s ON s.id = rs.stop_id WHERE rs.route_id = ? ORDER BY rs.seq',
          r.id,
        ),
      })),
    ),
  };
}
