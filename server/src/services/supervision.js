// BUS_SUPERVISOR (docs/BUS_SUPERVISOR_PLAN.md): the ONE place that decides what a supervisor may see and change.
// * A supervisor's scope is the buses an administrator assigned to them (bus_supervisors rows with unassigned_at IS NULL),
//   and only the trips of those buses. Every supervisor endpoint goes through assertBusInScope / tripInScope.
// * A trip outside the scope answers 404 (it does not reveal that the trip exists); a bus outside it answers 403.
// * Attendance reuses reservations.status: completed = boarded, no_show = did not board, confirmed = undo.
import { bad, conflict, notFound, nowIso, ymd, forbidden } from '../util.js';
import { audit } from './audit.js';
import { insertRow } from '../db/rows.js';
import { notify, notifyAdmins } from './notifier.js';
import { refreshBusStatus, setTripDelay } from './transit.js';

export const INCIDENT_KINDS = [
  'breakdown',
  'accident',
  'delay',
  'overcrowding',
  'behaviour',
  'safety',
  'cleanliness',
  'other',
];
export const INCIDENT_SEVERITIES = ['low', 'medium', 'high', 'critical'];
export const INCIDENT_STATUSES = ['open', 'acknowledged', 'resolved'];
export const ATTENDANCE = ['completed', 'no_show', 'confirmed'];
/** Trip states in which a supervisor may take attendance (the bus is boarding, on the road, or just arrived today). */
export const ATTENDANCE_TRIP_STATUSES = ['preparing', 'departed', 'completed'];
/** Bus states a supervisor may report. "delayed" sets the delay of the bus's current trip; the rest are the admin's own values. */
export const SUPERVISOR_BUS_STATUSES = ['delayed', 'waiting', 'out_of_service'];

const ACTIVE = 'unassigned_at IS NULL';

/** Ids of the buses currently assigned to this supervisor. */
export async function assignedBusIds(db, supervisorId) {
  return (
    await db.all(
      `SELECT bus_id FROM bus_supervisors WHERE supervisor_id = ? AND ${ACTIVE} ORDER BY bus_id`,
      supervisorId,
    )
  ).map((r) => r.bus_id);
}

/** Throws 403 unless the bus is assigned to this supervisor right now. Returns the bus row. */
export async function assertBusInScope(db, supervisorId, busId) {
  const bus = await db.get(
    `SELECT b.* FROM buses b JOIN bus_supervisors bs ON bs.bus_id = b.id AND bs.${ACTIVE} AND bs.supervisor_id = ? WHERE b.id = ?`,
    supervisorId,
    busId,
  );
  if (!bus) throw forbidden('This bus is not assigned to you', 'not_assigned');
  return bus;
}

/** The trip row when its bus is assigned to this supervisor; otherwise 404, so a trip outside the scope stays invisible. */
export async function tripInScope(db, supervisorId, tripId, { forUpdate = false } = {}) {
  const trip = await db.get(
    `SELECT t.* FROM trips t JOIN bus_supervisors bs ON bs.bus_id = t.bus_id AND bs.${ACTIVE} AND bs.supervisor_id = ? WHERE t.id = ?${forUpdate ? ' FOR UPDATE OF t' : ''}`,
    supervisorId,
    tripId,
  );
  if (!trip) throw notFound('Trip not found');
  return trip;
}

// ---------------------------------------------------------------- assignments (administrator side)

/** The active assignment of a bus, with the supervisor's name, or null. */
export async function busHolder(db, busId) {
  return db.get(
    `SELECT bs.*, u.name AS supervisor_name FROM bus_supervisors bs JOIN users u ON u.id = bs.supervisor_id WHERE bs.bus_id = ? AND bs.${ACTIVE}`,
    busId,
  );
}

/**
 * Give a bus to a supervisor. A bus held by ANOTHER supervisor is refused with 409 bus_taken unless `force`, which transfers
 * it (the old row is closed, both changes are audited). Run inside the caller's transaction when there is one.
 */
