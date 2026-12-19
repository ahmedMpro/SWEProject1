import { ymd } from '../util.js';
import { DAY_MS } from '../units.js';
import { SERVICE_TZ } from './paging.js';

/** Averages from fewer ratings than this are flagged `small_sample` so the UI can say they are not reliable yet. */
export const RATING_MIN_SAMPLE = 5;
/** Without a range, a report covers the last this many days, today included. */
const DEFAULT_REPORT_DAYS = 14;
const SEAT_HELD = "rs.status IN ('confirmed','completed')";

/**
 * The trips a report covers: service dates in [from, to], narrowed to a route and/or bus when given.
 * `where(alias)` is the SQL condition on that trips alias; `params` its arguments, in order.
 */
function tripScope(from, to, { routeId, busId }) {
  const route = routeId != null;
  const bus = busId != null;
  return {
    where: (a = 't') =>
      `${a}.service_date BETWEEN ? AND ?${route ? ` AND ${a}.route_id = ?` : ''}${bus ? ` AND ${a}.bus_id = ?` : ''}`,
    params: [from, to, ...(route ? [routeId] : []), ...(bus ? [busId] : [])],
    routeParam: route ? [routeId] : [],
    busParam: bus ? [busId] : [],
  };
}

const tripsByStatusOf = (db, s) =>
  db.all(`SELECT status, COUNT(*) AS count FROM trips t WHERE ${s.where()} GROUP BY status`, ...s.params);

const reservationsByStatusOf = (db, s) =>
  db.all(
    `SELECT rs.status, COUNT(*) AS count FROM reservations rs JOIN trips t ON t.id = rs.trip_id
     WHERE ${s.where()} GROUP BY rs.status`,
    ...s.params,
  );

const routeRows = (db, s) =>
  db.all(
    `SELECT r.id, r.code, r.name,
       COUNT(t.id) AS trips,
       COUNT(t.id) FILTER (WHERE t.status = 'completed') AS completed,
       COUNT(t.id) FILTER (WHERE t.status = 'cancelled') AS cancelled,
       COUNT(t.id) FILTER (WHERE t.delay_minutes > 0) AS delayed_trips,
       ROUND(AVG(CASE WHEN t.delay_minutes > 0 THEN t.delay_minutes END)::numeric, 1) AS avg_delay_min,
       (SELECT COUNT(*) FROM reservations rs JOIN trips t2 ON t2.id = rs.trip_id WHERE t2.route_id = r.id AND ${s.where('t2')} AND ${SEAT_HELD}) AS reservations
     FROM routes r LEFT JOIN trips t ON t.route_id = r.id AND ${s.where()}
     ${s.routeParam.length ? 'WHERE r.id = ?' : ''}
     GROUP BY r.id ORDER BY r.code`,
    ...s.params,
    ...s.params,
    ...s.routeParam,
  );

/** Share of the seats offered (capacity × trips that ran) that were reserved, to one decimal; null with no seats offered. */
function utilisationPct(b) {
  const offered = (b.trips - (b.cancelled || 0)) * b.capacity;
  return offered > 0 ? Math.round((b.seats_reserved / offered) * 1000) / 10 : null;
}

const busRows = async (db, s) =>
  (
    await db.all(
      `SELECT b.id, b.number, b.capacity,
       COUNT(t.id) AS trips, COUNT(t.id) FILTER (WHERE t.status = 'completed') AS completed,
       COUNT(t.id) FILTER (WHERE t.status = 'cancelled') AS cancelled,
       COUNT(t.id) FILTER (WHERE t.delay_minutes > 0) AS delayed_trips,
       (SELECT COUNT(*) FROM reservations rs JOIN trips t2 ON t2.id = rs.trip_id WHERE t2.bus_id = b.id AND ${s.where('t2')} AND ${SEAT_HELD}) AS seats_reserved
     FROM buses b LEFT JOIN trips t ON t.bus_id = b.id AND ${s.where()}
     ${s.busParam.length ? 'WHERE b.id = ?' : ''}
     GROUP BY b.id ORDER BY b.number`,
      ...s.params,
      ...s.params,
      ...s.busParam,
    )
  ).map((b) => ({ ...b, utilisation_pct: utilisationPct(b) }));

const dailyRows = (db, s) =>
  db.all(
    `SELECT t.service_date AS date, COUNT(*) AS trips, COUNT(*) FILTER (WHERE t.status = 'cancelled') AS cancelled, COUNT(*) FILTER (WHERE t.delay_minutes > 0) AS delayed,
       (SELECT COUNT(*) FROM reservations rs JOIN trips t2 ON t2.id = rs.trip_id WHERE t2.service_date = t.service_date
          ${s.routeParam.length ? 'AND t2.route_id = ?' : ''} ${s.busParam.length ? 'AND t2.bus_id = ?' : ''} AND ${SEAT_HELD}) AS reservations
     FROM trips t WHERE ${s.where()} GROUP BY t.service_date ORDER BY t.service_date`,
    ...s.routeParam,
    ...s.busParam,
    ...s.params,
  );

