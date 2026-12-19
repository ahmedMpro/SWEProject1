// QA-RL002: sign-in limits that a shared campus network cannot trip for everyone.
// On university Wi-Fi every student leaves through the same public IP, so a per-IP budget of 30 attempts let one person
// (or one busy lecture hall) lock the whole campus out for 15 minutes. Now:
//   * per ACCOUNT (role + email): 10 attempts / 15 min, which is what actually stops password guessing
//     (on top of the 5-wrong-passwords lockout in services/auth.js);
//   * per IP: a high ceiling (300 / 15 min) that only stops floods from one machine.
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { readToken } from '../services/auth.js';
import { MINUTE_MS, HOUR_MS } from '../units.js';

export const AUTH_WINDOW_MS = 15 * MINUTE_MS;
export const PER_MINUTE = MINUTE_MS;
export const PER_HOUR = HOUR_MS;
/** The driver app's session cookie (the user roles' cookies are config.cookieNames). */
export const DRIVER_COOKIE = 'cm_driver';

/**
 * Factory for every request limiter in the API: `limit` requests per `windowMs`, standard RateLimit headers, and `message`
 * as the JSON error. Extra express-rate-limit options (keyGenerator, skipSuccessfulRequests) pass through.
 */
export function limiter({ windowMs, limit, message, ...options }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    ...(message ? { message: { error: message } } : {}),
    ...options,
  });
}

const TOO_MANY_ATTEMPTS = 'Too many attempts. Try again later.';

// `field` names the sign-in identifier in the request body: students and admins sign in with `email`, drivers with
// `username`. `failedOnly` counts only refused attempts, so a driver who signs in several times in one shift is never
// blocked, while 10 wrong guesses at one account in 15 minutes still are.
export function authLimits(role, { perAccount = 10, perIp = 300, field = 'email', failedOnly = false } = {}) {
  const byIp = limiter({ windowMs: AUTH_WINDOW_MS, limit: perIp, message: TOO_MANY_ATTEMPTS });
  const byAccount = limiter({
    windowMs: AUTH_WINDOW_MS,
    limit: perAccount,
    message: TOO_MANY_ATTEMPTS,
    skipSuccessfulRequests: failedOnly,
    // requests without an identifier (malformed) share one bucket per IP, so they cannot dodge the limit
    keyGenerator: (req) => {
      const raw = req.body?.[field];
      const id = typeof raw === 'string' ? raw.trim().toLowerCase().slice(0, 200) : '';
      return id ? `${role}:${id}` : `${role}:ip:${req.ip}`;
    },
  });
  return [byIp, byAccount];
}

// General API limit (600 requests / minute). It used to be one budget per IP, but a single open dashboard polls about 22
// times a minute, so ~27 students behind one campus Wi-Fi address used it up and everyone got 429s. Now a request with a
// validly signed session counts against that USER's budget; only requests without one (visitors, forged or expired
// cookies) share the per-IP budget. A forged cookie cannot buy a fresh budget because its signature does not verify.
const SESSION_COOKIES = [...Object.values(config.cookieNames), DRIVER_COOKIE];

/** "role:userId" for the first session cookie whose signature verifies, else null. */
export function sessionKey(cookies, secret) {
  for (const name of SESSION_COOKIES) {
    const token = cookies?.[name];
    if (typeof token !== 'string' || !token) continue;
    const p = readToken(token, secret); // not a valid session: fall through to the IP budget
    if (p?.sub != null && p?.role) return `${p.role}:${p.sub}`;
  }
  return null;
}

export const API_REQUESTS_PER_MINUTE = 600;
export function apiLimits({ limit = API_REQUESTS_PER_MINUTE, secret }) {
  return limiter({
    windowMs: PER_MINUTE,
    limit,
    keyGenerator: (req) => {
      const user = sessionKey(req.cookies, secret);
      return user ? `user:${user}` : `ip:${req.ip}`;
    },
  });
}
