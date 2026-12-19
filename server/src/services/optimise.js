// Capacity suggestions for admins: statistical rules over past seat reservations. The system proposes with its evidence;
// an admin decides. Walk-on riders are not counted (the UI says so).
import { pad, ymd, localHhmm, hhmmToMinutes, DAY_KEYS } from '../util.js';
import { wording } from './wording.js';
import { WEEK_MS, MINUTES_PER_HOUR } from '../units.js';

export const OPT = {
  addAbovePct: 90,
  addShare: 0.5,
  addMinWeeks: 4,
  removeBelowPct: 25,
  removeShare: 0.5,
  removeMinWeeks: 6,
  minHistoryWeeks: 4,
  maxWeeks: 8,
  defaultWeeks: 8,
  addOffsetMin: 15,
};
const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const HOURS_PER_DAY = 24;
const round1 = (n) => Math.round(n * 10) / 10;
const pct = (part, whole) => Math.round((part / whole) * 100);
/** Noon of a service date: its weekday and week, whatever the clock change. */
const noonOf = (date) => new Date(`${date}T12:00:00`);

/** Completed and cancelled trips in the window, each with its seats booked. */
function pastTrips(db, { routeId, since, now }) {
  return db.all(
    `SELECT t.id, t.route_id, t.service_date, t.scheduled_departure, t.status, t.delay_minutes, b.capacity, r.code, r.name,
       (SELECT COUNT(*) FROM reservations rs WHERE rs.trip_id = t.id AND rs.status IN ('confirmed','completed')) AS booked
     FROM trips t JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id
     WHERE t.status IN ('completed','cancelled') AND t.service_date >= ? AND t.service_date < ? ${routeId != null ? 'AND t.route_id = ?' : ''}`,
    since,
    ymd(new Date(now)),
    ...(routeId != null ? [routeId] : []),
  );
}

/** Distinct calendar weeks with at least one completed trip. */
function weeksWithHistory(rows) {
  const dates = new Set(rows.filter((r) => r.status === 'completed').map((r) => r.service_date));
  return new Set([...dates].map((d) => Math.floor(noonOf(d).getTime() / WEEK_MS))).size;
}

/** The trips grouped by departure slot (route, weekday, time), cancelled ones counted apart. */
function groupBySlot(rows) {
  const slots = new Map();
  for (const r of rows) {
    const wd = noonOf(r.service_date).getDay();
    const time = localHhmm(r.scheduled_departure);
    const key = `${r.route_id}|${wd}|${time}`;
    const s = slots.get(key) ?? {
      route_id: r.route_id,
      route: `${r.code} ${r.name}`,
      weekday: wd,
      time,
      trips: [],
      cancelled: 0,
      delayed: 0,
      capacity: 0,
    };
    if (r.status === 'cancelled') s.cancelled++;
    else {
      s.trips.push({
        date: r.service_date,
        booked: r.booked,
        capacity: r.capacity,
        pct: r.capacity ? (r.booked / r.capacity) * 100 : 0,
      });
      if (r.delay_minutes > 0) s.delayed++;
      s.capacity = Math.max(s.capacity, r.capacity);
    }
    slots.set(key, s);
  }
  return slots;
}

/** How full a slot ran, week by week: the figures and the evidence every suggestion carries. */
function slotStats(s) {
  const n = s.trips.length;
  s.trips.sort((a, b) => a.date.localeCompare(b.date));
  const above = s.trips.filter((x) => x.pct > OPT.addAbovePct).length;
  const below = s.trips.filter((x) => x.pct < OPT.removeBelowPct).length;
  const avg = s.trips.reduce((a, x) => a + x.pct, 0) / n;
  return {
    n,
    above,
    below,
    avg,
    common: {
      route_id: s.route_id,
      route: s.route,
      weekday: s.weekday,
      weekday_name: DAY[s.weekday],
      time: s.time,
      weeks: n,
      avg_occupancy_pct: round1(avg),
      above_90_pct: pct(above, n),
      below_25_pct: pct(below, n),
      cancel_rate_pct: pct(s.cancelled, n + s.cancelled),
      delay_rate_pct: pct(s.delayed, n),
      evidence: s.trips.map((x) => ({ date: x.date, booked: x.booked, capacity: x.capacity, pct: Math.round(x.pct) })),
      spark: s.trips.map((x) => Math.round(x.pct)),
    },
  };
}

