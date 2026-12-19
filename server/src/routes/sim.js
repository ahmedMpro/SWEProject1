// Campus Simulator API (docs/SIMULATOR.md). Mounted once in app.js: app.use('/api/sim', simRoutes(db)).
// Only exists when SIM_KEY is set and NODE_ENV is not production; otherwise every path is a plain 404.
// The simulator app signs every request with X-Sim-Key (no cookies). POSTs also carry X-CSRF like the rest of the API.
//   GET  /hello                      check the key; server time
//   GET  /world                      campus, routes + stops, buses (key, position, today's trips + allowed trip actions), limits
//   GET  /trips/:id/geometry         the path a trip follows and the distance of each stop along it
//   POST /buses/:id/take-over        { replace_real? } give the bus's GPS to the simulator: returns its device key ONCE
//   POST /buses/:id/release          revoke the simulator's key, cancel its unfinished simulated trips
//   POST /buses/:id/trips            { in_minutes, direction? } a simulated one-off trip (admin one-off trip rules apply)
//   POST /trips/:id/start|depart|complete|unprepare   through the trip state machine, in the simulator's name
//   GET  /feed?buses=1,2&since=ISO   what the system did for those buses (notifications, anomalies, ...)
//   POST /heartbeat                  { buses: [ids] } the app is still open for these buses; a held bus not checked in for
//                                    SIM_ABANDON_MIN is released by the server loop. Returns the buses still held.
// Positions do NOT go through here: the simulator sends them to POST /api/ingest/batch with the device key, like a real bus.
import { Router } from 'express';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { int, oneOf, unauthorized, notFound } from '../util.js';
import {
  simWorld,
  simTripGeometry,
  simTakeOver,
  simRelease,
  simCreateTrip,
  simTripAction,
  simFeed,
  simHeartbeat,
} from '../services/simulator.js';

function keyOk(provided) {
  if (!config.simKey || typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(config.simKey);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function simRoutes(db) {
  const r = Router();
  r.use((req, _res, next) => {
    if (!config.simKey) return next(notFound('Not found')); // off: indistinguishable from a path that does not exist
    if (!keyOk(req.get('X-Sim-Key'))) return next(unauthorized('Invalid simulator key', 'bad_sim_key'));
    next();
  });

  r.get('/hello', (_req, res) => res.json({ ok: true, server_time: new Date().toISOString() }));
  r.get('/world', async (_req, res) => res.json(await simWorld(db)));
  r.get('/trips/:id/geometry', async (req, res) => res.json(await simTripGeometry(db, int(req.params.id, 'id'))));

  r.post('/buses/:id/take-over', async (req, res) => {
    const out = await simTakeOver(db, int(req.params.id, 'id'), { replaceReal: req.body?.replace_real === true });
    res.status(201).json(out);
  });
  r.post('/buses/:id/release', async (req, res) => res.json(await simRelease(db, int(req.params.id, 'id'))));
  r.post('/buses/:id/trips', async (req, res) => {
    const trip = await simCreateTrip(db, int(req.params.id, 'id'), {
      inMinutes: int(req.body?.in_minutes, 'in_minutes', { min: 0, max: 180 }),
      direction:
        oneOf(req.body?.direction ?? null, 'direction', ['to_campus', 'from_campus'], { optional: true }) ?? null,
    });
    res.status(201).json({ trip });
  });
  r.post('/trips/:id/:action', async (req, res) => {
    res.json({ trip: await simTripAction(db, int(req.params.id, 'id'), req.params.action) });
  });
  r.get('/feed', async (req, res) => res.json(await simFeed(db, { buses: req.query.buses, since: req.query.since })));
  r.post('/heartbeat', async (req, res) => res.json(await simHeartbeat(db, req.body?.buses ?? [])));
  return r;
}
