// Real street map for the SVG map (M2): OpenStreetMap tiles, fetched by the SERVER and cached, so the browser only talks to our own origin
// (the Content-Security-Policy stays as it is) and OpenStreetMap sees one identified client, not every student. Mounted once in app.js.
//   GET /api/map/tiles/:z/:x/:y.png
// OSM's tile usage policy: light use, an identifying User-Agent, caching, and a visible "© OpenStreetMap contributors" (shown on the map).
// For anything beyond a demo set MAP_TILE_URL to a tile provider you have an agreement with, e.g. https://tiles.example.com/{z}/{x}/{y}.png
import { Router } from 'express';
import { int, badGateway } from '../util.js';
import { DAY_MS } from '../units.js';

const URL_TEMPLATE = process.env.MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const MAX_CACHED = 600;
const TTL_MS = DAY_MS;
export const tileCache = new Map(); // `${z}/${x}/${y}` -> { buf, at }

export function mapTileRoutes() {
  const r = Router();
  r.get('/map/tiles/:z/:x/:y.png', async (req, res) => {
    const z = int(req.params.z, 'z', { min: 8, max: 19 }); // city scale only: this is not a way to download the world
    const max = 2 ** z;
    const x = int(req.params.x, 'x', { min: 0, max: max - 1 });
    const y = int(req.params.y, 'y', { min: 0, max: max - 1 });
    const key = `${z}/${x}/${y}`;
    let hit = tileCache.get(key);
    if (!hit || Date.now() - hit.at > TTL_MS) {
      let up;
      let buf;
      // The 8 s timeout covers the whole download, body included, so reading the body is inside the try as well:
      // a tile that stalls half-way is a 502 like any other upstream failure, not a 500 with a stack trace.
      try {
        up = await fetch(URL_TEMPLATE.replace('{z}', z).replace('{x}', x).replace('{y}', y), {
          headers: { 'User-Agent': 'CampusInMotion/1.0 (university bus tracker, course project)', Accept: 'image/png' },
          signal: AbortSignal.timeout(8000),
        });
        if (up.ok) buf = Buffer.from(await up.arrayBuffer());
      } catch {
        throw badGateway('Map tiles are not reachable right now');
      }
      if (!up.ok) throw badGateway('Map tiles are not available right now');
      hit = { buf, at: Date.now() };
      if (tileCache.size >= MAX_CACHED) tileCache.delete(tileCache.keys().next().value);
      tileCache.set(key, hit);
    }
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' }).send(hit.buf);
  });
  return r;
}
