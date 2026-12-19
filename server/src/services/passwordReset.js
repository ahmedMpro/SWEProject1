// QA-A047: forgotten-password flow, the same for students and administrators.
// * The request never says whether an account exists (same answer, similar timing), so it cannot be used to find emails.
// * The emailed token is 32 random bytes; only its SHA-256 hash is stored. It works once, for RESET_MINUTES.
// * A successful reset clears the lockout, invalidates every other outstanding token for that account and ends every session
//   signed in with the old password (session_version, migration 413).
// A2-GAP1: the transport office can also send a student this link ('office'), or an invitation for a new account ('invite').
import crypto from 'node:crypto';
import { config } from '../config.js';
import { bad } from '../util.js';
import { checkPasswordStrength, hashPassword } from './auth.js';
import { sendEmail, mailProvider } from './mailer.js';
import { audit } from './audit.js';
import { insertRow } from '../db/rows.js';
import { MINUTE_MS, HOUR_MS, MINUTES_PER_HOUR } from '../units.js';

export const RESET_MINUTES = 30;
/** An account the office creates gets an invitation to choose a first password; it lasts longer than a reset. */
export const INVITE_HOURS = 72;
const MAX_OPEN_PER_HOUR = 3; // per account: stops someone flooding a student's inbox
const TOKEN_BYTES = 32;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---- the email, per purpose. Every text is { ar, en }; an account whose language is not 'en' gets Arabic. ----
const RESET_LINK = {
  minutes: RESET_MINUTES,
  within: { ar: `${RESET_MINUTES} دقيقة`, en: `${RESET_MINUTES} minutes` },
  subject: { ar: 'تغيير كلمة السر', en: 'Reset your password' },
  action: { ar: 'اختيار كلمة سر جديدة', en: 'Choose a new password' },
  outro: {
    ar: 'لو مش انت اللي طلبت، تجاهل الرسالة وكلمة السر هتفضل زي ما هي.',
    en: 'If you did not ask for this, ignore this email; your password stays the same.',
  },
};
const INVITE_LINK = {
  minutes: INVITE_HOURS * MINUTES_PER_HOUR,
  within: { ar: `${INVITE_HOURS} ساعة`, en: `${INVITE_HOURS} hours` },
  subject: { ar: 'حسابك على Campus in Motion', en: 'Your Campus in Motion account' },
  action: { ar: 'اختيار كلمة السر', en: 'Choose your password' },
  outro: {
    ar: 'لو مش متوقع الرسالة دي، كلّم مكتب النقل.',
    en: 'If you were not expecting this, contact the transport office.',
  },
};
const INVITE_INTRO = {
  supervisor: {
    ar: 'مكتب النقل عملك حساب مشرف أتوبيس على Campus in Motion. اختار كلمة السر بتاعتك عشان تقدر تدخل.',
    en: 'The transport office created a Campus in Motion bus supervisor account for you. Choose your password to sign in.',
  },
  student: {
    ar: 'مكتب النقل عملك حساب طالب على Campus in Motion. اختار كلمة السر بتاعتك عشان تقدر تدخل.',
    en: 'The transport office created a Campus in Motion student account for you. Choose your password to sign in.',
  },
};
/** What differs between a reset the person asked for, a link the office sent, and an invitation to a new account. */
export const RESET_PURPOSES = {
  reset: {
    ...RESET_LINK,
    intro: () => ({
      ar: 'طلبت تغيير كلمة السر لحساب Campus in Motion.',
      en: 'You asked to reset your Campus in Motion password.',
    }),
    auditAction: 'user.password_reset_requested',
  },
  office: {
    ...RESET_LINK,
    intro: () => ({
      ar: 'مكتب النقل بعتلك رابط عشان تختار كلمة سر جديدة لحساب Campus in Motion.',
      en: 'The transport office sent you a link to choose a new Campus in Motion password.',
    }),
    auditAction: 'user.password_link_office',
  },
  invite: {
    ...INVITE_LINK,
    intro: (role) => (role === 'supervisor' ? INVITE_INTRO.supervisor : INVITE_INTRO.student),
    auditAction: 'user.password_link_invite',
  },
};
const purposeOf = (purpose) =>
  Object.hasOwn(RESET_PURPOSES, purpose)
    ? RESET_PURPOSES[purpose]
    : { ...RESET_LINK, intro: () => ({ ar: '', en: '' }), auditAction: `user.password_link_${purpose}` };
const EMAIL_BODY = {
  ar: ({ intro, within, link, outro }) => `${intro}\n\nافتح الرابط ده خلال ${within}:\n${link}\n\n${outro}`,
  en: ({ intro, within, link, outro }) => `${intro}\n\nOpen this link within ${within}:\n${link}\n\n${outro}`,
};

