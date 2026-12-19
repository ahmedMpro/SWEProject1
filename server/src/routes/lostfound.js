// M3 LF: lost and found. Routes validate requests and delegate rules, locking, attachment handling and notifications to services.
import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { int, oneOf, str } from '../util.js';
import { paging, dateRange } from '../services/paging.js';
import {
  LF_TYPES,
  LF_STATUSES,
  reportOptions,
  myReports,
  fileReport,
  closeOwnReport,
  adminReports,
  matchReports,
  updateReport,
  parseAttachment,
  sendAttachment,
  studentAttachment,
  adminAttachment,
} from '../services/lostfound.js';

export function lostFoundRoutes(db) {
  const r = Router();

  const s = Router();
  s.use(requireRole(db, 'student'));
  s.get('/options', async (req, res) => res.json(await reportOptions(db, req.user.id)));
  s.get('/', async (req, res) => res.json({ items: await myReports(db, req.user.id) }));
  s.get('/:id/attachment', async (req, res) =>
    sendAttachment(res, await studentAttachment(db, req.user.id, int(req.params.id, 'id'))),
  );
  s.post('/', async (req, res) => {
    const b = req.body ?? {};
    const item = await fileReport(db, req.user.id, {
      type: oneOf(b.type, 'Type', LF_TYPES),
      description: str(b.description, 'Description', { min: 5, max: 500 }),
      busId: int(b.bus_id, 'Bus', { optional: true }),
      tripId: int(b.trip_id, 'Trip', { optional: true }),
      attachment: parseAttachment(b),
    });
    res.status(201).json({ item });
  });
  s.patch('/:id/close', async (req, res) =>
    res.json({ item: await closeOwnReport(db, req.user.id, int(req.params.id, 'id')) }),
  );

  const a = Router();
  a.use(requireRole(db, 'admin'));
  a.get('/:id/attachment', async (req, res) =>
    sendAttachment(res, await adminAttachment(db, int(req.params.id, 'id'))),
  );
  a.get('/', async (req, res) => {
    const q = req.query;
    const page = paging(q, {
      sorts: {
        newest: 'lf.id DESC',
        oldest: 'lf.id ASC',
        updated: 'COALESCE(lf.updated_at, lf.created_at) DESC, lf.id DESC',
      },
      defaultSort: 'newest',
    });
    const { from, to } = dateRange(q);
    const out = await adminReports(
      db,
      {
        type: q.type ? oneOf(q.type, 'type', LF_TYPES) : null,
        status: q.status ? oneOf(q.status, 'status', LF_STATUSES) : null,
        busId: int(q.bus_id, 'Bus', { optional: true }),
        from,
        to,
        like: q.q ? `%${str(q.q, 'search', { max: 80 }).replace(/[!%_]/g, (c) => `!${c}`)}%` : null,
      },
      page,
    );
    res.json({ items: out.rows, total: out.total, limit: out.limit, offset: out.offset, sort: out.sort });
  });
  a.post('/:id/match', async (req, res) => {
    const items = await matchReports(db, req.user, {
      id: int(req.params.id, 'id'),
      withId: int(req.body?.with_id, 'Matching report'),
      note: str(req.body?.admin_note, 'Note', { max: 500, optional: true }),
    });
    res.json({ items });
  });
  a.patch('/:id', async (req, res) => {
    const b = req.body ?? {};
    const item = await updateReport(db, req.user, int(req.params.id, 'id'), {
      status: b.status === undefined ? null : oneOf(b.status, 'Status', ['open', 'closed']),
      note: b.admin_note === undefined ? undefined : str(b.admin_note, 'Note', { max: 500, optional: true }),
    });
    res.json({ item });
  });

  r.use('/student/lost-found', s);
  r.use('/admin/lost-found', a);
  return r;
}
