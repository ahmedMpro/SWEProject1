// Email channel behind a provider interface. 'outbox' only records (nothing is delivered); Brevo HTTP API or SMTP delivers.
// sendEmail never throws into its caller. Every message is stored in email_outbox; email_queue (migration 401) tracks delivery:
//   queued -> sending -> sent | failed | skipped. A transient failure goes back to 'queued' with an exponential backoff
//   (next_retry_at) until max_attempts; a permanent failure (5xx, bad login) fails at once. runMailTick() retries due
//   messages and is safe to run on several servers at once (FOR UPDATE SKIP LOCKED).
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { nowIso } from '../util.js';
import { SECOND_MS } from '../units.js';

/** What the outbox says about a message that was recorded but never delivered. Never claims it was sent. */
export const SKIP_LABEL = 'not sent: email provider not configured';
/**
 * Addresses that can never belong to a real person: reserved top-level domains and example domains (RFC 2606 / RFC 6761),
 * such as the seeded demo accounts (@campus.test). A real provider never sends to them, so running the app locally with a
 * real Brevo or SMTP key does not spend quota or bounce on demo data; the message is recorded as skipped with this reason.
 */
const RESERVED = /@(?:[^@\s]+\.)?(?:[^@.\s]+\.(?:test|example|invalid|localhost)|example\.(?:com|net|org))$/i;
export const isReservedAddress = (email) => RESERVED.test(String(email ?? '').trim());
export const RESERVED_LABEL = 'not sent: reserved test address (demo account)';
const outboxProvider = {
  name: 'outbox',
  async send() {
    return { skipped: SKIP_LABEL };
  },
};

let transport;
let transportKey;
const smtpProvider = {
  name: 'smtp',
  real: true, // delivers to real mailboxes
  async send({ to, subject, text, html }) {
    const m = config.mail;
    const key = `${m.host}:${m.port}:${m.user}`;
    if (!transport || transportKey !== key) {
      // rebuilt when the SMTP settings change
      const { default: nodemailer } = await import('nodemailer');
      transport = nodemailer.createTransport({
        host: m.host,
        port: m.port,
        secure: m.port === 465,
        auth: { user: m.user, pass: m.pass },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 20000,
      });
      transportKey = key;
    }
    await transport.sendMail({ from: config.mail.from, to, subject, text, html });
    return {};
  },
};

const brevoProvider = {
  name: 'brevo',
  real: true, // delivers to real mailboxes
  async send({ to, subject, text, html }) {
    const m = config.mail;
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': m.brevoKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: m.brevoSenderName, email: m.brevoSenderEmail },
        to: [{ email: to }],
        subject,
        textContent: text,
        ...(html ? { htmlContent: html } : {}),
      }),
    });
    if (!response.ok) {
      let detail = '';
      try {
        detail = (await response.json())?.message || '';
      } catch {
        /* no JSON detail */
      }
      const e = new Error(detail || `Brevo returned HTTP ${response.status}`);
      e.responseCode = response.status;
      if ([400, 401, 403, 422].includes(response.status)) e.permanent = true;
      throw e;
    }
  },
};

let override = null;
/** Tests inject a fake provider ({ name, send }); pass null to restore. */
export const setMailProvider = (p) => {
  override = p;
};
const brevoConfigured = () => Boolean(config.mail.brevoKey && config.mail.brevoSenderEmail);
const smtpConfigured = () => Boolean(config.mail.host && config.mail.user && config.mail.pass && config.mail.from);
const active = () => override ?? (brevoConfigured() ? brevoProvider : smtpConfigured() ? smtpProvider : outboxProvider);
export const mailProvider = () => active().name;

export const unsubToken = (userId) =>
  jwt.sign({ sub: userId, purpose: 'unsub' }, config.jwtSecret, { expiresIn: '30d', issuer: 'campus-motion' });

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

