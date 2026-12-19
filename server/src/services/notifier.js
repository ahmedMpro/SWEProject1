import { nowIso, localHhmm } from '../util.js';
import { eventBus } from '../patterns/eventBus.js';
import { tripView } from './transit.js';
import { sendEmail } from './mailer.js';
import { MINUTE_MS } from '../units.js';

const PREF = { eta: 'notif_eta', departure: 'notif_departure', update: 'notif_updates', reservation: null };

/** Insert a notification once per (user, dedupe key). Returns true when newly created. */
export async function notify(db, userId, { kind, title, body, tripId = null, key }) {
  const r = await db.run(
    'INSERT INTO notifications (user_id, kind, title, body, trip_id, dedupe_key) VALUES (?,?,?,?,?,?) ON CONFLICT (user_id, dedupe_key) DO NOTHING',
    userId,
    kind,
    title,
    body,
    tripId,
    key,
  );
  return r.changes > 0;
}

/**
 * Urgent notification to every active admin (used by SOS and other safety alerts). Same payload as notify():
 * { kind = 'urgent', title, body, tripId?, key }. The key is de-duplicated per admin, so a retry never alerts twice.
 * Returns how many admins were newly notified.
 */
export async function notifyAdmins(db, { kind = 'urgent', title, body, tripId = null, key }) {
  const admins = await db.all("SELECT id FROM users WHERE role = 'admin' AND active = 1");
  let n = 0;
  for (const a of admins) if (await notify(db, a.id, { kind, title, body, tripId, key })) n++;
  return n;
}

/** Students affected by a trip: those whose saved route matches, plus anyone holding a confirmed reservation. */
export async function tripAudience(db, trip) {
  return db.all(
    `SELECT DISTINCT u.* FROM users u
     WHERE u.role='student' AND u.active=1 AND (
       u.route_id = ? OR u.id IN (SELECT user_id FROM reservations WHERE trip_id = ? AND status='confirmed'))`,
    trip.route_id,
    trip.id,
  );
}

export async function routeAudience(db, routeId) {
  if (routeId == null) return db.all("SELECT * FROM users WHERE role='student' AND active=1");
  return db.all("SELECT * FROM users WHERE role='student' AND active=1 AND route_id = ?", routeId);
}

/**
 * True while the Campus Simulator plays this bus (an active simulator device key). Whatever the system says about such a bus
 * is about a simulated bus: the notification is titled "Simulated: ..." and never leaves the app by e-mail.
 */
export async function busIsSimulated(db, busId) {
  return Boolean(
    await db.get('SELECT 1 AS x FROM bus_device_keys WHERE bus_id = ? AND simulated = 1 AND revoked_at IS NULL', busId),
  );
}
/** Label a message about a simulated bus (client/src/ar.js translates the "Simulated: {title}" pattern). */
export const simulatedMsg = (msg, simulated) =>
  simulated ? { ...msg, title: `Simulated: ${msg.title}`, simulated: true } : msg;

export async function broadcast(db, users, msg) {
  let n = 0;
  const pref = PREF[msg.kind];
  for (const u of users) {
    if (pref && !u[pref]) continue;
    if (await notify(db, u.id, msg)) {
      n++;
      if (u.email_reminders && !msg.simulated) {
        // a simulated bus is never announced outside the app
        await sendEmail(db, { userId: u.id, subject: msg.title, text: msg.body, key: `mail:${u.id}:${msg.key}` });
      }
    }
  }
  return n;
}