export async function assignBus(db, admin, supervisorId, busId, { force = false } = {}) {
  const bus = await db.get('SELECT id, number FROM buses WHERE id = ? FOR UPDATE', busId);
  if (!bus) throw notFound('Bus not found');
  const held = await busHolder(db, busId);
  if (held?.supervisor_id === supervisorId) return false;
  if (held) {
    if (!force) {
      const e = conflict(`Bus ${bus.number} is already supervised by ${held.supervisor_name}`, 'bus_taken');
      e.details = {
        bus_id: busId,
        bus_number: bus.number,
        supervisor_id: held.supervisor_id,
        supervisor_name: held.supervisor_name,
      };
      throw e;
    }
    await db.run('UPDATE bus_supervisors SET unassigned_at = ? WHERE id = ?', nowIso(), held.id);
    await audit(db, {
      actor: admin,
      action: 'supervisor.unassign',
      entity: 'user',
      id: held.supervisor_id,
      detail: `Bus ${bus.number} (moved to another supervisor)`,
    });
  }
  await db.run(
    'INSERT INTO bus_supervisors (supervisor_id, bus_id, assigned_by) VALUES (?,?,?)',
    supervisorId,
    busId,
    admin?.id ?? null,
  );
  await audit(db, {
    actor: admin,
    action: 'supervisor.assign',
    entity: 'user',
    id: supervisorId,
    detail: `Bus ${bus.number}`,
  });
  return true;
}

/** Take a bus away from a supervisor (the history row is kept). Returns true when something changed. */
export async function unassignBus(db, admin, supervisorId, busId) {
  const r = await db.run(
    `UPDATE bus_supervisors SET unassigned_at = ? WHERE supervisor_id = ? AND bus_id = ? AND ${ACTIVE}`,
    nowIso(),
    supervisorId,
    busId,
  );
  if (!r.changes) return false;
  const bus = await db.get('SELECT number FROM buses WHERE id = ?', busId);
  await audit(db, {
    actor: admin,
    action: 'supervisor.unassign',
    entity: 'user',
    id: supervisorId,
    detail: `Bus ${bus?.number ?? busId}`,
  });
  return true;
}

/** Replace the full set of buses of a supervisor in one transaction (diff → assign / unassign). */
export async function setAssignments(db, admin, supervisorId, busIds, { force = false } = {}) {
  const want = [...new Set(busIds)];
  return db.tx(async () => {
    await db.get('SELECT id FROM users WHERE id = ? FOR UPDATE', supervisorId);
    const have = await assignedBusIds(db, supervisorId);
    let added = 0;
    let removed = 0;
    for (const id of have) if (!want.includes(id) && (await unassignBus(db, admin, supervisorId, id))) removed++;
    for (const id of want) if (!have.includes(id) && (await assignBus(db, admin, supervisorId, id, { force }))) added++;
    return { added, removed };
  });
}

// ---------------------------------------------------------------- attendance & headcount

/**
 * Mark one reservation of a trip: 'completed' (boarded), 'no_show', or 'confirmed' (undo). Only for a trip in scope, running
 * today and in preparing/departed/completed; never for a cancelled reservation. The reservation row is locked, so a double
 * click, two supervisors, or an administrator cancelling at the same instant always end in exactly one final state.
 */
export async function markAttendance(db, supervisor, { tripId, reservationId, status }) {
  if (!ATTENDANCE.includes(status)) throw bad(`status must be one of: ${ATTENDANCE.join(', ')}`);
  return db.tx(async () => {
    const trip = await tripInScope(db, supervisor.id, tripId);
    if (trip.service_date !== ymd()) throw conflict('Attendance can only be taken on the day of the trip', 'not_today');
    if (!ATTENDANCE_TRIP_STATUSES.includes(trip.status))
      throw conflict('Attendance opens when the driver starts preparing the trip', 'trip_not_started');
    const r = await db.get('SELECT * FROM reservations WHERE id = ? AND trip_id = ? FOR UPDATE', reservationId, tripId);
    if (!r) throw notFound('Reservation not found');
    if (r.status === 'cancelled') throw conflict('This reservation was cancelled', 'reservation_cancelled');
    if (r.status === status) return r; // a repeated click: nothing to change
    const undo = status === 'confirmed';
    await db.run(
      'UPDATE reservations SET status = ?, checked_by = ?, checked_at = ? WHERE id = ?',
      status,
      undo ? null : supervisor.id,
      undo ? null : nowIso(),
      r.id,
    );
    await audit(db, {
      actor: supervisor,
      action: 'reservation.attendance',
      entity: 'reservation',
      id: r.id,
      detail: `trip ${tripId}: ${r.status} -> ${status}`,
    });
    return db.get('SELECT * FROM reservations WHERE id = ?', r.id);
  });
}

