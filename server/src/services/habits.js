// Personalised suggestions: counting a student's OWN past reservations, no model. Every suggestion carries its reason.
import { pad, ymd } from '../util.js';
import { liveBoard } from './board.js';
import { MINUTE_MS, WEEK_MS } from '../units.js';

export const HABITS = { weeks: 4, minOccurrences: 3, windowMin: 10 };
const mins = (iso) => {
  const d = new Date(iso);
  return d.getHours() * 60 + d.getMinutes();
};
const minutesToHhmm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

/** Repeated (weekday, route, direction, departure time +-10 min) patterns with their occurrence dates. */
export async function findPatterns(db, userId, now = Date.now()) {
  const since = ymd(new Date(now - HABITS.weeks * WEEK_MS));
  const rows = await db.all(
    `SELECT t.service_date, t.route_id, t.direction, t.scheduled_departure
     FROM reservations rs JOIN trips t ON t.id = rs.trip_id
     WHERE rs.user_id = ? AND rs.status IN ('confirmed','completed') AND t.status != 'cancelled' AND t.service_date >= ? AND t.service_date < ?`,
    userId,
    since,
    ymd(new Date(now)),
  );
  const groups = new Map();
  for (const r of rows) {
    const dow = new Date(`${r.service_date}T12:00:00`).getDay();
    const key = `${dow}|${r.route_id}|${r.direction ?? '-'}`;
    (groups.get(key) ?? groups.set(key, []).get(key)).push({ date: r.service_date, m: mins(r.scheduled_departure) });
  }
  const out = [];
  for (const [key, list] of groups) {
    const [dow, route, dir] = key.split('|');
    list.sort((a, b) => a.m - b.m);
    let cluster = [];
    const flush = () => {
      const dates = new Set(cluster.map((c) => c.date));
      if (dates.size >= HABITS.minOccurrences) {
        const ms = cluster.map((c) => c.m).sort((a, b) => a - b);
        const time = minutesToHhmm(ms[Math.floor(ms.length / 2)]);
        out.push({
          key: `${dow}:${route}:${dir}:${time}`,
          weekday: Number(dow),
          route_id: Number(route),
          direction: dir === '-' ? null : dir,
          time,
          minutes: mins(`2000-01-01T${time}:00`),
          count: dates.size,
        });
      }
      cluster = [];
    };
    for (const item of list) {
      if (cluster.length && item.m - cluster[0].m > HABITS.windowMin) flush();
      cluster.push(item);
    }
    flush();
  }
  return out;
}

/** Items for today: the next upcoming trip that matches each pattern, with live status. */
export async function suggestionsFor(db, user, now = Date.now()) {
  if (!user.suggestions) return { enabled: false, items: [] };
  const dow = new Date(now).getDay();
  const hidden = new Set(
    (await db.all('SELECT pattern_key FROM suppressed_patterns WHERE user_id = ?', user.id)).map((r) => r.pattern_key),
  );
  const patterns = (await findPatterns(db, user.id, now)).filter((p) => p.weekday === dow && !hidden.has(p.key));
  if (!patterns.length) return { enabled: true, items: [] };
  const board = (await liveBoard(db, now)).filter((t) => ['scheduled', 'preparing'].includes(t.status));
  const items = [];
  for (const p of patterns) {
    const trip = board
      .filter(
        (t) =>
          t.route.id === p.route_id &&
          (t.direction ?? null) === p.direction &&
          Math.abs(mins(t.scheduled_departure) - p.minutes) <= HABITS.windowMin,
      )
      .sort((a, b) => a.expected_departure.localeCompare(b.expected_departure))[0];
    if (!trip) continue;
    const myStop = user.route_id === trip.route.id ? trip.stops.find((s) => s.id === user.stop_id) : null;
    items.push({
      key: p.key,
      reason: `You took this bus ${p.count} of the last ${HABITS.weeks} ${['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][p.weekday]}`,
      reason_parts: { count: p.count, of: HABITS.weeks, weekday: p.weekday },
      trip: {
        id: trip.id,
        status: trip.status,
        route: trip.route,
        bus: { number: trip.bus.number },
        scheduled_departure: trip.scheduled_departure,
        expected_departure: trip.expected_departure,
        delay_minutes: trip.delay_minutes,
        seats: trip.seats,
        eta: myStop?.eta ?? null,
        minutes_until: Math.max(0, Math.round((new Date(trip.expected_departure).getTime() - now) / MINUTE_MS)),
      },
      can_reserve: trip.seats.available > 0 && trip.bus.status !== 'out_of_service',
    });
  }
  items.sort((a, b) => a.trip.minutes_until - b.trip.minutes_until);
  return { enabled: true, items: items.slice(0, 3) };
}
