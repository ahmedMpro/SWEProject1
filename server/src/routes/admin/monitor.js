// Admin: the live monitor (every bus and its current trip) and the seat capacity of the day's trips.
import { ymd, ymdParam, nowIso } from '../../util.js';
import { tripView, tripContext, seatInfo, busSummary, routeSummary } from '../../services/transit.js';
import { activeUpdates } from '../../services/board.js';
import { busSql, withSupervisor } from './buses.js';

const minutesOf = (seconds) => Math.round(seconds / 60);

/**
 * What the monitor flags about a bus, one rule each (Replace Conditional with Polymorphism: the rules used to be a chain of
 * ifs in the handler). `applies(bus, trip)` decides, `text(bus, trip)` words it; `trip` is the current trip view or null.
 * The order is the order the problems are listed in.
 */
export const MONITOR_PROBLEMS = [
  { applies: (bus) => bus.status === 'out_of_service', text: () => 'Out of service' },
  { applies: (_b, t) => t?.status === 'departed' && !t.position, text: () => 'Departed but no GPS received' },
  {
    applies: (_b, t) => t?.status === 'departed' && t.position && !t.position.fresh,
    text: (_b, t) => `GPS silent for ${minutesOf(t.position.age_sec)} min`,
  },
  { applies: (_b, t) => t?.off_route, text: () => 'Away from route line' },
  {
    applies: (_b, t) => t?.overdue_minutes > 0,
    text: (_b, t) => `Departure ${t.overdue_minutes} min late and not reported`,
  },
  { applies: (_b, t) => t?.delay_minutes > 0, text: (_b, t) => `Delayed ${t.delay_minutes} min` },
];
export const problemsOf = (bus, trip) =>
  MONITOR_PROBLEMS.filter((p) => p.applies(bus, trip)).map((p) => p.text(bus, trip));

const whereIs = (trip) =>
  !trip ? 'No trip today' : trip.status === 'departed' ? 'Travelling' : 'Waiting at university';

export function monitorRoutes(r, { db }) {
  r.get('/monitor', async (_req, res) => {
    const buses = (await db.all(`${busSql} ORDER BY b.number`)).map(withSupervisor);
    // Each bus's current trip in ONE query (live first, then preparing, then the earliest scheduled), then one bulk context.
    const current = await db.all(
      `SELECT DISTINCT ON (bus_id) * FROM trips WHERE service_date = ? AND status IN ('departed','preparing','scheduled')
       ORDER BY bus_id, CASE status WHEN 'departed' THEN 0 WHEN 'preparing' THEN 1 ELSE 2 END, scheduled_departure`,
      ymd(),
    );
    const byBus = new Map(current.map((t) => [t.bus_id, t]));
    const now = Date.now();
    const ctx = await tripContext(db, current, now);
    const rows = [];
    for (const b of buses) {
      const trip = byBus.get(b.id);
      const view = trip ? await tripView(db, trip, now, ctx) : null;
      rows.push({ bus: b, trip: view, where: whereIs(view), problems: problemsOf(b, view) });
    }
    res.json({ buses: rows, updates: await activeUpdates(db), server_time: nowIso() });
  });

  r.get('/capacity', async (req, res) => {
    const date = req.query.date ? ymdParam(req.query.date, 'date') : ymd();
    const rows = await db.all(
      "SELECT * FROM trips WHERE service_date = ? AND status IN ('scheduled','preparing','departed') ORDER BY scheduled_departure",
      date,
    );
    // This page only needs bus, route and seats: no ETA or crowd forecast, so no tripView at all (QA-PRF036).
    const ctx = await tripContext(db, rows);
    const trips = [];
    for (const t of rows) {
      const bus = ctx.buses.get(t.bus_id);
      trips.push({
        id: t.id,
        status: t.status,
        direction: t.direction ?? null,
        scheduled_departure: t.scheduled_departure,
        bus: busSummary(bus),
        route: routeSummary(ctx.routes.get(t.route_id)),
        seats: await seatInfo(db, t, bus, ctx),
        allow_outside: !!t.allow_outside,
        outside_limit: t.outside_limit,
        delay_minutes: t.delay_minutes,
      });
    }
    res.json({ date, trips });
  });
}
