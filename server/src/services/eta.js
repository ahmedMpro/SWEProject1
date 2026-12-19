import { etaStrategies } from '../patterns/etaStrategies.js';
import { SECOND_MS, kmhToMps } from '../units.js';
import { DEFAULT_ROUTE_SPEED_KMH } from '../geo.js';

/**
 * ETA to a point `stopDist` metres along the trip path. Never invents a live ETA from the clock alone.
 * Every result carries `reason` (why it is what it is) so the UI and the tests do not have to parse English:
 *   live        a fresh GPS fix drives it                       -> reason 'gps_live'
 *   scheduled   the bus has not started: planned time, not live -> reason 'not_started'
 *   estimate    the bus is preparing to leave                   -> reason 'not_started'
 *   overdue     planned time passed, departure not reported     -> reason 'overdue'
 *               (also a bus still "preparing" PREPARING_GRACE_MIN after its time)
 *   stale       paused: no fresh GPS (reason 'gps_stale', with last_seen_sec) or the bus is off its route (reason 'off_route')
 *   unavailable no data: reason 'no_gps' (departed, nothing ever received), 'finished', 'cancelled' or 'no_coords'
 *   passed      the bus is already beyond this point            -> reason 'passed'
 */
export function etaTo(trip, geom, route, pos, stopDist, now = Date.now()) {
  const avg = kmhToMps(route?.avg_speed_kmh ?? DEFAULT_ROUTE_SPEED_KMH);
  const base = { kind: 'unavailable', seconds: null, arrival: null, basis: '' };
  if (stopDist == null) return { ...base, reason: 'no_coords', basis: 'Collection point has no valid coordinates' };
  if (trip.status === 'cancelled') return { ...base, reason: 'cancelled', basis: 'Trip cancelled' };
  if (trip.status === 'completed') return { ...base, reason: 'finished', basis: 'Trip completed' };

  const mk = (kind, seconds, basis) => ({
    kind,
    seconds: Math.max(0, Math.round(seconds)),
    arrival: new Date(now + Math.max(0, seconds) * SECOND_MS).toISOString(),
    basis,
  });
  const intermediate = (from) => geom.stops.filter((s) => s.dist != null && s.dist > from && s.dist < stopDist).length;

  // A departed bus is judged on its GPS first, in this order: nothing ever received, then silent, then away from the route.
  if (trip.status === 'departed') {
    if (!pos)
      return {
        ...base,
        reason: 'no_gps',
        basis: 'No live data: the bus has departed but no GPS position has been received',
      };
    if (!pos.fresh)
      return {
        ...base,
        kind: 'stale',
        reason: 'gps_stale',
        last_seen_sec: pos.age_sec,
        basis: `Last GPS fix ${Math.max(1, Math.round(pos.age_sec / 60))} min ago, ETA paused`,
      };
    // Its progress along the route stopped advancing when it left the line, so any countdown from it would be made up.
    if (trip.off_route)
      return {
        ...base,
        kind: 'stale',
        reason: 'off_route',
        last_seen_sec: pos.age_sec,
        basis: 'The bus is away from its route line, ETA paused',
      };
  }

  const strategy = etaStrategies[trip.status] ?? etaStrategies.scheduled;
  const out = strategy({ trip, geom, route, pos, stopDist, now, avg, base, mk, intermediate });
  if (out.reason) return out;
  const reason =
    { live: 'gps_live', scheduled: 'not_started', estimate: 'not_started', overdue: 'overdue', passed: 'passed' }[
      out.kind
    ] ?? 'no_data';
  return { ...out, reason };
}
