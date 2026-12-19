// BUS_SUPERVISOR area: /api/supervisor/* (docs/BUS_SUPERVISOR_PLAN.md §2.3). Same pattern as routes/admin.js: the auth
// endpoints first, then every other route behind requireRole(db, 'supervisor') (its own cookie, cm_supervisor).
// Every read and write is limited to the buses assigned to the signed-in supervisor (services/supervision.js).
// Not allowed here on purpose: trip status transitions (driver / admin), schedules, routes, students, other buses.
import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { publicAuthRoutes, signedInAuthRoutes } from './accountAuth.js';
import { notificationRoutes } from './notifications.js';
import { publicUser } from '../services/auth.js';
import { int, oneOf, str, ymd, ymdParam, nowIso } from '../util.js';
import { unreadCount } from '../services/notifier.js';
import { tripView, tripContext, freshPosition, setTripDelay, MAX_DELAY_MIN } from '../services/transit.js';
import { activeUpdates } from '../services/board.js';
import { paging, pagedList } from '../services/paging.js';
import {
  assignedBusIds,
  assertBusInScope,
  tripInScope,
  markAttendance,
  setHeadcount,
  setBusStatus,
  logIncident,
  INCIDENT_SELECT,
  INCIDENT_STATUSES,
  SUPERVISOR_BUS_STATUSES,
  INCIDENT_KINDS,
  INCIDENT_SEVERITIES,
} from '../services/supervision.js';

const ROLE = 'supervisor';
/** The largest headcount a supervisor may record for one trip. */
const MAX_HEADCOUNT = 1000;