/**
 * Service updates and student issues by kind/status. They carry a route (and, for updates, a bus) rather than a trip,
 * so a report narrowed to one bus has none.
 */
async function updatesAndIssues(db, from, to, { routeId, busId }) {
  if (busId != null) return { updates: [], issues: [] };
  const where = `(created_at AT TIME ZONE '${SERVICE_TZ}')::date BETWEEN ? AND ?${routeId != null ? ' AND route_id = ?' : ''}`;
  const params = [from, to, ...(routeId != null ? [routeId] : [])];
  return {
    updates: await db.all(
      `SELECT kind, COUNT(*) AS count FROM service_updates WHERE ${where} GROUP BY kind`,
      ...params,
    ),
    issues: await db.all(
      `SELECT status, COUNT(*) AS count FROM issue_reports WHERE ${where} GROUP BY status`,
      ...params,
    ),
  };
}

const flagSample = (x) => ({ ...x, small_sample: x.count < RATING_MIN_SAMPLE });

/** Trip ratings (M3 RATE), by the rated trip's service date and the same route/bus filters: overall, per route, per driver. */
async function ratingsOf(db, s) {
  const rated = (join = '') => `FROM trip_ratings tr JOIN trips t ON t.id = tr.trip_id${join} WHERE ${s.where()}`;
  const overall = await db.get(
    `SELECT COUNT(*) AS count, ROUND(AVG(tr.stars)::numeric, 2) AS avg_stars ${rated()}`,
    ...s.params,
  );
  const routes = await db.all(
    `SELECT r.id, r.code, r.name, COUNT(*) AS count, ROUND(AVG(tr.stars)::numeric, 2) AS avg_stars
     ${rated(' JOIN routes r ON r.id = t.route_id')}
     GROUP BY r.id ORDER BY r.code`,
    ...s.params,
  );
  const drivers = await db.all(
    `SELECT d.id, d.name, COUNT(*) AS count, ROUND(AVG(tr.stars)::numeric, 2) AS avg_stars
     ${rated(' JOIN drivers d ON d.id = t.driver_id')}
     GROUP BY d.id ORDER BY d.name`,
    ...s.params,
  );
  return {
    min_sample: RATING_MIN_SAMPLE,
    overall: flagSample(overall),
    routes: routes.map(flagSample),
    drivers: drivers.map(flagSample),
  };
}

const delayedTrips = (db, s) =>
  db.get(
    `SELECT COUNT(*) AS c, ROUND(AVG(delay_minutes)::numeric, 1) AS avg FROM trips t WHERE ${s.where()} AND t.delay_minutes > 0`,
    ...s.params,
  );

/** Sum of `count` over the rows that pass `keep`. */
const total = (rows, keep = () => true) => rows.filter(keep).reduce((a, x) => a + x.count, 0);
const withStatus =
  (...statuses) =>
  (x) =>
    statuses.includes(x.status);

/**
 * Aggregated transport metrics for [from, to] (inclusive, service dates YYYY-MM-DD).
 * Optional `routeId` / `busId` narrow every figure to that route and/or bus.
 */
export async function buildReport(db, from, to, { routeId = null, busId = null } = {}) {
  const s = tripScope(from, to, { routeId, busId });
  const tripsByStatus = await tripsByStatusOf(db, s);
  const resByStatus = await reservationsByStatusOf(db, s);
  const routes = await routeRows(db, s);
  const buses = await busRows(db, s);
  const daily = await dailyRows(db, s);
  const { updates, issues } = await updatesAndIssues(db, from, to, { routeId, busId });
  const ratings = await ratingsOf(db, s);
  const delayed = await delayedTrips(db, s);
  return {
    range: { from, to },
    filters: { route_id: routeId, bus_id: busId },
    summary: {
      trips: total(tripsByStatus),
      completed: total(tripsByStatus, withStatus('completed')),
      cancelled: total(tripsByStatus, withStatus('cancelled')),
      delayed_trips: delayed.c,
      avg_delay_min: delayed.avg,
      reservations_active: total(resByStatus, withStatus('confirmed', 'completed')),
      reservations_cancelled: total(resByStatus, withStatus('cancelled')),
      issues: total(issues),
      updates: total(updates),
    },
    tripsByStatus,
    resByStatus,
    routes,
    buses,
    daily,
    updates,
    issues,
    ratings,
  };
}
export const defaultRange = () => {
  const to = new Date();
  const from = new Date(Date.now() - (DEFAULT_REPORT_DAYS - 1) * DAY_MS);
  return { from: ymd(from), to: ymd(to) };
};
