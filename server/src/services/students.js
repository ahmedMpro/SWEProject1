// Student accounts as the transport office manages them (A2-GAP1). Students still register and edit themselves; these rules are
// shared so an account an administrator creates or corrects obeys exactly what a student's own Settings page obeys.
// * Nothing is ever hard-deleted: a student who has left is DEACTIVATED, which ends their sessions at once and for good
//   (requireRole checks `active` and the session version, so a later reactivation does not revive them), blocks sign-in and
//   password reset, and frees their upcoming seats. History, ratings and reports stay intact.
// * The office never needs to know a student's password: it can email a link to choose one (invite / reset).
import crypto from 'node:crypto';
import { bad, conflict, notFound, str, int, nowIso } from '../util.js';
import { checkPasswordStrength, hashPassword } from './auth.js';
import { notify } from './notifier.js';
import { audit } from './audit.js';
import { insertRow } from '../db/rows.js';

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The route / collection point rule used by the student's Settings page and by the office.
 * Keeping the route the student is already on is allowed even after it was switched off (QA-BR006); choosing a new inactive
 * route is not. A collection point must be on the chosen route; no route means no collection point.
 */
export async function checkRouteStop(db, routeId, stopId, { currentRouteId = null } = {}) {
  if (routeId == null) return { route_id: null, stop_id: null };
  const keeping = routeId === currentRouteId;
  if (!(await db.get(`SELECT id FROM routes WHERE id = ?${keeping ? '' : ' AND active = 1'}`, routeId)))
    throw bad('Route not found or inactive');
  if (
    stopId != null &&
    !(await db.get('SELECT 1 AS x FROM route_stops WHERE route_id = ? AND stop_id = ?', routeId, stopId))
  )
    throw bad('That collection point is not on the selected route');
  return { route_id: routeId, stop_id: stopId };
}

/** Name, email and student number from a request body; `cur` = the account being edited (fields left out keep their value). */
async function identity(db, b, cur = null) {
  const name = str(b.name === undefined ? cur?.name : b.name, 'Name', { min: 2, max: 80 });
  const email = str(b.email === undefined ? cur?.email : b.email, 'Email', { max: 120 }).toLowerCase();
  if (!EMAIL.test(email)) throw bad('Enter a valid email address');
  const student_no =
    b.student_no === undefined
      ? (cur?.student_no ?? null)
      : str(b.student_no, 'Student number', { max: 30, optional: true });
  const selfId = cur?.id ?? 0;
  if (await db.get('SELECT id FROM users WHERE email = ? AND id <> ?', email, selfId))
    throw conflict('An account with this email already exists', 'email_taken');
  if (
    student_no &&
    (await db.get(
      "SELECT id FROM users WHERE role = 'student' AND lower(student_no) = lower(?) AND id <> ?",
      student_no,
      selfId,
    ))
  ) {
    throw conflict('Another student already has this student number', 'student_no_taken');
  }
  return { name, email, student_no };
}

async function routeStopFrom(db, b, cur = null) {
  const route_id = b.route_id === undefined ? (cur?.route_id ?? null) : int(b.route_id, 'Route', { optional: true });
  const stop_id =
    b.stop_id === undefined
      ? route_id === (cur?.route_id ?? null)
        ? (cur?.stop_id ?? null)
        : null
      : int(b.stop_id, 'Collection point', { optional: true });
  return checkRouteStop(db, route_id, route_id == null ? null : stop_id, { currentRouteId: cur?.route_id ?? null });
}

export async function getStudent(db, id) {
  const s = await db.get(
    `SELECT u.id, u.name, u.email, u.student_no, u.route_id, u.stop_id, u.active, u.locked_until, u.created_at,
            r.code AS route_code, r.name AS route_name, s.name AS stop_name
       FROM users u LEFT JOIN routes r ON r.id = u.route_id LEFT JOIN stops s ON s.id = u.stop_id
      WHERE u.id = ? AND u.role = 'student'`,
    id,
  );
  if (!s) throw notFound('Student not found');
  return s;
}

/**
 * Create a student account. With `password` the office hands the student a first password (checked like any other); without
 * one the account gets an unusable random password and the caller emails a link to choose one.
 */
