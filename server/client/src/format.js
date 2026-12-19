import { t, tn, dateLocale } from './i18n';
import { DAY_MS, SECOND_MS, MINUTE_MS } from './constants';

/** 7 -> "07". */
export const pad2 = (n) => String(n).padStart(2, '0');
/** A Date as "YYYY-MM-DD" in local time (the form the server's service dates use). */
export const ymdOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
/** A Date's local clock time as "HH:MM" (now by default). */
export const hhmmOf = (d = new Date()) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
/** Whole seconds from `from` (an ISO time or ms) to `to` (default now), never negative. */
export const secondsSince = (from, to = Date.now()) =>
  Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / SECOND_MS));
/** Whole minutes from `from` to `to` (default now), never negative. */
export const minutesSince = (from, to = Date.now()) =>
  Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / MINUTE_MS));
/** "07:30" -> 450 */
export const hhmmToMinutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
/** 450 -> "07:30" */
export const minutesToHhmm = (x) => `${pad2(Math.floor(x / 60))}:${pad2(x % 60)}`;

export const fmtTime = (iso) =>
  iso ? new Date(iso).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' }) : '—';
export const fmtDateTime = (iso) =>
  iso
    ? new Date(iso).toLocaleString(dateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—';
export const fmtDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString(dateLocale(), { weekday: 'short', month: 'short', day: 'numeric' }) : '—';
/** Day keys as the server stores them, in Date#getDay() order (0 = Sunday). */
export const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** English day names, keyed by day key; pass them through t() when shown. */
export const DAY_NAME = {
  sun: 'Sunday',
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
};
export const DAY_SHORT = { sun: 'Sun', mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat' };
/** Day name for a day key or a getDay() number (0 = Sunday). */
export const dayName = (d) => DAY_NAME[typeof d === 'number' ? DAY_KEYS[d] : d];
/** "07:30" -> "7:30 AM" (translated AM/PM). */
export const fmt12 = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${pad2(m)} ${h < 12 ? t('AM') : t('PM')}`;
};
export const todayStr = () => ymdOf(new Date());
/** The local date `n` days before today, as "YYYY-MM-DD". */
export const daysAgo = (n) => ymdOf(new Date(Date.now() - n * DAY_MS));

export function fmtMins(sec) {
  if (sec == null) return '—';
  const m = Math.round(sec / 60);
  if (m < 1) return t('<1 min');
  if (m < 60) return t('{n} min', { n: m });
  return t('{h} h {m} min', { h: Math.floor(m / 60), m: m % 60 });
}
export function ago(sec) {
  if (sec == null) return '';
  if (sec < 60) return t('{n}s ago', { n: sec });
  const m = Math.round(sec / 60);
  if (m < 60) return t('{n} min ago', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('{n} h ago', { n: h });
  const d = Math.floor(h / 24);
  return d === 1 ? t('1 day ago') : t('{n} days ago', { n: d });
}
/** A lateness in minutes as "12 min", "3 h 42 min" or "2 days" (QA-UI043). */
export function fmtLate(minutes) {
  if (minutes == null) return '—';
  if (minutes >= 24 * 60) {
    const d = Math.floor(minutes / (24 * 60));
    return d === 1 ? t('1 day') : t('{n} days', { n: d });
  }
  return fmtMins(minutes * 60);
}
// English source labels; always pass them through t() when rendering (the language can change at runtime).
export const BUS_STATUS = {
  active: 'Active',
  waiting: 'Waiting at university',
  on_trip: 'On a trip',
  delayed: 'Delayed',
  out_of_service: 'Out of service',
};
export const TRIP_STATUS = {
  scheduled: 'Scheduled',
  preparing: 'Boarding',
  departed: 'On the road',
  completed: 'Completed',
  cancelled: 'Cancelled',
};
export const UPDATE_KIND = {
  delay: 'Delay',
  route_change: 'Route change',
  cancellation: 'Cancellation',
  breakdown: 'Breakdown',
  temporary: 'Temporary change',
};
/** What kind of arrival time this is (the server's eta.kind). */
export const ETA_KIND = {
  live: 'Live',
  scheduled: 'Scheduled estimate',
  estimate: 'Estimate',
  stale: 'Paused',
  overdue: 'No ETA',
  passed: 'Passed',
  unavailable: 'No ETA',
};
/** Label lookups that translate on read. */
export const etaKindLabel = (k) => t(ETA_KIND[k]);
export const busStatusLabel = (s) => (BUS_STATUS[s] ? t(BUS_STATUS[s]) : s);
export const tripStatusLabel = (s) => (TRIP_STATUS[s] ? t(TRIP_STATUS[s]) : s);
export const updateKindLabel = (k) => (UPDATE_KIND[k] ? t(UPDATE_KIND[k]) : k);
const TRIP_VERB = {
  preparing: 'Trip marked as preparing',
  departed: 'Trip marked as departed',
  completed: 'Trip marked as completed',
  cancelled: 'Trip cancelled',
};
export const tripVerb = (s) => t(TRIP_VERB[s] || s);
export { tn };
// ---------- CSV ----------
/** One CSV cell: quotes/commas/newlines escaped, and text starting with = + - @ neutralised against spreadsheet formula injection. */
export function csvCell(v) {
  if (v == null) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
/** Download text as a UTF-8 CSV (with BOM so Excel reads accents correctly). */
export function downloadCsv(filename, text) {
  const blob = new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), SECOND_MS);
}
export const ROUTE_COLORS = ['#2B63D9', '#0F1B2D', '#5C86D6', '#8A97AB', '#1E4BAE', '#8DB4F8'];
/** Each route's map colour, by route id: the routes in code order take ROUTE_COLORS in turn (the same on every map). */
export const routeColors = (routes) =>
  Object.fromEntries(
    [...routes]
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((r, i) => [r.id, ROUTE_COLORS[i % ROUTE_COLORS.length]]),
  );
