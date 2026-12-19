// Student issue reports as a conversation. The rules, in one place so the student and admin routes cannot disagree:
//   * both sides can write until the report is closed (status 'resolved' or 'dismissed');
//   * "resolved" needs both sides: admin_resolved + student_resolved. Only then does status become 'resolved' and the thread lock.
//     While only one side has flagged it, the stored status stays open / in_review and the report shows who it is waiting for;
//   * a student reply, or an admin moving the report to open / in review / dismissed, clears both flags (it is not fixed after all).
import { conflict, notFound, str, nowIso, tooManyRequests } from '../util.js';
import { notify, notifyAdmins } from './notifier.js';

export const ISSUE_STATUSES = ['open', 'in_review', 'resolved', 'dismissed'];
export const MESSAGE_MAX = 500;
/** A student may send this many thread messages per hour (all reports together), like the 10 new reports per hour. */
export const MESSAGES_PER_HOUR = 30;
const CLOSED_MSG = 'This report is closed. Send a new report if the problem comes back.';
const isClosed = (i) => i.status === 'resolved' || i.status === 'dismissed';

/** Who the report is waiting on: 'student', 'admin', or null (nobody in particular). Derived, never stored. */
function waitingFor(i, last) {
  if (isClosed(i)) return null;
  if (i.admin_resolved && !i.student_resolved) return 'student';
  if (i.student_resolved && !i.admin_resolved) return 'admin';
  return last?.sender === 'student' ? 'admin' : null;
}

/** Add `messages` (oldest first) and `waiting_for` to report rows, using one query for the whole page. */
export async function attachThreads(db, rows) {
  if (!rows.length) return rows;
  const msgs = await db.all(
    'SELECT id, issue_id, sender, body, created_at FROM issue_messages WHERE issue_id = ANY(?) ORDER BY id',
    rows.map((r) => r.id),
  );
  const by = new Map();
  for (const m of msgs) {
    const { issue_id, ...rest } = m;
    (by.get(issue_id) ?? by.set(issue_id, []).get(issue_id)).push(rest);
  }
  return rows.map((r) => {
    const messages = by.get(r.id) ?? [];
    return { ...r, messages, waiting_for: waitingFor(r, messages[messages.length - 1]) };
  });
}
const one = async (db, id) =>
  (await attachThreads(db, [await db.get('SELECT * FROM issue_reports WHERE id = ?', id)]))[0];

/** The student answers on their own report. Reopens a report the admin had flagged as resolved. */
export async function studentReply(db, user, id, rawBody) {
  const body = str(rawBody, 'Message', { max: MESSAGE_MAX });
  const cur = await db.get('SELECT * FROM issue_reports WHERE id = ? AND user_id = ?', id, user.id);
  if (!cur) throw notFound('Report not found');
  if (isClosed(cur)) throw conflict(CLOSED_MSG, 'issue_closed');
  const recent = (
    await db.get(
      `SELECT COUNT(*) AS c FROM issue_messages m JOIN issue_reports i ON i.id = m.issue_id
     WHERE i.user_id = ? AND m.sender = 'student' AND m.created_at > now() - interval '1 hour'`,
      user.id,
    )
  ).c;
  if (recent >= MESSAGES_PER_HOUR)
    throw tooManyRequests('You have sent many messages recently. Please wait before sending more.');
  // the status guard makes this safe against an admin closing the report at the same moment
  const upd = await db.run(
    "UPDATE issue_reports SET admin_resolved = false, student_resolved = false, updated_at = ? WHERE id = ? AND status NOT IN ('resolved','dismissed')",
    nowIso(),
    id,
  );
  if (!upd.changes) throw conflict(CLOSED_MSG, 'issue_closed');
  const msgId = (
    await db.run('INSERT INTO issue_messages (issue_id, sender, body) VALUES (?,?,?)', id, 'student', body)
  ).id;
  await notifyAdmins(db, {
    kind: 'report',
    key: `issue:${id}:s:${msgId}`,
    title: 'A student replied to their report',
    body: `${user.name}: ${body}`.slice(0, 200),
  });
  return one(db, id);
}

