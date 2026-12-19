// The signed-in user's notification inbox, shared by the student and supervisor areas (mount after their requireRole).
import { int } from '../util.js';
import { unreadCount } from '../services/notifier.js';

export const NOTIFICATIONS_PAGE = 20;
export const NOTIFICATIONS_PAGE_MAX = 50;
/** The most ids one "mark as read" request may name. */
export const MARK_READ_MAX = 200;

export function notificationRoutes(r, db) {
  // Newest first, one page at a time: ?limit=20 (1-50) and ?before=<id> to continue from the last id received.
  // next_before is the cursor for the next page, or null when there are no older notifications.
  r.get('/notifications', async (req, res) => {
    const limit =
      int(req.query.limit, 'limit', { min: 1, max: NOTIFICATIONS_PAGE_MAX, optional: true }) ?? NOTIFICATIONS_PAGE;
    const before = int(req.query.before, 'before', { min: 1, optional: true });
    const rows = await db.all(
      `SELECT * FROM notifications WHERE user_id = ? ${before ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT ?`,
      req.user.id,
      ...(before ? [before] : []),
      limit + 1, // one more than asked: tells whether an older page exists
    );
    const page = rows.slice(0, limit);
    res.json({
      notifications: page.map((n) => ({ ...n, read: !!n.read })),
      unread: await unreadCount(db, req.user.id),
      next_before: rows.length > limit ? page.at(-1).id : null,
    });
  });
  r.post('/notifications/read', async (req, res) => {
    if (Array.isArray(req.body?.ids) && req.body.ids.length) {
      for (const id of req.body.ids.slice(0, MARK_READ_MAX))
        await db.run('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?', int(id, 'id'), req.user.id);
    } else await db.run('UPDATE notifications SET read = 1 WHERE user_id = ?', req.user.id);
    res.json({ unread: await unreadCount(db, req.user.id) });
  });
}
