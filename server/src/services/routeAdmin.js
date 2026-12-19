// Route changes made by the transport office (Admin > Routes & collection points).
// * A route cannot be switched off, or have its collection points changed, while one of its trips is on the road.
// * QA-BR006: switching a route off never strands its students silently. Without confirm the answer is "N students use it"
//   (409 route_has_students); with confirm the route goes off and each of them is told to choose another route.
// The checks and the change run in one transaction with the route row locked; students are notified after it commits.
import { bad, conflict, notFound, nowIso } from '../util.js';
import { audit } from './audit.js';
import { notify } from './notifier.js';

const lockRoute = async (db, id) => {
  const route = await db.get('SELECT * FROM routes WHERE id = ? FOR UPDATE', id);
  if (!route) throw notFound('Route not found');
  return route;
};
const onTheRoad = (db, routeId) =>
  db.get("SELECT id FROM trips WHERE route_id = ? AND status = 'departed' LIMIT 1", routeId);

/** Update a route with validated values `v` ({ code, name, area, active, avg_speed_kmh }). Returns { notified }. */
export async function updateRoute(db, actor, id, v, { confirm = false } = {}) {
  const { cur, riders } = await db.tx(async () => {
    const cur = await lockRoute(db, id);
    if (v.code !== cur.code && (await db.get('SELECT id FROM routes WHERE code = ? AND id <> ?', v.code, id)))
      throw conflict('A route with this code already exists');
    let riders = [];
    if (!v.active && cur.active) {
      if (await onTheRoad(db, id)) throw conflict('A trip on this route is in progress');
      riders = await db.all("SELECT id FROM users WHERE role = 'student' AND active = 1 AND route_id = ?", id);
      if (riders.length && !confirm) {
        const e = conflict(
          `${riders.length} student(s) use this route. They will be told it is no longer running and asked to choose another route`,
          'route_has_students',
        );
        e.details = { students: riders.length };
        throw e;
      }
    }
    await db.run(
      'UPDATE routes SET code=?, name=?, area=?, active=?, avg_speed_kmh=? WHERE id=?',
      v.code,
      v.name,
      v.area,
      v.active,
      v.avg_speed_kmh,
      id,
    );
    await audit(db, {
      actor,
      action: 'route.update',
      entity: 'route',
      id,
      detail: `${v.code}${riders.length ? `; ${riders.length} student(s) notified` : ''}`,
    });
    return { cur, riders };
  });
  const key = `route-off:${id}:${nowIso().slice(0, 10)}`;
  for (const u of riders) {
    await notify(db, u.id, {
      kind: 'update',
      key,
      title: 'Your route is no longer running',
      body: `Route ${cur.code} (${cur.name}) has been switched off. Choose another route and collection point in My settings.`,
    });
  }
  return { notified: riders.length };
}

/** Replace a route's collection points with `stopIds`, in order. Students whose point left the route lose that choice. */
export async function setRouteStops(db, actor, id, stopIds) {
  if (new Set(stopIds).size !== stopIds.length) throw bad('A collection point can appear only once on a route');
  await db.tx(async () => {
    await lockRoute(db, id);
    const found = stopIds.length ? await db.all('SELECT id, is_campus FROM stops WHERE id = ANY(?)', stopIds) : [];
    if (found.length !== stopIds.length) throw notFound('Collection point not found');
    if (found.some((s) => s.is_campus))
      throw bad('The university campus is added automatically at both ends of every trip');
    if (await onTheRoad(db, id))
      throw conflict('A trip on this route is in progress. Change the stops after it finishes');
    await db.run('DELETE FROM route_stops WHERE route_id = ?', id);
    if (stopIds.length) {
      await db.run(
        'INSERT INTO route_stops (route_id, stop_id, seq) SELECT ?, s, n FROM unnest(?::int[]) WITH ORDINALITY AS x(s, n)',
        id,
        stopIds,
      );
    }
    // keep student selections valid
    await db.run(
      'UPDATE users SET stop_id = NULL WHERE route_id = ? AND stop_id IS NOT NULL AND stop_id NOT IN (SELECT stop_id FROM route_stops WHERE route_id = ?)',
      id,
      id,
    );
    await audit(db, { actor, action: 'route.stops', entity: 'route', id, detail: stopIds.join(',') });
  });
}
