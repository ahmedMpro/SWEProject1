// M3 RATE: students rate a trip they rode to completion; admins read the ratings. Mounted at /api in app.js.
import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { conflict, int, notFound, str } from '../util.js';
import { paging, dateRange, pagedList } from '../services/paging.js';

export function ratingRoutes(db) {
  const r = Router();

  // ---------- student ----------
  const s = Router();
  s.use(requireRole(db, 'student'));
  // The student's own ratings, keyed by reservation, so a page can show "rated" next to each finished trip.
  s.get('/mine', async (req, res) => {
    const ratings = await db.all(
      `SELECT tr.id, tr.trip_id, tr.reservation_id, tr.stars, tr.comment, tr.created_at FROM trip_ratings tr
       WHERE tr.user_id = ? ORDER BY tr.id DESC LIMIT 500`,
      req.user.id,
    );
    res.json({ ratings });
  });
  // The dashboard's "How was your trip?" prompt: the latest trip this student rode to the end in the last 3 days that they
  // have not rated yet, or null. Rating stays optional; the client remembers a "Not now" per reservation.
  s.get('/prompt', async (req, res) => {
    const trip = await db.get(
      `SELECT rs.id AS reservation_id, t.id AS trip_id, t.scheduled_departure, t.completed_at, b.number AS bus_number, r.code AS route_code, r.name AS route_name
       FROM reservations rs JOIN trips t ON t.id = rs.trip_id JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id
       WHERE rs.user_id = ? AND rs.status = 'completed' AND t.status = 'completed'
         AND COALESCE(t.completed_at, t.scheduled_departure) BETWEEN now() - interval '3 days' AND now()
         AND NOT EXISTS (SELECT 1 FROM trip_ratings tr WHERE tr.user_id = rs.user_id AND tr.trip_id = t.id)
       ORDER BY COALESCE(t.completed_at, t.scheduled_departure) DESC LIMIT 1`,
      req.user.id,
    );
    res.json({ trip: trip ?? null });
  });
  s.post('/', async (req, res) => {
    const reservationId = int(req.body?.reservation_id, 'Reservation');
    const stars = int(req.body?.stars, 'Stars', { min: 1, max: 5 });
    const comment = str(req.body?.comment, 'Comment', { max: 500, optional: true });
    const rs = await db.get(
      `SELECT rs.id, rs.trip_id, rs.status, t.status AS trip_status FROM reservations rs JOIN trips t ON t.id = rs.trip_id
       WHERE rs.id = ? AND rs.user_id = ?`,
      reservationId,
      req.user.id,
    );
    if (!rs) throw notFound('Reservation not found');
    // Only a ride that happened: the reservation was completed with the trip (not cancelled, not a no-show).
    if (rs.status !== 'completed' || rs.trip_status !== 'completed')
      throw conflict('You can rate a trip only after you rode it and it finished', 'not_eligible');
    const ins = await db.run(
      'INSERT INTO trip_ratings (trip_id, user_id, reservation_id, stars, comment) VALUES (?,?,?,?,?) ON CONFLICT (trip_id, user_id) DO NOTHING',
      rs.trip_id,
      req.user.id,
      rs.id,
      stars,
      comment,
    );
    if (!ins.changes) throw conflict('You already rated this trip', 'already_rated');
    res.status(201).json({
      rating: await db.get(
        'SELECT id, trip_id, reservation_id, stars, comment, created_at FROM trip_ratings WHERE id = ?',
        ins.id,
      ),
    });
  });

  // ---------- admin ----------
  const a = Router();
  a.use(requireRole(db, 'admin'));
  a.get('/', async (req, res) => {
    const q = req.query;
    const page = paging(q, {
      sorts: {
        newest: 'tr.id DESC',
        oldest: 'tr.id ASC',
        lowest: 'tr.stars ASC, tr.id DESC',
        highest: 'tr.stars DESC, tr.id DESC',
      },
      defaultSort: 'newest',
    });
    const where = [];
    const params = [];
    const { from, to } = dateRange(q);
    if (from) {
      where.push('t.service_date >= ?');
      params.push(from);
    }
    if (to) {
      where.push('t.service_date <= ?');
      params.push(to);
    }
    const routeId = int(q.route_id, 'Route', { optional: true });
    if (routeId != null) {
      where.push('t.route_id = ?');
      params.push(routeId);
    }
    const busId = int(q.bus_id, 'Bus', { optional: true });
    if (busId != null) {
      where.push('t.bus_id = ?');
      params.push(busId);
    }
    const driverId = int(q.driver_id, 'Driver', { optional: true });
    if (driverId != null) {
      where.push('t.driver_id = ?');
      params.push(driverId);
    }
    const stars = int(q.stars, 'Stars', { min: 1, max: 5, optional: true });
    if (stars != null) {
      where.push('tr.stars = ?');
      params.push(stars);
    }
    if (q.with_comment === '1') where.push("COALESCE(tr.comment, '') <> ''");
    const out = await pagedList(db, {
      select: `tr.id, tr.stars, tr.comment, tr.created_at, t.id AS trip_id, t.service_date, t.scheduled_departure,
               r.code AS route_code, r.name AS route_name, b.number AS bus_number, d.name AS driver_name`,
      base: `FROM trip_ratings tr JOIN trips t ON t.id = tr.trip_id JOIN routes r ON r.id = t.route_id
             JOIN buses b ON b.id = t.bus_id LEFT JOIN drivers d ON d.id = t.driver_id`,
      where,
      params,
      page,
    });
    res.json({ ratings: out.rows, total: out.total, limit: out.limit, offset: out.offset, sort: out.sort });
  });

  r.use('/student/ratings', s);
  r.use('/admin/ratings', a);
  return r;
}
