import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import './middleware/async-errors.js';
import { csrfGuard } from './middleware/csrf.js';
import { apiLimits } from './middleware/rate-limit.js';
import { registerNotificationObservers } from './services/notifier.js';
import { HttpError, bad, int, num, unauthorized, notFound } from './util.js';
import { publicRoutes } from './routes/public.js';
import { ensureCampusPlaces } from './services/places.js';
import { studentRoutes } from './routes/student.js';
import { adminRoutes } from './routes/admin.js';
import { ratingRoutes } from './routes/ratings.js';
import { lostFoundRoutes } from './routes/lostfound.js';
import { chatRoutes } from './routes/chat.js';
import { timetableRoutes } from './routes/timetable.js';
import { sosRoutes } from './routes/sos.js';
import { accessibilityRoutes } from './routes/accessibility.js';
import { ingestPosition } from './services/transit.js';
import { gpsRoutes } from './routes/gps.js'; // M2
import { driverRoutes } from './routes/driver.js'; // M2
import { supervisorRoutes } from './routes/supervisor.js'; // bus supervisor role (docs/BUS_SUPERVISOR_PLAN.md)
import { mapTileRoutes } from './routes/maptiles.js'; // M2
import { simRoutes } from './routes/sim.js'; // Campus Simulator (docs/SIMULATOR.md)

function keyOk(provided) {
  if (!config.ingestKey || typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(config.ingestKey);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createApp(db) {
  ensureCampusPlaces(db).catch((e) => console.error('[places] campus places not added:', e.message)); // async (M5); readers await it
  registerNotificationObservers();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'https://*.tile.openstreetmap.org'],
          scriptSrc: ["'self'"],
          connectSrc: ["'self'", 'https://router.project-osrm.org', 'https://*.tile.openstreetmap.org'],
        },
      },
    }),
  );
  app.use('/api/student/schedule/parse', express.json({ limit: '9mb' }));
  app.use('/api/student/timetable/read', express.json({ limit: '9mb' }));
  app.use('/api/student/lost-found', express.json({ limit: '9mb' }));
  app.use(express.json({ limit: '50kb' }));
  app.use(cookieParser());
  if (!config.isProd) {
    app.use((req, res, next) => {
      if (req.get('Origin') === config.clientOrigin) {
        res.set({
          'Access-Control-Allow-Origin': config.clientOrigin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Headers': 'Content-Type, X-CSRF',
          'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE',
        });
        if (req.method === 'OPTIONS') return res.sendStatus(204);
      }
      next();
    });
  }
  // per signed-in user, or per IP for visitors (see middleware/rate-limit.js)
  if (!config.isTest) app.use('/api', apiLimits({ secret: config.jwtSecret }));
  app.use('/api', csrfGuard);

  app.use('/api', publicRoutes(db));

  // GPS ingest: device/driver app → server, key-authenticated, no cookies.
  app.post('/api/ingest/location', async (req, res) => {
    if (!config.ingestKey) throw notFound('Ingest is not enabled');
    if (!keyOk(req.get('X-Ingest-Key'))) throw unauthorized('Invalid ingest key');
    const b = req.body ?? {};
    let busId = b.bus_id != null ? int(b.bus_id, 'bus_id') : null;
    if (busId == null && b.bus_number)
      busId = (await db.get('SELECT id FROM buses WHERE number = ?', String(b.bus_number)))?.id ?? null;
    if (busId == null) throw bad('bus_id or bus_number is required');
    const out = await ingestPosition(db, {
      busId,
      lat: num(b.lat, 'lat'),
      lng: num(b.lng, 'lng'),
      speed: num(b.speed_mps, 'speed_mps', { min: 0, max: 60, optional: true }),
      heading: num(b.heading, 'heading', { min: 0, max: 360, optional: true }),
      ts: b.ts ?? null,
      source: 'device',
    });
    res.status(out.accepted ? 202 : 200).json(out);
  });

  app.use('/api/student/chat/stream', chatRoutes(db));
  app.use('/api/student/timetable', timetableRoutes(db));
  app.use('/api/student', studentRoutes(db));
  app.use('/api/admin', adminRoutes(db));
  app.use('/api', ratingRoutes(db));
  app.use('/api', lostFoundRoutes(db));
  app.use('/api/sos', sosRoutes(db)); // M4
  app.use('/api', gpsRoutes(db)); // M2
  app.use('/api/driver', driverRoutes(db)); // M2
  app.use('/api/supervisor', supervisorRoutes(db)); // own cookie cm_supervisor; scope = assigned buses only
  app.use('/api', mapTileRoutes()); // M2
  app.use('/api/accessibility', accessibilityRoutes(db)); // M4
  app.use('/api/sim', simRoutes(db)); // 404 unless SIM_KEY is set (never in production)
  app.use('/api', (_req, _res, next) => next(notFound('Not found')));

  // Serve the built React app in production.
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) {
      if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        ...(err.details ? { details: err.details } : {}),
        ...(err.retryAfter ? { retry_after: err.retryAfter } : {}),
      });
    }
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large' });
    // PostgreSQL error codes: 23505 unique, 23503 foreign key, 23514 check, 23502 not null, 22P02/22003/22007/22008 bad value.
    if (err?.code === '23505' && err.constraint === 'uq_buses_driver') {
      // migration 414 caught two requests giving one driver two buses at the same instant: the same answer as the API's own check
      return res.status(409).json({
        error: 'This driver already drives another bus. Use Drivers › Assign to move them',
        code: 'driver_has_bus',
      });
    }
    if (err?.code === '23505') return res.status(409).json({ error: 'That record already exists' });
    if (['23503', '23514', '23502', '22P02', '22003', '22007', '22008'].includes(err?.code))
      return res.status(400).json({ error: 'Invalid reference or value' });
    console.error('[error]', err);
    res.status(500).json({ error: 'Something went wrong on our side' });
  });
  return app;
}
