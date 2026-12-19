// Admin: the places the errand planner knows (banks, pharmacies, campus buildings...).
import { bad, str, int, num, oneOf, bool, hhmm, patched, DAY_KEYS, LAT_RANGE, LNG_RANGE } from '../../util.js';
import { validCoord } from '../../geo.js';
import { audit } from '../../services/audit.js';
import { insertRow, updateRow } from '../../db/rows.js';
import { actor } from './context.js';

export const PLACE_CATEGORIES = [
  'bank',
  'pharmacy',
  'printing',
  'food',
  'registrar',
  'library',
  'clinic',
  'worship',
  'building',
  'shop',
  'other',
];
const AREAS = ['campus', 'off_campus'];
const DEFAULT_STAY_MIN = 15;
const MAX_WALK_MIN = 60;
const MAX_STAY_MIN = 240;

/** A field that may be cleared: left out keeps the current value, '' or null clears it, anything else is parsed. */
const clearable = (b, cur, key, parse) =>
  b[key] === undefined ? (cur[key] ?? null) : b[key] === '' || b[key] == null ? null : parse(b[key]);

/** Closed days as sent (a list or a comma string), or the current value when left out. */
function closedDays(b, cur) {
  if (b.closed_days === undefined) return cur.closed_days ?? null;
  const days = Array.isArray(b.closed_days)
    ? b.closed_days
    : String(b.closed_days || '')
        .split(',')
        .filter(Boolean);
  if (days.some((d) => !DAY_KEYS.includes(d))) throw bad('Closed days are not valid');
  return days.join(',') || null;
}

/** A place as its table columns, validated. `cur` is the stored place when editing (left-out fields keep their values). */
function placeBody(b, cur = {}) {
  const lat = clearable(b, cur, 'lat', (v) => num(v, 'Latitude', LAT_RANGE));
  const lng = clearable(b, cur, 'lng', (v) => num(v, 'Longitude', LNG_RANGE));
  if ((lat == null) !== (lng == null)) throw bad('Enter both latitude and longitude, or neither');
  if (lat != null && !validCoord(lat, lng)) throw bad('Invalid coordinates');
  const closed_days = closedDays(b, cur);
  const opens = clearable(b, cur, 'opens', (v) => hhmm(v, 'Opening time'));
  const closes = clearable(b, cur, 'closes', (v) => hhmm(v, 'Closing time'));
  if ((opens == null) !== (closes == null)) throw bad('Enter both opening and closing time, or neither');
  return {
    name_en: str(b.name_en ?? cur.name_en, 'English name', { max: 80 }),
    name_ar: str(b.name_ar ?? cur.name_ar ?? '', 'Arabic name', { max: 80, optional: true }) ?? '',
    area: oneOf(b.area ?? cur.area ?? 'off_campus', 'Area', AREAS),
    category: oneOf(b.category ?? cur.category ?? 'other', 'Category', PLACE_CATEGORIES),
    lat,
    lng,
    walk_min_from_campus_stop: patched(b, cur, 'walk_min_from_campus_stop', (v) =>
      int(v, 'Walk minutes', { min: 0, max: MAX_WALK_MIN, optional: true }),
    ),
    default_stay_min: patched(
      b,
      cur,
      'default_stay_min',
      (v) => int(v, 'Default stay', { min: 1, max: MAX_STAY_MIN }),
      DEFAULT_STAY_MIN,
    ),
    opens,
    closes,
    closed_days,
    active: patched(b, cur, 'active', (v) => bool(v, 'Active'), 1),
  };
}

export function placeRoutes(r, { db, exists, list, meta, filters }) {
  const placeById = (id) => db.get('SELECT * FROM places WHERE id = ?', id);
  r.get('/places', async (req, res) => {
    const q = req.query;
    const f = filters()
      .eq('p.area', q.area ? oneOf(q.area, 'area', AREAS) : null)
      .eq('p.category', q.category ? oneOf(q.category, 'category', PLACE_CATEGORIES) : null)
      .flag('p.active', q.active)
      .search(['p.name_en', 'p.name_ar'], q.q);
    const out = await list(q, {
      select: 'p.*',
      base: 'FROM places p',
      filter: f,
      sorts: { area: 'p.area, p.name_en', name: 'p.name_en', newest: 'p.id DESC' },
      defaultSort: 'area',
    });
    res.json({ places: out.rows, ...meta(out) });
  });
  r.post('/places', async (req, res) => {
    const v = placeBody(req.body ?? {});
    const { id } = await insertRow(db, 'places', v);
    await audit(db, { actor: actor(req), action: 'place.create', entity: 'place', id, detail: v.name_en });
    res.status(201).json({ place: await placeById(id) });
  });
  r.put('/places/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const v = placeBody(req.body ?? {}, await exists('places', id, 'Place'));
    await updateRow(db, 'places', id, v);
    await audit(db, { actor: actor(req), action: 'place.update', entity: 'place', id, detail: v.name_en });
    res.json({ place: await placeById(id) });
  });
  r.delete('/places/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const p = await exists('places', id, 'Place');
    await db.run('DELETE FROM places WHERE id = ?', id);
    await audit(db, { actor: actor(req), action: 'place.delete', entity: 'place', id, detail: p.name_en });
    res.json({ ok: true });
  });
}
