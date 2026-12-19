// Driver view API (M2, DRV). Mounted once in app.js: app.use('/api/driver', driverRoutes(db)).
// A driver has their OWN login (username/password_hash on the drivers row, migration 404) and cookie (cm_driver). It cannot open a student or admin page, and a student or
// admin session cannot call these endpoints. The phone's GPS goes through the bus device key (routes/gps.js), not through this login.
//   POST /auth/login | POST /auth/logout | GET /auth/me | GET /auth/session (200 { driver: null } when signed out)
//   GET  /trips                        today's trips of this driver, with the actions the state machine allows right now
//   POST /trips/:id/start|depart|complete|unprepare   (unprepare: preparing -> scheduled, "not leaving yet")
//   GET|PUT|DELETE /admin/drivers[/:id/login]   (admin cookie) set / remove a driver's sign-in
import { Router } from 'express';
import { requireRole, accountGuard } from '../middleware/auth.js';
import { bad, conflict, notFound, int, str, ymd, nowIso, localHhmm, unauthorized } from '../util.js';
import {
  hashPassword,
  checkPasswordStrength,
  cookieOptions,
  checkCredentials,
  signSession,
  verifySessionToken,
  currentAccount,
  revokeSession,
} from '../services/auth.js';
import { audit } from '../services/audit.js';
import { authLimits, DRIVER_COOKIE } from '../middleware/rate-limit.js';
import {
  setTripStatus,
  allowedActions,
  TRIP_ACTIONS,
  openTripOfBus,
  openTripOfDriver,
  busyWith,
} from '../services/transit.js';

export { DRIVER_COOKIE };
const USERNAME = /^[a-z0-9._-]+$/;
const USERNAME_LENGTH = { min: 3, max: 40 };

const NEXT = TRIP_ACTIONS;

// What a trip allows right now lives with the trip state machine (services/transit.js); re-exported for existing callers.
export { allowedActions };

/** The signed-in driver from the driver cookie, re-checked in the database (active, still has a sign-in, session version). */
async function driverFromCookie(db, req) {
  const payload = await verifySessionToken(db, req.cookies?.[DRIVER_COOKIE], 'driver');
  const d = await db.get(
    'SELECT id, name, phone, username, session_version FROM drivers WHERE id = ? AND active = 1 AND password_hash IS NOT NULL',
    payload.sub,
  );
  return currentAccount(payload, d);
}

// GET /auth/session calls this guard directly with its own `next`, outside Express (accountGuard keeps its own try/catch).
const requireDriver = (db) => accountGuard((req) => driverFromCookie(db, req), { key: 'driver' });

/**
 * Replace Conditional with Polymorphism: what each driver action requires of the trip's current status (the same action
 * twice, a double tap or a retry after a lost response, never gets here: it is not an error). Each guard throws the 409
 * the driver screen shows, or returns nothing when the action may go ahead.
 */
const finishedOr = (t, departedMessage) =>
  t.status === 'departed'
    ? conflict(departedMessage, 'trip_already_started')
    : conflict('This trip is finished', 'trip_finished');
const ACTION_GUARDS = {
  start(t) {
    if (t.status !== 'scheduled') throw finishedOr(t, 'This trip has already left');
  },
  depart(t) {
    if (!['scheduled', 'preparing'].includes(t.status)) throw conflict('This trip is finished', 'trip_finished');
  },
  complete(t) {
    if (t.status === 'departed') return;
    throw t.status === 'cancelled'
      ? conflict('This trip was cancelled', 'trip_finished')
      : conflict('This trip has not started yet', 'trip_not_started');
  },
  unprepare(t) {
    if (t.status !== 'preparing') throw finishedOr(t, 'This trip has already left');
  },
};
/** Actions a driver may still take on an out-of-service bus: finishing the trip, or undoing "preparing". */
const ALLOWED_OUT_OF_SERVICE = ['complete', 'unprepare'];

const mine = (driverId) => ({
  sql: '(t.driver_id = ? OR (t.driver_id IS NULL AND b.driver_id = ?))',
  args: [driverId, driverId],
});

