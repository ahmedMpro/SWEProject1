// Admin: student and supervisor accounts, seat reservations, and the incidents supervisors log.
import { bad, conflict, notFound, str, int, oneOf, tooManyRequests, ymd, ymdParam } from '../../util.js';
import { requestPasswordReset } from '../../services/passwordReset.js';
import { mailProvider } from '../../services/mailer.js';
import { reserve, cancelReservation } from '../../services/reservations.js';
import {
  getStudent,
  createStudent,
  updateStudent,
  deactivateStudent,
  reactivateStudent,
  unlockStudent,
} from '../../services/students.js';
import {
  getSupervisor,
  createSupervisor,
  updateSupervisor,
  deactivateSupervisor,
  reactivateSupervisor,
  unlockSupervisor,
} from '../../services/supervisors.js';
import {
  setAssignments,
  reviewIncident,
  INCIDENT_SELECT,
  INCIDENT_STATUSES,
  INCIDENT_SEVERITIES,
} from '../../services/supervision.js';
import { withTestToken } from '../accountAuth.js';
import { actor } from './context.js';

const RESERVATION_STATUSES = ['confirmed', 'cancelled', 'completed', 'no_show'];
const ACCOUNT_STATUSES = ['active', 'inactive', 'all'];
const MAX_SUPERVISOR_BUSES = 50;
const RESERVATION_LIST_CAP = 1000;
const INCIDENT_LIST_CAP = 300;

/** `u.active` for ?status=active|inactive (all: no condition). */
const accountStatus = (f, q, fallback) => {
  const status = q.status ? oneOf(q.status, 'status', ACCOUNT_STATUSES) : fallback;
  if (status !== 'all') f.add(`u.active = ${status === 'active' ? 1 : 0}`);
};

/**
 * The account actions the transport office has for one kind of user (students, supervisors): read, create (with an emailed
 * invite when no first password is given), edit, deactivate, reactivate, unlock, and send a password link. The two kinds
 * used to have their own copy of each handler; `spec` holds what differs.
 */
function officeAccountRoutes(r, db, spec) {
  const { path, role, key, service } = spec;
  const idOf = (req) => int(req.params.id, 'id');
  const mustBeActive = (account) => {
    if (!account.active) throw conflict(`This ${role} is deactivated. Reactivate them first`, `${role}_inactive`);
  };
  r.get(`/${path}/:id`, async (req, res) => res.json({ [key]: await service.get(db, idOf(req)) }));
  r.post(`/${path}`, async (req, res) => {
    const out = await service.create(db, req.body ?? {}, actor(req));
    // No first password given: email a link to choose one (the office never needs to know it).
    const invite = out.hasPassword
      ? null
      : await requestPasswordReset(db, role, out[key].email, { purpose: 'invite', actor: actor(req) });
    res.status(201).json({
      [key]: out[key],
      invite_sent: !!invite?.sent,
      mail_provider: mailProvider(),
      ...withTestToken(invite),
    });
  });
  r.put(`/${path}/:id`, async (req, res) => {
    res.json({ [key]: await service.update(db, idOf(req), req.body ?? {}, actor(req)) });
  });
  // Deactivate, never delete: their history stays; their sessions (and a student's upcoming seats) end now.
  r.delete(`/${path}/:id`, async (req, res) => {
    res.json(await service.deactivate(db, idOf(req), actor(req)));
  });
  r.post(`/${path}/:id/reactivate`, async (req, res) => {
    res.json({ [key]: await service.reactivate(db, idOf(req), actor(req)) });
  });
  r.post(`/${path}/:id/unlock`, async (req, res) => {
    res.json({ [key]: await service.unlock(db, idOf(req), actor(req)) });
  });
  r.post(`/${path}/:id/password-link`, async (req, res) => {
    const account = await service.get(db, idOf(req));
    mustBeActive(account);
    const out = await requestPasswordReset(db, role, account.email, { purpose: 'office', actor: actor(req) });
    if (out.throttled)
      throw tooManyRequests(
        `Three links were already sent to this ${role} in the last hour. Ask them to use the newest one`,
      );
    res.json({ ok: true, mail_provider: mailProvider(), ...withTestToken(out) });
  });
  return { mustBeActive };
}

