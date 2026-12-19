// Times of a trip that several services compute the same way.
import { MINUTE_MS } from '../units.js';

/** The departure students should expect, in ms: the scheduled time plus the reported delay. */
export const expectedDepartureMs = (trip) =>
  new Date(trip.scheduled_departure).getTime() + (trip.delay_minutes || 0) * MINUTE_MS;

/** Whole minutes between two instants (ms), rounded. */
export const minutesBetween = (fromMs, toMs) => Math.round((toMs - fromMs) / MINUTE_MS);