export function buildEmailTemplate({
  subject,
  text,
  html = '',
  actionUrl = '',
  actionLabel = 'Open Campus in Motion',
  preheader = '',
}) {
  const plainText = String(text || '').trim();
  const urlFromText = plainText.match(/https?:\/\/[^\s]+/)?.[0]?.replace(/[.,]+$/, '') || '';
  const action = actionUrl || urlFromText;
  const bodyHtml = html ? html : esc(plainText).replace(/\r?\n/g, '<br>');
  const button = action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 8px"><tr><td bgcolor="#2b63d9" style="border-radius:999px;background:#2b63d9"><a href="${esc(action)}" target="_blank" style="display:inline-block;padding:13px 22px;color:#ffffff;text-decoration:none;font-size:15px;font-weight:700">${esc(actionLabel)}</a></td></tr></table>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#cfddf0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#33415a">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader || plainText.slice(0, 140))}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#cfddf0">
    <tr><td align="center" style="padding:36px 14px">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
        <tr><td style="padding:0 0 16px">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td width="44" height="44" align="center" valign="middle" bgcolor="#2b63d9" style="width:44px;height:44px;border-radius:12px;background:#2b63d9;color:#ffffff;font-size:20px;font-weight:800">B</td>
            <td style="padding-left:11px;color:#0f1b2d;font-size:17px;font-weight:800">Campus in Motion</td>
          </tr></table>
        </td></tr>
        <tr><td bgcolor="#ffffff" style="border:1px solid #d3dce8;border-radius:16px;background:#ffffff">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr><td bgcolor="#0f1b2d" style="padding:26px 32px;background:#0f1b2d">
              <div style="color:#8db4f8;font-size:12px;font-weight:800;letter-spacing:1.2px;text-transform:uppercase;margin-bottom:8px">Campus in Motion</div>
              <div style="color:#ffffff;font-size:24px;line-height:1.25;font-weight:800">${esc(subject)}</div>
            </td></tr>
            <tr><td style="padding:30px 32px 28px;color:#33415a;font-size:16px;line-height:1.65">
              ${bodyHtml}
              ${button}
            </td></tr>
          </table>
        </td></tr>
        <tr><td style="padding:18px 8px 0;text-align:center;color:#4a586d;font-size:12px;line-height:1.6">University bus tracking and smart transportation</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function withFooter(user, { subject, text, html, actionUrl = '', actionLabel = '' }) {
  const link = `${config.mail.publicUrl}/api/public/unsubscribe?token=${encodeURIComponent(unsubToken(user.id))}`;
  const foot = `Stop these emails: ${link}\nإيقاف الرسائل دي: ${link}`;
  const footerHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:26px;border-top:1px solid #d3dce8"><tr><td style="padding-top:16px;color:#7a8799;font-size:12px;line-height:1.6"><a href="${esc(link)}" style="color:#1e4bae;text-decoration:underline">Unsubscribe</a>&nbsp;·&nbsp;<a href="${esc(link)}" style="color:#1e4bae;text-decoration:underline">إيقاف الرسائل</a></td></tr></table>`;
  return {
    text: `${text}\n\n--\n${foot}`,
    html: buildEmailTemplate({
      subject,
      text,
      html: `${html || esc(text).replace(/\r?\n/g, '<br>')}${footerHtml}`,
      actionUrl,
      actionLabel: actionLabel || 'Open Campus in Motion',
    }),
  };
}

const MAX_ATTEMPTS = () => Number(process.env.MAIL_MAX_ATTEMPTS) || 5;
const RETRY_BASE_S = () => Number(process.env.MAIL_RETRY_BASE_SECONDS) || 60;
const RETRY_CAP_S = 3600;
const STALE_SENDING_S = 300; // a worker that died mid-send: its message is picked up again after this long
/** Seconds to wait after the nth failed attempt: base, 2x, 4x ... capped at one hour. */
export const backoffSeconds = (attempt) => Math.min(RETRY_CAP_S, RETRY_BASE_S() * 2 ** Math.max(0, attempt - 1));
/** A failure retrying cannot fix: a rejected recipient or message (SMTP 5xx), bad credentials, or an error flagged permanent. */
export const isPermanentFailure = (e) =>
  e?.permanent === true ||
  (e?.responseCode >= 500 && e.responseCode < 600) ||
  e?.code === 'EAUTH' ||
  e?.code === 'EENVELOPE';

/** Atomically take due messages (or just `id`) for sending. Rows locked by another server are skipped, never waited for. */
async function claim(db, now, { id = null, limit = 10 } = {}) {
  const iso = new Date(now).toISOString();
  const stale = new Date(now - STALE_SENDING_S * SECOND_MS).toISOString();
  return db.tx(async () => {
    const due = await db.all(
      `SELECT outbox_id FROM email_queue
       WHERE ${id ? 'outbox_id = ? AND ' : ''}((state = 'queued' AND next_retry_at <= ?) OR (state = 'sending' AND locked_at < ?))
       ORDER BY next_retry_at, outbox_id LIMIT ? FOR UPDATE SKIP LOCKED`,
      ...(id ? [id] : []),
      iso,
      stale,
      limit,
    );
    const taken = [];
    for (const d of due) {
      taken.push(
        await db.get(
          "UPDATE email_queue SET state = 'sending', attempts = attempts + 1, locked_at = ?, updated_at = ? WHERE outbox_id = ? RETURNING outbox_id, attempts, max_attempts",
          iso,
          iso,
          d.outbox_id,
        ),
      );
    }
    return taken;
  });
}

/** Send one claimed message and record the outcome. Returns 'sent' | 'skipped' | 'queued' (retry scheduled) | 'failed'. */
async function deliver(db, job, now) {
  const msg = await db.get('SELECT * FROM email_outbox WHERE id = ?', job.outbox_id);
  const iso = new Date(now).toISOString();
  const finish = async (state, error) => {
    await db.run(
      'UPDATE email_queue SET state = ?, last_error = ?, locked_at = NULL, updated_at = ? WHERE outbox_id = ?',
      state,
      error,
      iso,
      job.outbox_id,
    );
    await db.run(
      'UPDATE email_outbox SET status = ?, error = ?, sent_at = ? WHERE id = ?',
      state,
      error,
      state === 'sent' ? iso : null,
      job.outbox_id,
    );
    return state;
  };
  if (!msg) return finish('failed', 'message record is missing');
  const provider = active();
  if (provider.real && isReservedAddress(msg.to_email)) return finish('skipped', RESERVED_LABEL);
  try {
    const out = await provider.send({
      to: msg.to_email,
      subject: msg.subject,
      text: msg.body_text,
      html: msg.body_html,
    });
    return await finish(out?.skipped ? 'skipped' : 'sent', out?.skipped ?? null);
  } catch (e) {
    const reason = String(e?.message ?? e).slice(0, 300);
    if (isPermanentFailure(e) || job.attempts >= job.max_attempts) {
      return finish(
        'failed',
        isPermanentFailure(e) ? `permanent failure: ${reason}` : `gave up after ${job.attempts} attempts: ${reason}`,
      );
    }
    const retryAt = new Date(now + backoffSeconds(job.attempts) * SECOND_MS).toISOString();
    const note = `attempt ${job.attempts} of ${job.max_attempts} failed, retrying: ${reason}`;
    await db.run(
      "UPDATE email_queue SET state = 'queued', next_retry_at = ?, last_error = ?, locked_at = NULL, updated_at = ? WHERE outbox_id = ?",
      retryAt,
      note,
      iso,
      job.outbox_id,
    );
    await db.run("UPDATE email_outbox SET status = 'queued', error = ? WHERE id = ?", note, job.outbox_id);
    return 'queued';
  }
}

/**
 * Worker tick: deliver every message that is due (new, waiting for a retry, or stuck in 'sending').
 * Safe to run on two servers at once: each takes different rows. Returns counts per outcome.
 */
export async function runMailTick(db, { now = Date.now(), limit = 20 } = {}) {
  const counts = { processed: 0, sent: 0, skipped: 0, queued: 0, failed: 0 };
  for (const job of await claim(db, now, { limit })) {
    const state = await deliver(db, job, now);
    counts.processed++;
    counts[state]++;
  }
  return counts;
}

let workerTimer = null;
/** Start the retry worker once per process (does nothing under test). index.js may call this at startup; sendEmail also starts it. */
export function startMailWorker(db, everyMs = 30000, { force = false } = {}) {
  if (workerTimer || (config.isTest && !force)) return;
  let busy = false;
  workerTimer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await runMailTick(db);
    } catch (e) {
      console.error('[mail] tick', e?.message ?? e);
    } finally {
      busy = false;
    }
  }, everyMs);
  workerTimer.unref?.();
}
export function stopMailWorker() {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}