export async function unreadCount(db, userId) {
  return (await db.get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read = 0', userId)).c;
}

/**
 * What students hear when a trip changes status, one entry per status that is announced (others are silent).
 * `message(ctx)` is broadcast to the trip's audience; `reservationMessage(ctx)`, when present, also goes to every student
 * who held a seat on it. ctx = { trip, route, label, when }.
 */
export const TRIP_ANNOUNCEMENTS = {
  preparing: {
    message: ({ trip, label, when }) => ({
      kind: 'departure',
      tripId: trip.id,
      key: `prep:${trip.id}`,
      title: `${label} is preparing to leave`,
      body: `The ${when} departure is being prepared at the university. It has not left yet.`,
    }),
  },
  departed: {
    message: ({ trip, route, label }) => ({
      kind: 'departure',
      tripId: trip.id,
      key: `dep:${trip.id}`,
      title: `${label} has left the university`,
      body: `Departed for ${route?.name}. Track it live for your arrival time.`,
    }),
  },
  cancelled: {
    message: ({ trip, label, when }) => ({
      kind: 'update',
      tripId: trip.id,
      key: `cancel:${trip.id}`,
      title: `${label} (${when}) is cancelled`,
      body: 'This trip will not run. Any seat you reserved has been released.',
    }),
    reservationMessage: ({ trip, label, when }) => ({
      kind: 'reservation',
      tripId: trip.id,
      key: `rescancel:${trip.id}`,
      title: 'Your reservation was cancelled',
      body: `Trip ${when} on ${label} was cancelled.`,
    }),
  },
};

async function announceTrip(db, trip, bus) {
  const route = await db.get('SELECT * FROM routes WHERE id = ?', trip.route_id);
  const ctx = {
    trip,
    route,
    label: `Bus ${bus.number} (${route?.name ?? 'route'})`,
    when: localHhmm(trip.scheduled_departure),
  };
  const users = await tripAudience(db, trip);
  const sim = trip.source === 'demo' || (await busIsSimulated(db, trip.bus_id));
  const announcement = Object.hasOwn(TRIP_ANNOUNCEMENTS, trip.status) ? TRIP_ANNOUNCEMENTS[trip.status] : null;
  if (!announcement) return;
  // read before the broadcast: the students who held a seat when the trip was cancelled
  const reserved = announcement.reservationMessage
    ? await db.all('SELECT user_id FROM reservations WHERE trip_id = ?', trip.id)
    : [];
  await broadcast(db, users, simulatedMsg(announcement.message(ctx), sim));
  for (const r of reserved) await notify(db, r.user_id, simulatedMsg(announcement.reservationMessage(ctx), sim));
}

async function announceDelay(db, trip, minutes) {
  if (minutes <= 0) return;
  const bus = await db.get('SELECT number FROM buses WHERE id = ?', trip.bus_id);
  const route = await db.get('SELECT name FROM routes WHERE id = ?', trip.route_id);
  const sim = trip.source === 'demo' || (await busIsSimulated(db, trip.bus_id));
  await broadcast(
    db,
    await tripAudience(db, trip),
    simulatedMsg(
      {
        kind: 'update',
        tripId: trip.id,
        key: `delay:${trip.id}:${minutes}`,
        title: `Bus ${bus.number} delayed by ${minutes} min`,
        body: `${route.name}: new expected departure ${localHhmm(new Date(new Date(trip.scheduled_departure).getTime() + minutes * MINUTE_MS).toISOString())}.`,
      },
      sim,
    ),
  );
}

/** Subscribe to trip events (Observer). Called once when the app is created; safe to call again. */
let observing = false;
const inFlight = new Set(); // observer work still running, so shutdown can wait for it instead of closing the pool under it
function track(name, work) {
  // Listeners are async: a failure is logged, never an unhandled rejection.
  const p = work.catch((e) => console.error(`[notify] ${name}`, e?.message ?? e)).finally(() => inFlight.delete(p));
  inFlight.add(p);
}
export function registerNotificationObservers() {
  if (observing) return;
  observing = true;
  eventBus.on('trip.status', ({ db, trip, bus }) => track('trip.status', announceTrip(db, trip, bus)));
  eventBus.on('trip.delay', ({ db, trip, minutes }) => track('trip.delay', announceDelay(db, trip, minutes)));
}
/** Resolves once every notification an observer has started is written. Call before closing the database. */
export async function settleNotifications() {
  while (inFlight.size) await Promise.allSettled([...inFlight]);
}

/**
 * Personalised notifications. For every student with a saved route + collection point we look at the
 * soonest live trip on that route:
 *   - "~5 minutes away": live ETA to the student's stop between 0 and 5 minutes.
 *   - "leave now": live ETA <= walking time to the stop + 2 min buffer.
 * Only live (GPS based) ETAs trigger these; scheduled estimates never do. De-duplicated per trip.
 */
export async function runNotificationPass(db, now = Date.now()) {
  const trips = await db.all("SELECT * FROM trips WHERE status = 'departed'");
  let sent = 0;
  for (const trip of trips) {
    const view = await tripView(db, trip, now);
    // Targets: each student's primary saved stop, plus every favourite on this route (skipping a favourite equal to the primary).
    const primary = (
      await db.all(
        "SELECT u.*, NULL AS fav_id FROM users u WHERE u.role='student' AND u.active=1 AND u.route_id = ? AND u.stop_id IS NOT NULL AND u.notif_eta = 1",
        trip.route_id,
      )
    ).map((u) => ({ u, stopId: u.stop_id, fav: null }));
    const favs = (
      await db.all(
        `SELECT u.*, f.id AS fav_id, f.stop_id AS fav_stop FROM favorites f JOIN users u ON u.id = f.user_id
       WHERE f.route_id = ? AND u.role='student' AND u.active=1 AND u.notif_eta = 1 AND NOT (u.route_id = f.route_id AND u.stop_id = f.stop_id)`,
        trip.route_id,
      )
    ).map((u) => ({ u, stopId: u.fav_stop, fav: u.fav_id }));
    const sim = view.position?.source === 'demo'; // the live ETA comes from a simulated GPS
    for (const { u, stopId, fav } of [...primary, ...favs]) {
      const s = view.stops.find((x) => x.id === stopId);
      if (!s || s.eta.kind !== 'live') continue;
      const sec = s.eta.seconds;
      const mins = Math.max(1, Math.round(sec / 60));
      const leaveBy = (u.walk_minutes || 0) * 60 + 120;
      const sfx = fav ? `fav${fav}:${trip.id}` : `${trip.id}`;
      let msg = null;
      if (sec <= 300)
        msg = {
          type: 'eta5',
          title: `Bus ${view.bus.number} is about ${mins} min away`,
          body: `Arriving at ${s.name}. Head to your collection point now.`,
        };
      else if (sec <= leaveBy)
        msg = {
          type: 'leave',
          title: 'Time to leave',
          body: `Bus ${view.bus.number} reaches ${s.name} in about ${mins} min and you need about ${u.walk_minutes} min to walk there.`,
        };
      if (!msg) continue;
      const key = `${msg.type}:${sfx}`;
      if (
        await notify(
          db,
          u.id,
          simulatedMsg({ kind: 'eta', tripId: trip.id, key, title: msg.title, body: msg.body }, sim),
        )
      ) {
        sent++;
        if (u.email_reminders && !sim)
          await sendEmail(db, { userId: u.id, subject: msg.title, text: msg.body, key: `mail:${key}` });
      }
    }
  }
  return sent;
}

/** Notify when an admin posts a service update (delay, route change, cancellation, breakdown, temporary change). */
export async function announceServiceUpdate(db, su, resolved = false) {
  const users = await db.all(
    su.route_id == null
      ? "SELECT * FROM users WHERE role='student' AND active=1"
      : "SELECT * FROM users WHERE role='student' AND active=1 AND route_id = ?",
    ...(su.route_id == null ? [] : [su.route_id]),
  );
  const labels = {
    delay: 'Delay',
    route_change: 'Route change',
    cancellation: 'Cancellation',
    breakdown: 'Bus breakdown',
    temporary: 'Temporary change',
  };
  return broadcast(db, users, {
    kind: 'update',
    tripId: su.trip_id,
    key: `su:${su.id}:${resolved ? 'end' : 'new'}`,
    title: resolved ? `Resolved: ${su.title}` : `${labels[su.kind]}: ${su.title}`,
    body: resolved ? 'This service issue has been resolved.' : su.message,
  });
}
export { nowIso };

/**
 * Tell the supervisor currently assigned to a bus (docs/BUS_SUPERVISOR_PLAN.md §2.5). Separate from notifyAdmins on purpose:
 * supervisors never receive student broadcasts, only messages about their own buses. Returns how many were newly notified.
 */
export async function notifySupervisorsOfBus(db, busId, { kind = 'urgent', title, body, tripId = null, key }) {
  const sups = await db.all(
    `SELECT u.id FROM bus_supervisors bs JOIN users u ON u.id = bs.supervisor_id
      WHERE bs.bus_id = ? AND bs.unassigned_at IS NULL AND u.role = 'supervisor' AND u.active = 1`,
    busId,
  );
  let n = 0;
  for (const s of sups) if (await notify(db, s.id, { kind, title, body, tripId, key })) n++;
  return n;
}
