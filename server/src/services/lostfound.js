// M3 LF: lost and found rules. Students report and follow their own items; admins match a lost report with a found one,
// close or reopen them. Every admin action is audited, and the reporter is told after the change is saved (a notification
// failure never undoes the admin's action). The routes (routes/lostfound.js) only read the request and send the answer.
import { bad, conflict, notFound, nowIso, oneOf, payloadTooLarge, MAX_UPLOAD_BYTES } from '../util.js';
import { MB } from '../units.js';
import { audit } from './audit.js';
import { insertRow } from '../db/rows.js';
import { notify } from './notifier.js';
import { pagedList } from './paging.js';

export const LF_TYPES = ['lost', 'found'];
export const LF_STATUSES = ['open', 'matched', 'closed'];
const MAX_OPEN_PER_STUDENT = 10;
const MAX_ATTACHMENT_BYTES = MAX_UPLOAD_BYTES;
const ATTACHMENT_TYPES = ['image/png', 'image/jpeg', 'application/pdf'];
const COLS =
  'lf.id, lf.type, lf.description, lf.bus_id, lf.trip_id, lf.status, lf.matched_with, lf.admin_note, lf.attachment_media_type IS NOT NULL AS has_attachment, lf.created_at, lf.updated_at';
const byId = (db, id) => db.get(`SELECT ${COLS} FROM lost_found lf WHERE lf.id = ?`, id);

export function parseAttachment(body = {}) {
  if (body.attachment_media_type === undefined && body.attachment_base64 === undefined) return null;
  const mediaType = oneOf(body.attachment_media_type, 'File type', ATTACHMENT_TYPES);
  const base64 = body.attachment_base64;
  if (typeof base64 !== 'string' || !base64 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64))
    throw bad('The file could not be read');
  const data = Buffer.from(base64, 'base64');
  if (data.toString('base64') !== base64) throw bad('The file could not be read');
  if (data.length > MAX_ATTACHMENT_BYTES)
    throw payloadTooLarge(`The file is larger than ${MAX_ATTACHMENT_BYTES / MB} MB`);
  const signatures = {
    'image/png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    'image/jpeg': Buffer.from([0xff, 0xd8, 0xff]),
    'application/pdf': Buffer.from('%PDF-'),
  };
  if (!data.subarray(0, signatures[mediaType].length).equals(signatures[mediaType]))
    throw bad('The file type does not match its contents');
  return { mediaType, data };
}

