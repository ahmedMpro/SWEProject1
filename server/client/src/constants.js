// Named numbers the screens share, instead of bare 5000s and 5 * 1024 * 1024s scattered through the components.

export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * How often a screen asks the server again (ms), for usePoll. ONCE: load when the screen opens, then only on demand.
 * The faster tiers are for things that move (buses, seats); the slower ones for things people reply to.
 */
export const POLL = {
  ONCE: 0,
  /** the student's tracking map, the admin live monitor and its anomaly list */
  TRACKING: 4 * SECOND_MS,
  /** live boards and maps, today's trips, the SOS list */
  LIVE: 5 * SECOND_MS,
  /** seats left on bookable trips */
  SEATS: 6 * SECOND_MS,
  /** reservation and notification lists */
  LISTS: 8 * SECOND_MS,
  /** bus statuses, GPS devices, the SOS badge, a sent SOS */
  STATUS: 10 * SECOND_MS,
  /** driver and supervisor screens, the unread count, the email outbox */
  ROUTINE: 15 * SECOND_MS,
  /** dashboard counters and the items other people reply to */
  OVERVIEW: 20 * SECOND_MS,
  /** suggestions, the public overview, notes */
  BACKGROUND: 30 * SECOND_MS,
  /** service updates on the supervisor's day view */
  SLOW: MINUTE_MS,
  /** the published timetable */
  TIMETABLE: 5 * MINUTE_MS,
};

/** Largest file a student may upload (timetable photo, lost-and-found picture); the server refuses bigger ones too. */
export const MAX_UPLOAD_MB = 5;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
