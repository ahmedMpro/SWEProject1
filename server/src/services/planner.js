// Pure errand feasibility engine. No database, no clock, no model: the same input always gives the same output.
// Every time is a RANGE (best case .. worst case). Walking, bus and car legs each have their own uncertainty.
import { isOpenAt, hm } from './places.js';
import { MINUTE_MS, MINUTES_PER_HOUR } from '../units.js';

export const UNCERTAINTY = { walk: 0.1, bus_live: 0.15, bus_scheduled: 0.25, taxi: 0.35, car: 0.35, transit: 0.4 };
const RANK = { feasible: 3, tight: 2, no_deadline: 1, unknown: 0, not_feasible: 0 };
/** Minutes kept free before the next class when that class is the deadline. */
const DEFAULT_BUFFER_MIN = 10;
/** How far before the deadline the "leave by" search looks. */
const LEAVE_BY_SEARCH_HOURS = 8;
const MAX_SUGGESTIONS = 3;

// ---- the uncertainty maths: a leg takes nominal × (1 − f) minutes at best and nominal × (1 + f) at worst ----
const factorOf = (uncertainty, o, fallback = 0) => uncertainty[o.factor_key] ?? fallback;
const bestMinutes = (nominal, f) => nominal * (1 - f);
const worstMinutes = (nominal, f) => nominal * (1 + f);
/** When a leg can start: not before `at`, and not before the option's own earliest time (a bus's departure). */
const startOf = (o, at) => Math.max(at, o.not_before ?? at);

/** The option the student chose for this leg, else the one that arrives first in the best case. */
function pickOption(usable, chosenMode, best, uncertainty) {
  const chosen = chosenMode ? usable.find((o) => o.mode === chosenMode) : null;
  if (chosen) return chosen;
  const arrival = (o) => startOf(o, best) + bestMinutes(o.nominal_min, factorOf(uncertainty, o)) * MINUTE_MS;
  return [...usable].sort((a, b) => arrival(a) - arrival(b))[0];
}

/** The leg's time range: best case with the picked option, worst case with the same mode from the worst start. */
function legTimes({ getLeg, prev, place, pick, best, worst, uncertainty }) {
  const f = factorOf(uncertainty, pick);
  const startB = startOf(pick, best);
  const endB = startB + bestMinutes(pick.nominal_min, f) * MINUTE_MS;
  const optW = (getLeg(prev, place, worst) ?? []).find((o) => o.mode === pick.mode && o.estimable !== false);
  if (!optW) return { f, fWorst: f, optW, startB, endB, startW: Infinity, endW: Infinity };
  const fWorst = factorOf(uncertainty, optW, f);
  const startW = startOf(optW, worst);
  return { f, fWorst, optW, startB, endB, startW, endW: startW + worstMinutes(optW.nominal_min, fWorst) * MINUTE_MS };
}

/** A warning when the place is (or may be) closed at the best/worst arrival, else null. */
function openingWarning(i, place, openB, openW) {
  if (openB && openW) return null;
  const maybe = openB || openW;
  return {
    code: maybe ? 'may_be_closed' : 'closed',
    leg: i,
    place: place.name_en,
    text: maybe
      ? `${place.name_en} may be closed when you arrive.`
      : `${place.name_en} is closed when you would arrive.`,
  };
}

/** ok / tight / late against the stop's "arrive by" time, with the warning to show (null when ok). */
function arriveByStatus(i, s, endB, endW) {
  if (s.arrive_by == null) return { status: 'ok', warning: null };
  const status = endB > s.arrive_by ? 'late' : endW > s.arrive_by ? 'tight' : 'ok';
  if (status === 'ok') return { status, warning: null };
  const name = s.place.name_en;
  return {
    status,
    warning: {
      code: `arrive_by_${status}`,
      leg: i,
      place: name,
      text:
        status === 'late'
          ? `You cannot reach ${name} by ${hm(s.arrive_by)}.`
          : `Reaching ${name} by ${hm(s.arrive_by)} is not certain.`,
    },
  };
}