/**
 * Record (once per key) and try to deliver an email to a student. Returns { id, status } with status
 * 'sent' | 'skipped' (no SMTP, labelled on the row) | 'queued' (will retry) | 'failed', or { duplicate: true }.
 */
export async function sendEmail(db, { userId, subject, text, html, key, actionUrl = '', actionLabel = '' }) {
  let id;
  try {
    const user = await db.get('SELECT id, email FROM users WHERE id = ?', userId);
    if (!user || !key) return { skipped: true };
    const body = withFooter(user, { subject, text, html, actionUrl, actionLabel });
    const ins = await db.run(
      'INSERT INTO email_outbox (user_id, to_email, subject, body_text, body_html, dedupe_key) VALUES (?,?,?,?,?,?) ON CONFLICT (dedupe_key) DO NOTHING',
      user.id,
      user.email,
      subject,
      body.text,
      body.html,
      key,
    );
    if (ins.changes === 0) return { duplicate: true };
    id = ins.id;
    const now = Date.now();
    await db.run(
      'INSERT INTO email_queue (outbox_id, max_attempts, next_retry_at) VALUES (?,?,?)',
      id,
      MAX_ATTEMPTS(),
      new Date(now).toISOString(),
    );
    startMailWorker(db);
    const [job] = await claim(db, now, { id });
    if (job) await deliver(db, job, now); // a failed first attempt is retried by the worker
  } catch (e) {
    console.error('[mail]', e?.message ?? e);
    if (id) {
      try {
        await db.run(
          "UPDATE email_outbox SET error = ? WHERE id = ? AND status = 'queued'",
          String(e?.message ?? e).slice(0, 300),
          id,
        );
      } catch {
        /* ignore */
      }
    }
  }
  return id
    ? { id, status: (await db.get('SELECT status FROM email_outbox WHERE id = ?', id))?.status }
    : { failed: true };
}

