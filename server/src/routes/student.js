import { Router } from 'express';
import { limiter, PER_MINUTE, PER_HOUR } from '../middleware/rate-limit.js';
import { publicUser, checkPasswordStrength, hashPassword, issue } from '../services/auth.js';
import { requireRole } from '../middleware/auth.js';
import { publicAuthRoutes, signedInAuthRoutes } from './accountAuth.js';
import { notificationRoutes } from './notifications.js';
import { checkRouteStop } from '../services/students.js';
import {
  bad,
  conflict,
  notFound,
  str,
  int,
  num,
  oneOf,
  bool,
  tooManyRequests,
  nowIso,
  patched,
  clockTime,
  base64Upload,
  LAT_RANGE,
  LNG_RANGE,
} from '../util.js';
import { insertRow, updateRow } from '../db/rows.js';
import { haversine, validCoord, WALK_M_PER_MIN } from '../geo.js';
import { liveBoard, bookableTrips, activeUpdates, routeCatalog, nextDepartureOnRoute } from '../services/board.js';
import { tripView } from '../services/transit.js';
import { recordEtaSamples } from '../services/predict.js';
import { reserve, cancelReservation } from '../services/reservations.js';
import { unreadCount } from '../services/notifier.js';
import { chatReply } from '../services/chat.js';
import { mailProvider, sendEmail } from '../services/mailer.js';
import { parseErrands, buildPlan, savePlan, listPlans } from '../services/errands.js';
import { normalise, placeView, resolveCustomPlace } from '../services/places.js';
import { wording } from '../services/wording.js';
import { suggestionsFor } from '../services/habits.js';
import { previewReminder } from '../services/reminders.js';
import { DAY_KEYS, validateRows, parseTimetableFile, classesFor } from '../services/classes.js';
import { aiEnabled } from '../services/llm.js';
import { attachThreads, studentReply, studentResolve } from '../services/issueThread.js';

const MAX_FAVORITES = 10;
const LEAD_MINUTES = [30, 45, 60, 90];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** How many collection points "nearest to me" lists. */
const NEAREST_STOPS = 5;
/** How many rows the student's own lists (reservations, history, reports, places) return. */
const RECENT_ROWS = 100;
const ROUTE_SERVICE_ROWS = 50;
const PLACE_RESULTS = 100;
/** Issue reports one student may send per hour. */
const ISSUE_REPORTS_PER_HOUR = 10;
/** The chat keeps the last CHAT_TURNS messages, each cut to CHAT_MESSAGE_MAX characters. */
const CHAT_TURNS = 10;
const CHAT_MESSAGE_MAX = 1000;
const ISSUE_CATEGORIES = ['bus', 'collection_point', 'route', 'service', 'other'];
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const CROWD_WORDS = { low: 'quiet', medium: 'busy', high: 'very busy' };
const VERDICT_SUMMARY = {
  feasible: 'you can finish in time even in the worst case',
  tight: 'it is possible but tight',
  not_feasible: 'even the best case misses the deadline',
  no_deadline: 'no deadline was set',
  unknown: 'some travel times cannot be estimated',
};

const langOf = (q) => (q === 'en' ? 'en' : 'ar');
const minutesOf = (seconds) => Math.round(seconds / 60);
/** How a stop's learned arrival compares with the GPS-only estimate, in words for the AI wording facts. */
function comparedWithGps(factor) {
  if (factor > 1) return 'this stop is usually slower than GPS suggests';
  if (factor < 1) return 'this stop is usually faster than GPS suggests';
  return 'about the same as GPS suggests';
}

