// SOS emergency alerts (M4). A student presses the button on the Track screen; admins see it at once, acknowledge it and
// resolve it. Honesty: the position stored is the bus's last known GPS fix with its own timestamp, or nothing at all.
import * as transit from './transit.js';
import { notify, notifyAdmins, notifySupervisorsOfBus } from './notifier.js';
import { audit } from './audit.js';
import { insertRow } from '../db/rows.js';
import { conflict, notFound, tooManyRequests } from '../util.js';
import { SECOND_MS, MINUTE_MS, HOUR_MS } from '../units.js';

export const RATE_WINDOW_MIN = 10;
export const RATE_MAX = 3;
const DUPLICATE_WINDOW_MIN = 5;
/** Trip states an alert can be sent from. */
const RUNNING = ['preparing', 'departed'];
const iso = (ms) => new Date(ms).toISOString();

/**
 * The bus's last known GPS fix as { lat, lng, ts }, or null when it never reported one. Uses M2's getLastFix as soon as
 * transit.js exports it; until then it reads the latest row of bus_positions (the same table) read-only.
 */
export async function lastFix(db, busId) {
  const f =
    typeof transit.getLastFix === 'function'
      ? await transit.getLastFix(db, busId)
      : await db.get('SELECT lat, lng, ts FROM bus_positions WHERE bus_id = ?', busId);
  if (!f || f.lat == null || f.lng == null || !f.ts) return null;
  return { lat: Number(f.lat), lng: Number(f.lng), ts: new Date(f.ts).toISOString() };
}

const SELECT = `SELECT s.id, s.user_id, s.user_name, s.bus_id, s.trip_id, s.lat, s.lng, s.fix_ts, s.status, s.created_at,
  s.acknowledged_at, s.resolved_at, b.number AS bus_number, r.code AS route_code, r.name AS route_name,
  ack.name AS acknowledged_by_name, u.email AS user_email
  FROM sos_alerts s LEFT JOIN buses b ON b.id = s.bus_id LEFT JOIN trips t ON t.id = s.trip_id LEFT JOIN routes r ON r.id = t.route_id
  LEFT JOIN users ack ON ack.id = s.acknowledged_by LEFT JOIN users u ON u.id = s.user_id`;

/** API shape: the position is an object with its age, or null (never a guess). */
export function alertView(row, now = Date.now()) {
  if (!row) return null;
  const { lat, lng, fix_ts, ...rest } = row;
  return {
    ...rest,
    position:
      lat == null
        ? null
        : {
            lat,
            lng,
            ts: fix_ts,
            age_seconds: Math.max(0, Math.round((now - new Date(fix_ts).getTime()) / SECOND_MS)),
          },
  };
}

const positionText = (fix, now) =>
  fix
    ? `Last known position ${fix.lat.toFixed(5)}, ${fix.lng.toFixed(5)} (GPS fix ${Math.max(1, Math.ceil((now - new Date(fix.ts).getTime()) / MINUTE_MS))} min old).`
    : 'Last position unknown: the bus has no GPS fix.';

/**
 * Raise an alert for a running trip. Per-user rate limit (RATE_MAX per RATE_WINDOW_MIN) and an identical open alert for the
 * same trip within a few minutes is returned instead of creating a second one. Admins are notified and the action audited.
 */
/** An alert is only for a trip that is under way (or about to leave). */
async function runningTrip(db, tripId) {
  const trip = await db.get(
    `SELECT t.id, t.bus_id, t.status, b.number AS bus_number, r.code AS route_code, r.name AS route_name
     FROM trips t JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id WHERE t.id = ?`,
    tripId,
  );
  if (!trip) throw notFound('Trip not found');
  if (!RUNNING.includes(trip.status))
    throw conflict('This trip is not running, so an alert cannot be sent for it', 'trip_not_running');
  return trip;
}

async function checkAlertRate(db, user, now) {
  const recent = (
    await db.get(
      'SELECT COUNT(*) AS c FROM sos_alerts WHERE user_id = ? AND created_at > ?',
      user.id,
      iso(now - RATE_WINDOW_MIN * MINUTE_MS),
    )
  ).c;
  if (recent >= RATE_MAX)
    throw tooManyRequests(
      'You have already sent several emergency alerts. If this is still an emergency, call campus security now.',
    );
}

/** The same student's open alert for this trip from the last few minutes (pressing twice sends one alert), or null. */
const recentOpenAlert = (db, user, trip, now) =>
  db.get(
    `${SELECT} WHERE s.user_id = ? AND s.trip_id = ? AND s.status <> 'resolved' AND s.created_at > ? ORDER BY s.id DESC LIMIT 1`,
    user.id,
    trip.id,
    iso(now - DUPLICATE_WINDOW_MIN * MINUTE_MS),
  );

/** Run a follow-up step after the alert is stored; a failure is logged and never loses the alert. */
async function bestEffort(what, fn, fallback = null) {
  try {
    return await fn();
  } catch (e) {
    console.error(`[sos] ${what} failed`, e?.message ?? e);
    return fallback;
  }
}

