// The sign-in endpoints every user role (student, admin, supervisor) shares under /api/<role>/auth/*. Each role used to keep
// its own copy of the same handlers; what differs between them is data, kept in ACCOUNT_POLICIES (the driver app has its own
// login table and lives in routes/driver.js).
import { config } from '../config.js';
import { optionalRole } from '../middleware/auth.js';
import { authLimits } from '../middleware/rate-limit.js';
import { requestPasswordReset, resetPassword } from '../services/passwordReset.js';
import { login, issue, clear, publicUser, changeOwnPassword, revokeSession } from '../services/auth.js';
import { audit } from '../services/audit.js';
import { sendEmail } from '../services/mailer.js';

/**
 * What a role's sign-in does besides the common steps:
 *   loginNotice     the "new sign-in" email (null: none)
 *   auditLogin      write `<role>.login` to the audit log
 *   passwordNoun / passwordAdvice   wording of the "password changed" email
 *   auditPasswordChange             write `user.change_password` to the audit log
 *   endOtherSessions                a new password signs every other device out (this one gets a fresh cookie)
 */
export const ACCOUNT_POLICIES = {
  student: {
    loginNotice: { subject: 'New sign-in to Campus in Motion', account: 'student account' },
    auditLogin: false,
    passwordNoun: 'password',
    passwordAdvice: 'use Forgot password immediately',
    auditPasswordChange: false,
    endOtherSessions: true,
  },
  admin: {
    loginNotice: { subject: 'New administrator sign-in', account: 'administrator account' },
    auditLogin: true,
    passwordNoun: 'administrator password',
    passwordAdvice: 'contact the system owner immediately',
    auditPasswordChange: true,
    endOtherSessions: true,
  },
  supervisor: {
    loginNotice: null,
    auditLogin: true,
    passwordNoun: 'bus supervisor password',
    passwordAdvice: 'contact the transport office immediately',
    auditPasswordChange: true,
    endOtherSessions: false,
  },
};

export const RESET_REQUESTED_MESSAGE =
  'If an account exists for this email, a reset link is on its way. It works for 30 minutes.';
/** `test_token` is only ever set when the server runs its test suite (services/passwordReset.js). */
export const withTestToken = (out) => (out?.token ? { test_token: out.token } : {});

const greeting = (user) => `Hello ${user.name || ''},\n\n`;

/**
 * The endpoints that work while signed out: login, logout, forgotten password, reset, and the first-load session probe
 * (A2-N24: signed out is a normal 200 { user: null }, not a 401 that the browser logs in red). Mount BEFORE requireRole.
 * Returns the per-account sign-in limiter, for other signed-out endpoints of the role (student registration).
 */
export function publicAuthRoutes(r, db, role, { me }) {
  const policy = ACCOUNT_POLICIES[role];
  const limiter = authLimits(role); // per account, not per campus IP (QA-RL002)

  r.post('/auth/login', limiter, async (req, res) => {
    const user = await login(db, role, req.body?.email, req.body?.password);
    issue(res, user);
    if (policy.auditLogin) await audit(db, { actor: user, action: `${role}.login`, entity: 'user', id: user.id });
    if (policy.loginNotice)
      await sendEmail(db, {
        userId: user.id,
        subject: policy.loginNotice.subject,
        text: `${greeting(user)}A successful sign-in was made to your ${policy.loginNotice.account}.\n\nIf this was not you, change your password immediately.`,
        key: `login:${user.id}:${Date.now()}`,
      });
    res.json({ user: publicUser(user) });
  });
  r.post('/auth/logout', async (req, res) => {
    await revokeSession(db, req.cookies?.[config.cookieNames[role]], role);
    clear(res, role);
    res.json({ ok: true });
  });
  // ---- forgotten password (QA-A047): the answer is the same whether or not the account exists ----
  r.post('/auth/forgot-password', limiter, async (req, res) => {
    const out = await requestPasswordReset(db, role, req.body?.email);
    res.json({ ok: true, message: RESET_REQUESTED_MESSAGE, ...withTestToken(out) });
  });
  r.post('/auth/reset-password', limiter, async (req, res) => {
    await resetPassword(db, role, req.body?.token, req.body?.new_password);
    res.json({ ok: true, message: 'Password changed. You can sign in now.' });
  });
  r.get('/auth/session', optionalRole(db, role), async (req, res) =>
    req.user ? me(req, res) : res.json({ user: null }),
  );
  return limiter;
}

/** The endpoints for the signed-in user: who am I, and change my own password. Mount AFTER requireRole. */
export function signedInAuthRoutes(r, db, role, { me }) {
  const policy = ACCOUNT_POLICIES[role];
  r.get('/auth/me', me);
  const changePassword = async (req, res) => {
    const updated = await changeOwnPassword(db, req.user.id, req.body?.current_password, req.body?.new_password, {
      endOtherSessions: policy.endOtherSessions,
    });
    // the new session_version ended every other cookie of this account; this device gets a fresh one (migration 413)
    if (policy.endOtherSessions) issue(res, updated);
    if (policy.auditPasswordChange)
      await audit(db, { actor: req.user, action: 'user.change_password', entity: 'user', id: req.user.id });
    await sendEmail(db, {
      userId: req.user.id,
      subject: 'Your Campus in Motion password changed',
      text: `${greeting(req.user)}Your ${policy.passwordNoun} was changed successfully. If this was not you, ${policy.passwordAdvice}.`,
      key: `password-changed:${req.user.id}:${Date.now()}`,
    });
    res.json({ ok: true, message: 'Password updated successfully' });
  };
  r.post('/auth/change-password', changePassword);
  r.put('/auth/password', changePassword);
}