/** True when this account already had MAX_OPEN_PER_HOUR links in the last hour. */
async function tooManyLinks(db, userId, now) {
  const recent = await db.get(
    'SELECT COUNT(*) AS c FROM password_reset_tokens WHERE user_id = ? AND created_at > ?',
    userId,
    new Date(now - HOUR_MS).toISOString(),
  );
  return recent.c >= MAX_OPEN_PER_HOUR;
}

/** A new one-time token (only its hash is stored). Returns the token and its row id. */
async function issueToken(db, userId, expires) {
  const token = crypto.randomBytes(TOKEN_BYTES).toString('base64url');
  const { id } = await insertRow(db, 'password_reset_tokens', {
    user_id: userId,
    token_hash: sha(token),
    expires_at: expires.toISOString(),
  });
  return { token, id };
}

function linkEmail({ user, role, purpose, link, id }) {
  const lang = user.lang === 'en' ? 'en' : 'ar';
  const p = purposeOf(purpose);
  return {
    userId: user.id,
    subject: p.subject[lang],
    text: EMAIL_BODY[lang]({ intro: p.intro(role)[lang], within: p.within[lang], link, outro: p.outro[lang] }),
    key: `pwreset:${id}`,
    actionUrl: link,
    actionLabel: p.action[lang],
  };
}

/**
 * `purpose`: 'reset' (the person asked), 'office' (the transport office sent it for a student) or 'invite' (a new account
 * created by the office). Only the wording, the audit entry and, for an invite, the lifetime differ; the token rules are the same.
 */
export async function requestPasswordReset(
  db,
  role,
  email,
  { now = Date.now(), purpose = 'reset', actor = null } = {},
) {
  if (typeof email !== 'string' || !email.trim()) throw bad('Enter your email address');
  const user = await db.get(
    'SELECT * FROM users WHERE email = ? AND role = ? AND active = 1',
    email.trim().toLowerCase(),
    role,
  );
  if (!user) return { sent: false };
  if (await tooManyLinks(db, user.id, now)) return { sent: false, throttled: true };
  const expires = new Date(now + purposeOf(purpose).minutes * MINUTE_MS);
  const { token, id } = await issueToken(db, user.id, expires);
  const link = `${config.mail.publicUrl}/${role}/reset-password?token=${encodeURIComponent(token)}`;
  await sendEmail(db, linkEmail({ user, role, purpose, link, id }));
  // Without an email provider (Brevo or SMTP) nothing is delivered (the outbox says so). Outside production, print the link so the flow can be tested.
  if (mailProvider() === 'outbox' && !config.isProd && !config.isTest)
    console.log(`[password-reset] no email provider configured; reset link for ${user.email}: ${link}`);
  await audit(db, { actor: actor ?? user, action: purposeOf(purpose).auditAction, entity: 'user', id: user.id });
  return { sent: true, token: config.isTest ? token : undefined };
}

/** The role of the account a reset token belongs to, or null (used by the older /api/public reset endpoint). */
export async function roleOfResetToken(db, token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
  return (
    (
      await db.get(
        'SELECT u.role FROM password_reset_tokens p JOIN users u ON u.id = p.user_id WHERE p.token_hash = ?',
        sha(token),
      )
    )?.role ?? null
  );
}

export async function resetPassword(db, role, token, newPassword, { now = Date.now() } = {}) {
  const invalid = bad('This reset link is invalid or has expired. Ask for a new one.');
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) throw invalid;
  checkPasswordStrength(newPassword);
  return db.tx(async () => {
    // Lock the ACCOUNT first, then the token. Locking only the token let two different links of one account, used at the same
    // instant, each hold its own token and then wait for the other's (both mark every open token used): a deadlock, answered
    // with a 500. With the account row first the second waits, then finds its link already used and gets the normal 400.
    const owner = await db.get('SELECT user_id FROM password_reset_tokens WHERE token_hash = ?', sha(token));
    if (!owner) throw invalid;
    await db.get('SELECT id FROM users WHERE id = ? FOR UPDATE', owner.user_id);
    const row = await db.get(
      `SELECT p.*, u.role, u.active FROM password_reset_tokens p JOIN users u ON u.id = p.user_id WHERE p.token_hash = ? FOR UPDATE OF p`,
      sha(token),
    );
    if (!row || row.used_at || new Date(row.expires_at).getTime() < now || row.role !== role || !row.active)
      throw invalid;
    const stamp = new Date(now).toISOString();
    // session_version + 1: every cookie issued with the old password stops working (migration 413)
    await db.run(
      'UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL, session_version = session_version + 1 WHERE id = ?',
      hashPassword(newPassword),
      row.user_id,
    );
    await db.run(
      'UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL',
      stamp,
      row.user_id,
    );
    const user = await db.get('SELECT * FROM users WHERE id = ?', row.user_id);
    await audit(db, { actor: user, action: 'user.password_reset', entity: 'user', id: user.id });
    return user;
  });
}