export async function createAlert(db, user, tripId, now = Date.now()) {
  const trip = await runningTrip(db, tripId);
  await checkAlertRate(db, user, now);
  const open = await recentOpenAlert(db, user, trip, now);
  if (open) return { alert: alertView(open, now), duplicate: true, notified: null };

  const fix = await lastFix(db, trip.bus_id);
  const { id } = await insertRow(db, 'sos_alerts', {
    user_id: user.id,
    user_name: user.name,
    bus_id: trip.bus_id,
    trip_id: trip.id,
    lat: fix?.lat ?? null,
    lng: fix?.lng ?? null,
    fix_ts: fix?.ts ?? null,
    created_at: iso(now),
  });

  // The alert is stored before anything else, so a failure below never loses it; admins also see it on the SOS page.
  const message = {
    kind: 'urgent',
    tripId: trip.id,
    title: `SOS: bus ${trip.bus_number} (${trip.route_name})`,
    body: `${user.name} pressed the emergency button. ${positionText(fix, now)}`,
  };
  const notified = await bestEffort('notify admins', () => notifyAdmins(db, { ...message, key: `sos:${id}` }), 0);
  // The bus's supervisor (if any) is on board or nearby: tell them too. Not counted in `notified` (that is admins).
  await bestEffort('notify supervisor', () =>
    notifySupervisorsOfBus(db, trip.bus_id, { ...message, key: `sos:${id}:supervisor` }),
  );
  await bestEffort('audit', () =>
    audit(db, {
      actor: { id: user.id, name: user.name },
      action: 'sos.create',
      entity: 'sos_alert',
      id,
      detail: `bus ${trip.bus_number}, trip ${trip.id}, ${fix ? 'last fix recorded' : 'last position unknown'}`,
    }),
  );

  return { alert: alertView(await db.get(`${SELECT} WHERE s.id = ?`, id), now), duplicate: false, notified };
}

export async function listAlerts(db, { status = null, limit = 200 } = {}, now = Date.now()) {
  const rows = await db.all(
    `${SELECT} ${status ? 'WHERE s.status = ?' : ''}
     ORDER BY CASE s.status WHEN 'new' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END, s.id DESC LIMIT ?`,
    ...(status ? [status] : []),
    limit,
  );
  const c = await db.all('SELECT status, COUNT(*) AS n FROM sos_alerts GROUP BY status');
  const counts = { new: 0, acknowledged: 0, resolved: 0, ...Object.fromEntries(c.map((x) => [x.status, x.n])) };
  return { alerts: rows.map((r) => alertView(r, now)), counts };
}

/** The signed-in student's most recent alert from the last hour, so the button can show "an admin has seen it". */
export async function myLatest(db, userId, now = Date.now()) {
  const row = await db.get(
    `${SELECT} WHERE s.user_id = ? AND s.created_at > ? ORDER BY s.id DESC LIMIT 1`,
    userId,
    iso(now - HOUR_MS),
  );
  return alertView(row, now);
}

/** Admin moves an alert forward: new -> acknowledged -> resolved (new -> resolved is allowed). Audited. */
export async function advance(db, admin, id, to, now = Date.now()) {
  const stamp = iso(now);
  const cur = await db.get('SELECT * FROM sos_alerts WHERE id = ?', id);
  if (!cur) throw notFound('Alert not found');
  let changed;
  if (to === 'acknowledged') {
    changed = (
      await db.run(
        "UPDATE sos_alerts SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = ? WHERE id = ? AND status = 'new'",
        admin.id,
        stamp,
        id,
      )
    ).changes;
  } else {
    changed = (
      await db.run(
        "UPDATE sos_alerts SET status = 'resolved', resolved_by = ?, resolved_at = ?, acknowledged_by = COALESCE(acknowledged_by, ?), acknowledged_at = COALESCE(acknowledged_at, ?) WHERE id = ? AND status <> 'resolved'",
        admin.id,
        stamp,
        admin.id,
        stamp,
        id,
      )
    ).changes;
  }
  if (!changed) throw conflict(`This alert is already ${cur.status}`, 'already_done');
  await audit(db, {
    actor: admin,
    action: to === 'acknowledged' ? 'sos.acknowledge' : 'sos.resolve',
    entity: 'sos_alert',
    id,
    detail: `bus alert from ${cur.user_name}`,
  });
  if (to === 'acknowledged' && cur.user_id) {
    try {
      await notify(db, cur.user_id, {
        kind: 'update',
        key: `sos:${id}:ack`,
        title: 'Your emergency alert was received',
        body: 'An administrator has seen your alert.',
      });
    } catch (e) {
      console.error('[sos] notify student failed', e?.message ?? e);
    }
  }
  return alertView(await db.get(`${SELECT} WHERE s.id = ?`, id), now);
}
