// SOS endpoints (M4). Students raise an alert; admins list, acknowledge and resolve. Mounted at /api/sos in app.js.
import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { int, oneOf } from '../util.js';
import { createAlert, listAlerts, myLatest, advance } from '../services/sos.js';

export function sosRoutes(db) {
  const r = Router();
  const student = requireRole(db, 'student');
  const admin = requireRole(db, 'admin');

  r.post('/', student, async (req, res) => {
    const out = await createAlert(db, req.user, int(req.body?.trip_id, 'Trip'));
    res.status(out.duplicate ? 200 : 201).json(out);
  });
  r.get('/mine', student, async (req, res) => res.json({ alert: await myLatest(db, req.user.id) }));

  r.get('/', admin, async (req, res) => {
    const status = req.query.status ? oneOf(req.query.status, 'Status', ['new', 'acknowledged', 'resolved']) : null;
    res.json(await listAlerts(db, { status }));
  });
  r.patch('/:id', admin, async (req, res) => {
    const to = oneOf(req.body?.status, 'Status', ['acknowledged', 'resolved']);
    res.json({ alert: await advance(db, req.user, int(req.params.id, 'id'), to) });
  });
  return r;
}