/** The supervisor's own count of people on board (walk-ons included). 0 .. twice the bus capacity. */
export async function setHeadcount(db, supervisor, tripId, count) {
  return db.tx(async () => {
    const trip = await tripInScope(db, supervisor.id, tripId, { forUpdate: true });
    if (trip.status === 'cancelled') throw conflict('This trip was cancelled', 'trip_cancelled');
    const bus = await db.get('SELECT capacity FROM buses WHERE id = ?', trip.bus_id);
    const max = Math.max(1, (bus?.capacity ?? 0) * 2);
    if (!Number.isInteger(count) || count < 0 || count > max) throw bad(`Headcount must be between 0 and ${max}`);
    await db.run(
      'UPDATE trips SET observed_headcount = ?, headcount_by = ?, headcount_at = ? WHERE id = ?',
      count,
      supervisor.id,
      nowIso(),
      tripId,
    );
    await audit(db, { actor: supervisor, action: 'trip.headcount', entity: 'trip', id: tripId, detail: String(count) });
    return db.get('SELECT id, observed_headcount, headcount_by, headcount_at FROM trips WHERE id = ?', tripId);
  });
}

// ---------------------------------------------------------------- bus status reported from the field

/**
 * What a supervisor may say about their bus:
 * * out_of_service (note required): refused while the bus is on a trip, like the administrator's own rule;
 * * waiting: back in service; the trips then decide waiting / on a trip / delayed, as for the administrator;
 * * delayed (minutes required): sets the delay of the bus's current trip, which tells its students (setTripDelay).
 */
export async function setBusStatus(db, supervisor, busId, { status, note, minutes }) {
  if (!SUPERVISOR_BUS_STATUSES.includes(status))
    throw bad(`status must be one of: ${SUPERVISOR_BUS_STATUSES.join(', ')}`);
  if (typeof note !== 'string' || !note.trim()) throw bad('A note is required');
  const text = note.trim().slice(0, 200);
  const bus = await assertBusInScope(db, supervisor.id, busId);
  if (status === 'out_of_service') {
    if (await db.get("SELECT id FROM trips WHERE bus_id = ? AND status = 'departed'", busId))
      throw conflict('This bus is currently on a trip. The driver or the office must finish it first', 'bus_on_trip');
    await db.run("UPDATE buses SET status = 'out_of_service', status_note = ? WHERE id = ?", text, busId);
  } else if (status === 'waiting') {
    await db.run("UPDATE buses SET status = 'waiting', status_note = ? WHERE id = ?", text, busId);
    await refreshBusStatus(db, busId);
  } else {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240)
      throw bad('Delay must be between 1 and 240 minutes');
    const trip = await db.get(
      `SELECT * FROM trips WHERE bus_id = ? AND service_date = ? AND status IN ('departed','preparing','scheduled')
       ORDER BY CASE status WHEN 'departed' THEN 0 WHEN 'preparing' THEN 1 ELSE 2 END, scheduled_departure LIMIT 1`,
      busId,
      ymd(),
    );
    if (!trip) throw conflict('This bus has no trip left today to delay', 'no_trip');
    await setTripDelay(db, trip.id, minutes, supervisor);
    await db.run('UPDATE buses SET status_note = ? WHERE id = ?', text, busId);
  }
  await audit(db, {
    actor: supervisor,
    action: 'bus.status.supervisor',
    entity: 'bus',
    id: busId,
    detail: `${bus.number}: ${status}${status === 'delayed' ? ` ${minutes} min` : ''} (${text})`,
  });
  return db.get('SELECT * FROM buses WHERE id = ?', busId);
}

// ---------------------------------------------------------------- incidents

const incidentCols = `i.*, b.number AS bus_number, r.code AS route_code, t.scheduled_departure AS trip_departure,
  ua.name AS acknowledged_by_name, ur.name AS resolved_by_name`;
const incidentFrom = `FROM supervisor_incidents i LEFT JOIN buses b ON b.id = i.bus_id LEFT JOIN trips t ON t.id = i.trip_id
  LEFT JOIN routes r ON r.id = t.route_id LEFT JOIN users ua ON ua.id = i.acknowledged_by LEFT JOIN users ur ON ur.id = i.resolved_by`;
export const INCIDENT_SELECT = { select: incidentCols, base: incidentFrom };
export const incidentById = (db, id) => db.get(`SELECT ${incidentCols} ${incidentFrom} WHERE i.id = ?`, id);

