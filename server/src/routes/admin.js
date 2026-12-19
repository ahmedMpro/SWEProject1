// The administrator API. Each resource lives in its own module under routes/admin/; this file only signs the admin in
// and mounts the modules in the order the routes were always registered (Express matches in registration order).
import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { publicUser } from '../services/auth.js';
import { mailProvider } from '../services/mailer.js';
import { publicAuthRoutes, signedInAuthRoutes } from './accountAuth.js';
import { adminContext } from './admin/context.js';
import { systemRoutes } from './admin/system.js';
import { placeRoutes } from './admin/places.js';
import { busRoutes } from './admin/buses.js';
import { networkRoutes } from './admin/network.js';
import { driverAdminRoutes } from './admin/drivers.js';
import { scheduleRoutes } from './admin/schedules.js';
import { tripRoutes } from './admin/trips.js';
import { monitorRoutes } from './admin/monitor.js';
import { reservationListRoutes, reservationWriteRoutes, accountRoutes } from './admin/accounts.js';
import { updateRoutes, reportRoutes } from './admin/reports.js';

const ROLE = 'admin';

/** Mounted in this order; each takes (router, shared admin context). */
const ADMIN_MODULES = [
  systemRoutes,
  placeRoutes,
  busRoutes,
  networkRoutes,
  driverAdminRoutes,
  scheduleRoutes,
  tripRoutes,
  monitorRoutes,
  reservationListRoutes,
  accountRoutes,
  reservationWriteRoutes,
  updateRoutes,
  reportRoutes,
];

export function adminRoutes(db) {
  const r = Router();
  const me = (req, res) => res.json({ user: publicUser(req.user), mail: { provider: mailProvider() } });

  publicAuthRoutes(r, db, ROLE, { me });
  r.use(requireRole(db, ROLE));
  signedInAuthRoutes(r, db, ROLE, { me });

  const ctx = adminContext(db);
  for (const mount of ADMIN_MODULES) mount(r, ctx);
  return r;
}
