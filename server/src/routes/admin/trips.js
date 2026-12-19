// Admin: the day's trips (generated from schedules or added one by one) and their status, delay and changes.
import { conflict, int, oneOf, bool, hhmm, ymd, ymdParam, localHhmm, patched } from '../../util.js';
import { audit } from '../../services/audit.js';
import {
  tripView,
  tripContext,
  setTripStatus,
  setTripDelay,
  createTrip,
  checkOneOffTrip,
  ensureTrips,
  MAX_DELAY_MIN,
  DEFAULT_OUTSIDE_LIMIT,
} from '../../services/transit.js';
import { TRIP_STATUSES } from '../../patterns/tripStates.js';
import { minutesBetween } from '../../services/tripTime.js';
import { actor, MAX_BUS_CAPACITY } from './context.js';

const DIRECTIONS = ['to_campus', 'from_campus'];
const outsideSeats = (v) => int(v, 'Outside seats', { min: 0, max: MAX_BUS_CAPACITY });
const dateOrToday = (v) => (v ? ymdParam(v, 'date') : ymd());

/** The scheduled departure moved to `time` (HH:MM) on the same day. */
function movedDeparture(scheduled, time) {
  hhmm(time, 'Departure time');
  const [h, m] = time.split(':').map(Number);
  const d = new Date(scheduled);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}

/** Scheduled vs actual departure in minutes (null while the trip has not left). */
const departureVariance = (t) =>
  t.actual_departure
    ? minutesBetween(new Date(t.scheduled_departure).getTime(), new Date(t.actual_departure).getTime())
    : null;