async function tripRow(db, tripId, driverId) {
  const m = mine(driverId);
  return db.get(
    `SELECT t.*, b.number AS bus_number, b.status AS bus_status FROM trips t JOIN buses b ON b.id = t.bus_id WHERE t.id = ? AND ${m.sql}`,
    tripId,
    ...m.args,
  );
}

async function view(db, t, driverId) {
  const [route, busy, fix, key, mineOpen] = await Promise.all([
    db.get('SELECT code, name FROM routes WHERE id = ?', t.route_id),
    openTripOfBus(db, t.bus_id, t.id), // another trip of this bus that is preparing or on the road
    db.get('SELECT ts FROM bus_positions WHERE bus_id = ?', t.bus_id),
    db.get('SELECT 1 AS x FROM bus_device_keys WHERE bus_id = ? AND revoked_at IS NULL', t.bus_id),
    driverId != null && t.status === 'scheduled' ? openTripOfDriver(db, driverId, t.id) : null, // this driver is busy with another bus
  ]);
  let { actions, blocked } = allowedActions(t, { status: t.bus_status }, Boolean(busy));
  // 6.2: the same rule setTripStatus enforces, shown before the button is pressed (like bus_busy)
  if (mineOpen && !blocked) {
    actions = [];
    blocked = 'driver_busy';
  }
  return {
    id: t.id,
    status: t.status,
    direction: t.direction,
    service_date: t.service_date,
    scheduled_departure: t.scheduled_departure,
    delay_minutes: t.delay_minutes,
    actual_departure: t.actual_departure,
    completed_at: t.completed_at,
    route,
    bus: { id: t.bus_id, number: t.bus_number },
    actions,
    blocked: blocked ?? null,
    busy_with:
      busyWith(busy, t.id) ??
      (mineOpen
        ? {
            id: mineOpen.id,
            status: mineOpen.status,
            time: localHhmm(mineOpen.scheduled_departure),
            bus: mineOpen.number,
          }
        : null),
    gps: { has_device_key: Boolean(key), last_fix_ts: fix ? new Date(fix.ts).toISOString() : null },
  };
}