/** The two kinds of suggestion, tried in this order; a slot gets at most one. */
export const SUGGESTION_RULES = [
  {
    type: 'add',
    applies: ({ n, above }) => n >= OPT.addMinWeeks && above / n >= OPT.addShare,
    seatsPerWeek: (s) => s.capacity,
    sentence: (s, { n, above, avg }) =>
      `${s.route} on ${DAY[s.weekday]}s at ${s.time} was more than ${OPT.addAbovePct}% booked in ${above} of ${n} weeks (average ${round1(avg)}%).`,
  },
  {
    type: 'remove',
    applies: ({ n, below }) => n >= OPT.removeMinWeeks && below / n >= OPT.removeShare,
    seatsPerWeek: (s) => -s.capacity,
    sentence: (s, { n, below, avg }) =>
      `${s.route} on ${DAY[s.weekday]}s at ${s.time} was less than ${OPT.removeBelowPct}% booked in ${below} of ${n} weeks (average ${round1(avg)}%).`,
  },
];
const TYPE_ORDER = Object.fromEntries(SUGGESTION_RULES.map((r, i) => [r.type, i]));

function suggestionFor(s) {
  if (!s.trips.length) return null;
  const stats = slotStats(s);
  const rule = SUGGESTION_RULES.find((r) => r.applies(stats));
  if (!rule) return null;
  return {
    ...stats.common,
    type: rule.type,
    key: `${rule.type}:${s.route_id}:${s.weekday}:${s.time}`,
    impact_seats_per_week: rule.seatsPerWeek(s),
    sentence: rule.sentence(s, stats),
  };
}

/** Adds first, then removals; within a type the slots with most weeks of evidence first, then route, day and time. */
const bySuggestionOrder = (a, b) =>
  (a.type === b.type ? b.weeks - a.weeks : TYPE_ORDER[a.type] - TYPE_ORDER[b.type]) ||
  a.route.localeCompare(b.route) ||
  a.weekday - b.weekday ||
  a.time.localeCompare(b.time);

/** { suggestions, reason?, weeks_have, weeks_needed } */
export async function optimise(db, { routeId = null, weeks = OPT.defaultWeeks } = {}, now = Date.now()) {
  const w = Math.min(OPT.maxWeeks, Math.max(OPT.minHistoryWeeks, Number(weeks) || OPT.defaultWeeks));
  const rows = await pastTrips(db, { routeId, since: ymd(new Date(now - w * WEEK_MS)), now });
  const weeksHave = weeksWithHistory(rows);
  if (weeksHave < OPT.minHistoryWeeks) {
    return {
      suggestions: [],
      reason: 'not_enough_history',
      weeks_have: weeksHave,
      weeks_needed: OPT.minHistoryWeeks,
      weeks_missing: OPT.minHistoryWeeks - weeksHave,
    };
  }
  const out = [...groupBySlot(rows).values()].map(suggestionFor).filter(Boolean);
  out.sort(bySuggestionOrder);
  return { suggestions: out, weeks_have: weeksHave, weeks_needed: OPT.minHistoryWeeks };
}

export const dayKeyOf = (weekday) => DAY_KEYS[weekday];
/** The departure an "add" suggestion proposes: shortly after the busy slot. */
export function proposedTime(time) {
  const m = hhmmToMinutes(time) + OPT.addOffsetMin;
  return `${pad(Math.floor(m / MINUTES_PER_HOUR) % HOURS_PER_DAY)}:${pad(m % MINUTES_PER_HOUR)}`;
}

/** Optional: a plain-language rewrite by the model. Every number in it must come from the evidence or the sentence is dropped. */
export async function reword(sug, lang = 'en') {
  const w = await wording({
    kind: 'a capacity finding for a transport manager',
    lang,
    facts: {
      route: sug.route,
      weekday: sug.weekday_name,
      departure: sug.time,
      weeks_of_data: sug.weeks,
      average_booked_percent: sug.avg_occupancy_pct,
      weeks_above_90_percent: `${sug.above_90_pct}%`,
      weeks_below_25_percent: `${sug.below_25_pct}%`,
      finding:
        sug.type === 'add'
          ? 'often full: consider adding a departure'
          : 'often almost empty: consider merging or removing',
    },
  });
  return w.sentence;
}
