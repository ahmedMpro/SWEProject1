import { Router } from 'express';
import { unsubscribePage, sendEmail } from '../services/mailer.js';
import { routeCatalog, liveBoard, activeUpdates } from '../services/board.js';
import { checkPasswordStrength } from '../services/auth.js';
import { requestPasswordReset, resetPassword, roleOfResetToken } from '../services/passwordReset.js';
import { bad } from '../util.js';
import { simulatedDataActive } from '../services/simulator.js';
import { limiter, AUTH_WINDOW_MS } from '../middleware/rate-limit.js';

/** Reset requests one address may make per AUTH_WINDOW_MS on the older public endpoints. */
const PASSWORD_RESETS_PER_WINDOW = 10;

export function publicRoutes(db) {
  const r = Router();
  const passwordLimiter = limiter({
    windowMs: AUTH_WINDOW_MS,
    limit: PASSWORD_RESETS_PER_WINDOW,
    message: 'Too many password reset attempts. Try again later.',
  });
  r.get('/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
  // The older reset endpoints (kept: same requests and answers as before). The app's pages use /api/<role>/auth/forgot-password
  // and /reset-password; these two share the same token table, so they now go through the same service (services/passwordReset.js)
  // and obey the same rules: per-account hourly limit, role and active checks, one-time token under a row lock, lockout cleared,
  // every old session ended (Final Phase II audit, 6.7 / 6.9). Before, they skipped all of that.
  r.post('/public/forgot-password', passwordLimiter, async (req, res) => {
    const email = String(req.body?.email ?? '')
      .trim()
      .toLowerCase();
    const user = email ? await db.get('SELECT role FROM users WHERE lower(email) = ? AND active = 1', email) : null;
    if (user) await requestPasswordReset(db, user.role, email);
    // Deliberately the same response for known and unknown emails.
    res.json({ ok: true, message: 'If an account exists for this email, a password reset link has been sent.' });
  });
  r.post('/public/reset-password', passwordLimiter, async (req, res) => {
    const token = String(req.body?.token ?? '');
    const password = req.body?.password;
    if (!token) throw bad('Reset link is missing');
    checkPasswordStrength(password);
    const role = await roleOfResetToken(db, token);
    if (!role) throw bad('This reset link is invalid or has expired');
    const user = await resetPassword(db, role, token, password);
    await sendEmail(db, {
      userId: user.id,
      subject: 'Your Campus in Motion password changed',
      text: `Hello ${user.name || ''},\n\nYour password was changed successfully. If this was not you, contact the campus administrator immediately.`,
      key: `password-changed:${user.id}:${Date.now()}`,
    });
    res.json({ ok: true, message: 'Password updated successfully' });
  });
  r.get('/public/overview', async (_req, res) => {
    const board = await liveBoard(db);
    res.json({
      data_mode: (await simulatedDataActive(db)) ? 'demo' : 'live', // 'demo' while the Campus Simulator feeds any bus
      buses_total: (await db.get("SELECT COUNT(*) AS c FROM buses WHERE status != 'out_of_service'")).c,
      routes_active: (await db.get('SELECT COUNT(*) AS c FROM routes WHERE active = 1')).c,
      stops_total: (await db.get('SELECT COUNT(*) AS c FROM stops WHERE is_campus = 0 AND active = 1')).c,
      trips_live: board.filter((t) => t.status === 'departed').length,
      trips_waiting: board.filter((t) => t.status !== 'departed').length,
      updates: (await activeUpdates(db)).length,
    });
  });
  // Public view of today's board: drivers are omitted, everything else is already visible on the landing page.
  r.get('/public/live', async (_req, res) => {
    const trips = (await liveBoard(db)).map(({ driver, ...t }) => t);
    res.json({ trips, server_time: new Date().toISOString() });
  });
  // Email unsubscribe: signed token, no login. Idempotent.
  r.get('/public/unsubscribe', async (req, res) => {
    const out = await unsubscribePage(db, req.query.token);
    res.status(out.status).type('html').send(out.html);
  });
  r.get('/public/catalog', async (_req, res) => {
    res.json(await routeCatalog(db));
  });
  // Weekly timetable (OFFL): the planned departures from the active schedules, grouped per route, direction and time.
  // No live data, no bus or driver details. The service worker keeps a copy so it can be read offline.
  r.get('/public/timetable', async (_req, res) => {
    const routes = await db.all('SELECT id, code, name, area FROM routes WHERE active = 1 ORDER BY code');
    const stops = await db.all(
      `SELECT rs.route_id, rs.seq, s.id, s.name FROM route_stops rs JOIN stops s ON s.id = rs.stop_id JOIN routes r ON r.id = rs.route_id
       WHERE r.active = 1 ORDER BY rs.route_id, rs.seq`,
    );
    const rows = await db.all(
      `SELECT s.route_id, s.direction, s.depart_time, s.days FROM schedules s JOIN routes r ON r.id = s.route_id
       WHERE s.active = 1 AND r.active = 1 ORDER BY s.route_id, s.depart_time`,
    );
    const slots = new Map();
    for (const x of rows) {
      const direction = x.direction ?? (x.depart_time < '12:00' ? 'to_campus' : 'from_campus');
      const key = `${x.route_id}|${direction}|${x.depart_time}`;
      const slot = slots.get(key) ?? { route_id: x.route_id, direction, time: x.depart_time, days: {} };
      for (const d of String(x.days || '')
        .split(',')
        .filter(Boolean))
        slot.days[d] = (slot.days[d] ?? 0) + 1; // buses per day
      slots.set(key, slot);
    }
    const order = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    res.json({
      kind: 'weekly_timetable',
      generated_at: new Date().toISOString(),
      routes: routes.map((rt) => ({
        ...rt,
        stops: stops.filter((s) => s.route_id === rt.id).map(({ id, name, seq }) => ({ id, name, seq })),
      })),
      departures: [...slots.values()].map((s) => ({
        ...s,
        days: order.filter((d) => s.days[d]),
        buses_by_day: s.days,
      })),
    });
  });
  return r;
}