export function reservationListRoutes(r, { db, list, meta, filters }) {
  r.get('/reservations', async (req, res) => {
    const q = req.query;
    const tripId = int(q.trip_id, 'trip_id', { optional: true });
    const date = q.date ? ymdParam(q.date, 'date') : null;
    // a trip, one service date, or (default) everything from today onwards
    const f = filters(
      [tripId ? 'rs.trip_id = ?' : date ? 't.service_date = ?' : 't.service_date >= ?'],
      [tripId ?? date ?? ymd()],
    )
      .eq('rs.status', q.status ? oneOf(q.status, 'status', RESERVATION_STATUSES) : null)
      .search(['u.name', 'u.email', 'u.student_no', 'b.number'], q.q);
    if (q.hide_cancelled === '1') f.add("rs.status <> 'cancelled'");
    const out = await list(q, {
      select: `rs.*, u.name AS student_name, u.email AS student_email, u.student_no, ur.code AS student_route_code, s.name AS stop_name,
              t.scheduled_departure, t.service_date, t.direction, t.status AS trip_status, b.number AS bus_number, r.code AS route_code, r.name AS route_name`,
      base: `FROM reservations rs JOIN users u ON u.id = rs.user_id JOIN trips t ON t.id = rs.trip_id JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id
       LEFT JOIN routes ur ON ur.id = u.route_id LEFT JOIN stops s ON s.id = rs.stop_id`,
      filter: f,
      cap: RESERVATION_LIST_CAP,
      sorts: {
        departure: 't.scheduled_departure, u.name, rs.id',
        student: 'u.name, t.scheduled_departure, rs.id',
        newest: 'rs.id DESC',
      },
      defaultSort: 'departure',
    });
    res.json({ reservations: out.rows, ...meta(out) });
  });
}

export function reservationWriteRoutes(r, { db }) {
  r.post('/reservations', async (req, res) => {
    const user = await db.get(
      "SELECT * FROM users WHERE id = ? AND role='student' AND active=1",
      int(req.body?.user_id, 'Student'),
    );
    if (!user) throw notFound('Student not found');
    const row = await reserve(db, {
      user,
      tripId: int(req.body?.trip_id, 'Trip'),
      stopId: int(req.body?.stop_id, 'Collection point', { optional: true }),
      madeBy: 'admin',
      actor: actor(req),
      override: true,
      note: str(req.body?.note, 'Note', { max: 200, optional: true }),
    });
    res.status(201).json({ reservation: row });
  });
  r.delete('/reservations/:id', async (req, res) => {
    res.json({
      reservation: await cancelReservation(db, int(req.params.id, 'id'), { byAdmin: true, actor: actor(req) }),
    });
  });
}