export function studentRoutes(db) {
  const r = Router();

  const me = async (req, res) =>
    res.json({
      user: publicUser(req.user),
      unread: await unreadCount(db, req.user.id),
      mail: { provider: mailProvider() },
    });
  // ---- auth (student only): login, logout, forgotten password, session probe (routes/accountAuth.js) ----
  const authLimiter = publicAuthRoutes(r, db, 'student', { me });
  r.post('/auth/register', authLimiter, async (req, res) => {
    const name = str(req.body?.name, 'Name', { max: 80 });
    const email = str(req.body?.email, 'Email', { max: 120 }).toLowerCase();
    if (!EMAIL.test(email)) throw bad('Enter a valid email address');
    const student_no = str(req.body?.student_no, 'Student number', { max: 30, optional: true });
    checkPasswordStrength(req.body?.password);
    if (await db.get('SELECT id FROM users WHERE email = ?', email))
      throw conflict('An account with this email already exists');
    const { id } = await insertRow(db, 'users', {
      role: 'student',
      email,
      name,
      password_hash: hashPassword(req.body.password),
      student_no,
    });
    const user = await db.get('SELECT * FROM users WHERE id = ?', id);
    issue(res, user);
    await sendEmail(db, {
      userId: user.id,
      subject: 'Welcome to Campus in Motion',
      text: `Hello ${user.name || ''},\n\nYour student account has been created. You can now reserve seats and manage bus alerts.`,
      key: `welcome:${user.id}`,
    });
    res.status(201).json({ user: publicUser(user) });
  });

  r.use(requireRole(db, 'student'));
  signedInAuthRoutes(r, db, 'student', { me });

  // ---- profile / preferences ----
  r.put('/profile', async (req, res) => {
    const b = req.body ?? {};
    const cur = req.user;
    const name = str(b.name ?? cur.name, 'Name', { max: 80 });
    const route_id = patched(b, cur, 'route_id', (v) => int(v, 'Route', { optional: true }));
    const chosenStop = patched(b, cur, 'stop_id', (v) => int(v, 'Collection point', { optional: true }));
    const stop_id = route_id == null ? null : chosenStop;
    // QA-BR006: keeping the route you are already on is allowed even after it was switched off, so the rest of the settings
    // page still saves; choosing a NEW inactive route is not. The office uses the same rule when it edits a student (A2-GAP1).
    await checkRouteStop(db, route_id, stop_id, { currentRouteId: cur.route_id });
    const flag = (k) => patched(b, cur, k, (v) => bool(v, k));
    await updateRow(db, 'users', cur.id, {
      name,
      route_id,
      stop_id,
      walk_minutes: patched(b, cur, 'walk_minutes', (v) => int(v, 'Walking time', { min: 0, max: 120 })),
      notif_eta: flag('notif_eta'),
      notif_departure: flag('notif_departure'),
      notif_updates: flag('notif_updates'),
      email_reminders: flag('email_reminders'),
      email_lead_minutes: patched(b, cur, 'email_lead_minutes', (v) =>
        oneOf(Number(v), 'Email lead time', LEAD_MINUTES),
      ),
      email_days: patched(b, cur, 'email_days', reminderDays),
      lang: patched(b, cur, 'lang', (v) => oneOf(v, 'Language', ['ar', 'en'])),
      suggestions: flag('suggestions'),
    });
    res.json({ user: publicUser(await db.get('SELECT * FROM users WHERE id = ?', cur.id)) });
  });

  // ---- favourites (several route + collection point pairs) ----
  const favSql = `SELECT f.id, f.route_id, f.stop_id, f.label, r.code AS route_code, r.name AS route_name, s.name AS stop_name
                  FROM favorites f JOIN routes r ON r.id = f.route_id JOIN stops s ON s.id = f.stop_id WHERE f.user_id = ?`;
  const favoriteLabel = (v) => str(v, 'Label', { max: 40, optional: true }) || null;
  r.get('/favorites', async (req, res) =>
    res.json({ favorites: await db.all(`${favSql} ORDER BY f.id`, req.user.id), max: MAX_FAVORITES }),
  );
  r.post('/favorites', async (req, res) => {
    const b = req.body ?? {};
    const route_id = int(b.route_id, 'Route');
    const stop_id = int(b.stop_id, 'Collection point');
    const label = favoriteLabel(b.label);
    if (!(await db.get('SELECT id FROM routes WHERE id = ? AND active = 1', route_id)))
      throw bad('Route not found or inactive');
    if (!(await db.get('SELECT 1 AS x FROM route_stops WHERE route_id = ? AND stop_id = ?', route_id, stop_id)))
      throw bad('That collection point is not on the selected route');
    if (
      await db.get(
        'SELECT id FROM favorites WHERE user_id = ? AND route_id = ? AND stop_id = ?',
        req.user.id,
        route_id,
        stop_id,
      )
    )
      throw conflict('Already in your favourites');
    if ((await db.get('SELECT COUNT(*) AS c FROM favorites WHERE user_id = ?', req.user.id)).c >= MAX_FAVORITES)
      throw conflict(`You can save up to ${MAX_FAVORITES} favourites`);
    const { id } = await insertRow(db, 'favorites', { user_id: req.user.id, route_id, stop_id, label });
    res.status(201).json({ favorite: await db.get(`${favSql} AND f.id = ?`, req.user.id, id) });
  });
  r.patch('/favorites/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    if (!(await db.get('SELECT id FROM favorites WHERE id = ? AND user_id = ?', id, req.user.id)))
      throw notFound('Favourite not found');
    await db.run('UPDATE favorites SET label = ? WHERE id = ?', favoriteLabel(req.body?.label), id);
    res.json({ favorite: await db.get(`${favSql} AND f.id = ?`, req.user.id, id) });
  });
  r.delete('/favorites/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    if (!(await db.run('DELETE FROM favorites WHERE id = ? AND user_id = ?', id, req.user.id)).changes)
      throw notFound('Favourite not found');
    res.json({ ok: true });
  });

  // ---- routes, collection points, nearest ----
  r.get('/catalog', async (_req, res) => res.json(await routeCatalog(db)));
  r.get('/stops/nearest', async (req, res) => {
    const lat = num(req.query.lat, 'lat', LAT_RANGE);
    const lng = num(req.query.lng, 'lng', LNG_RANGE);
    if (!validCoord(lat, lng)) throw bad('Invalid location');
    const rows = await db.all(
      `SELECT s.id, s.name, s.lat, s.lng, r.id AS route_id, r.code AS route_code, r.name AS route_name
       FROM route_stops rs JOIN stops s ON s.id = rs.stop_id JOIN routes r ON r.id = rs.route_id
       WHERE r.active = 1 AND s.active = 1`,
    );
    const out = rows
      .map((s) => {
        const meters = haversine({ lat, lng }, s);
        return {
          ...s,
          distance_m: Math.round(meters),
          walk_minutes: Math.max(1, Math.round(meters / WALK_M_PER_MIN)),
        };
      })
      .sort((a, b) => a.distance_m - b.distance_m)
      .slice(0, NEAREST_STOPS);
    res.json({ stops: out });
  });

  // ---- live data ----
  r.get('/live', async (req, res) => {
    const trips = await liveBoard(db);
    await recordEtaSamples(db, trips);
    // The board only holds buses moving or leaving soon. When the student's route has none, say when the next one is
    // instead of a dead end ("no bus"): the next scheduled departure on their route in the coming week, from the timetable.
    const my_next =
      req.user.route_id && !trips.some((t) => t.route?.id === req.user.route_id)
        ? await nextDepartureOnRoute(db, req.user.route_id)
        : null;
    res.json({ trips, my_next, updates: await activeUpdates(db), server_time: nowIso() });
  });
  r.get('/trips/:id', async (req, res) => {
    const v = await tripView(db, int(req.params.id, 'id'));
    if (!v) throw notFound('Trip not found');
    await recordEtaSamples(db, [v]);
    res.json({ trip: v, server_time: nowIso() });
  });
  r.get('/my-trip', async (req, res) => {
    const u = req.user;
    if (!u.route_id) return res.json({ trip: null, reason: 'no_route' });
    const board = (await liveBoard(db)).filter((t) => t.route?.id === u.route_id);
    const trip = board[0] ?? null;
    if (trip) await recordEtaSamples(db, [trip]);
    res.json({
      trip,
      my_stop_id: u.stop_id,
      updates: await activeUpdates(db, u.route_id),
      server_time: nowIso(),
    });
  });
  r.get('/updates', async (req, res) =>
    res.json({ updates: await activeUpdates(db, req.query.all ? null : req.user.route_id) }),
  );

  // ---- reservations ----
  r.get('/bookable', async (req, res) => {
    const trips = await bookableTrips(db);
    const mine = (
      await db.all("SELECT trip_id FROM reservations WHERE user_id = ? AND status='confirmed'", req.user.id)
    ).map((x) => x.trip_id);
    res.json({
      trips: trips.map((t) => ({
        ...t,
        outside_route: t.route.id !== req.user.route_id,
        reserved_by_me: mine.includes(t.id),
      })),
    });
  });
  r.post('/reservations', async (req, res) => {
    const tripId = int(req.body?.trip_id, 'Trip');
    const stopId = int(req.body?.stop_id, 'Collection point', { optional: true });
    const row = await reserve(db, { user: req.user, tripId, stopId });
    res.status(201).json({ reservation: row, trip: await tripView(db, tripId) });
  });
  r.get('/reservations', async (req, res) => {
    const rows = await db.all(
      `SELECT rs.*, t.scheduled_departure, t.status AS trip_status, t.delay_minutes, b.number AS bus_number, r.name AS route_name, r.code AS route_code, s.name AS stop_name
       FROM reservations rs JOIN trips t ON t.id = rs.trip_id JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id
       LEFT JOIN stops s ON s.id = rs.stop_id WHERE rs.user_id = ? ORDER BY t.scheduled_departure DESC LIMIT ?`,
      req.user.id,
      RECENT_ROWS,
    );
    res.json({ reservations: rows });
  });
  r.delete('/reservations/:id', async (req, res) => {
    const row = await cancelReservation(db, int(req.params.id, 'id'), { user: req.user });
    res.json({ reservation: row });
  });

  // ---- notifications (routes/notifications.js) ----
  notificationRoutes(r, db);

  // ---- trip history ----
  r.get('/history', async (req, res) => {
    const reservations = await db.all(
      `SELECT rs.id, rs.status, rs.outside_route, rs.created_at, t.scheduled_departure, t.actual_departure, t.completed_at, t.status AS trip_status,
              b.number AS bus_number, r.code AS route_code, r.name AS route_name, s.name AS stop_name
       FROM reservations rs JOIN trips t ON t.id = rs.trip_id JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id
       LEFT JOIN stops s ON s.id = rs.stop_id WHERE rs.user_id = ? ORDER BY t.scheduled_departure DESC LIMIT ?`,
      req.user.id,
      RECENT_ROWS,
    );
    const service = req.user.route_id
      ? await db.all(
          `SELECT t.id, t.status, t.scheduled_departure, t.actual_departure, t.completed_at, t.delay_minutes, b.number AS bus_number, r.name AS route_name
       FROM trips t JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id
       WHERE t.route_id = ? AND t.status IN ('completed','cancelled') ORDER BY t.scheduled_departure DESC LIMIT ?`,
          req.user.route_id,
          ROUTE_SERVICE_ROWS,
        )
      : [];
    res.json({ reservations, route_service: service });
  });

  // ---- class timetable (SCH) ----
  const parseLimiter = limiter({
    windowMs: PER_HOUR,
    limit: 10,
    message: 'You have read too many timetable files this hour. Enter the classes manually or try later.',
  });
  r.get('/schedule', async (req, res) => res.json({ classes: await classesFor(db, req.user.id) }));
  r.put('/schedule', async (req, res) => {
    const rows = validateRows(req.body?.classes);
    await db.tx(async () => {
      await db.run('DELETE FROM class_sessions WHERE user_id = ?', req.user.id);
      for (const c of rows)
        await insertRow(db, 'class_sessions', {
          user_id: req.user.id,
          title: c.title,
          day: c.day,
          start: c.start,
          end: c.end,
          location_text: c.location_text,
          source: c.source,
        });
    });
    res.json({ classes: await classesFor(db, req.user.id) });
  });
  r.delete('/schedule', async (req, res) => {
    await db.run('DELETE FROM class_sessions WHERE user_id = ?', req.user.id);
    res.json({ ok: true });
  });
  // The uploaded file is processed in memory only: it is never stored or logged.
  r.post('/schedule/parse', parseLimiter, async (req, res) => {
    const mediaType = oneOf(req.body?.media_type, 'File type', ['image/png', 'image/jpeg', 'application/pdf']);
    const data = base64Upload(req.body?.data_base64);
    if (!aiEnabled()) throw conflict('AI is not enabled on this server. Enter your classes manually.', 'ai_disabled');
    res.json(await parseTimetableFile({ mediaType, base64: data }));
  });

  // ---- AI-written explanations: the model writes the sentence, code supplies every number ----
  const explainLimiter = limiter({ windowMs: PER_MINUTE, limit: 30, message: 'Too many requests. Wait a moment.' });
  r.get('/eta/explain', explainLimiter, async (req, res) => {
    const v = await tripView(db, int(req.query.trip_id, 'trip_id'));
    if (!v) throw notFound('Trip not found');
    const eta = v.stops.find((s) => s.id === int(req.query.stop_id, 'stop_id'))?.eta;
    if (!eta?.predicted) return res.json({ sentence: null, ai: false });
    const p = eta.predicted;
    res.json(
      await wording({
        kind: 'why the predicted arrival differs from the GPS-only time',
        lang: langOf(req.query.lang),
        facts: {
          gps_only_minutes: minutesOf(eta.seconds),
          predicted_minutes: minutesOf(p.seconds),
          percent_difference: Math.round(Math.abs(p.factor - 1) * 100),
          direction: comparedWithGps(p.factor),
          earlier_trips: p.samples,
        },
      }),
    );
  });
  r.get('/trips/:id/crowd-explain', explainLimiter, async (req, res) => {
    const v = await tripView(db, int(req.params.id, 'id'));
    if (!v) throw notFound('Trip not found');
    if (!v.crowd) return res.json({ sentence: null, ai: false });
    res.json(
      await wording({
        kind: 'how full this departure usually is',
        lang: langOf(req.query.lang),
        facts: {
          usually: CROWD_WORDS[v.crowd.level],
          usual_booked_percent: v.crowd.typical_pct,
          past_trips: v.crowd.samples,
          note: 'based on seat reservations only; people who board without reserving are not counted',
          ...(v.crowd.quieter_alternative ? { quieter_departure: v.crowd.quieter_alternative.time } : {}),
        },
      }),
    );
  });
  r.post('/suggestions/explain', explainLimiter, async (req, res) => {
    const item = (await suggestionsFor(db, req.user)).items.find((x) => x.key === req.body?.key);
    if (!item) return res.json({ sentence: null, ai: false });
    const tr = item.trip;
    res.json(
      await wording({
        kind: 'why this bus is suggested to the student',
        lang: langOf(req.body?.lang),
        facts: {
          times_taken: item.reason_parts.count,
          out_of_last_weeks: item.reason_parts.of,
          weekday: WEEKDAY_NAMES[item.reason_parts.weekday],
          route: tr.route.code,
          usual_departure: clockTime(tr.scheduled_departure),
          leaves_in_minutes: tr.minutes_until,
          delay_minutes: tr.delay_minutes,
        },
      }),
    );
  });

  // ---- personalised suggestions (PERS) ----
  r.get('/suggestions', async (req, res) => res.json(await suggestionsFor(db, req.user)));
  r.post('/suggestions/suppress', async (req, res) => {
    const key = str(req.body?.pattern_key, 'Pattern', { max: 60 });
    await insertRow(
      db,
      'suppressed_patterns',
      { user_id: req.user.id, pattern_key: key },
      'ON CONFLICT (user_id, pattern_key) DO NOTHING',
    );
    res.json({ ok: true });
  });

  // ---- errand planner (ERR) ----
  const TOO_FAST = 'You are sending requests too fast. Wait a moment.';
  const errandLimiter = limiter({ windowMs: PER_MINUTE, limit: 10, message: TOO_FAST });
  r.get('/places', async (req, res) => {
    const area = req.query.area ? oneOf(req.query.area, 'area', ['campus', 'off_campus']) : null;
    const q = normalise(req.query.q ?? '');
    let rows = await db.all(
      `SELECT * FROM places WHERE active = 1 AND (created_by IS NULL OR created_by = ?) ${area ? 'AND area = ?' : ''} ORDER BY area, name_en`,
      req.user.id,
      ...(area ? [area] : []),
    );
    if (q) rows = rows.filter((p) => normalise(`${p.name_en} ${p.name_ar} ${p.category}`).includes(q));
    res.json({ places: rows.slice(0, PLACE_RESULTS).map(placeView) });
  });
  r.post('/places/custom', errandLimiter, async (req, res, next) => {
    try {
      const name = str(req.body?.name, 'Place name', { min: 3, max: 120 });
      const lat = req.body?.lat == null ? null : num(req.body.lat, 'Latitude', LAT_RANGE);
      const lng = req.body?.lng == null ? null : num(req.body.lng, 'Longitude', LNG_RANGE);
      res.status(201).json({ place: await resolveCustomPlace(db, req.user.id, name, { lat, lng }) });
    } catch (e) {
      next(e);
    }
  });
  r.post('/errands/parse', errandLimiter, async (req, res, next) => {
    try {
      const text = str(req.body?.text, 'Text', { max: 600 });
      if (!aiEnabled()) throw conflict('AI is not enabled on this server. Add your stops one by one.', 'ai_disabled');
      res.json(await parseErrands(db, text, req.body?.lang === 'en' ? 'en' : 'ar'));
    } catch (e) {
      next(e);
    }
  });
  const planLimiter = limiter({ windowMs: PER_MINUTE, limit: 60, message: TOO_FAST });
  r.post('/errands/plan', planLimiter, async (req, res) => {
    res.json(await buildPlan(db, req.user, req.body ?? {}));
  });
  r.post('/errands/summary', planLimiter, async (req, res) => {
    const p = await buildPlan(db, req.user, req.body ?? {});
    res.json(await wording({ kind: 'summary of an errand plan', lang: langOf(req.body?.lang), facts: planFacts(p) }));
  });
  r.get('/errands/saved', async (req, res) => res.json({ plans: await listPlans(db, req.user.id) }));
  r.post('/errands/save', async (req, res) =>
    res.status(201).json({ plan: await savePlan(db, req.user.id, req.body ?? {}) }),
  );
  r.delete('/errands/saved/:id', async (req, res) => {
    if (
      !(await db.run('DELETE FROM errand_plans WHERE id = ? AND user_id = ?', int(req.params.id, 'id'), req.user.id))
        .changes
    )
      throw notFound('Saved plan not found');
    res.json({ ok: true });
  });

  // ---- reminders (REM) ----
  const testLimiter = limiter({ windowMs: PER_HOUR, limit: 3, message: 'You can send up to 3 test emails per hour.' });
  r.post('/reminders/preview', async (req, res) => {
    res.json(await previewReminder(db, req.user));
  });
  r.post('/reminders/test', testLimiter, async (req, res) => {
    const p = await previewReminder(db, req.user);
    const msg = p.subject ? p : { subject: 'Test reminder', text: 'This is a test email from Campus in Motion.' };
    const out = await sendEmail(db, {
      userId: req.user.id,
      subject: `[Test] ${msg.subject}`,
      text: msg.text,
      key: `rem-test:${req.user.id}:${Date.now()}`,
    });
    res.json({ provider: mailProvider(), status: out.status ?? 'failed' });
  });

  // ---- AI assistant ----
  r.get('/ai/status', (_req, res) => res.json({ ai: aiEnabled() }));
  const chatLimiter = limiter({
    windowMs: PER_MINUTE,
    limit: 12,
    message: 'You are sending messages too fast. Wait a moment.',
  });
  r.post('/chat', chatLimiter, async (req, res) => {
    const messages = chatHistory(req.body?.messages);
    if (!messages.length || messages[messages.length - 1].role !== 'user') throw bad('Send a message first');
    res.json(await chatReply(db, req.user, messages, req.body?.lang === 'ar' ? 'ar' : 'en'));
  });

  // ---- issue reports ----
  r.post('/issues', async (req, res) => {
    const b = req.body ?? {};
    const category = oneOf(b.category, 'Category', ISSUE_CATEGORIES);
    const description = str(b.description, 'Description', { min: 10, max: 1000 });
    const bus_id = int(b.bus_id, 'Bus', { optional: true });
    const stop_id = int(b.stop_id, 'Collection point', { optional: true });
    const route_id = int(b.route_id, 'Route', { optional: true });
    await mustExist('buses', bus_id, 'Bus not found');
    await mustExist('stops', stop_id, 'Collection point not found');
    await mustExist('routes', route_id, 'Route not found');
    const recent = (
      await db.get(
        "SELECT COUNT(*) AS c FROM issue_reports WHERE user_id = ? AND created_at > now() - interval '1 hour'",
        req.user.id,
      )
    ).c;
    if (recent >= ISSUE_REPORTS_PER_HOUR)
      throw tooManyRequests('You have sent many reports recently. Please wait before sending more.');
    const { id } = await insertRow(db, 'issue_reports', {
      user_id: req.user.id,
      category,
      bus_id,
      stop_id,
      route_id,
      description,
    });
    res.status(201).json({ issue: await db.get('SELECT * FROM issue_reports WHERE id = ?', id) });
  });
  r.get('/issues', async (req, res) => {
    res.json({
      issues: await attachThreads(
        db,
        await db.all(
          'SELECT * FROM issue_reports WHERE user_id = ? ORDER BY id DESC LIMIT ?',
          req.user.id,
          RECENT_ROWS,
        ),
      ),
    });
  });
  // the conversation: the student answers the transport team until both sides have flagged the report as resolved
  r.post('/issues/:id/messages', async (req, res) => {
    res.status(201).json({ issue: await studentReply(db, req.user, int(req.params.id, 'id'), req.body?.body) });
  });
  r.post('/issues/:id/resolve', async (req, res) => {
    res.json({ issue: await studentResolve(db, req.user, int(req.params.id, 'id')) });
  });

  /** An optional reference in a report must point at a row that exists (400, not a database error). */
  async function mustExist(table, id, message) {
    if (id != null && !(await db.get(`SELECT id FROM ${table} WHERE id = ?`, id))) throw bad(message);
  }
  return r;
}