export function driverRoutes(db) {
  const r = Router();
  const driver = requireDriver(db);
  const admin = requireRole(db, 'admin');

  // ---------------------------------------------------------------- driver session
  // Per driver account (username), counting refused attempts only; plus the shared per-IP ceiling. Separate counters from
  // the student and admin sign-ins.
  r.post('/auth/login', authLimits('driver', { field: 'username', failedOnly: true }), async (req, res) => {
    const invalid = unauthorized('Invalid username or password');
    const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    const password = req.body?.password;
    if (!username || typeof password !== 'string') throw invalid;
    const account = await db.get(
      'SELECT * FROM drivers WHERE lower(username) = ? AND password_hash IS NOT NULL',
      username,
    );
    // the same lockout and counters as students and admins (services/auth.js)
    const c = await checkCredentials(db, { table: 'drivers', account, password, invalid, lastLogin: true });
    res.cookie(DRIVER_COOKIE, signSession(c.id, 'driver', c.session_version), cookieOptions());
    res.json({ driver: { id: c.id, name: c.name, username: c.username } });
  });
  r.post('/auth/logout', async (req, res) => {
    await revokeSession(db, req.cookies?.[DRIVER_COOKIE], 'driver', 'drivers');
    res.clearCookie(DRIVER_COOKIE, { ...cookieOptions(), maxAge: undefined });
    res.json({ ok: true });
  });
  const me = (req, res) =>
    res.json({ driver: { id: req.driver.id, name: req.driver.name, username: req.driver.username } });
  r.get('/auth/me', driver, me);
  // The signed-out probe the driver app opens with (same idea as student/admin /auth/session, A2-N24): 200 { driver: null }
  // instead of a 401, so a signed-out phone's console stays clean. A wrong, expired or other-role cookie is also just null.
  r.get('/auth/session', (req, res, next) =>
    driver(req, res, (err) => {
      if (!err) return me(req, res);
      if (err.status === 401 || err.status === 403) return res.json({ driver: null });
      return next(err);
    }),
  );

  // ---------------------------------------------------------------- trips
  r.get('/trips', driver, async (req, res) => {
    const m = mine(req.driver.id);
    const rows = await db.all(
      `SELECT t.*, b.number AS bus_number, b.status AS bus_status FROM trips t JOIN buses b ON b.id = t.bus_id
       WHERE t.service_date = ? AND ${m.sql} ORDER BY t.scheduled_departure, t.id`,
      ymd(),
      ...m.args,
    );
    res.json({
      trips: await Promise.all(rows.map((t) => view(db, t, req.driver.id))),
      server_time: nowIso(),
    });
  });

  r.post('/trips/:id/:action', driver, async (req, res) => {
    const next = Object.hasOwn(NEXT, req.params.action) ? NEXT[req.params.action] : null;
    if (!next) throw notFound('Unknown action');
    const id = int(req.params.id, 'id');
    const t = await tripRow(db, id, req.driver.id);
    if (!t) throw notFound('Trip not found'); // a trip that is not yours looks exactly like one that does not exist
    if (t.service_date !== ymd()) throw conflict("Only today's trips can be changed", 'not_today');
    const action = req.params.action;
    if (t.status !== next) {
      ACTION_GUARDS[action](t);
      if (t.bus_status === 'out_of_service' && !ALLOWED_OUT_OF_SERVICE.includes(action))
        throw conflict('This bus is out of service', 'out_of_service');
      await setTripStatus(db, id, next, null); // null actor: the state machine and its events run as for an admin, the audit line below names the driver
      await audit(db, {
        actor: { id: null, name: `Driver ${req.driver.name}` },
        action: `driver.trip.${action}`,
        entity: 'trip',
        id,
        detail: `Bus ${t.bus_number}`,
      });
    }
    res.json({ trip: await view(db, await tripRow(db, id, req.driver.id), req.driver.id) });
  });

  // ---------------------------------------------------------------- admin: who can sign in
  r.get('/admin/drivers', admin, async (_req, res) => {
    res.json({
      drivers: await db.all(
        `SELECT id, name, phone, active, username, last_login_at, (password_hash IS NOT NULL) AS has_login FROM drivers ORDER BY name`,
      ),
    });
  });
  r.put('/admin/drivers/:id/login', admin, async (req, res) => {
    const id = int(req.params.id, 'id');
    const d = await db.get('SELECT id, name FROM drivers WHERE id = ?', id);
    if (!d) throw notFound('Driver not found');
    const username = str(req.body?.username, 'Username', USERNAME_LENGTH).toLowerCase();
    if (!USERNAME.test(username)) throw bad('Username may only contain letters, numbers, dots, dashes and underscores');
    checkPasswordStrength(req.body?.password);
    if (await db.get('SELECT 1 AS x FROM drivers WHERE lower(username) = ? AND id <> ?', username, id))
      throw conflict('That username is already taken', 'username_taken');
    await db.run(
      `UPDATE drivers SET username = ?, password_hash = ?, failed_logins = 0, locked_until = NULL, login_updated_at = now(),
         session_version = session_version + 1,
         login_created_by = CASE WHEN password_hash IS NULL THEN ? ELSE login_created_by END,
         login_created_at = CASE WHEN password_hash IS NULL THEN now() ELSE login_created_at END
       WHERE id = ?`,
      username,
      hashPassword(req.body.password),
      req.user.id,
      id,
    );
    await audit(db, { actor: req.user, action: 'driver.login.set', entity: 'driver', id, detail: d.name });
    res.json({ ok: true, username });
  });
  r.delete('/admin/drivers/:id/login', admin, async (req, res) => {
    const id = int(req.params.id, 'id');
    const out = await db.run(
      `UPDATE drivers SET username = NULL, password_hash = NULL, failed_logins = 0, locked_until = NULL, last_login_at = NULL,
         login_created_by = NULL, login_created_at = NULL, login_updated_at = now(), session_version = session_version + 1
       WHERE id = ? AND password_hash IS NOT NULL`,
      id,
    );
    if (!out.changes) throw notFound('This driver has no sign-in');
    await audit(db, { actor: req.user, action: 'driver.login.remove', entity: 'driver', id, detail: null });
    res.json({ ok: true });
  });
  return r;
}