/** The student flags their own report as fixed. It becomes resolved (and locks) if the admin had already flagged it. */
export async function studentResolve(db, user, id) {
  const cur = await db.get('SELECT * FROM issue_reports WHERE id = ? AND user_id = ?', id, user.id);
  if (!cur) throw notFound('Report not found');
  if (isClosed(cur)) throw conflict(CLOSED_MSG, 'issue_closed');
  if (cur.student_resolved) return one(db, id);
  const upd = await db.run(
    `UPDATE issue_reports SET student_resolved = true, status = CASE WHEN admin_resolved THEN 'resolved' ELSE status END, updated_at = ?
     WHERE id = ? AND status NOT IN ('resolved','dismissed')`,
    nowIso(),
    id,
  );
  if (!upd.changes) throw conflict(CLOSED_MSG, 'issue_closed');
  const now = await one(db, id);
  await notifyAdmins(db, {
    kind: 'report',
    key: `issue:${id}:sres:${Date.now()}`,
    title:
      now.status === 'resolved'
        ? 'A student confirmed their report is resolved'
        : 'A student marked their report as resolved',
    body:
      now.status === 'resolved'
        ? `${user.name}: both sides agree it is fixed. The conversation is closed.`
        : `${user.name} says it is fixed. Mark it resolved too to close it, or reply if you disagree.`,
  });
  return now;
}

/** The student's notification title when the admin changed the status to `target`, by the status it settled on. */
const STATUS_CHANGE_TITLES = {
  resolved: 'The transport team marked your report as resolved',
  dismissed: 'Your report was dismissed',
  in_review: 'Your report was picked up for review',
};
function reviewTitle({ changed, status, target }) {
  if (!changed) return 'New reply from the transport team';
  if (status === 'resolved') return 'Your report was resolved';
  return Object.hasOwn(STATUS_CHANGE_TITLES, target) ? STATUS_CHANGE_TITLES[target] : 'Your report was reopened';
}

/**
 * The admin reviews a report: optionally a new status and/or a reply (`note`).
 * `status` = 'resolved' only flags the admin side; the report closes when the student has confirmed too.
 */
export async function adminReview(db, cur, { status, note }) {
  const view = cur.admin_resolved && cur.status !== 'resolved' ? 'resolved' : cur.status; // what the admin sees in the status select
  const target = status ?? view;
  const changed = target !== view;
  if (note && isClosed(cur) && !(changed && (target === 'open' || target === 'in_review'))) {
    throw conflict('This report is closed. Reopen it (set it to Open or In review) before replying.', 'issue_closed');
  }
  let st = cur.status;
  let ar = cur.admin_resolved;
  let sr = cur.student_resolved;
  if (changed && target === 'resolved') {
    ar = true;
    st = sr ? 'resolved' : 'in_review';
  } else if (changed) {
    st = target;
    ar = false;
    sr = false;
  }
  const msgId = note
    ? (await db.run('INSERT INTO issue_messages (issue_id, sender, body) VALUES (?,?,?)', cur.id, 'admin', note)).id
    : null;
  await db.run(
    'UPDATE issue_reports SET status = ?, admin_resolved = ?, student_resolved = ?, admin_note = ?, updated_at = ? WHERE id = ?',
    st,
    ar,
    sr,
    note ?? cur.admin_note,
    nowIso(),
    cur.id,
  );
  if (changed || note) {
    const title = reviewTitle({ changed, status: st, target });
    const fallback =
      st === 'resolved'
        ? 'You both confirmed it is fixed. Thank you for helping improve the service.'
        : target === 'resolved'
          ? 'Please confirm in My reports that it is fixed, or reply if it is not.'
          : 'Thank you for helping improve the service.';
    await notify(db, cur.user_id, {
      kind: 'report',
      key: `issue:${cur.id}:a:${msgId ?? Date.now()}`,
      title,
      body: note || fallback,
    });
  }
  return { issue: await one(db, cur.id), status: st };
}