export function sendAttachment(res, item) {
  if (!item || !item.attachment_data) throw notFound('Attachment not found');
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'application/pdf': 'pdf' }[item.attachment_media_type];
  res.set({
    'Content-Type': item.attachment_media_type,
    'Content-Length': item.attachment_data.length,
    'Content-Disposition': `attachment; filename="lost-found-${item.id}.${extension}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(item.attachment_data);
}

export async function studentAttachment(db, userId, id) {
  return db.get(
    'SELECT id, attachment_media_type, attachment_data FROM lost_found WHERE id = ? AND reporter_id = ?',
    id,
    userId,
  );
}

export async function adminAttachment(db, id) {
  return db.get('SELECT id, attachment_media_type, attachment_data FROM lost_found WHERE id = ?', id);
}

async function tell(db, item, title, body) {
  try {
    await notify(db, item.reporter_id, {
      kind: 'report',
      key: `lf:${item.id}:${item.status}:${Date.now()}`,
      title,
      body,
    });
  } catch (e) {
    console.error('[lostfound] notify failed:', e.message);
  }
}

// ---------- student ----------

/** Choices for the report form: every bus in service (or used in the last 14 days), and the student's own recent trips. */
export async function reportOptions(db, userId) {
  const [buses, trips] = await Promise.all([
    db.all(
      "SELECT id, number FROM buses WHERE status <> 'out_of_service' OR id IN (SELECT bus_id FROM trips WHERE service_date >= (now() AT TIME ZONE 'Africa/Cairo')::date - 14) ORDER BY number",
    ),
    db.all(
      `SELECT t.id, t.bus_id, t.scheduled_departure, b.number AS bus_number, r.code AS route_code
       FROM reservations rs JOIN trips t ON t.id = rs.trip_id JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id
       WHERE rs.user_id = ? AND rs.status IN ('confirmed','completed') AND t.service_date >= (now() AT TIME ZONE 'Africa/Cairo')::date - 14
       ORDER BY t.scheduled_departure DESC LIMIT 30`,
      userId,
    ),
  ]);
  return { buses, trips };
}

export const myReports = (db, userId) =>
  db.all(
    `SELECT ${COLS}, b.number AS bus_number FROM lost_found lf LEFT JOIN buses b ON b.id = lf.bus_id
   WHERE lf.reporter_id = ? ORDER BY lf.id DESC LIMIT 100`,
    userId,
  );

/** A new report. A trip implies its bus (and must agree with a bus given too). At most 10 open reports per student. */
export async function fileReport(db, userId, { type, description, busId = null, tripId = null, attachment = null }) {
  if (tripId != null) {
    const trip = await db.get('SELECT id, bus_id FROM trips WHERE id = ?', tripId);
    if (!trip) throw notFound('Trip not found');
    if (busId != null && busId !== trip.bus_id) throw bad('That trip was on a different bus');
    busId = trip.bus_id;
  }
  if (busId != null && !(await db.get('SELECT id FROM buses WHERE id = ?', busId))) throw notFound('Bus not found');
  const open = (await db.get("SELECT COUNT(*) AS c FROM lost_found WHERE reporter_id = ? AND status = 'open'", userId))
    .c;
  if (open >= MAX_OPEN_PER_STUDENT)
    throw conflict('You have too many open reports. Close the ones that are solved first', 'too_many');
  const { id } = await insertRow(db, 'lost_found', {
    type,
    description,
    bus_id: busId,
    trip_id: tripId,
    reporter_id: userId,
    attachment_media_type: attachment?.mediaType ?? null,
    attachment_data: attachment?.data ?? null,
  });
  return byId(db, id);
}

/** A student closes their own report (they found the item themselves, or no longer need it). */
export async function closeOwnReport(db, userId, id) {
  const item = await db.get('SELECT * FROM lost_found WHERE id = ? AND reporter_id = ?', id, userId);
  if (!item) throw notFound('Report not found');
  if (item.status === 'closed') throw conflict('This report is already closed');
  await db.run("UPDATE lost_found SET status = 'closed', updated_at = ? WHERE id = ?", nowIso(), id);
  return byId(db, id);
}

// ---------- admin ----------

/** The admin list. `filters` are already validated: { type, status, busId, from, to, like } (any may be absent). */
export function adminReports(db, { type, status, busId, from, to, like } = {}, page) {
  const where = [];
  const params = [];
  if (type) {
    where.push('lf.type = ?');
    params.push(type);
  }
  if (status) {
    where.push('lf.status = ?');
    params.push(status);
  }
  if (busId != null) {
    where.push('lf.bus_id = ?');
    params.push(busId);
  }
  if (from) {
    where.push("(lf.created_at AT TIME ZONE 'Africa/Cairo')::date >= ?");
    params.push(from);
  }
  if (to) {
    where.push("(lf.created_at AT TIME ZONE 'Africa/Cairo')::date <= ?");
    params.push(to);
  }
  if (like) {
    where.push("(lf.description ILIKE ? ESCAPE '!' OR u.name ILIKE ? ESCAPE '!' OR u.email ILIKE ? ESCAPE '!')");
    params.push(like, like, like);
  }
  return pagedList(db, {
    select: `${COLS}, b.number AS bus_number, u.name AS reporter_name, u.email AS reporter_email, t.scheduled_departure AS trip_departure`,
    base: 'FROM lost_found lf JOIN users u ON u.id = lf.reporter_id LEFT JOIN buses b ON b.id = lf.bus_id LEFT JOIN trips t ON t.id = lf.trip_id',
    where,
    params,
    page,
  });
}

/** Match a lost report with a found one (either id first). Both become 'matched' and point at each other; the owner is told. */
export async function matchReports(db, actor, { id, withId, note = null }) {
  if (id === withId) throw bad('Choose a different report to match with');
  const [x, y] = await db.tx(async () => {
    // lock both rows in id order so two admins matching at once cannot deadlock or double-match
    const rows = await db.all('SELECT * FROM lost_found WHERE id IN (?, ?) ORDER BY id FOR UPDATE', id, withId);
    const me = rows.find((z) => z.id === id);
    const other = rows.find((z) => z.id === withId);
    if (!me || !other) throw notFound('Report not found');
    if (me.type === other.type) throw bad('Match a lost report with a found report');
    if (me.status !== 'open' || other.status !== 'open') throw conflict('Only open reports can be matched');
    const now = nowIso();
    const set =
      "UPDATE lost_found SET status = 'matched', matched_with = ?, admin_note = COALESCE(?, admin_note), updated_at = ? WHERE id = ?";
    await db.run(set, other.id, note, now, me.id);
    await db.run(set, me.id, note, now, other.id);
    await audit(db, { actor, action: 'lostfound.match', entity: 'lost_found', id: me.id, detail: `with #${other.id}` });
    return [
      await db.get('SELECT * FROM lost_found WHERE id = ?', me.id),
      await db.get('SELECT * FROM lost_found WHERE id = ?', other.id),
    ];
  });
  await tell(
    db,
    x.type === 'lost' ? x : y,
    'Your lost item may have been found',
    note || 'Please visit the transport office with a student ID to collect it.',
  );
  return [x, y];
}

/** Close, reopen (which also undoes a match on both sides) or edit the note. `note` undefined = keep it. */
export async function updateReport(db, actor, id, { status = null, note }) {
  if (status == null && note === undefined) throw bad('Nothing to change');
  const item = await db.tx(async () => {
    const cur = await db.get('SELECT * FROM lost_found WHERE id = ? FOR UPDATE', id);
    if (!cur) throw notFound('Report not found');
    const newStatus = status ?? cur.status;
    const now = nowIso();
    if (status === 'open' && cur.status === 'matched' && cur.matched_with) {
      await db.run(
        "UPDATE lost_found SET status = 'open', matched_with = NULL, updated_at = ? WHERE id = ? AND matched_with = ?",
        now,
        cur.matched_with,
        cur.id,
      );
    }
    await db.run(
      'UPDATE lost_found SET status = ?, matched_with = ?, admin_note = ?, updated_at = ? WHERE id = ?',
      newStatus,
      newStatus === 'open' ? null : cur.matched_with,
      note === undefined ? cur.admin_note : note,
      now,
      id,
    );
    const action =
      status === 'closed' && cur.status !== 'closed'
        ? 'close'
        : status === 'open' && cur.status !== 'open'
          ? 'reopen'
          : 'note';
    await audit(db, { actor, action: `lostfound.${action}`, entity: 'lost_found', id, detail: note ?? newStatus });
    return { ...(await db.get('SELECT * FROM lost_found WHERE id = ?', id)), changed: action };
  });
  const { changed, ...out } = item;
  if (changed === 'close')
    await tell(
      db,
      out,
      'Your lost and found report was closed',
      out.admin_note || 'Contact the transport office if you still need help.',
    );
  return out;
}
