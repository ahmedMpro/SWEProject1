// Driver to bus assignment, as the transport office does it from Admin > Drivers (and the driver field of the bus form).
// * One driver drives one bus: assigning them empties their previous bus (QA-BR002), and the answer names every bus
//   left without a driver plus how many upcoming trips it still has, so the office can cover them.
// * Nothing changes while a bus involved is preparing to leave or on the road.
// * Upcoming trips follow the change (Final Phase II audit, 6.5). A trip's driver is COALESCE(trips.driver_id, buses.driver_id):
//   createTrip copies the bus's driver into the trip, so a trip whose driver_id is NULL or equal to the bus's driver "follows
//   the bus"; any other driver was picked for that trip by hand and is never overwritten. So, for scheduled/preparing trips
//   from today on:
//     - the driver's PREVIOUS bus: trips that named this driver because of that bus are cleared (NULL = "the bus's driver",
//       which is now nobody, so the office sees them as needing a driver and they cannot depart without one: QA-BR003);
//     - the NEW bus: trips that followed its old driver (or had none) now name the new one.
// Lock order, the same everywhere a trip, bus and driver are involved: trips, then buses (in id order), then the driver row,
// then the per-driver advisory lock (services/transit.js). setTripStatus takes trip -> bus -> advisory, POST/PATCH /trips take
// bus -> driver, the bus form takes trips -> bus. Locking the driver first here (as before this audit) could deadlock with them.
import { conflict, notFound, ymd } from '../util.js';
import { audit } from './audit.js';
import { lockDriverTrips, openTripOfDriver } from './transit.js';

/** Lock the trips of `busIds` that an assignment may read or change, in id order. */
async function lockTripsOfBuses(db, busIds, today) {
  if (!busIds.length) return;
  await db.all(
    `SELECT id FROM trips WHERE bus_id = ANY(?) AND (status IN ('preparing','departed') OR (status = 'scheduled' AND service_date >= ?))
     ORDER BY id FOR UPDATE`,
    busIds,
    today,
  );
}

/** Buses among `busIds` with a trip preparing to leave or on the road. */
async function busesInUse(db, busIds) {
  if (!busIds.length) return new Set();
  return new Set(
    (
      await db.all(
        "SELECT DISTINCT bus_id FROM trips WHERE bus_id = ANY(?) AND status IN ('preparing','departed')",
        busIds,
      )
    ).map((x) => x.bus_id),
  );
}

/** Point a bus's upcoming trips that follow its driver at `newDriver` (null = none). Hand-picked trip drivers are kept. */
async function retargetFollowingTrips(db, { busId, oldDriver, newDriver, today }) {
  return (
    await db.run(
      `UPDATE trips SET driver_id = ? WHERE bus_id = ? AND status IN ('scheduled','preparing') AND service_date >= ?
       AND (driver_id IS NULL OR driver_id IS NOT DISTINCT FROM ?)`,
      newDriver,
      busId,
      today,
      oldDriver,
    )
  ).changes;
}

// Locks the target bus and every bus this driver has now (their trips first, then the buses, in id order) and the driver.
async function lockAssignment(db, { busId, driverId, today }) {
  const involved = (
    await db.all('SELECT id FROM buses WHERE id = ? OR driver_id = ? ORDER BY id', busId, driverId)
  ).map((b) => b.id);
  await lockTripsOfBuses(db, involved, today);
  const buses = await db.all(
    'SELECT id, number, driver_id FROM buses WHERE id = ? OR driver_id = ? ORDER BY id FOR UPDATE',
    busId,
    driverId,
  );
  const bus = buses.find((b) => b.id === busId);
  if (!bus) throw notFound('Bus not found');
  if (buses.some((b) => !involved.includes(b.id))) throw conflict('The fleet changed while saving. Try again', 'retry');
  const driver = await db.get('SELECT id, active FROM drivers WHERE id = ? FOR UPDATE', driverId);
  if (!driver) throw notFound('Driver not found');
  if (!driver.active) throw conflict('Driver is inactive');
  return { buses, bus, previous: buses.filter((b) => b.id !== busId) };
}

// "In use" = preparing to leave or on the road (a preparing bus is about to leave with its driver).
async function checkNotInUse(db, { busId, driverId, buses, previous }) {
  const inUse = await busesInUse(
    db,
    buses.map((b) => b.id),
  );
  if (inUse.has(busId))
    throw conflict('This bus is on a trip or preparing to leave. Change the driver after it ends', 'bus_in_use');
  const busy = previous.find((p) => inUse.has(p.id));
  if (busy) throw conflict(`This driver is on a trip with bus ${busy.number} right now`, 'driver_on_trip');
  // a trip this driver was given by hand on yet another bus counts too
  if (await openTripOfDriver(db, driverId))
    throw conflict('This driver is on a trip right now. Change the assignment after it ends', 'driver_on_trip');
}

