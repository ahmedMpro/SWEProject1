// Admin: the fleet.
import { bad, conflict, str, int, oneOf, patched } from '../../util.js';
import { audit } from '../../services/audit.js';
import { insertRow, updateRow } from '../../db/rows.js';
import { refreshBusStatus } from '../../services/transit.js';
import { changeBusDriver, checkDriverFreeForNewBus } from '../../services/drivers.js';
import { actor, MAX_BUS_CAPACITY } from './context.js';

export const BUS_STATUS = ['active', 'waiting', 'on_trip', 'delayed', 'out_of_service'];
/** Statuses only the system sets, from what the bus's trips are doing. */
const AUTOMATIC_STATUSES = ['on_trip', 'delayed'];
const BUS_NUMBER_MAX = 20;

// The bus's active supervisor comes from the same query (one LEFT JOIN on the unique active assignment): the cost stays flat.
const busCols =
  'b.*, d.name AS driver_name, r.code AS route_code, r.name AS route_name, sv.id AS supervisor_id, sv.name AS supervisor_name, sv.phone AS supervisor_phone';
const busFrom = `FROM buses b LEFT JOIN drivers d ON d.id = b.driver_id LEFT JOIN routes r ON r.id = b.route_id
    LEFT JOIN bus_supervisors bsv ON bsv.bus_id = b.id AND bsv.unassigned_at IS NULL LEFT JOIN users sv ON sv.id = bsv.supervisor_id`;
/** SELECT of a bus with its driver, route and supervisor names (append WHERE / ORDER BY). */
export const busSql = `SELECT ${busCols} ${busFrom}`;
export const withSupervisor = (row) =>
  row && {
    ...row,
    supervisor: row.supervisor_id
      ? { id: row.supervisor_id, name: row.supervisor_name, phone: row.supervisor_phone }
      : null,
  };
/** One bus as the admin pages show it. */
export const busRow = (db, id) => db.get(`${busSql} WHERE b.id = ?`, id);