/** The reminder days a student picked, as the stored comma list in week order. */
function reminderDays(days) {
  if (!Array.isArray(days) || days.some((d) => !DAY_KEYS.includes(d))) throw bad('Reminder days are not valid');
  return DAY_KEYS.filter((d) => days.includes(d)).join(',');
}

/** The last CHAT_TURNS well-formed messages, trimmed, starting with the student's own. */
function chatHistory(raw) {
  const messages = (Array.isArray(raw) ? raw.slice(-CHAT_TURNS) : [])
    .filter(
      (m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim(),
    )
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, CHAT_MESSAGE_MAX) }));
  while (messages.length && messages[0].role !== 'user') messages.shift();
  return messages;
}

/** The numbers of an errand plan that the AI summary may mention (it writes words only). */
function planFacts(p) {
  return {
    result: VERDICT_SUMMARY[p.verdict],
    stops: p.stops.length,
    ...(p.leave_by ? { leave_by: p.leave_by } : {}),
    ...(p.finish_range
      ? { done_between_from: clockTime(p.finish_range[0]), done_between_to: clockTime(p.finish_range[1]) }
      : {}),
    ...(p.finish_by ? { deadline: p.finish_by } : {}),
    warnings: p.warnings.length,
    travel_times_are_estimates: p.offcampus_estimates,
  };
}