export async function createStudent(db, b, actor) {
  const who = await identity(db, b);
  const place = await routeStopFrom(db, b);
  const password = b.password == null || b.password === '' ? null : b.password;
  if (password != null) checkPasswordStrength(password);
  const hash = hashPassword(password ?? crypto.randomBytes(24).toString('base64url'));
  const id = (
    await insertRow(db, 'users', {
      role: 'student',
      email: who.email,
      name: who.name,
      password_hash: hash,
      student_no: who.student_no,
      route_id: place.route_id,
      stop_id: place.stop_id,
    })
  ).id;
  await audit(db, { actor, action: 'student.create', entity: 'user', id, detail: who.email });
  return { student: await getStudent(db, id), hasPassword: password != null };
}

/** Correct a student's details. When the office changes their bus, the student is told in the app. */
export async function updateStudent(db, id, b, actor) {
  const cur = await db.get("SELECT * FROM users WHERE id = ? AND role = 'student'", id);
  if (!cur) throw notFound('Student not found');
  const who = await identity(db, b, cur);
  const place = await routeStopFrom(db, b, cur);
  await db.run(
    'UPDATE users SET name = ?, email = ?, student_no = ?, route_id = ?, stop_id = ? WHERE id = ?',
    who.name,
    who.email,
    who.student_no,
    place.route_id,
    place.stop_id,
    id,
  );
  const changed = ['name', 'email', 'student_no']
    .filter((k) => who[k] !== cur[k])
    .concat(['route_id', 'stop_id'].filter((k) => place[k] !== cur[k]));
  if (changed.length)
    await audit(db, { actor, action: 'student.update', entity: 'user', id, detail: changed.join(', ') });
  if (place.route_id !== cur.route_id || place.stop_id !== cur.stop_id) {
    const s = await getStudent(db, id);
    await notify(db, id, {
      kind: 'update',
      key: `office-route:${id}:${Date.now()}`,
      title: 'The transport office updated your bus',
      body: s.route_code
        ? `Your route is now ${s.route_code}${s.stop_name ? `, collection point ${s.stop_name}` : ''}. Check Home for your next bus.`
        : 'You have no route at the moment. Choose one in My settings.',
    });
  }
  return getStudent(db, id);
}

/**
 * A student who has left. Their sessions stop working at once, they cannot sign in or reset their password, and every seat they
 * hold on a trip that has not left yet is released for other students. Returns how many seats were released.
 */
export async function deactivateStudent(db, id, actor) {
  return db.tx(async () => {
    const cur = await db.get("SELECT * FROM users WHERE id = ? AND role = 'student' FOR UPDATE", id);
    if (!cur) throw notFound('Student not found');
    if (!cur.active) throw conflict('This student is already deactivated', 'already_inactive');
    // session_version + 1: reactivating the account later must not bring back the cookies it had before (migration 413)
    await db.run('UPDATE users SET active = 0, session_version = session_version + 1 WHERE id = ?', id);
    const freed = await db.run(
      `UPDATE reservations SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'admin', note = COALESCE(note, 'Account deactivated')
        WHERE user_id = ? AND status = 'confirmed'
          AND trip_id IN (SELECT id FROM trips WHERE status IN ('scheduled','preparing'))`,
      nowIso(),
      id,
    );
    await audit(db, {
      actor,
      action: 'student.deactivate',
      entity: 'user',
      id,
      detail: freed.changes ? `${freed.changes} seat(s) released` : null,
    });
    return { student: await getStudent(db, id), released_seats: freed.changes };
  });
}

export async function reactivateStudent(db, id, actor) {
  const cur = await db.get("SELECT * FROM users WHERE id = ? AND role = 'student'", id);
  if (!cur) throw notFound('Student not found');
  if (cur.active) throw conflict('This student is already active', 'already_active');
  await db.run('UPDATE users SET active = 1, failed_logins = 0, locked_until = NULL WHERE id = ?', id);
  await audit(db, { actor, action: 'student.reactivate', entity: 'user', id });
  return getStudent(db, id);
}

/** Lift the "too many failed attempts" lock for a student who is locked out (they keep their password). */
export async function unlockStudent(db, id, actor) {
  const cur = await db.get("SELECT * FROM users WHERE id = ? AND role = 'student'", id);
  if (!cur) throw notFound('Student not found');
  await db.run('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', id);
  await audit(db, { actor, action: 'student.unlock', entity: 'user', id });
  return getStudent(db, id);
}
