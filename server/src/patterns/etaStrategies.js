// Strategy pattern: one function per way of estimating arrival. services/eta.js picks the strategy
// from the trip status. Each strategy receives the same context object and returns an ETA result.
import { SECOND_MS, MINUTE_MS } from '../units.js';
import { expectedDepartureMs } from '../services/tripTime.js';

const DWELL_SEC = 30;
/** A bus this far past a collection point (metres along the route) has passed it, beyond GPS jitter. */
const PASSED_MARGIN_M = 60;
/** A bus that is preparing is assumed to leave in this many seconds. */
const PREPARING_DEPARTS_IN_SEC = 120;
const SECONDS_PER_MINUTE = MINUTE_MS / SECOND_MS;
const MIN_SPEED = 3; // m/s
export const MAX_SPEED = 60; // m/s: no observed speed above this is believed (transit.js uses it for its speed samples too)

/** Bus has departed: distance left along the route ÷ observed speed. Only ever "live" with a fresh GPS fix. */
function live({ trip, pos, stopDist, avg, base, mk, intermediate }) {
  if (!pos) return { ...base, basis: 'Departed, but no GPS position has been received' };
  if (!pos.fresh)
    return {
      ...base,
      kind: 'stale',
      basis: `Last GPS fix ${Math.round(pos.age_sec / SECONDS_PER_MINUTE)} min ago, ETA paused`,
    };
  const progress = trip.progress_m || 0;
  const remaining = stopDist - progress;
  if (remaining < -PASSED_MARGIN_M)
    return { ...base, kind: 'passed', basis: 'Bus has already passed this collection point' };
  const speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, trip.speed_mps ?? avg));
  const seconds = Math.max(0, remaining) / speed + intermediate(progress) * DWELL_SEC;
  return mk(
    'live',
    seconds,
    trip.speed_mps ? 'Based on live position and observed speed' : 'Based on live position and route average speed',
  );
}

/**
 * Minutes past its (delayed) departure time after which a bus still "preparing" no longer gets the 2-minute assumption: it
 * has not left and nobody has said why, so a countdown would be made up (a trip forgotten in "preparing" used to show
 * "about 30 min" for hours).
 */
export const PREPARING_GRACE_MIN = 15;

/** Bus is preparing to leave: assume departure in about 2 minutes, unless it has been "preparing" well past its time. */
function estimate({ trip, stopDist, avg, base, mk, intermediate, now }) {
  const dep = expectedDepartureMs(trip);
  if (dep < now - PREPARING_GRACE_MIN * MINUTE_MS) {
    return {
      ...base,
      kind: 'overdue',
      basis: 'The bus was getting ready to leave but has not left; departure is late and not reported',
    };
  }
  return mk(
    'estimate',
    PREPARING_DEPARTS_IN_SEC + stopDist / avg + intermediate(0) * DWELL_SEC,
    'Bus is preparing to leave; assumes departure in about 2 minutes',
  );
}

/** Trip has not left: based on the planned (and delayed) departure. Never presented as live. */
function scheduled({ trip, stopDist, avg, base, mk, intermediate, now }) {
  const dep = expectedDepartureMs(trip);
  if (dep < now - MINUTE_MS) {
    return { ...base, kind: 'overdue', basis: 'Scheduled time has passed and departure has not been reported' };
  }
  return mk(
    'scheduled',
    (dep - now) / SECOND_MS + stopDist / avg + intermediate(0) * DWELL_SEC,
    'Based on scheduled departure; not live',
  );
}

export const etaStrategies = { departed: live, preparing: estimate, scheduled };
