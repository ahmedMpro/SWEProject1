import { forbidden } from '../util.js';

/** CSRF defence for cookie auth: state-changing requests must carry a custom header a cross-site form cannot set. */
export function csrfGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.path.startsWith('/ingest/')) return next(); // device-to-server, authenticated by key, no cookies
  if (req.get('X-CSRF') !== '1') return next(forbidden('Missing CSRF header'));
  next();
}