/**
 * Log an incident on one of the supervisor's buses (optionally one of its trips). A high or critical incident alerts every
 * active administrator once (the dedupe key is the incident id, so a retry never alerts twice).
 */
export async function logIncident(db, supervisor, { busId, tripId = null, kind, severity = 'low', description }) {
  if (!INCIDENT_KINDS.includes(kind)) throw bad(`kind must be one of: ${INCIDENT_KINDS.join(', ')}`);
  if (!INCIDENT_SEVERITIES.includes(severity)) throw bad(`severity must be one of: ${INCIDENT_SEVERITIES.join(', ')}`);
  if (typeof description !== 'string' || description.trim().length < 3) throw bad('Describe what happened');
  if (description.trim().length > 1000) throw bad('Description must be at most 1000 characters');
  const bus = await assertBusInScope(db, supervisor.id, busId);
  if (tripId != null) {
    const trip = await tripInScope(db, supervisor.id, tripId);
    if (trip.bus_id !== busId) throw bad('That trip is not run by this bus', 'trip_bus_mismatch');
  }
  const id = (
    await insertRow(db, 'supervisor_incidents', {
      supervisor_id: supervisor.id,
      supervisor_name: supervisor.name,
      bus_id: busId,
      trip_id: tripId,
      kind,
      severity,
      description: description.trim(),
    })
  ).id;
  await audit(db, {
    actor: supervisor,
    action: 'incident.create',
    entity: 'supervisor_incident',
    id,
    detail: `bus ${bus.number}: ${severity} ${kind}`,
  });
  let notified = 0;
  if (severity === 'high' || severity === 'critical') {
    try {
      notified = await notifyAdmins(db, {
        kind: 'urgent',
        tripId,
        key: `incident:${id}`,
        title: `${severity === 'critical' ? 'Critical' : 'High'} incident: bus ${bus.number}`,
        body: `${supervisor.name} reported ${kind}: ${description.trim().slice(0, 200)}`,
      });
    } catch (e) {
      console.error('[incident] notify admins failed', e?.message ?? e);
    }
  }
  return { incident: await incidentById(db, id), notified };
}

/** Administrator triage: open → acknowledged → resolved (resolving straight from open is allowed). The supervisor is told. */
export async function reviewIncident(db, admin, id, { status, note }) {
  const cur = await db.get('SELECT * FROM supervisor_incidents WHERE id = ?', id);
  if (!cur) throw notFound('Incident not found');
  const stamp = nowIso();
  if (status === undefined && note == null) throw bad('Nothing to change');
  if (status !== undefined) {
    if (!['acknowledged', 'resolved'].includes(status)) throw bad('status must be one of: acknowledged, resolved');
    if (cur.status === 'resolved' || cur.status === status)
      throw conflict(`This incident is already ${cur.status}`, 'already_done');
    if (status === 'acknowledged') {
      await db.run(
        "UPDATE supervisor_incidents SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = ? WHERE id = ? AND status = 'open'",
        admin.id,
        stamp,
        id,
      );
    } else {
      await db.run(
        `UPDATE supervisor_incidents SET status = 'resolved', resolved_by = ?, resolved_at = ?,
        acknowledged_by = COALESCE(acknowledged_by, ?), acknowledged_at = COALESCE(acknowledged_at, ?) WHERE id = ?`,
        admin.id,
        stamp,
        admin.id,
        stamp,
        id,
      );
    }
  }
  if (note != null) await db.run('UPDATE supervisor_incidents SET admin_note = ? WHERE id = ?', note, id);
  const action =
    status === 'resolved' ? 'incident.resolve' : status === 'acknowledged' ? 'incident.acknowledge' : 'incident.note';
  await audit(db, { actor: admin, action, entity: 'supervisor_incident', id, detail: note ?? status });
  if (status && cur.supervisor_id) {
    try {
      await notify(db, cur.supervisor_id, {
        kind: 'update',
        key: `incident:${id}:${status}`,
        title: status === 'resolved' ? 'Your incident report was resolved' : 'Your incident report was received',
        body: note ? `The transport office: ${note}` : `Incident #${id} is now ${status}.`,
      });
    } catch (e) {
      console.error('[incident] notify supervisor failed', e?.message ?? e);
    }
  }
  return incidentById(db, id);
}