export function supervisorRoutes(db) {
  const r = Router();

  // ---------------- auth (routes/accountAuth.js) ----------------
  const me = async (req, res) => res.json({ user: publicUser(req.user), unread: await unreadCount(db, req.user.id) });
  publicAuthRoutes(r, db, ROLE, { me });
  r.use(requireRole(db, ROLE));
  signedInAuthRoutes(r, db, ROLE, { me });

  /** Full trip views of these trips (one bulk context), each with the headcount the supervisor recorded. */
  async function tripViews(rows, now = Date.now()) {
    const ctx = await tripContext(db, rows, now);
    const out = [];
    for (const t of rows) out.push({ ...(await tripView(db, t, now, ctx)), observed_headcount: t.observed_headcount });
    return out;
  }

  // ---------------- my buses ----------------
  /** Today's current trip of each bus (live first, then preparing, then the earliest scheduled), as full trip views. */
  async function currentTrips(busIds, now = Date.now()) {
    if (!busIds.length) return new Map();
    const rows = await db.all(
      `SELECT DISTINCT ON (bus_id) * FROM trips WHERE bus_id = ANY(?) AND service_date = ? AND status IN ('departed','preparing','scheduled')
       ORDER BY bus_id, CASE status WHEN 'departed' THEN 0 WHEN 'preparing' THEN 1 ELSE 2 END, scheduled_departure`,
      busIds,
      ymd(),
    );
    const views = await tripViews(rows, now);
    return new Map(rows.map((t, i) => [t.bus_id, views[i]]));
  }
  async function busCards(ids) {
    if (!ids.length) return [];
    const now = Date.now();
    const [buses, trips, incidents] = await Promise.all([
      db.all(
        `SELECT b.id, b.number, b.plate, b.capacity, b.status, b.status_note, b.route_id, r.code AS route_code, r.name AS route_name,
                     d.id AS driver_id, d.name AS driver_name, d.phone AS driver_phone
                FROM buses b LEFT JOIN routes r ON r.id = b.route_id LEFT JOIN drivers d ON d.id = b.driver_id
               WHERE b.id = ANY(?) ORDER BY b.number`,
        ids,
      ),
      currentTrips(ids, now),
      db.all(
        "SELECT bus_id, COUNT(*) AS c FROM supervisor_incidents WHERE bus_id = ANY(?) AND status <> 'resolved' GROUP BY bus_id",
        ids,
      ),
    ]);
    const open = new Map(incidents.map((x) => [x.bus_id, x.c]));
    const cards = [];
    for (const b of buses) {
      const pos = await freshPosition(db, b.id, now);
      cards.push({
        id: b.id,
        number: b.number,
        plate: b.plate,
        capacity: b.capacity,
        status: b.status,
        status_note: b.status_note,
        route: b.route_id ? { id: b.route_id, code: b.route_code, name: b.route_name } : null,
        driver: b.driver_id ? { id: b.driver_id, name: b.driver_name, phone: b.driver_phone } : null,
        position: pos && { lat: pos.lat, lng: pos.lng, age_sec: pos.age_sec, fresh: pos.fresh, source: pos.source },
        trip: trips.get(b.id) ?? null,
        open_incidents: open.get(b.id) ?? 0,
      });
    }
    return cards;
  }
  r.get('/buses', async (req, res) => {
    res.json({ buses: await busCards(await assignedBusIds(db, req.user.id)), server_time: nowIso() });
  });
  r.get('/buses/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    await assertBusInScope(db, req.user.id, id);
    const [bus] = await busCards([id]);
    const rows = await db.all(
      'SELECT * FROM trips WHERE bus_id = ? AND service_date = ? ORDER BY scheduled_departure',
      id,
      ymd(),
    );
    res.json({ bus, trips: await tripViews(rows) });
  });
  r.patch('/buses/:id/status', async (req, res) => {
    const id = int(req.params.id, 'id');
    const b = req.body ?? {};
    const status = oneOf(b.status, 'Status', SUPERVISOR_BUS_STATUSES);
    const minutes = status === 'delayed' ? int(b.minutes, 'Delay', { min: 1, max: MAX_DELAY_MIN }) : null;
    await setBusStatus(db, req.user, id, { status, note: str(b.note, 'Note', { max: 200 }), minutes });
    const [bus] = await busCards([id]);
    res.json({ bus });
  });

  // ---------------- trips ----------------
  r.get('/trips', async (req, res) => {
    const date = req.query.date ? ymdParam(req.query.date, 'date') : ymd();
    const ids = await assignedBusIds(db, req.user.id);
    const rows = ids.length
      ? await db.all(
          'SELECT * FROM trips WHERE bus_id = ANY(?) AND service_date = ? ORDER BY scheduled_departure',
          ids,
          date,
        )
      : [];
    res.json({ date, trips: await tripViews(rows) });
  });
  r.get('/trips/:id', async (req, res) => {
    const trip = await tripInScope(db, req.user.id, int(req.params.id, 'id'));
    res.json({ trip: { ...(await tripView(db, trip)), observed_headcount: trip.observed_headcount } });
  });
  /** Who should be on this bus. Name, student number, collection point and status only: no student email or phone. */
  r.get('/trips/:id/manifest', async (req, res) => {
    const trip = await tripInScope(db, req.user.id, int(req.params.id, 'id'));
    const rows = await db.all(
      `SELECT rs.id, rs.status, rs.stop_id, rs.outside_route, rs.checked_at, u.name AS student_name, u.student_no,
              s.name AS stop_name, rst.seq AS stop_seq
         FROM reservations rs JOIN users u ON u.id = rs.user_id LEFT JOIN stops s ON s.id = rs.stop_id
         LEFT JOIN route_stops rst ON rst.route_id = ? AND rst.stop_id = rs.stop_id
        WHERE rs.trip_id = ? AND rs.status <> 'cancelled'
        ORDER BY rst.seq NULLS LAST, u.name, rs.id`,
      trip.route_id,
      trip.id,
    );
    const count = (st) => rows.filter((x) => x.status === st).length;
    res.json({
      trip: {
        ...(await tripView(db, trip)),
        observed_headcount: trip.observed_headcount,
        headcount_at: trip.headcount_at,
      },
      reservations: rows.map((x) => ({ ...x, outside_route: !!x.outside_route })),
      summary: {
        expected: rows.length,
        boarded: count('completed'),
        no_show: count('no_show'),
        waiting: count('confirmed'),
      },
      can_mark: trip.service_date === ymd() && ['preparing', 'departed', 'completed'].includes(trip.status),
    });
  });
  r.patch('/trips/:id/reservations/:rid', async (req, res) => {
    const status = oneOf(req.body?.status, 'Status', ['completed', 'no_show', 'confirmed']);
    const row = await markAttendance(db, req.user, {
      tripId: int(req.params.id, 'id'),
      reservationId: int(req.params.rid, 'reservation id'),
      status,
    });
    res.json({ reservation: { id: row.id, status: row.status, checked_at: row.checked_at } });
  });
  r.put('/trips/:id/headcount', async (req, res) => {
    const count = int(req.body?.count, 'Headcount', { min: 0, max: MAX_HEADCOUNT });
    res.json({ trip: await setHeadcount(db, req.user, int(req.params.id, 'id'), count) });
  });
  r.patch('/trips/:id/delay', async (req, res) => {
    const trip = await tripInScope(db, req.user.id, int(req.params.id, 'id'));
    await setTripDelay(db, trip.id, int(req.body?.minutes, 'Delay', { min: 0, max: MAX_DELAY_MIN }), req.user);
    res.json({ trip: await tripView(db, trip.id) });
  });

  // ---------------- incidents ----------------
  r.post('/incidents', async (req, res) => {
    const b = req.body ?? {};
    const out = await logIncident(db, req.user, {
      busId: int(b.bus_id, 'Bus'),
      tripId: int(b.trip_id, 'Trip', { optional: true }),
      kind: oneOf(b.kind, 'Type', INCIDENT_KINDS),
      severity: oneOf(b.severity ?? 'low', 'Severity', INCIDENT_SEVERITIES),
      description: str(b.description, 'Description', { min: 3, max: 1000 }),
    });
    res.status(201).json(out);
  });
  r.get('/incidents', async (req, res) => {
    const q = req.query;
    const where = ['i.supervisor_id = ?'];
    const params = [req.user.id];
    if (q.status) {
      where.push('i.status = ?');
      params.push(oneOf(q.status, 'status', INCIDENT_STATUSES));
    }
    const page = paging(q, {
      sorts: { newest: 'i.id DESC', oldest: 'i.id ASC' },
      defaultSort: 'newest',
      defaultLimit: 20,
      maxLimit: 100,
    });
    const out = await pagedList(db, { ...INCIDENT_SELECT, where, params, page });
    res.json({
      incidents: out.rows,
      total: out.total,
      limit: out.limit,
      offset: out.offset,
      sort: out.sort,
      open: (
        await db.get(
          "SELECT COUNT(*) AS c FROM supervisor_incidents WHERE supervisor_id = ? AND status <> 'resolved'",
          req.user.id,
        )
      ).c,
    });
  });

  // ---------------- service updates & notifications ----------------
  r.get('/updates', async (req, res) => {
    const ids = await assignedBusIds(db, req.user.id);
    const routes = ids.length
      ? (await db.all('SELECT DISTINCT route_id FROM buses WHERE id = ANY(?) AND route_id IS NOT NULL', ids)).map(
          (x) => x.route_id,
        )
      : [];
    const all = await activeUpdates(db);
    res.json({
      updates: all.filter(
        (u) => (u.route_id == null && u.bus_id == null) || routes.includes(u.route_id) || ids.includes(u.bus_id),
      ),
    });
  });
  notificationRoutes(r, db); // routes/notifications.js

  return r;
}
