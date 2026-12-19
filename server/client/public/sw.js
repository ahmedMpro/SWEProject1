// M5 OFFL: offline timetable. Registered from main.jsx in production builds only.
// - App shell (the page, built JS/CSS, lang-init.js): cache-first, refreshed in the background.
// - Timetable and route catalog GETs: stale-while-revalidate, each saved copy stamped with the time it was saved.
// - Everything else under /api (auth, reservations, live positions, ETAs, notifications, ...) is NEVER cached:
//   offline those requests fail and the screens show their honest "cannot reach the server" state.
// Bump VERSION to drop every old cache on the next visit.
const VERSION = 'v1';
const SHELL = `cim-shell-${VERSION}`;
const DATA = `cim-data-${VERSION}`;
const SHELL_URLS = ['/', '/lang-init.js'];
const DATA_PATHS = ['/api/public/timetable', '/api/public/catalog', '/api/student/catalog'];
const SAVED_AT = 'x-cim-saved-at';

/** Cache the shell page and the hashed /assets/ files it references (they load before this worker controls the page). */
async function precacheShell() {
  const cache = await caches.open(SHELL);
  await cache.addAll(SHELL_URLS);
  const html = await (await cache.match('/')).text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  if (assets.length) await cache.addAll([...new Set(assets)]);
}
self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith('cim-') && key !== SHELL && key !== DATA) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

/** Remove saved copies that belong to a signed-in student (sign-out, or a page asking for it). */
async function clearPersonal() {
  const cache = await caches.open(DATA);
  for (const req of await cache.keys())
    if (new URL(req.url).pathname.startsWith('/api/student/')) await cache.delete(req);
}
self.addEventListener('message', (event) => {
  if (event.data?.type === 'clear-personal') event.waitUntil(clearPersonal());
});

/** A copy of `res` with the time it was saved, so the page can say "saved on <date>". */
async function stamped(res) {
  const headers = new Headers(res.headers);
  headers.set(SAVED_AT, new Date().toISOString());
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers });
}

async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(DATA);
  const cached = await cache.match(request);
  const refresh = fetch(request).then(async (res) => {
    if (res.ok) await cache.put(request, await stamped(res.clone()));
    return res;
  });
  if (cached) {
    event.waitUntil(refresh.catch(() => {}));
    return cached;
  }
  return refresh; // nothing saved yet: the network answer (or its error) is all there is
}

async function shellFirst(event, request, key) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(key ?? request);
  const refresh = fetch(request).then(async (res) => {
    if (res.ok && res.type === 'basic') await cache.put(key ?? request, res.clone());
    return res;
  });
  if (cached) {
    event.waitUntil(refresh.catch(() => {}));
    return cached;
  }
  return refresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // fonts and other sites: browser default

  // Signing out: let the request through, and drop the student's saved copies whatever the answer.
  if (request.method === 'POST' && /^\/api\/(student|admin)\/auth\/logout$/.test(url.pathname)) {
    event.waitUntil(clearPersonal());
    return;
  }
  if (request.method !== 'GET') return;

  if (url.pathname.startsWith('/api/')) {
    if (DATA_PATHS.includes(url.pathname) && !url.search) event.respondWith(staleWhileRevalidate(event, request));
    return; // every other API call goes to the network, never to a cache
  }
  // The single-page app: every navigation is served the same shell page.
  if (request.mode === 'navigate') {
    event.respondWith(shellFirst(event, request, '/'));
    return;
  }
  if (url.pathname.startsWith('/assets/') || SHELL_URLS.includes(url.pathname))
    event.respondWith(shellFirst(event, request));
});