export function accountRoutes(r, { db, list, meta, filters }) {
  // ---- student accounts (A2-GAP1): the transport office adds, corrects, deactivates and helps a student ----
  r.get('/students', async (req, res) => {
    const q = req.query;
    const f = filters(["u.role = 'student'"]);
    // Active students only by default (the seat picker relies on that); the Students page also asks for inactive or all.
    accountStatus(f, q, 'active');
    f.search(['u.name', 'u.email', 'u.student_no'], q.q).eq('u.route_id', int(q.route_id, 'Route', { optional: true }));
    if (q.no_route === '1') f.add('u.route_id IS NULL');
    const out = await list(q, {
      select: `u.id, u.name, u.email, u.student_no, u.route_id, u.stop_id, u.active, u.created_at, r.code AS route_code, r.name AS route_name, s.name AS stop_name,
               (u.locked_until IS NOT NULL AND u.locked_until > now()) AS locked`,
      base: 'FROM users u LEFT JOIN routes r ON r.id = u.route_id LEFT JOIN stops s ON s.id = u.stop_id',
      filter: f,
      sorts: { name: 'u.name, u.id', newest: 'u.id DESC', route: 'r.code NULLS FIRST, u.name, u.id' },
      defaultSort: 'name',
    });
    res.json({ students: out.rows, ...meta(out) });
  });
  officeAccountRoutes(r, db, {
    path: 'students',
    role: 'student',
    key: 'student',
    service: {
      get: getStudent,
      create: createStudent,
      update: updateStudent,
      deactivate: deactivateStudent,
      reactivate: reactivateStudent,
      unlock: unlockStudent,
    },
  });

  // ---- bus supervisors (docs/BUS_SUPERVISOR_PLAN.md §2.4): the office creates them and assigns them to buses ----
  r.get('/supervisors', async (req, res) => {
    const q = req.query;
    const f = filters(["u.role = 'supervisor'"]);
    accountStatus(f, q, 'all');
    f.search(['u.name', 'u.email', 'u.phone'], q.q);
    const out = await list(q, {
      select: `u.id, u.name, u.email, u.phone, u.active, u.created_at, (u.locked_until IS NOT NULL AND u.locked_until > now()) AS locked,
        (SELECT COALESCE(json_agg(json_build_object('id', b.id, 'number', b.number, 'route_code', rr.code) ORDER BY b.number), '[]'::json)
           FROM bus_supervisors bs JOIN buses b ON b.id = bs.bus_id LEFT JOIN routes rr ON rr.id = b.route_id
          WHERE bs.supervisor_id = u.id AND bs.unassigned_at IS NULL) AS buses,
        (SELECT COUNT(*) FROM supervisor_incidents i WHERE i.supervisor_id = u.id AND i.status <> 'resolved') AS open_incidents`,
      base: 'FROM users u',
      filter: f,
      sorts: { name: 'u.name, u.id', newest: 'u.id DESC' },
      defaultSort: 'name',
    });
    res.json({ supervisors: out.rows, ...meta(out) });
  });
  const supervisors = officeAccountRoutes(r, db, {
    path: 'supervisors',
    role: 'supervisor',
    key: 'supervisor',
    service: {
      get: getSupervisor,
      create: createSupervisor,
      update: updateSupervisor,
      deactivate: deactivateSupervisor,
      reactivate: reactivateSupervisor,
      unlock: unlockSupervisor,
    },
  });
  /** Replace the whole set of buses. A bus held by another supervisor answers 409 bus_taken unless { force: true }. */
  r.put('/supervisors/:id/buses', async (req, res) => {
    const id = int(req.params.id, 'id');
    supervisors.mustBeActive(await getSupervisor(db, id));
    const ids = req.body?.bus_ids;
    if (!Array.isArray(ids) || ids.length > MAX_SUPERVISOR_BUSES) throw bad('bus_ids must be a list of bus ids');
    const out = await setAssignments(
      db,
      actor(req),
      id,
      ids.map((x) => int(x, 'bus id')),
      { force: req.body?.force === true },
    );
    res.json({ supervisor: await getSupervisor(db, id), ...out });
  });

  // ---- field incidents logged by supervisors: open → acknowledged → resolved ----
  r.get('/incidents', async (req, res) => {
    const q = req.query;
    const f = filters();
    if (q.status === 'unresolved') f.add("i.status <> 'resolved'");
    else f.eq('i.status', q.status ? oneOf(q.status, 'status', INCIDENT_STATUSES) : null);
    f.eq('i.severity', q.severity ? oneOf(q.severity, 'severity', INCIDENT_SEVERITIES) : null)
      .eq('i.bus_id', int(q.bus_id, 'Bus', { optional: true }))
      .search(['i.description', 'i.supervisor_name', 'b.number'], q.q);
    const out = await list(q, {
      ...INCIDENT_SELECT,
      filter: f,
      cap: INCIDENT_LIST_CAP,
      sorts: {
        priority:
          "CASE i.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END, CASE i.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, i.id DESC",
        newest: 'i.id DESC',
        oldest: 'i.id ASC',
      },
      defaultSort: 'priority',
    });
    res.json({ incidents: out.rows, ...meta(out) });
  });
  r.patch('/incidents/:id', async (req, res) => {
    const b = req.body ?? {};
    const status = b.status === undefined ? undefined : oneOf(b.status, 'Status', ['acknowledged', 'resolved']);
    const note = b.admin_note === undefined ? null : str(b.admin_note, 'Note', { max: 500, optional: true });
    res.json({ incident: await reviewIncident(db, actor(req), int(req.params.id, 'id'), { status, note }) });
  });
}
