import { bad, conflict, forbidden, notFound, nowIso } from '../util.js';
import { insertRow } from '../db/rows.js';
import { notify } from './notifier.js';
import { audit } from './audit.js';
import { sendEmail } from './mailer.js';
import { isBookable } from './board.js';

/** A seat can be reserved or cancelled (by the student) only while its trip is in one of these states. */
const RESERVABLE_TRIP = ['scheduled', 'preparing'];
/** Reservations that hold a seat. */
const HOLDS_SEAT = "status IN ('confirmed','completed')";

/** Lock the trip (every reservation for it queues here) and check it, its bus and its route take reservations. */
async function lockOpenTrip(db, tripId, override) {
  const trip = await db.get('SELECT * FROM trips WHERE id = ? FOR UPDATE', tripId);
  if (!trip) throw notFound('Trip not found');
  if (!RESERVABLE_TRIP.includes(trip.status))
    throw conflict('This trip has already left or finished, reservations are closed', 'closed');
  const bus = await db.get('SELECT * FROM buses WHERE id = ?', trip.bus_id);
  if (bus.status === 'out_of_service') throw conflict('This bus is out of service', 'out_of_service');
  const route = await db.get('SELECT * FROM routes WHERE id = ?', trip.route_id);
  if (!route.active) throw conflict('This route is not active');
  // 6.6: a student can reserve exactly the trips the Reserve page lists (board.js, one rule for both). The transport office
  // (override) may still place a student on a later trip or an unreported departure, as before.
  if (!override && !(await isBookable(db, tripId)))
    throw conflict(
      'This trip is not open for reservations. Choose one of the trips on the Reserve page',
      'not_bookable',
    );
  return { trip, bus, route };
}

async function checkStopOnRoute(db, trip, stopId) {
  if (stopId == null) return;
  const stop = await db.get(
    'SELECT s.* FROM route_stops rs JOIN stops s ON s.id = rs.stop_id WHERE rs.route_id = ? AND s.id = ?',
    trip.route_id,
    stopId,
  );
  if (!stop) throw bad('That collection point is not on this route');
}

async function checkNoDuplicate(db, user, tripId) {
  const dup = await db.get(
    `SELECT id FROM reservations WHERE user_id = ? AND trip_id = ? AND ${HOLDS_SEAT}`,
    user.id,
    tripId,
  );
  if (dup) throw conflict('You already have a seat on this trip', 'duplicate');
}

/**
 * One student cannot hold seats on two different buses leaving at the same time. Trip locks differ per trip, so also lock
 * the student's row (always taken after the trip lock, so no deadlock): two simultaneous requests from the same student
 * for two buses then run one at a time and the second sees the first.
 * 6.4: `user` was read when the request was authenticated; the office may have deactivated the account since. Re-read it
 * under the lock: deactivateStudent() takes the same row lock, so either it runs first and this sees active = 0, or this
 * reservation commits first and the deactivation then releases it with the student's other seats.
 */
async function lockActiveAccount(db, user, trip) {
  const account = await db.get('SELECT id, active, route_id FROM users WHERE id = ? FOR UPDATE', user.id);
  if (!account?.active) throw conflict('This student account is deactivated', 'account_inactive');
  const clash = await db.get(
    `SELECT r.id FROM reservations r JOIN trips t ON t.id = r.trip_id
     WHERE r.user_id = ? AND r.status = 'confirmed' AND r.trip_id <> ? AND t.status <> 'cancelled'
       AND t.scheduled_departure = ?`,
    user.id,
    trip.id,
    trip.scheduled_departure,
  );
  if (clash) throw conflict('You already have a seat on another bus at this time', 'time_clash');
  return account;
}

const seatsHeld = async (db, tripId, extra = '') =>
  (await db.get(`SELECT COUNT(*) AS c FROM reservations WHERE trip_id=? AND ${HOLDS_SEAT}${extra}`, tripId)).c;

/** A student from another route needs the trip to be open to them and one of its outside seats free; then any seat. */
async function checkSeatFree(db, { trip, bus, outside, override }) {
  if (outside && !override) {
    if (!trip.allow_outside) throw forbidden('Seats on this trip are reserved for students assigned to its route');
    if ((await seatsHeld(db, trip.id, ' AND outside_route=1')) >= trip.outside_limit)
      throw conflict('The seats open to other routes on this trip are taken', 'outside_full');
  }
  if ((await seatsHeld(db, trip.id)) >= bus.capacity) throw conflict('This bus is full', 'full');
}

/** The office placed the student: audit it and tell the student. */
async function noticeAdminReservation(db, { actor, user, tripId, id, bus, route }) {
  await audit(db, {
    actor,
    action: 'reservation.create',
    entity: 'reservation',
    id,
    detail: `${user.email} on trip ${tripId}`,
  });
  await notify(db, user.id, {
    kind: 'reservation',
    tripId,
    key: `resadd:${id}`,
    title: 'A seat was reserved for you',
    body: `An administrator reserved a seat on bus ${bus.number} (${route.name}).`,
  });
}

