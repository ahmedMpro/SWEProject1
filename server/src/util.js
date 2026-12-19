import { BASE64_BYTES_PER_CHAR, MB } from './units.js';

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ---- factory methods: one per HTTP status the API answers with, so callers never repeat a bare status number ----
export const HTTP = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  TOO_MANY_REQUESTS: 429,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
};
export const bad = (m, code) => new HttpError(HTTP.BAD_REQUEST, m, code);
export const unauthorized = (m = 'Please sign in', code) => new HttpError(HTTP.UNAUTHORIZED, m, code);
export const forbidden = (m = 'Forbidden', code) => new HttpError(HTTP.FORBIDDEN, m, code);
export const notFound = (m = 'Not found') => new HttpError(HTTP.NOT_FOUND, m);
export const conflict = (m, code) => new HttpError(HTTP.CONFLICT, m, code);
export const payloadTooLarge = (m) => new HttpError(HTTP.PAYLOAD_TOO_LARGE, m);
export const tooManyRequests = (m) => new HttpError(HTTP.TOO_MANY_REQUESTS, m);
export const badGateway = (m) => new HttpError(HTTP.BAD_GATEWAY, m);

export const nowIso = () => new Date().toISOString();
export const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const dayKey = (d = new Date()) => DAY_KEYS[d.getDay()];

/** Combine 'YYYY-MM-DD' and 'HH:MM' (server local time) into an ISO instant. */
export function localToIso(date, hhmm) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0).toISOString();
}

/** 'HH:MM' of an instant in server local time (the inverse of localToIso), for sentences like "the 14:21 trip". */
export const localHhmm = (iso) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** 'HH:MM' -> minutes since midnight. */
export const hhmmToMinutes = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/** "14:05" in en-GB 24-hour form, for the facts handed to the AI wording service. */
export const clockTime = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

// ---- validation helpers: throw HttpError(400) with a precise message ----
const isBlank = (v) => v === undefined || v === null || v === '';
/** A blank value is null when optional, otherwise "X is required". */
function blankValue(name, optional) {
  if (optional) return null;
  throw bad(`${name} is required`);
}
/** A non-empty string is read as a number; anything else is left for the type check. */
const asNumber = (v) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : v);
function inRange(n, name, min, max) {
  if (n < min || n > max) throw bad(`${name} must be between ${min} and ${max}`);
  return n;
}

export function str(v, name, { min = 1, max = 200, optional = false } = {}) {
  if (isBlank(v)) return blankValue(name, optional);
  if (typeof v !== 'string') throw bad(`${name} must be text`);
  const t = v.trim();
  if (t.length < min) throw bad(`${name} is required`);
  if (t.length > max) throw bad(`${name} must be at most ${max} characters`);
  return t;
}
export function int(v, name, { min = -Infinity, max = Infinity, optional = false } = {}) {
  if (isBlank(v)) return blankValue(name, optional);
  const n = asNumber(v);
  if (!Number.isInteger(n)) throw bad(`${name} must be a whole number`);
  return inRange(n, name, min, max);
}
export function num(v, name, { min = -Infinity, max = Infinity, optional = false } = {}) {
  if (isBlank(v)) return blankValue(name, optional);
  const n = asNumber(v);
  if (typeof n !== 'number' || !Number.isFinite(n)) throw bad(`${name} must be a number`);
  return inRange(n, name, min, max);
}
export function oneOf(v, name, list, { optional = false } = {}) {
  if (isBlank(v) && optional) return null;
  if (!list.includes(v)) throw bad(`${name} must be one of: ${list.join(', ')}`);
  return v;
}
/**
 * A yes/no field as 1 or 0. Anything that is not clearly yes or no is refused (400). It used to become 0, so a malformed
 * `"active": null` or `"active": "yes"` silently deactivated a driver, stop, route, place or schedule.
 */
export function bool(v, name = 'Value') {
  if (v === true || v === 1 || v === 'true' || v === '1') return 1;
  if (v === false || v === 0 || v === 'false' || v === '0') return 0;
  throw bad(`${name} must be true or false`);
}
export function hhmm(v, name) {
  if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw bad(`${name} must be HH:MM (24h)`);
  return v;
}
/** A 'YYYY-MM-DD' date parameter. */
export function ymdParam(v, name) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad(`${name} must be YYYY-MM-DD`);
  return v;
}
/** Latitude and longitude ranges, shared by every form that takes a position. */
export const LAT_RANGE = { min: -90, max: 90 };
export const LNG_RANGE = { min: -180, max: 180 };

/**
 * One field of an edit form: when the request leaves it out, the current value stays (`fallback` when there is none);
 * otherwise `parse(value)` validates the new one. This is the rule every admin/student edit endpoint follows.
 */
export function patched(body, cur, key, parse, fallback = null) {
  return body[key] === undefined ? (cur[key] ?? fallback) : parse(body[key]);
}

/** A search box as an ILIKE pattern: `!` escapes %, _ and itself (use with ESCAPE '!'). */
export const likePattern = (v) => `%${str(v, 'search', { max: 80 }).replace(/[!%_]/g, (c) => `!${c}`)}%`;

export const MAX_UPLOAD_BYTES = 5 * MB;
/** An uploaded file sent as base64 text: refused when it is not base64 (400) or decodes to more than `maxBytes` (413). */
export function base64Upload(data, maxBytes = MAX_UPLOAD_BYTES) {
  if (typeof data !== 'string' || !data || !/^[A-Za-z0-9+/=\s]+$/.test(data)) throw bad('The file could not be read');
  if (data.length * BASE64_BYTES_PER_CHAR > maxBytes)
    throw payloadTooLarge(`The file is larger than ${Math.round(maxBytes / MB)} MB`);
  return data;
}
