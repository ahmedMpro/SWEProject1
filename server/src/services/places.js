// Places the errand planner can use, name matching in Arabic and English, and opening-hours checks.
// Nothing off-campus is invented: admins add those places.
import { dayKey, pad } from '../util.js';
import { validCoord } from '../geo.js';
import { insertRow } from '../db/rows.js';

/** Minutes a student is assumed to stay at a place of a category without its own default. */
const DEFAULT_STAY_MIN = 15;

/** Default time spent per category (minutes). */
export const CATEGORY_DEFAULTS = {
  bank: 20,
  pharmacy: 10,
  printing: 10,
  food: 20,
  registrar: 15,
  library: 30,
  clinic: 20,
  worship: 15,
  building: 10,
  shop: 15,
  other: 15,
};
export const CATEGORIES = Object.keys(CATEGORY_DEFAULTS);

/** Words that mean a category, in both languages (normalised form). */
const CATEGORY_WORDS = {
  bank: ['bank', 'atm', 'بنك', 'ماكينه'],
  pharmacy: ['pharmacy', 'chemist', 'صيدليه'],
  printing: ['print', 'printing', 'copy', 'photocopy', 'طباعه', 'تصوير', 'سنتر'],
  food: ['food', 'eat', 'lunch', 'cafe', 'cafeteria', 'restaurant', 'coffee', 'اكل', 'كافتيريا', 'مطعم', 'قهوه', 'غدا'],
  registrar: ['registrar', 'registration', 'admissions', 'شؤون', 'تسجيل'],
  library: ['library', 'مكتبه'],
  clinic: ['clinic', 'doctor', 'عياده', 'دكتور'],
  worship: ['mosque', 'prayer', 'مسجد', 'صلاه'],
  shop: ['shop', 'store', 'bookstore', 'محل', 'مكتبه'],
};

/** Lowercase, drop Arabic diacritics, unify letter variants and the "ال" prefix so "الصيدلية" matches "صيدلية". */
export function normalise(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^a-z0-9؀-ۿ ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w))
    .join(' ');
}

/** Buildings, facilities, food outlets and the main rooms named on the campus map (names only, no coordinates). Keep in step with CampusMap.jsx. */
const CAMPUS_PLACES = [
  ['R Building', '', 'building'],
  ['N Building', '', 'building'],
  ['S Building', '', 'building'],
  ['Pharmacy Building', 'مبنى الصيدلة', 'building'],
  ['E Building', '', 'building'],
  ['Main Building', 'المبنى الرئيسي', 'building'],
  ['Mosque', 'المسجد', 'worship'],
  ['Dental clinic', 'عيادة الأسنان', 'clinic'],
  ['Copy center', 'سنتر التصوير', 'printing'],
  ['Basketball court', 'ملعب كرة السلة', 'other'],
  ['Bookstore', 'متجر الكتب', 'shop'],
  ['Gym', 'الجيم', 'other'],
  ['Clinics (S Building)', 'العيادات (مبنى S)', 'clinic'],
  ['R2go, The Backyard', '', 'food'],
  ['Shobrawy, Man’oucheh', '', 'food'],
  ['Cinnabon, TBS', '', 'food'],
  ['Transit', '', 'food'],
  ['Shawerma Elsham', '', 'food'],
  ['Batates & Zalabeya', '', 'food'],
  ['Adam’s', '', 'food'],
  ['Farghaly', '', 'food'],
];
const seeded = new WeakMap();
/**
 * Add any campus place that is not in the table yet (matched by name, so it is safe to run on every boot). Async and memoised per database: app.js starts it at boot and
 * every reader of places awaits the same promise, so nothing reads the table before the campus places exist.
 */
export function ensureCampusPlaces(db) {
  if (!seeded.has(db)) {
    seeded.set(
      db,
      (async () => {
        // The check runs inside the transaction under an advisory lock, so two servers (or two requests) booting at the
        // same time cannot both see a place as missing and each insert it.
        await db.tx(async () => {
          await db.run('SELECT pg_advisory_xact_lock(?)', 884201);
          const have = new Set(
            (await db.all("SELECT name_en FROM places WHERE area = 'campus'")).map((r) => r.name_en),
          );
          for (const [en, ar, cat] of CAMPUS_PLACES) {
            if (have.has(en)) continue;
            await db.run(
              "INSERT INTO places (name_en, name_ar, area, category, default_stay_min) VALUES (?,?,'campus',?,?)",
              en,
              ar,
              cat,
              CATEGORY_DEFAULTS[cat],
            );
          }
        });
      })().catch((e) => {
        seeded.delete(db);
        throw e;
      }),
    );
  }
  return seeded.get(db);
}

