import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { bad, forbidden, unauthorized, tooManyRequests } from '../util.js';
import { HOUR_MS, MINUTE_MS, SECOND_MS } from '../units.js';

const COST = config.isTest ? 4 : 11;
export const hashPassword = (pw) => bcrypt.hashSync(pw, COST);
export const verifyPassword = (pw, hash) => {
  if (typeof pw !== 'string' || !pw || typeof hash !== 'string' || !hash) return false;
  return bcrypt.compareSync(pw, hash);
};
/** Compared against when the account does not exist, so an unknown name takes as long as a wrong password. */
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', COST);

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 100;
export function checkPasswordStrength(pw) {
  if (typeof pw !== 'string' || pw.length < PASSWORD_MIN_LENGTH)
    throw bad(`Password must be at least ${PASSWORD_MIN_LENGTH} characters`);
  if (pw.length > PASSWORD_MAX_LENGTH) throw bad('Password is too long');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw bad('Password must contain letters and numbers');
}

/** How long a sign-in lasts (the cookie and the token inside it). */
export const SESSION_HOURS = 8;
export const JWT_ISSUER = 'campus-motion';

export function cookieOptions() {
  return { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/', maxAge: SESSION_HOURS * HOUR_MS };
}

/**
 * Sign the session cookie. `sv` is the account's session_version (migration 413): it goes up whenever the password changes, a
 * reset link is used, a driver's sign-in is replaced or removed, or a student is deactivated, and every cookie carrying an
 * older value stops working at once (middleware/auth.js, routes/driver.js). A cookie from before migration 413 has no `sv`
 * and counts as version 0, so nobody is signed out by the upgrade itself.
 */
export function signSession(sub, role, sessionVersion = 0) {
  return jwt.sign({ sub, role, sv: sessionVersion ?? 0, jti: crypto.randomUUID() }, config.jwtSecret, {
    expiresIn: `${SESSION_HOURS}h`,
    issuer: JWT_ISSUER,
  });
}

/** The payload of a token this server signed, or null when it is forged, expired or not a token. */
export function readToken(token, secret = config.jwtSecret) {
  try {
    return jwt.verify(token, secret, { issuer: JWT_ISSUER });
  } catch {
    return null;
  }
}

/** True when a verified token still matches the account's current session_version. */
export const sessionIsCurrent = (payload, row) => (payload?.sv ?? 0) === (row?.session_version ?? 0);

export const SESSION_EXPIRED = 'Session expired. Please sign in again';

/**
 * Every check a session cookie of `role` must pass before its account is even read: present, signed by us and unexpired,
 * for this role, and not signed out. Returns the token's payload; throws 401/403 otherwise. Shared by the user roles
 * (middleware/auth.js) and the driver app (routes/driver.js), which load their account from different tables.
 */
export async function verifySessionToken(db, token, role) {
  if (!token) throw unauthorized('Please sign in');
  const payload = readToken(token);
  if (!payload) throw unauthorized(SESSION_EXPIRED);
  if (payload.role !== role) throw forbidden('Wrong account type for this area');
  if (await isSessionRevoked(db, token)) throw unauthorized(SESSION_EXPIRED);
  return payload;
}

/** The account a verified token belongs to, re-checked: it must still exist and carry the token's session version. */
export function currentAccount(payload, account) {
  if (!account) throw unauthorized('Account not available');
  // password changed or reset, the sign-in replaced, or the account deactivated since this cookie was issued (migration 413)
  if (!sessionIsCurrent(payload, account)) throw unauthorized(SESSION_EXPIRED);
  return account;
}

const tokenHash = (token) => crypto.createHash('sha256').update(token).digest('hex');

/** True when this exact signed cookie has been revoked by a logout. */
export async function isSessionRevoked(db, token) {
  if (typeof token !== 'string' || !token) return false;
  const row = await db.get('SELECT 1 AS x FROM revoked_sessions WHERE token_hash = ?', tokenHash(token));
  return Boolean(row);
}

/**
 * Revoke only this signed cookie. Clearing a cookie in the browser never invalidated copies of that cookie, so logout now
 * records the token fingerprint until normal JWT expiry. Replaying an old cookie cannot revoke any newer session.
 */
export async function revokeSession(db, token, role) {
  if (typeof token !== 'string' || !token) return;
  const payload = readToken(token);
  if (!payload) return; // expired or forged: nothing to revoke
  if (payload.role !== role) return;
  if (!Number.isInteger(payload.exp)) return;
  await db.run(
    'INSERT INTO revoked_sessions (token_hash, expires_at) VALUES (?, ?::timestamptz) ON CONFLICT (token_hash) DO NOTHING',
    tokenHash(token),
    new Date(payload.exp * SECOND_MS).toISOString(),
  );
}

/** Remove logout records after the corresponding JWTs have expired. Safe to run on any server; intended for the leader loop. */
export async function purgeRevokedSessions(db) {
  await db.run('DELETE FROM revoked_sessions WHERE expires_at <= now()');
}

export function issue(res, user) {
  res.cookie(config.cookieNames[user.role], signSession(user.id, user.role, user.session_version), cookieOptions());
}

export function clear(res, role) {
  res.clearCookie(config.cookieNames[role], { ...cookieOptions(), maxAge: undefined });
}

export const LOCK_AFTER = 5;
export const LOCK_MIN = 10;
/** The answer while an account is locked, and to the wrong password that locks it. */
export const LOCKED_MESSAGE = 'Too many failed attempts. Try again in a few minutes.';

const LOCK_TABLES = new Set(['users', 'drivers']);
const lockTable = (table) => {
  if (!LOCK_TABLES.has(table)) throw new Error(`No sign-in counter on "${table}"`);
  return table;
};

/**
 * Count one refused password for a student/admin (`users`) or driver (`drivers`) account, in ONE atomic statement.
 * Reading failed_logins and writing back +1 let simultaneous wrong guesses overwrite each other (8 at once counted as 1, so the
 * lock never came). Now each UPDATE waits for the previous one on the row lock and adds to what it left; the one that reaches
 * LOCK_AFTER sets locked_until. An attempt that arrives while the account is locked changes nothing.
 * Returns true when the account is locked after this attempt (the caller answers 429), false for a plain failure (401).
 */
export async function recordFailedSignIn(db, table, id, now = Date.now()) {
  const row = await db.get(
    `UPDATE ${lockTable(table)} SET
       failed_logins = CASE WHEN failed_logins + 1 >= ? THEN 0 ELSE failed_logins + 1 END,
       locked_until  = CASE WHEN failed_logins + 1 >= ? THEN ?::timestamptz ELSE NULL END
     WHERE id = ? AND (locked_until IS NULL OR locked_until <= ?)
     RETURNING locked_until`,
    LOCK_AFTER,
    LOCK_AFTER,
    new Date(now + LOCK_MIN * MINUTE_MS).toISOString(),
    id,
    new Date(now).toISOString(),
  );
  return !row || row.locked_until != null;
}

/**
 * Clear the counter after a correct password, unless the account was locked in the meantime (by a wrong guess that ran at the
 * same instant): the lock that attempt announced must hold. Returns false when locked (the caller answers 429).
 * `lastLogin` also stamps drivers.last_login_at.
 */
export async function recordSuccessfulSignIn(db, table, id, { now = Date.now(), lastLogin = false } = {}) {
  const row = await db.get(
    `UPDATE ${lockTable(table)} SET failed_logins = 0, locked_until = NULL${lastLogin ? ', last_login_at = now()' : ''}
     WHERE id = ? AND (locked_until IS NULL OR locked_until <= ?) RETURNING id`,
    id,
    new Date(now).toISOString(),
  );
  return Boolean(row);
}

/**
 * The password check every sign-in shares (students, admins, supervisors and drivers): unknown or inactive accounts cost
 * the same time as a wrong password; a locked account answers 429; the 5th wrong password locks it for LOCK_MIN minutes and
 * says so at once (not only on the next attempt). `invalid` is the 401 to throw for a plain refusal.
 */
export async function checkCredentials(db, { table, account, password, invalid, lastLogin = false }) {
  if (!account || !account.active) {
    verifyPassword(password, DUMMY_HASH); // keep timing similar
    throw invalid;
  }
  if (account.locked_until && new Date(account.locked_until) > new Date()) throw tooManyRequests(LOCKED_MESSAGE);
  if (!verifyPassword(password, account.password_hash)) {
    if (await recordFailedSignIn(db, table, account.id)) throw tooManyRequests(LOCKED_MESSAGE);
    throw invalid;
  }
  if (!(await recordSuccessfulSignIn(db, table, account.id, { lastLogin }))) throw tooManyRequests(LOCKED_MESSAGE);
  return account;
}

/**
 * Verify credentials for ONE role. A student's credentials never authenticate on the admin
 * endpoint and vice-versa: the role is part of the lookup, so there is no shared session.
 */
export async function login(db, role, email, password) {
  const invalid = unauthorized('Invalid email or password');
  if (typeof email !== 'string' || typeof password !== 'string') throw invalid;
  const account = await db.get('SELECT * FROM users WHERE email = ? AND role = ?', email.trim().toLowerCase(), role);
  return checkCredentials(db, { table: 'users', account, password, invalid });
}

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    role: u.role,
    name: u.name,
    email: u.email,
    phone: u.phone ?? null,
    student_no: u.student_no,
    route_id: u.route_id,
    stop_id: u.stop_id,
    walk_minutes: u.walk_minutes,
    email_days: String(u.email_days ?? '')
      .split(',')
      .filter(Boolean),
    suggestions: u.suggestions == null ? true : !!u.suggestions,
    email_reminders: !!u.email_reminders,
    email_lead_minutes: u.email_lead_minutes,
    notif_eta: !!u.notif_eta,
    notif_departure: !!u.notif_departure,
    notif_updates: !!u.notif_updates,
  };
}

/**
 * A signed-in user changes their own password: the current one must match and the new one must pass the strength rules.
 * Shared by every user role. `endOtherSessions` also raises session_version, so every other signed-in copy of the account
 * stops working (the caller re-issues this device's cookie from the returned row); the student and admin areas use it.
 * Returns the account row after the change.
 */
export async function changeOwnPassword(db, userId, current, next, { endOtherSessions = false } = {}) {
  if (typeof current !== 'string' || !current || typeof next !== 'string' || !next)
    throw bad('Current password and new password are required');
  const user = await db.get('SELECT * FROM users WHERE id = ?', userId);
  if (!user || !verifyPassword(current, user.password_hash)) throw unauthorized('Current password is incorrect');
  checkPasswordStrength(next);
  if (endOtherSessions)
    return db.get(
      'UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ? RETURNING *',
      hashPassword(next),
      userId,
    );
  await db.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(next), userId);
  return user;
}