// bus id -> how many scheduled or preparing trips it still has from today on
async function upcomingTripCounts(db, buses, today) {
  if (!buses.length) return new Map();
  const rows = await db.all(
    "SELECT bus_id, COUNT(*) AS c FROM trips WHERE bus_id = ANY(?) AND status IN ('scheduled','preparing') AND service_date >= ? GROUP BY bus_id",
    buses.map((p) => p.id),
    today,
  );
  return new Map(rows.map((x) => [x.bus_id, Number(x.c)]));
}

// Takes the driver off their previous buses and puts them on `bus`, moving the following trips with them.
async function moveDriver(db, { bus, previous, driverId, routeId, today }) {
  for (const p of previous)
    await retargetFollowingTrips(db, { busId: p.id, oldDriver: driverId, newDriver: null, today });
  await db.run('UPDATE buses SET driver_id = NULL WHERE driver_id = ? AND id != ?', driverId, bus.id);
  await db.run(
    'UPDATE buses SET driver_id = ?, route_id = COALESCE(?, route_id) WHERE id = ?',
    driverId,
    routeId,
    bus.id,
  );
  if (bus.driver_id !== driverId)
    await retargetFollowingTrips(db, { busId: bus.id, oldDriver: bus.driver_id, newDriver: driverId, today });
}

/**
 * Assign driver `driverId` to bus `busId` (and optionally move the bus to route `routeId`).
 * Returns `left_without_driver`: [{ id, number, upcoming_trips }] for the driver's previous buses.
 */
export async function assignDriver(db, actor, driverId, { busId, routeId = null }) {
  const today = ymd();
  const result = await db.tx(async () => {
    if (routeId != null && !(await db.get('SELECT id FROM routes WHERE id = ?', routeId)))
      throw notFound('Route not found');
    const { buses, bus, previous } = await lockAssignment(db, { busId, driverId, today });
    await checkNotInUse(db, { busId, driverId, buses, previous });
    const upcoming = await upcomingTripCounts(db, previous, today);
    await moveDriver(db, { bus, previous, driverId, routeId, today });
    return {
      bus,
      leftBehind: previous.map((p) => ({ id: p.id, number: p.number, upcoming_trips: upcoming.get(p.id) ?? 0 })),
    };
  });
  const { bus, leftBehind } = result;
  await audit(db, {
    actor,
    action: 'driver.assign',
    entity: 'driver',
    id: driverId,
    detail: `Bus ${bus.number}${leftBehind.length ? `; bus ${leftBehind.map((x) => x.number).join(', ')} now has no driver` : ''}`,
  });
  return { left_without_driver: leftBehind };
}

/**
 * The bus form (Admin > Buses) changing a bus's driver: the same rules as assignDriver, for one bus. Call inside the bus
 * update's transaction, after its trips and bus row are locked. `newDriver` may be null (remove the driver).
 * Refused while the bus is preparing or on the road; a driver who already drives ANOTHER bus is refused (move them with
 * Drivers > Assign, which empties their old bus) so the form cannot put one driver on two buses (QA-BR002).
 */
export async function changeBusDriver(db, bus, newDriver) {
  if (newDriver === bus.driver_id) return 0;
  if ((await busesInUse(db, [bus.id])).has(bus.id))
    throw conflict('This bus is on a trip or preparing to leave. Change the driver after it ends', 'bus_in_use');
  if (newDriver != null) {
    const other = await db.get('SELECT number FROM buses WHERE driver_id = ? AND id <> ?', newDriver, bus.id);
    if (other)
      throw conflict(
        `This driver already drives bus ${other.number}. Use Drivers › Assign to move them (their old bus is then left without a driver)`,
        'driver_has_bus',
      );
  }
  return retargetFollowingTrips(db, { busId: bus.id, oldDriver: bus.driver_id, newDriver, today: ymd() });
}

/** A new bus's driver must not already drive another bus (QA-BR002). */
export async function checkDriverFreeForNewBus(db, driverId) {
  if (driverId == null) return;
  const other = await db.get('SELECT number FROM buses WHERE driver_id = ?', driverId);
  if (other)
    throw conflict(
      `This driver already drives bus ${other.number}. Use Drivers › Assign to move them (their old bus is then left without a driver)`,
      'driver_has_bus',
    );
}

/**
 * Save a driver's details (Admin > Drivers). Deactivating is refused while the driver is preparing to leave or on the road
 * (their trip's driver or their bus's driver), and it ends their driver-app sessions for good (session_version, migration 413).
 * The check and the change run under the same per-driver lock a trip takes to open, so a trip cannot open in between.
 */
export async function saveDriver(db, actor, id, v, cur) {
  await db.tx(async () => {
    const deactivating = !v.active && cur.active;
    if (deactivating) {
      await db.get('SELECT id FROM drivers WHERE id = ? FOR UPDATE', id);
      await lockDriverTrips(db, id);
      if (await openTripOfDriver(db, id)) throw conflict('This driver is on a trip right now', 'driver_on_trip');
    }
    await db.run(
      `UPDATE drivers SET name=?, phone=?, license_no=?, active=?${deactivating ? ', session_version = session_version + 1' : ''} WHERE id=?`,
      v.name,
      v.phone,
      v.license_no,
      v.active,
      id,
    );
  });
  await audit(db, { actor, action: 'driver.update', entity: 'driver', id, detail: v.name });
}