const optionsOut = (usable, uncertainty) =>
  usable.map((o) => {
    const f = factorOf(uncertainty, o);
    return {
      mode: o.mode,
      nominal_min: o.nominal_min,
      minutes_min: bestMinutes(o.nominal_min, f),
      minutes_max: worstMinutes(o.nominal_min, f),
      basis: o.basis,
      cost: o.cost ?? null,
      meta: o.meta ?? null,
    };
  });

/** The leg and stop rows plus warnings for a leg that cannot be estimated (the simulation stops there). */
function unknownLeg(i, prev, s, opts) {
  const why = opts.flatMap((o) => o.warnings ?? [])[0] ?? 'No way to estimate this leg';
  return {
    warning: {
      code: 'cannot_estimate',
      leg: i,
      place: s.place.name_en,
      text: `Cannot estimate the trip to ${s.place.name_en}: ${why}`,
    },
    leg: { index: i, from: prev, to: s.place, mode: null, estimable: false, options: [] },
    row: { index: i, place: s.place, estimable: false },
  };
}

/**
 * getLeg(from, to, atMs) -> options [{ mode, nominal_min, factor_key, not_before?, basis, estimable?, warnings?, meta? }]
 * An option with estimable === false means "cannot be estimated"; the plan says so instead of guessing.
 */
function simulate({ startAt, origin, stops, getLeg, uncertainty, chosenModes }) {
  let best = startAt;
  let worst = startAt;
  let prev = origin;
  const legs = [];
  const rows = [];
  const warnings = [];
  let unknown = false;
  for (let i = 0; i < stops.length; i++) {
    const s = stops[i];
    const opts = getLeg(prev, s.place, best) ?? [];
    const usable = opts.filter((o) => o.estimable !== false);
    const pick = pickOption(usable, chosenModes?.[i], best, uncertainty);
    if (!pick) {
      unknown = true;
      const u = unknownLeg(i, prev, s, opts);
      warnings.push(u.warning);
      legs.push(u.leg);
      rows.push(u.row);
      break;
    }
    const t = legTimes({ getLeg, prev, place: s.place, pick, best, worst, uncertainty });
    if (!t.optW)
      warnings.push({
        code: 'no_later_option',
        leg: i,
        place: s.place.name_en,
        text: `No ${pick.mode} option is left if you run late for ${s.place.name_en}`,
      });
    const stay = Math.max(0, Number(s.stay_min) || 0);
    const leaveB = t.endB + stay * MINUTE_MS;
    const leaveW = t.endW + stay * MINUTE_MS;
    for (const w of pick.warnings ?? [])
      warnings.push({ code: 'leg_warning', leg: i, place: s.place.name_en, text: w });
    const openB = isOpenAt(s.place, t.endB);
    const openW = Number.isFinite(t.endW) ? isOpenAt(s.place, t.endW) : true;
    const closed = openingWarning(i, s.place, openB, openW);
    if (closed) warnings.push(closed);
    const arrive = arriveByStatus(i, s, t.endB, t.endW);
    if (arrive.warning) warnings.push(arrive.warning);
    legs.push({
      index: i,
      from: prev,
      to: s.place,
      mode: pick.mode,
      estimable: true,
      basis: pick.basis,
      factor_key: pick.factor_key,
      uncertainty_pct: Math.round(t.f * 100),
      nominal_min: pick.nominal_min,
      minutes_min: bestMinutes(pick.nominal_min, t.f),
      minutes_max: worstMinutes(pick.nominal_min, t.fWorst),
      start_range: [t.startB, t.startW],
      end_range: [t.endB, t.endW],
      meta: pick.meta ?? null,
      cost: pick.cost ?? null,
      options: optionsOut(usable, uncertainty),
    });
    rows.push({
      index: i,
      place: s.place,
      stay_min: stay,
      arrive_by: s.arrive_by ?? null,
      arrive_range: [t.endB, t.endW],
      leave_range: [leaveB, leaveW],
      status: arrive.status,
      open_at_arrival: openB && openW,
    });
    best = leaveB;
    worst = leaveW;
    prev = s.place;
  }
  return { legs, rows, warnings, unknown, finish: [best, worst] };
}

const verdictOf = (sim, finishBy) => {
  if (sim.unknown) return 'unknown';
  if (finishBy == null) return 'no_deadline';
  if (sim.finish[1] <= finishBy) return 'feasible';
  if (sim.finish[0] <= finishBy) return 'tight';
  return 'not_feasible';
};

