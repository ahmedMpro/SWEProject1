import { config } from '../config.js';
import { HttpError } from '../util.js';
import { verifySessionToken, currentAccount } from '../services/auth.js';

/** The signed-in user of `role` from that role's cookie, re-checked in the DB (active, session version). Throws a 401/403 HttpError otherwise. */
async function userFromCookie(db, req, role) {
  const payload = await verifySessionToken(db, req.cookies?.[config.cookieNames[role]], role);
  const user = await db.get('SELECT * FROM users WHERE id = ? AND role = ? AND active = 1', payload.sub, role);
  return currentAccount(payload, user);
}

/** Express middleware that loads `req[key]` with `load(req)`; with `optional`, a 401/403 leaves it null instead of failing. */
export function accountGuard(load, { key = 'user', optional = false } = {}) {
  // Keeps its own try/catch (unlike route handlers): some callers invoke it directly with their own `next`, outside the
  // async-errors wrapper.
  return async (req, _res, next) => {
    try {
      req[key] = await load(req);
      next();
    } catch (e) {
      if (optional && e instanceof HttpError) {
        req[key] = null;
        next();
      } else next(e);
    }
  };
}

/** Middleware factory: only accepts the cookie belonging to `role`, then re-checks the user in the DB. */
export const requireRole = (db, role) => accountGuard((req) => userFromCookie(db, req, role));

/**
 * Like requireRole, but "not signed in" is an answer, not an error: req.user is the user or null. Used only by the session
 * probe the app makes on every first load (A2-N24), so a signed-out visitor's browser console shows no red 401. Database
 * errors still fail the request.
 */
export const optionalRole = (db, role) => accountGuard((req) => userFromCookie(db, req, role), { optional: true });
