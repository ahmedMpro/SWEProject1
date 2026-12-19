// GPS API (M2). Mounted once in app.js: app.use('/api', gpsRoutes(db)).
//   Devices (X-Device-Key, no cookies, so csrfGuard lets /ingest/* through):
//     GET  /api/ingest/whoami   which bus does this key belong to
//     POST /api/ingest/batch    { fixes: [{ ts, lat, lng, speed_mps?, heading?, accuracy_m? }] }  (buffered fixes, oldest or newest first)
//   Admin (admin cookie):
//     GET    /api/gps/devices            every bus with key status, last use and 24 h counters (real device vs simulator)
//     POST   /api/gps/buses/:id/key      create or rotate the bus's key; the plain key is in this one response only
//     DELETE /api/gps/buses/:id/key      revoke it
import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { int, str } from '../util.js';
import { authDevice, ingestBatch, issueDeviceKey, revokeDeviceKey, deviceOverview } from '../services/gps.js';

export function gpsRoutes(db) {
  const r = Router();
  const admin = requireRole(db, 'admin');
  // A rejected key reaches the error handler through middleware/async-errors.js, like every other async handler.
  const device = async (req, _res, next) => {
    req.device = await authDevice(db, req.get('X-Device-Key'));
    next();
  };

  r.get('/ingest/whoami', device, (req, res) =>
    res.json({ bus_id: req.device.bus_id, bus_number: req.device.bus_number }),
  );

  r.post('/ingest/batch', device, async (req, res) => {
    const out = await ingestBatch(db, req.device, req.body?.fixes);
    res.json({ bus_id: req.device.bus_id, ...out });
  });

  r.get('/gps/devices', admin, async (_req, res) =>
    res.json({ devices: await deviceOverview(db), server_time: new Date().toISOString() }),
  );
  r.post('/gps/buses/:id/key', admin, async (req, res) => {
    const out = await issueDeviceKey(db, req.user, {
      busId: int(req.params.id, 'id'),
      label: str(req.body?.label, 'Label', { optional: true, max: 80 }),
    });
    res.status(201).json(out);
  });
  r.delete('/gps/buses/:id/key', admin, async (req, res) => {
    await revokeDeviceKey(db, req.user, int(req.params.id, 'id'));
    res.json({ ok: true });
  });
  return r;
}
