// Accessibility endpoints (M4), mounted at /api/accessibility. Students (and admins) read; only admins write.
import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { int } from '../util.js';
import { listAccessibility, setAccessibility, clearAccessibility } from '../services/accessibility.js';

export function accessibilityRoutes(db) {
  const r = Router();
  const student = requireRole(db, 'student');
  const admin = requireRole(db, 'admin');
  // Either kind of signed-in user may read.
  const reader = (req, res, next) => student(req, res, (e) => (e ? admin(req, res, next) : next()));

  r.get('/', reader, async (_req, res) => res.json(await listAccessibility(db)));
  for (const [kind, path] of [
    ['bus', 'buses'],
    ['stop', 'stops'],
  ]) {
    r.put(`/${path}/:id`, admin, async (req, res) =>
      res.json({ item: await setAccessibility(db, req.user, kind, int(req.params.id, 'id'), req.body) }),
    );
    r.delete(`/${path}/:id`, admin, async (req, res) => {
      await clearAccessibility(db, req.user, kind, int(req.params.id, 'id'));
      res.json({ ok: true });
    });
  }
  return r;
}