const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
/** Unknown hours count as open (we never claim a place is closed without data). */
export function isOpenAt(place, ms) {
  const d = new Date(ms);
  if (place.closed_days && String(place.closed_days).split(',').includes(dayKey(d))) return false;
  if (place.opens && place.closes) {
    const m = d.getHours() * 60 + d.getMinutes();
    const a = minutesOf(place.opens);
    const b = minutesOf(place.closes);
    return a <= b ? m >= a && m < b : m >= a || m < b;
  }
  return true;
}
export const hm = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * Match what the student said to saved places. Exact name -> matched; several fits -> candidates; nothing -> null.
 * The model never picks a place: this is plain string matching.
 */
export async function matchPlace(db, raw, category = null) {
  await ensureCampusPlaces(db);
  const all = await db.all('SELECT * FROM places WHERE active = 1');
  const q = normalise(raw);
  const named =
    q.length >= 2
      ? all.filter((p) => {
          const names = [normalise(p.name_en), normalise(p.name_ar)].filter(Boolean);
          return names.some((n) => n === q || (q.length >= 3 && (n.includes(q) || q.includes(n))));
        })
      : [];
  const exact = named.filter((p) => [normalise(p.name_en), normalise(p.name_ar)].includes(q));
  if (exact.length === 1) return { matched_place_id: exact[0].id, candidates: [] };
  if (named.length === 1) return { matched_place_id: named[0].id, candidates: [] };
  if (named.length > 1) return { matched_place_id: null, candidates: named.slice(0, 5).map((p) => p.id) };
  let cat = CATEGORIES.includes(category) ? category : null;
  if (!cat)
    cat = CATEGORIES.find((c) => (CATEGORY_WORDS[c] ?? []).some((w) => q.split(' ').includes(normalise(w)))) ?? null;
  const byCat = cat ? all.filter((p) => p.category === cat) : [];
  if (byCat.length === 1) return { matched_place_id: byCat[0].id, candidates: [] };
  if (byCat.length > 1) return { matched_place_id: null, candidates: byCat.slice(0, 5).map((p) => p.id) };
  return { matched_place_id: null, candidates: [] };
}

export const placeView = (p) =>
  p && {
    id: p.id,
    name_en: p.name_en,
    name_ar: p.name_ar,
    area: p.area,
    category: p.category,
    default_stay_min: p.default_stay_min,
    has_coords: p.lat != null && p.lng != null,
    opens: p.opens,
    closes: p.closes,
    closed_days: p.closed_days,
  };

export function inferPlaceCategory(name) {
  const q = normalise(name);
  if (/صيدليه|pharmacy|chemist/.test(q)) return 'pharmacy';
  if (/بنك|bank|atm/.test(q)) return 'bank';
  if (/مستشفى|hospital|عياده|clinic|doctor/.test(q)) return 'clinic';
  if (/مطعم|restaurant|كافيه|cafe|food/.test(q)) return 'food';
  if (/مول|mall|market|supermarket|سوبر|hyper|متجر|shop|store/.test(q)) return 'shop';
  if (/طباعه|printing|copy|photocopy/.test(q)) return 'printing';
  if (/جامع|mosque/.test(q)) return 'worship';
  return 'other';
}

/** Resolve a student-entered off-campus place through OpenStreetMap/Nominatim and cache it in places. */
export async function resolveCustomPlace(db, userId, name, { lat, lng } = {}) {
  const clean = String(name ?? '').trim();
  if (clean.length < 3) throw new Error('Place name is too short');
  if (clean.length > 120) throw new Error('Place name is too long');

  const q = normalise(clean);
  const existing = (await db.all("SELECT * FROM places WHERE active = 1 AND area = 'off_campus'")).find(
    (p) => normalise(p.name_en) === q || normalise(p.name_ar) === q,
  );
  if (existing) return placeView(existing);

  let resolved = null;
  if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
    resolved = { lat: Number(lat), lng: Number(lng), display_name: clean };
  } else {
    const params = new URLSearchParams({
      q: `${clean}, Egypt`,
      format: 'jsonv2',
      addressdetails: '1',
      limit: '5',
      countrycodes: 'eg',
    });
    const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
      headers: { 'User-Agent': 'CampusInMotion/1.0 (university bus errand planner)', Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('Place search is unavailable');
    const results = await response.json();
    if (!Array.isArray(results) || !results.length)
      throw new Error('Place not found. Add a nearby landmark or a more specific address.');
    resolved = results[0];
  }

  const resolvedLat = Number(resolved.lat);
  const resolvedLng = Number(resolved.lng);
  if (!validCoord(resolvedLat, resolvedLng)) throw new Error('Place has no valid location');
  const category = inferPlaceCategory(clean);
  const id = (
    await insertRow(db, 'places', {
      name_en: clean,
      name_ar: '',
      area: 'off_campus',
      category,
      lat: resolvedLat,
      lng: resolvedLng,
      default_stay_min: CATEGORY_DEFAULTS[category] ?? DEFAULT_STAY_MIN,
      active: 1,
      created_by: userId,
      source: 'student',
    })
  )?.id;
  if (!id) throw new Error('Could not save place');
  return placeView(await db.get('SELECT * FROM places WHERE id = ?', id));
}
