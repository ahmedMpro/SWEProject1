// Admin: service updates, reports, student issue reports, the audit log and the dashboard counters.
import { bad, conflict, str, int, oneOf, ymd, ymdParam, nowIso } from '../../util.js';
import { audit } from '../../services/audit.js';
import { insertRow } from '../../db/rows.js';
import { announceServiceUpdate } from '../../services/notifier.js';
import { buildReport, defaultRange } from '../../services/reports.js';
import { attachThreads, adminReview, ISSUE_STATUSES, MESSAGE_MAX } from '../../services/issueThread.js';
import { MAX_DELAY_MIN } from '../../services/transit.js';
import { paging, filters, SERVICE_TZ } from '../../services/paging.js';
import { actor } from './context.js';

export const UPDATE_KINDS = ['delay', 'route_change', 'cancellation', 'breakdown', 'temporary'];
const ISSUE_LIST_STATUSES = ['open', 'in_review', 'resolved', 'dismissed'];
const ISSUE_CATEGORIES = ['bus', 'collection_point', 'route', 'service', 'other'];
const UPDATE_LIST_CAP = 200;
const ISSUE_LIST_CAP = 300;
const AUDIT_PAGE = { defaultLimit: 50, maxLimit: 200 };

export function updateRoutes(r, { db, exists, list, meta }) {
  const updateById = (id) => db.get('SELECT * FROM service_updates WHERE id = ?', id);
  r.get('/updates', async (req, res) => {
    const q = req.query;
    const f = filters()
      .flag('su.active', q.active)
      .eq('su.kind', q.kind ? oneOf(q.kind, 'kind', UPDATE_KINDS) : null)
      .search(['su.title', 'su.message'], q.q);
    const out = await list(q, {
      select: 'su.*, r.code AS route_code, b.number AS bus_number, u.name AS author',
      base: 'FROM service_updates su LEFT JOIN routes r ON r.id = su.route_id LEFT JOIN buses b ON b.id = su.bus_id LEFT JOIN users u ON u.id = su.created_by',
      filter: f,
      cap: UPDATE_LIST_CAP,
      sorts: { active: 'su.active DESC, su.id DESC', newest: 'su.id DESC', oldest: 'su.id ASC' },
      defaultSort: 'active',
    });
    res.json({ updates: out.rows, ...meta(out) });
  });
  r.post('/updates', async (req, res) => {
    const b = req.body ?? {};
    const v = {
      kind: oneOf(b.kind, 'Type', UPDATE_KINDS),
      title: str(b.title, 'Title', { max: 100 }),
      message: str(b.message, 'Message', { max: 500 }),
      route_id: int(b.route_id, 'Route', { optional: true }),
      bus_id: int(b.bus_id, 'Bus', { optional: true }),
      trip_id: int(b.trip_id, 'Trip', { optional: true }),
      delay_minutes: int(b.delay_minutes, 'Delay', { min: 0, max: MAX_DELAY_MIN, optional: true }),
      created_by: actor(req).id,
    };
    if (v.route_id != null) await exists('routes', v.route_id, 'Route');
    if (v.bus_id != null) await exists('buses', v.bus_id, 'Bus');
    if (v.trip_id != null) await exists('trips', v.trip_id, 'Trip');
    const { id } = await insertRow(db, 'service_updates', v);
    const su = await updateById(id);
    const notified = await announceServiceUpdate(db, su);
    await audit(db, {
      actor: actor(req),
      action: 'update.create',
      entity: 'service_update',
      id,
      detail: `${v.kind}: ${v.title}`,
    });
    res.status(201).json({ update: su, notified });
  });
  r.patch('/updates/:id/resolve', async (req, res) => {
    const id = int(req.params.id, 'id');
    const su = await exists('service_updates', id, 'Update');
    if (!su.active) throw conflict('Already resolved');
    await db.run('UPDATE service_updates SET active = 0, resolved_at = ? WHERE id = ?', nowIso(), id);
    const notified = await announceServiceUpdate(db, su, true);
    await audit(db, { actor: actor(req), action: 'update.resolve', entity: 'service_update', id, detail: su.title });
    res.json({ update: await updateById(id), notified });
  });
}