/** The deadline: the student's own, else the start of the next class minus the buffer. */
function deadlineOf({ finishBy, sortedBlocks, startAt, bufferMin }) {
  const nextClass = sortedBlocks.find((b) => b.start > startAt);
  if (finishBy != null) return { finishBy, finishSource: 'user', nextClass };
  if (nextClass) return { finishBy: nextClass.start - bufferMin * MINUTE_MS, finishSource: 'class', nextClass };
  return { finishBy: null, finishSource: null, nextClass };
}

/** Latest start whose worst case still meets the deadline (monotone, so a binary search over whole minutes). */
function latestLeaveBy(finishBy, sim) {
  const toMin = (t) => Math.floor(t / MINUTE_MS);
  let lo = toMin(finishBy - LEAVE_BY_SEARCH_HOURS * MINUTES_PER_HOUR * MINUTE_MS);
  let hi = toMin(finishBy);
  const ok = (minute) => sim(minute * MINUTE_MS).finish[1] <= finishBy;
  if (!ok(lo)) return null;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ok(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo * MINUTE_MS;
}

/** Stops whose removal makes a late plan feasible or tight, best result first. */
function dropSuggestions(input, stops, verdict) {
  const out = [];
  for (let i = 0; i < stops.length; i++) {
    const rest = stops.filter((_, j) => j !== i);
    const alt = planErrands({ ...input, stops: rest, chosenModes: [], suggest: false });
    if (RANK[alt.verdict] > RANK[verdict] && (alt.verdict === 'feasible' || alt.verdict === 'tight'))
      out.push({ drop_index: i, place: stops[i].place, resulting_verdict: alt.verdict });
  }
  return out
    .sort((a, b) => RANK[b.resulting_verdict] - RANK[a.resulting_verdict] || a.drop_index - b.drop_index)
    .slice(0, MAX_SUGGESTIONS);
}

/**
 * planErrands({ now, startAt, origin, stops, getLeg, finishBy, uncertainty, fixedBlocks, chosenModes, bufferMin, suggest })
 * Times are epoch ms. stops: [{ place, stay_min, arrive_by? }]. fixedBlocks: [{ title, start, end }] (class sessions).
 */
export function planErrands(input) {
  const {
    now,
    origin,
    stops,
    getLeg,
    uncertainty = UNCERTAINTY,
    fixedBlocks = [],
    chosenModes = [],
    bufferMin = DEFAULT_BUFFER_MIN,
    suggest = true,
  } = input;
  const startAt = Math.max(input.startAt ?? now, now);
  const sortedBlocks = [...fixedBlocks].sort((a, b) => a.start - b.start);
  const { finishBy, finishSource, nextClass } = deadlineOf({
    finishBy: input.finishBy ?? null,
    sortedBlocks,
    startAt,
    bufferMin,
  });

  const simFrom = (at) => simulate({ startAt: at, origin, stops, getLeg, uncertainty, chosenModes });
  const sim = simFrom(startAt);
  const verdict = verdictOf(sim, finishBy);
  const leaveBy = finishBy != null && !sim.unknown && stops.length ? latestLeaveBy(finishBy, simFrom) : null;

  const windowEnd = Number.isFinite(sim.finish[1]) ? sim.finish[1] : sim.finish[0];
  // Classes that fall inside the plan window; the class used as the deadline is judged by the verdict instead.
  const conflicts = sortedBlocks.filter(
    (b) => b.start < windowEnd && b.end > startAt && !(finishSource === 'class' && b === nextClass),
  );
  const suggestions =
    suggest && finishBy != null && verdict !== 'feasible' && stops.length > 1
      ? dropSuggestions(input, stops, verdict)
      : [];

  return {
    verdict,
    start_at: startAt,
    finish_by: finishBy,
    finish_source: finishSource,
    leave_by: leaveBy,
    finish_range: sim.unknown ? null : sim.finish,
    legs: sim.legs,
    stops: sim.rows,
    warnings: sim.warnings,
    suggestions,
    conflicts,
    basis_notes: Object.entries(uncertainty).map(([key, f]) => ({ key, pct: Math.round(f * 100) })),
  };
}
