// Admin: drivers (their sign-in is managed in routes/driver.js) and which bus each one drives.
import { bad, conflict, str, int, bool, patched } from '../../util.js';
import { audit } from '../../services/audit.js';
import { insertRow } from '../../db/rows.js';
import { assignDriver, saveDriver } from '../../services/drivers.js';
import { busRow } from './buses.js';
import { actor } from './context.js';

// The columns an admin may see. Never `d.*`: the drivers table also holds the sign-in secrets
// (password_hash, session_version, failed_logins, locked_until), which must not leave the server.
const DRIVER_COLUMNS = 'd.id, d.name, d.phone, d.license_no, d.active, d.username, d.last_login_at';
// QA-D005: a phone is digits with an optional leading + (spaces and dashes allowed), 8-15 digits in total.
const PHONE = /^\+?[0-9][0-9 -]{6,18}[0-9]$/;
const PHONE_DIGITS = { min: 8, max: 15 };

function checkPhone(phone) {
  const digits = phone.replace(/\D/g, '').length;
  if (!PHONE.test(phone) || digits < PHONE_DIGITS.min || digits > PHONE_DIGITS.max)
    throw bad('Phone must be a phone number, for example +20 100 123 4567');
}

function driverBody(b, cur = {}) {
  const phone = patched(b, cur, 'phone', (v) => str(v, 'Phone', { max: 30, optional: true }));
  if (phone != null && b.phone !== undefined) checkPhone(phone);
  return {
    name: str(b.name ?? cur.name, 'Name', { max: 80 }),
    phone,
    license_no: patched(b, cur, 'license_no', (v) => str(v, 'License number', { max: 30, optional: true })),
    active: patched(b, cur, 'active', (v) => bool(v, 'Active'), 1),
  };
}

export function driverAdminRoutes(r, { db, exists, list, meta, filters }) {
  const driverById = (id) => db.get(`SELECT ${DRIVER_COLUMNS} FROM drivers d WHERE d.id = ?`, id);
  // QA-D003: two drivers cannot share a phone or a licence number (compared without spaces/dashes and case).
  async function uniqueDriver(v, selfId = 0) {
    if (
      v.phone &&
      (await db.get(
        "SELECT id FROM drivers WHERE regexp_replace(phone, '[^0-9+]', '', 'g') = regexp_replace(?, '[^0-9+]', '', 'g') AND id <> ?",
        v.phone,
        selfId,
      ))
    )
      throw conflict('Another driver already has this phone number');
    if (
      v.license_no &&
      (await db.get('SELECT id FROM drivers WHERE lower(license_no) = lower(?) AND id <> ?', v.license_no, selfId))
    )
      throw conflict('Another driver already has this licence number');
  }

  r.get('/drivers', async (req, res) => {
    const q = req.query;
    const f = filters().flag('d.active', q.active).search(['d.name', 'd.phone', 'd.license_no'], q.q);
    const out = await list(q, {
      select: `${DRIVER_COLUMNS}, (SELECT string_agg(b.number, ', ') FROM buses b WHERE b.driver_id = d.id) AS buses,
            (SELECT string_agg(DISTINCT r.code, ',') FROM buses b JOIN routes r ON r.id = b.route_id WHERE b.driver_id = d.id) AS routes`,
      base: 'FROM drivers d',
      filter: f,
      sorts: { name: 'd.name', newest: 'd.id DESC' },
      defaultSort: 'name',
    });
    res.json({ drivers: out.rows, ...meta(out) });
  });
  r.post('/drivers', async (req, res) => {
    const v = driverBody(req.body ?? {});
    await uniqueDriver(v);
    const { id } = await insertRow(db, 'drivers', v);
    await audit(db, { actor: actor(req), action: 'driver.create', entity: 'driver', id, detail: v.name });
    res.status(201).json({ driver: await driverById(id) });
  });
  r.put('/drivers/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const cur = await exists('drivers', id, 'Driver');
    const v = driverBody(req.body ?? {}, cur);
    await uniqueDriver(v, id);
    await saveDriver(db, actor(req), id, v, cur); // deactivation refused while preparing / on the road (services/drivers.js)
    res.json({ driver: await driverById(id) });
  });
  r.delete('/drivers/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const d = await exists('drivers', id, 'Driver');
    if (await db.get('SELECT id FROM buses WHERE driver_id = ? LIMIT 1', id))
      throw conflict('Unassign this driver from their bus first');
    if (await db.get('SELECT id FROM trips WHERE driver_id = ? LIMIT 1', id))
      throw conflict('This driver has trip history. Deactivate instead of deleting');
    await db.run('DELETE FROM drivers WHERE id = ?', id);
    await audit(db, { actor: actor(req), action: 'driver.delete', entity: 'driver', id, detail: d.name });
    res.json({ ok: true });
  });
  // assign driver to bus (and optionally route)
  // QA-BR002: moving a driver empties their previous bus; refused while a bus involved is on the road (services/drivers.js).
  r.post('/drivers/:id/assign', async (req, res) => {
    const id = int(req.params.id, 'id');
    const busId = int(req.body?.bus_id, 'Bus');
    const routeId = int(req.body?.route_id, 'Route', { optional: true });
    const { left_without_driver } = await assignDriver(db, actor(req), id, { busId, routeId });
    res.json({ bus: await busRow(db, busId), left_without_driver });
  });
}
