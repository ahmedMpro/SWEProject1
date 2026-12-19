// Named units, so durations and sizes read as what they are instead of bare numbers (60000, 86400000, 5 * 1024 * 1024).
export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const WEEK_MS = 7 * DAY_MS;
export const MINUTES_PER_HOUR = 60;
export const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;

export const MB = 1024 * 1024;
/** Every 4 base64 characters carry 3 bytes. */
export const BASE64_BYTES_PER_CHAR = 3 / 4;

/** km/h -> m/s */
export const kmhToMps = (kmh) => (kmh * 1000) / 3600;