export function reportRoutes(r, { db, exists, list, meta }) {
  r.get('/reports', async (req, res) => {
    const d = defaultRange();
    const from = req.query.from ? ymdParam(req.query.from, 'from') : d.from;
    const to = req.query.to ? ymdParam(req.query.to, 'to') : d.to;
    if (from > to) throw bad('The start date must be before the end date');
    const routeId = int(req.query.route_id, 'Route', { optional: true });
    const busId = int(req.query.bus_id, 'Bus', { optional: true });
    if (routeId != null) await exists('routes', routeId, 'Route');
    if (busId != null) await exists('buses', busId, 'Bus');
    res.json(await buildReport(db, from, to, { routeId, busId }));
  });

  // ================= issues, audit =================
  r.get('/issues', async (req, res) => {
    const q = req.query;
    const f = filters()
      .eq('i.status', q.status ? oneOf(q.status, 'status', ISSUE_LIST_STATUSES) : null)
      .eq('i.category', q.category ? oneOf(q.category, 'category', ISSUE_CATEGORIES) : null)
      .search(['i.description', 'u.name', 'u.email'], q.q);
    const out = await list(q, {
      select:
        'i.*, u.name AS student_name, u.email AS student_email, b.number AS bus_number, s.name AS stop_name, r.code AS route_code',
      base: 'FROM issue_reports i JOIN users u ON u.id = i.user_id LEFT JOIN buses b ON b.id = i.bus_id LEFT JOIN stops s ON s.id = i.stop_id LEFT JOIN routes r ON r.id = i.route_id',
      filter: f,
      cap: ISSUE_LIST_CAP,
      sorts: {
        priority: "CASE i.status WHEN 'open' THEN 0 WHEN 'in_review' THEN 1 ELSE 2 END, i.id DESC",
        newest: 'i.id DESC',
        oldest: 'i.id ASC',
      },
      defaultSort: 'priority',
    });
    res.json({ issues: await attachThreads(db, out.rows), ...meta(out) });
  });
  // `admin_note` is a new reply added to the conversation (not a replacement of the old one). Setting the status to
  // 'resolved' only flags the admin side: the report closes once the student has confirmed too (services/issueThread.js).
  r.patch('/issues/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const cur = await exists('issue_reports', id, 'Report');
    const status = req.body?.status === undefined ? undefined : oneOf(req.body.status, 'Status', ISSUE_STATUSES);
    const note =
      req.body?.admin_note === undefined
        ? null
        : str(req.body.admin_note, 'Reply', { max: MESSAGE_MAX, optional: true });
    const out = await adminReview(db, cur, { status, note });
    await audit(db, { actor: actor(req), action: 'issue.update', entity: 'issue', id, detail: out.status });
    res.json({ issue: out.issue });
  });

  r.get('/audit', async (req, res) => {
    const q = req.query;
    const f = auditFilter(q);
    const page = paging(q, { sorts: { newest: 'id DESC', oldest: 'id ASC' }, defaultSort: 'newest', ...AUDIT_PAGE });
    const w = f.where.length ? `WHERE ${f.where.join(' AND ')}` : '';
    const distinct = async (col, where = '') =>
      (await db.all(`SELECT DISTINCT ${col} FROM audit_log ${where} ORDER BY ${col}`)).map((x) => x[col]);
    res.json({
      entries: await db.all(
        `SELECT * FROM audit_log ${w} ORDER BY ${page.orderBy} LIMIT ? OFFSET ?`,
        ...f.params,
        page.limit,
        page.offset,
      ),
      total: (await db.get(`SELECT COUNT(*) AS c FROM audit_log ${w}`, ...f.params)).c,
      limit: page.limit,
      offset: page.offset,
      sort: page.sort,
      actors: await distinct('actor_name', 'WHERE actor_name IS NOT NULL'),
      entities: await distinct('entity'),
      actions: await distinct('action'),
    });
  });

  r.get('/overview', async (_req, res) => {
    const today = ymd();
    const c = async (sql, ...p) => (await db.get(sql, ...p)).c;
    res.json({
      buses: await db.all('SELECT status, COUNT(*) AS count FROM buses GROUP BY status'),
      trips_today: await c('SELECT COUNT(*) AS c FROM trips WHERE service_date = ?', today),
      live: await c("SELECT COUNT(*) AS c FROM trips WHERE status='departed'"),
      open_issues: await c(
        "SELECT COUNT(*) AS c FROM issue_reports WHERE status IN ('open','in_review') AND NOT admin_resolved",
      ),
      active_updates: await c('SELECT COUNT(*) AS c FROM service_updates WHERE active = 1'),
      open_anomalies: await c(
        "SELECT COUNT(*) AS c FROM anomalies WHERE status = 'open' AND severity IN ('warning','critical')",
      ),
      open_incidents: await c("SELECT COUNT(*) AS c FROM supervisor_incidents WHERE status <> 'resolved'"),
      reservations_today: await c(
        "SELECT COUNT(*) AS c FROM reservations rs JOIN trips t ON t.id = rs.trip_id WHERE t.service_date = ? AND rs.status='confirmed'",
        today,
      ),
    });
  });
}

/** The audit log's filters: entity, action, actor, local date range and a search box. */
function auditFilter(q) {
  const f = filters();
  if (q.entity) f.add('entity = ?', str(q.entity, 'entity', { max: 40 }));
  if (q.action) f.add('action = ?', str(q.action, 'action', { max: 60 }));
  if (q.actor) f.add('actor_name = ?', str(q.actor, 'actor', { max: 80 }));
  const localDay = `(ts AT TIME ZONE '${SERVICE_TZ}')::date`;
  if (q.from) f.add(`${localDay} >= ?`, ymdParam(q.from, 'from'));
  if (q.to) f.add(`${localDay} <= ?`, ymdParam(q.to, 'to'));
  if (q.from && q.to && q.from > q.to) throw bad('The start date must be before the end date');
  return f.search(['actor_name', 'action', 'detail'], q.q);
}