const PAGE = {
  ok: [
    'You are unsubscribed',
    'تم إيقاف الرسائل',
    'You will no longer receive reminder emails. You can turn them back on in My settings.',
    'مش هيوصلك رسائل تذكير تاني. تقدر ترجّعها من إعداداتي.',
  ],
  bad: [
    'Link not valid',
    'الرابط مش صالح',
    'This unsubscribe link is invalid or has expired. Sign in and turn email reminders off in My settings.',
    'رابط الإيقاف ده مش صالح أو انتهت صلاحيته. سجّل دخولك وأوقف التذكيرات من إعداداتي.',
  ],
};
function page(status, k) {
  const [te, ta, be, ba] = PAGE[k];
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Campus in Motion</title><style>body{font-family:system-ui,sans-serif;max-width:480px;margin:12vh auto;padding:0 16px;line-height:1.6}</style></head><body><h1>${ta}</h1><p>${ba}</p><hr><h2 dir="ltr" lang="en">${te}</h2><p dir="ltr" lang="en">${be}</p></body></html>`;
  return { status, html };
}

/** Handles GET /api/public/unsubscribe. A valid token sets email_reminders=0 (idempotent). */
export async function unsubscribePage(db, token) {
  try {
    const p = jwt.verify(String(token ?? ''), config.jwtSecret, { issuer: 'campus-motion' });
    if (p.purpose !== 'unsub') throw new Error('purpose');
    await db.run('UPDATE users SET email_reminders = 0 WHERE id = ?', p.sub);
    return page(200, 'ok');
  } catch {
    return page(400, 'bad');
  }
}