async function emailReservationConfirmed(db, user, reservation) {
  const trip = await db.get(
    'SELECT t.*, b.number AS bus_number, r.name AS route_name, s.name AS stop_name FROM trips t JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id LEFT JOIN stops s ON s.id = ? WHERE t.id = ?',
    reservation.stop_id,
    reservation.trip_id,
  );
  const time = trip?.scheduled_departure ? new Date(trip.scheduled_departure).toLocaleString() : 'the scheduled time';
  await sendEmail(db, {
    userId: user.id,
    subject: 'Seat reservation confirmed',
    text: `Hello ${user.name || ''},\n\nA seat is reserved on Bus ${trip?.bus_number ?? ''}, route ${trip?.route_name ?? ''}, at ${time}.${trip?.stop_name ? ` Collection point: ${trip.stop_name}.` : ''}\n\nYou can cancel it while the trip is still scheduled or preparing.`,
    key: `reservation-confirmed:${reservation.id}`,
  });
}

/**
 * Reserve a seat. Everything (capacity, duplicate, outside-route policy) is checked inside one transaction that first
 * locks the trip row (SELECT ... FOR UPDATE). Every reservation for the same trip queues on that lock, so the
 * count-then-insert below runs one at a time per trip and two students can never take the last seat together.
 */
export async function reserve(
  db,
  { user, tripId, stopId, madeBy = 'student', actor = null, note = null, override = false },
) {
  const result = await db.tx(async () => {
    const { trip, bus, route } = await lockOpenTrip(db, tripId, override);
    await checkStopOnRoute(db, trip, stopId);
    await checkNoDuplicate(db, user, tripId);
    const account = await lockActiveAccount(db, user, trip);
    const outside = account.route_id !== trip.route_id ? 1 : 0;
    await checkSeatFree(db, { trip, bus, outside, override });
    const { id } = await insertRow(db, 'reservations', {
      user_id: user.id,
      trip_id: tripId,
      stop_id: stopId ?? null,
      outside_route: outside,
      made_by: madeBy,
      note,
    });
    if (madeBy === 'admin') await noticeAdminReservation(db, { actor, user, tripId, id, bus, route });
    return db.get('SELECT * FROM reservations WHERE id = ?', id);
  });
  if (result) await emailReservationConfirmed(db, user, result);
  return result;
}

/** Cancel a reservation. Students: own, before departure only. Admins: any confirmed one. Frees the seat. */
export async function cancelReservation(db, id, { user, actor = null, byAdmin = false }) {
  const result = await db.tx(async () => {
    // Lock the reservation row so a double click cannot cancel (and notify) twice.
    const r = await db.get('SELECT * FROM reservations WHERE id = ? FOR UPDATE', id);
    if (!r || (!byAdmin && r.user_id !== user.id)) throw notFound('Reservation not found');
    if (r.status !== 'confirmed') throw conflict('This reservation is not active');
    const trip = await db.get('SELECT * FROM trips WHERE id = ?', r.trip_id);
    if (!byAdmin && !RESERVABLE_TRIP.includes(trip.status))
      throw conflict('The bus has already left, this reservation can no longer be cancelled');
    await db.run(
      "UPDATE reservations SET status='cancelled', cancelled_at=?, cancelled_by=? WHERE id=?",
      nowIso(),
      byAdmin ? 'admin' : 'student',
      id,
    );
    if (byAdmin) {
      await audit(db, { actor, action: 'reservation.cancel', entity: 'reservation', id, detail: `trip ${r.trip_id}` });
      await notify(db, r.user_id, {
        kind: 'reservation',
        tripId: r.trip_id,
        key: `rescan:${id}`,
        title: 'Your reservation was cancelled',
        body: 'An administrator cancelled your seat. Check the live dashboard for another bus.',
      });
    }
    return db.get('SELECT * FROM reservations WHERE id = ?', id);
  });
  if (result) await emailReservationCancelled(db, result, byAdmin);
  return result;
}

async function emailReservationCancelled(db, reservation, byAdmin) {
  const trip = await db.get(
    'SELECT t.*, b.number AS bus_number, r.name AS route_name FROM trips t JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id WHERE t.id = ?',
    reservation.trip_id,
  );
  await sendEmail(db, {
    userId: reservation.user_id,
    subject: 'Bus seat reservation cancelled',
    text: `Hello,\n\nYour seat reservation for Bus ${trip?.bus_number ?? ''}, route ${trip?.route_name ?? ''}, has been cancelled.${byAdmin ? ' An administrator cancelled it.' : ''}`,
    key: `reservation-cancelled:${reservation.id}:${Date.now()}`,
  });
}