export function busRoutes(r, ctx) {
  const { db, exists, activeDriver, list, meta, filters } = ctx;

  async function busBody(b, cur = {}) {
    const number = str(b.number ?? cur.number, 'Bus number', { max: BUS_NUMBER_MAX });
    const capacity = int(b.capacity ?? cur.capacity, 'Capacity', { min: 1, max: MAX_BUS_CAPACITY });
    const driver_id = patched(b, cur, 'driver_id', (v) => int(v, 'Driver', { optional: true }));
    const route_id = patched(b, cur, 'route_id', (v) => int(v, 'Route', { optional: true }));
    const status = oneOf(b.status ?? cur.status ?? 'waiting', 'Status', BUS_STATUS);
    // "On a trip" and "Delayed" describe what the bus's trips are doing; only the system sets them. An admin chooses
    // in service or out of service (sending the current value back unchanged is fine: the edit form does that).
    if (AUTOMATIC_STATUSES.includes(status) && status !== cur.status)
      throw bad(
        '"On a trip" and "Delayed" are set automatically from the bus\'s trips. Choose in service or out of service',
        'status_automatic',
      );
    // The plate is mandatory when a bus is created and can never be blanked. An edit that does not mention it keeps the
    // current value, so a bus saved before this rule (no plate) can still be updated by API calls that leave the plate alone.
    const plate =
      b.plate === undefined && cur.id !== undefined
        ? (cur.plate ?? null)
        : str(b.plate, 'Plate', { max: BUS_NUMBER_MAX });
    const status_note = patched(b, cur, 'status_note', (v) => str(v, 'Note', { max: 200, optional: true }));
    if (driver_id != null) await activeDriver(driver_id);
    if (route_id != null) await exists('routes', route_id, 'Route');
    return { number, capacity, driver_id, route_id, status, plate, status_note };
  }
  async function checkNumberFree(number) {
    if (await db.get('SELECT id FROM buses WHERE number = ?', number))
      throw conflict('A bus with this number already exists');
  }
  /** Lowering the capacity below the seats already reserved on an upcoming trip of this bus is refused. */
  async function checkCapacityKeepsSeats(busId, capacity, current) {
    if (capacity >= current) return;
    const max = (
      await db.get(
        `SELECT COALESCE(MAX(c),0) AS m FROM (SELECT COUNT(*) AS c FROM reservations rs JOIN trips t ON t.id = rs.trip_id
          WHERE t.bus_id = ? AND rs.status='confirmed' AND t.status IN ('scheduled','preparing') GROUP BY t.id) AS x`,
        busId,
      )
    ).m;
    if (capacity < max)
      throw conflict(`Capacity cannot go below ${max}: seats are already reserved on an upcoming trip`);
  }
  async function checkNotOnTheRoad(busId, status) {
    if (status !== 'out_of_service') return;
    if (await db.get("SELECT id FROM trips WHERE bus_id = ? AND status='departed'", busId))
      throw conflict('This bus is currently on a trip. Complete or cancel the trip first');
  }

  r.get('/buses', async (req, res) => {
    const q = req.query;
    const f = filters()
      .eq('b.status', q.status ? oneOf(q.status, 'status', BUS_STATUS) : null)
      .eq('b.route_id', int(q.route_id, 'Route', { optional: true }))
      .search(['b.number', 'b.plate', 'd.name'], q.q);
    const out = await list(q, {
      select: busCols,
      base: busFrom,
      filter: f,
      sorts: { number: 'b.number', status: 'b.status, b.number', capacity: 'b.capacity DESC, b.number' },
      defaultSort: 'number',
    });
    res.json({ buses: out.rows.map(withSupervisor), ...meta(out) });
  });
  r.post('/buses', async (req, res) => {
    const v = await busBody(req.body ?? {});
    await checkNumberFree(v.number);
    await checkDriverFreeForNewBus(db, v.driver_id); // QA-BR002: one driver, one bus
    const { id } = await insertRow(db, 'buses', v);
    await refreshBusStatus(db, id);
    await audit(db, { actor: actor(req), action: 'bus.create', entity: 'bus', id, detail: v.number });
    res.status(201).json({ bus: await busRow(db, id) });
  });
  r.put('/buses/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const cur = await exists('buses', id, 'Bus');
    const v = await busBody(req.body ?? {}, cur);
    if (v.number !== cur.number) await checkNumberFree(v.number);
    // Final Phase II audit (6.3, 6.5): the checks and the change are one transaction. The bus's open trips are locked first
    // (in id order), then the bus: the same trip -> bus order as reserve() and setTripStatus(). A reservation that holds a trip
    // lock finishes first and is counted below; one that comes later waits and then sees the new capacity. So lowering the
    // capacity while a student books can never leave more seats taken than the bus has.
    await db.tx(async () => {
      await db.all(
        "SELECT id FROM trips WHERE bus_id = ? AND status IN ('scheduled','preparing','departed') ORDER BY id FOR UPDATE",
        id,
      );
      const locked = await db.get('SELECT * FROM buses WHERE id = ? FOR UPDATE', id);
      await checkCapacityKeepsSeats(id, v.capacity, locked.capacity);
      await checkNotOnTheRoad(id, v.status);
      // a form that leaves the driver out keeps whoever drives the bus NOW (it may have changed since the form was read)
      const driverId = req.body?.driver_id === undefined ? locked.driver_id : v.driver_id;
      await changeBusDriver(db, locked, driverId); // same rules as Drivers > Assign; trips that follow the bus follow the change
      await updateRow(db, 'buses', id, { ...v, driver_id: driverId });
      await refreshBusStatus(db, id); // in service -> whatever its trips say (waiting / on a trip / delayed)
    });
    await audit(db, {
      actor: actor(req),
      action: 'bus.update',
      entity: 'bus',
      id,
      detail: `${v.number} status=${v.status}`,
    });
    res.json({ bus: await busRow(db, id) });
  });
  r.delete('/buses/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const bus = await exists('buses', id, 'Bus');
    if (await db.get('SELECT id FROM trips WHERE bus_id = ? LIMIT 1', id))
      throw conflict('This bus has trip history. Mark it out of service instead of deleting it');
    await db.run('DELETE FROM buses WHERE id = ?', id);
    await audit(db, { actor: actor(req), action: 'bus.delete', entity: 'bus', id, detail: bus.number });
    res.json({ ok: true });
  });
}