export function tripRoutes(r, { db, exists, activeDriver }) {
  /** Lock the bus, then the driver: the order every trip change uses, so two requests can never wait for each other. */
  async function lockBusAndDriver(busId, driverId) {
    await db.get('SELECT id FROM buses WHERE id = ? FOR UPDATE', busId);
    if (driverId != null) await db.get('SELECT id FROM drivers WHERE id = ? FOR UPDATE', driverId);
  }

  r.post('/trips/generate', async (req, res) => {
    const date = dateOrToday(req.body?.date);
    const created = await ensureTrips(db, date);
    await audit(db, {
      actor: actor(req),
      action: 'trips.generate',
      entity: 'trip',
      detail: `${date}: ${created} created`,
    });
    res.json({ created });
  });
  r.get('/trips', async (req, res) => {
    const date = dateOrToday(req.query.date);
    const rows = await db.all('SELECT * FROM trips WHERE service_date = ? ORDER BY scheduled_departure', date);
    const now = Date.now();
    const ctx = await tripContext(db, rows, now); // one bulk read instead of ~8 queries per trip (QA-PRF036)
    const homeCode = new Map(
      (await db.all('SELECT b.id, r.code FROM buses b JOIN routes r ON r.id = b.route_id')).map((x) => [x.id, x.code]),
    );
    /** The bus's home route when the trip runs it on another route (QA-BR004), else null. */
    const lentFrom = (t) => {
      const home = ctx.buses.get(t.bus_id)?.route_id;
      return home != null && home !== t.route_id ? (homeCode.get(t.bus_id) ?? null) : null;
    };
    const trips = [];
    for (const t of rows) {
      const v = await tripView(db, t, now, ctx);
      v.lent_from = lentFrom(t);
      trips.push({ ...v, departure_variance_min: departureVariance(t) }); // scheduled-vs-actual comparison the admin needs
    }
    res.json({ date, trips });
  });
  r.post('/trips', async (req, res) => {
    const b = req.body ?? {};
    const v = {
      direction: b.direction ? oneOf(b.direction, 'Direction', DIRECTIONS) : null,
      busId: int(b.bus_id, 'Bus'),
      routeId: int(b.route_id, 'Route'),
      driverId: int(b.driver_id, 'Driver', { optional: true }),
      date: ymdParam(b.date ?? ymd(), 'date'),
      time: hhmm(b.time, 'Departure time'),
      source: 'manual',
      allowOutside: bool(b.allow_outside ?? 1, 'Allow other routes'),
      outsideLimit: outsideSeats(b.outside_limit ?? DEFAULT_OUTSIDE_LIMIT),
    };
    if (v.driverId != null) await activeDriver(v.driverId);
    // A2-N20: check and insert as one step. Two identical requests at the same instant used to both pass the clash check before
    // either had saved. Locking the bus row (then the driver's) makes the second wait for the first, then see its trip and get
    // the clash 409. Always bus before driver, so two requests can never wait for each other.
    const { bus, trip } = await db.tx(async () => {
      const locked = await db.get('SELECT id, driver_id FROM buses WHERE id = ? FOR UPDATE', v.busId);
      const driver = v.driverId ?? locked?.driver_id ?? null;
      if (driver != null) await db.get('SELECT id FROM drivers WHERE id = ? FOR UPDATE', driver);
      const checked = await checkOneOffTrip(db, v);
      return { bus: checked, trip: await createTrip(db, v, actor(req)) };
    });
    if (bus.route_id != null && bus.route_id !== v.routeId) {
      const home = await db.get('SELECT code FROM routes WHERE id = ?', bus.route_id);
      await audit(db, {
        actor: actor(req),
        action: 'trip.lend',
        entity: 'trip',
        id: trip.id,
        detail: `Bus ${bus.number} lent from ${home?.code}`,
      });
    }
    res.status(201).json({ trip: await tripView(db, trip) });
  });
  r.patch('/trips/:id/status', async (req, res) => {
    const id = int(req.params.id, 'id');
    const status = oneOf(req.body?.status, 'Status', TRIP_STATUSES);
    await setTripStatus(db, id, status, actor(req));
    res.json({ trip: await tripView(db, id) });
  });
  r.patch('/trips/:id/delay', async (req, res) => {
    const id = int(req.params.id, 'id');
    await setTripDelay(db, id, int(req.body?.minutes, 'Delay', { min: 0, max: MAX_DELAY_MIN }), actor(req));
    res.json({ trip: await tripView(db, id) });
  });
  r.patch('/trips/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const cur = await exists('trips', id, 'Trip');
    const b = req.body ?? {};
    const driver_id = patched(b, cur, 'driver_id', (v) => int(v, 'Driver', { optional: true }));
    if (driver_id != null) await activeDriver(driver_id);
    const allow = patched(b, cur, 'allow_outside', (v) => bool(v, 'Allow other routes'));
    const limit = patched(b, cur, 'outside_limit', outsideSeats);
    if (['completed', 'cancelled'].includes(cur.status)) throw conflict('Trip is already finished');
    let sched = cur.scheduled_departure;
    if (b.time !== undefined) {
      if (cur.status === 'departed') throw conflict('The trip has already departed');
      sched = movedDeparture(cur.scheduled_departure, b.time);
    }
    await db.tx(async () => {
      if (driver_id !== cur.driver_id || sched !== cur.scheduled_departure) {
        // same lock order as POST /trips (bus, then driver), so a move and an add at the same instant cannot both pass (A2-N20)
        await lockBusAndDriver(cur.bus_id, driver_id);
        // only the clash rules matter for an existing trip (its date and bus do not change here)
        await checkOneOffTrip(
          db,
          {
            busId: cur.bus_id,
            routeId: cur.route_id,
            driverId: driver_id,
            date: cur.service_date,
            time: localHhmm(sched),
            selfId: id,
          },
          { today: cur.service_date },
        );
      }
      await db.run(
        'UPDATE trips SET driver_id=?, allow_outside=?, outside_limit=?, scheduled_departure=? WHERE id=?',
        driver_id,
        allow,
        limit,
        sched,
        id,
      );
    });
    await audit(db, { actor: actor(req), action: 'trip.update', entity: 'trip', id });
    res.json({ trip: await tripView(db, id) });
  });
}
