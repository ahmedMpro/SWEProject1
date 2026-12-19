// Admin: routes and their collection points (stops).
import { bad, conflict, str, int, num, bool, patched, LAT_RANGE, LNG_RANGE } from '../../util.js';
import { validCoord } from '../../geo.js';
import { audit } from '../../services/audit.js';
import { insertRow, updateRow } from '../../db/rows.js';
import { updateRoute, setRouteStops } from '../../services/routeAdmin.js';
import { actor } from './context.js';

const DEFAULT_SPEED_KMH = 28;
const SPEED_KMH = { min: 5, max: 90 };
const MAX_ROUTE_STOPS = 30;

function routeBody(b, cur = {}) {
  return {
    code: str(b.code ?? cur.code, 'Route code', { max: 12 }).toUpperCase(),
    name: str(b.name ?? cur.name, 'Route name', { max: 60 }),
    area: patched(b, cur, 'area', (v) => str(v, 'Area', { max: 60, optional: true })),
    active: patched(b, cur, 'active', (v) => bool(v, 'Active'), 1),
    avg_speed_kmh: num(b.avg_speed_kmh ?? cur.avg_speed_kmh ?? DEFAULT_SPEED_KMH, 'Average speed', SPEED_KMH),
  };
}
function stopBody(b, cur = {}) {
  const lat = num(b.lat ?? cur.lat, 'Latitude', LAT_RANGE);
  const lng = num(b.lng ?? cur.lng, 'Longitude', LNG_RANGE);
  if (!validCoord(lat, lng)) throw bad('Invalid coordinates');
  return {
    name: str(b.name ?? cur.name, 'Name', { max: 80 }),
    lat,
    lng,
    area: patched(b, cur, 'area', (v) => str(v, 'Area', { max: 60, optional: true })),
    active: patched(b, cur, 'active', (v) => bool(v, 'Active'), 1),
  };
}

/** The stops of every route, grouped by route id, from one ordered query. */
function groupStops(links) {
  const stopsOf = new Map();
  for (const { _route_id: rid, ...st } of links) {
    if (!stopsOf.has(rid)) stopsOf.set(rid, []);
    stopsOf.get(rid).push(st);
  }
  return stopsOf;
}

export function networkRoutes(r, { db, exists }) {
  const routeFull = async (id) => {
    const route = await db.get('SELECT * FROM routes WHERE id = ?', id);
    if (!route) return null;
    return {
      ...route,
      stops: await db.all(
        'SELECT s.*, rs.seq FROM route_stops rs JOIN stops s ON s.id = rs.stop_id WHERE rs.route_id = ? ORDER BY rs.seq',
        id,
      ),
    };
  };
  const stopById = (id) => db.get('SELECT * FROM stops WHERE id = ?', id);

  // ---- routes ----
  r.get('/routes', async (_req, res) => {
    const [all, links] = await Promise.all([
      db.all('SELECT * FROM routes ORDER BY code'),
      db.all(
        'SELECT s.*, rs.seq, rs.route_id AS _route_id FROM route_stops rs JOIN stops s ON s.id = rs.stop_id ORDER BY rs.route_id, rs.seq',
      ),
    ]);
    const stopsOf = groupStops(links);
    res.json({
      routes: all.map((route) => ({ ...route, stops: stopsOf.get(route.id) ?? [] })),
      stops: await db.all(
        `SELECT s.*, (SELECT COUNT(*) FROM route_stops rs WHERE rs.stop_id = s.id) AS route_count FROM stops s ORDER BY s.is_campus DESC, s.name`,
      ),
    });
  });
  r.post('/routes', async (req, res) => {
    const v = routeBody(req.body ?? {});
    if (await db.get('SELECT id FROM routes WHERE code = ?', v.code))
      throw conflict('A route with this code already exists');
    const { id } = await insertRow(db, 'routes', v);
    await audit(db, { actor: actor(req), action: 'route.create', entity: 'route', id, detail: v.code });
    res.status(201).json({ route: await routeFull(id) });
  });
  r.put('/routes/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const v = routeBody(req.body ?? {}, await exists('routes', id, 'Route'));
    const { notified } = await updateRoute(db, actor(req), id, v, { confirm: req.body?.confirm === true }); // QA-BR006 (services/routeAdmin.js)
    res.json({ route: await routeFull(id), notified });
  });
  r.put('/routes/:id/stops', async (req, res) => {
    const id = int(req.params.id, 'id');
    await exists('routes', id, 'Route');
    const ids = req.body?.stop_ids;
    if (!Array.isArray(ids) || ids.length > MAX_ROUTE_STOPS)
      throw bad('stop_ids must be an ordered list of collection point ids');
    await setRouteStops(
      db,
      actor(req),
      id,
      ids.map((x) => int(x, 'stop id')),
    );
    res.json({ route: await routeFull(id) });
  });
  r.delete('/routes/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const route = await exists('routes', id, 'Route');
    if (
      (await db.get('SELECT id FROM trips WHERE route_id = ? LIMIT 1', id)) ||
      (await db.get('SELECT id FROM buses WHERE route_id = ? LIMIT 1', id)) ||
      (await db.get('SELECT id FROM schedules WHERE route_id = ? LIMIT 1', id))
    )
      throw conflict('This route is used by buses, schedules or trips. Deactivate it instead');
    await db.run('DELETE FROM routes WHERE id = ?', id);
    await audit(db, { actor: actor(req), action: 'route.delete', entity: 'route', id, detail: route.code });
    res.json({ ok: true });
  });

  // ---- collection points ----
  r.post('/stops', async (req, res) => {
    const v = stopBody(req.body ?? {});
    const { id } = await insertRow(db, 'stops', v);
    await audit(db, { actor: actor(req), action: 'stop.create', entity: 'stop', id, detail: v.name });
    res.status(201).json({ stop: await stopById(id) });
  });
  r.put('/stops/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const cur = await exists('stops', id, 'Collection point');
    const v = stopBody(req.body ?? {}, cur);
    if (
      await db.get(
        "SELECT t.id FROM trips t JOIN route_stops rs ON rs.route_id = t.route_id WHERE rs.stop_id = ? AND t.status='departed'",
        id,
      )
    )
      throw conflict('A trip using this collection point is in progress');
    await updateRow(db, 'stops', id, { ...v, active: cur.is_campus ? 1 : v.active }); // the campus is always active
    await audit(db, { actor: actor(req), action: 'stop.update', entity: 'stop', id, detail: v.name });
    res.json({ stop: await stopById(id) });
  });
  r.delete('/stops/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const s = await exists('stops', id, 'Collection point');
    if (s.is_campus) throw conflict('The campus cannot be deleted');
    if (await db.get('SELECT 1 AS x FROM route_stops WHERE stop_id = ?', id))
      throw conflict('Remove this collection point from its routes first');
    await db.run('DELETE FROM stops WHERE id = ?', id);
    await audit(db, { actor: actor(req), action: 'stop.delete', entity: 'stop', id, detail: s.name });
    res.json({ ok: true });
  });
}
