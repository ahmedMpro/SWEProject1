// Accessibility info per bus and per collection point (M4). Three-state flags: true / false / null ("not recorded").
import { bad, notFound, str } from '../util.js';
import { audit } from './audit.js';

export const FLAGS = ['ramp', 'priority_seats', 'step_free'];
const KINDS = {
  bus: { table: 'bus_accessibility', key: 'bus_id', parent: 'buses', label: 'Bus' },
  stop: { table: 'stop_accessibility', key: 'stop_id', parent: 'stops', label: 'Collection point' },
};

/** DB value (1 / 0 / null) to API value (true / false / null). */
const out = (v) => (v == null ? null : v === 1);
/** API value to DB value. Only true, false or null are accepted; anything else is a mistake, not "unknown". */
function tri(v, name) {
  if (v === undefined || v === null) return null;
  if (v === true) return 1;
  if (v === false) return 0;
  throw bad(`${name} must be yes, no or not recorded`);
}

const view = (row, extra) => ({
  ...extra,
  ramp: out(row?.ramp),
  priority_seats: out(row?.priority_seats),
  step_free: out(row?.step_free),
  note: row?.note ?? null,
  recorded: Boolean(row),
  updated_at: row?.updated_at ?? null,
});

/** Every active bus and stop with its info; ones nobody has filled in come back with all flags null and recorded:false. */
export async function listAccessibility(db) {
  const buses = await db.all(
    `SELECT b.id, b.number, a.* FROM buses b LEFT JOIN bus_accessibility a ON a.bus_id = b.id ORDER BY b.number`,
  );
  const stops = await db.all(
    `SELECT s.id, s.name, a.* FROM stops s LEFT JOIN stop_accessibility a ON a.stop_id = s.id WHERE s.active = 1 ORDER BY s.name`,
  );
  return {
    buses: buses.map((r) => view(r.bus_id == null ? null : r, { bus_id: r.id, number: r.number })),
    stops: stops.map((r) => view(r.stop_id == null ? null : r, { stop_id: r.id, name: r.name })),
  };
}

export async function setAccessibility(db, admin, kind, id, body) {
  const k = KINDS[kind];
  if (!(await db.get(`SELECT id FROM ${k.parent} WHERE id = ?`, id))) throw notFound(`${k.label} not found`);
  const v = Object.fromEntries(
    FLAGS.map((f) => [
      f,
      tri(body?.[f], f === 'ramp' ? 'Ramp' : f === 'step_free' ? 'Step-free access' : 'Priority seats'),
    ]),
  );
  const note = str(body?.note, 'Note', { max: 300, optional: true }) || null;
  await db.run(
    `INSERT INTO ${k.table} (${k.key}, ramp, priority_seats, step_free, note, updated_by, updated_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT (${k.key}) DO UPDATE SET ramp = EXCLUDED.ramp, priority_seats = EXCLUDED.priority_seats, step_free = EXCLUDED.step_free,
       note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
    id,
    v.ramp,
    v.priority_seats,
    v.step_free,
    note,
    admin.id,
    new Date().toISOString(),
  );
  await audit(db, {
    actor: admin,
    action: 'accessibility.update',
    entity: kind,
    id,
    detail: FLAGS.map((f) => `${f}=${v[f] == null ? 'not recorded' : v[f] ? 'yes' : 'no'}`).join(', '),
  });
  return view(await db.get(`SELECT * FROM ${k.table} WHERE ${k.key} = ?`, id), { [k.key]: id });
}

/** Forget what was recorded: back to "not recorded". */
export async function clearAccessibility(db, admin, kind, id) {
  const k = KINDS[kind];
  const r = await db.run(`DELETE FROM ${k.table} WHERE ${k.key} = ?`, id);
  if (!r.changes) throw notFound('Nothing is recorded for this item');
  await audit(db, { actor: admin, action: 'accessibility.clear', entity: kind, id, detail: 'reset to not recorded' });
}
