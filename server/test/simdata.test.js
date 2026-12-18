import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { boot, loginAs, ADMIN, Client } from './helper.js';
import {
  generateSimHistory,
  removeSimHistory,
  loadTracks,
  trackDistAt,
  trackTimeAt,
  buildTrack,
  simHistoryExists,
  SIM,
} from '../src/services/simdata.js';
import { routeGeometry } from '../src/services/transit.js';
import { correctionFactor, clearPredictionCache } from '../src/services/predict.js';
import { tileCache } from '../src/routes/maptiles.js';

const client = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/src');
const { tilesFor, tileUrl, lngOfTileX, latOfTileY } = await import(
  pathToFileURL(path.join(client, 'components/mapTiles.js')).href
);

let t;
before(async () => {
  t = await boot();
});
after(async () => {
  await t.close();
});

test('SIM-01 a generated track is plausible: reaches the end, stops at every collection point, never runs backwards', async () => {
  const r = await t.db.get("SELECT * FROM routes WHERE code = 'R1'");
  const g = await routeGeometry(t.db, r.id, null);
  const pts = buildTrack(g, r.avg_speed_kmh, 1, 5);
  assert.equal(pts.at(-1).dist_m, g.path.length);
  for (let i = 1; i < pts.length; i++)
    assert.ok(pts[i].dist_m >= pts[i - 1].dist_m && pts[i].offset_s > pts[i - 1].offset_s);
  for (const s of g.stops)
    assert.ok(
      pts.some((p) => Math.abs(p.dist_m - s.dist) < 1 && p.speed_mps === 0),
      `dwells at ${s.name}`,
    );
  const slow = buildTrack(g, r.avg_speed_kmh, 0.72, 5);
  assert.ok(slow.at(-1).offset_s > pts.at(-1).offset_s, 'rush hour takes longer');
  assert.deepEqual(buildTrack(g, r.avg_speed_kmh, 1, 5), pts, 'deterministic');
});

test('SIM-02 trackDistAt / trackTimeAt interpolate and clamp', () => {
  const pts = [
    { offset_s: 0, dist_m: 0 },
    { offset_s: 10, dist_m: 100 },
    { offset_s: 20, dist_m: 100 },
    { offset_s: 30, dist_m: 300 },
  ];
  assert.equal(trackDistAt(pts, -5), 0);
  assert.equal(trackDistAt(pts, 5), 50);
  assert.equal(trackDistAt(pts, 15), 100, 'dwell');
  assert.equal(trackDistAt(pts, 25), 200);
  assert.equal(trackDistAt(pts, 99), 300);
  assert.equal(trackTimeAt(pts, 100), 10);
  assert.equal(trackTimeAt(pts, 9999), 30);
  assert.equal(trackDistAt([], 3), 0);
});

test('SIM-03 history is stored in the database, labelled simulated, idempotent, removable', async () => {
  assert.equal(await simHistoryExists(t.db), false);
  const out = await generateSimHistory(t.db);
  assert.ok(out.tracks >= 6 && out.trips > 100 && out.passages > 500, JSON.stringify(out));
  assert.equal((await t.db.get("SELECT COUNT(*)::int n FROM sim_tracks WHERE source <> 'simulated'")).n, 0);
  assert.equal(
    (await t.db.get("SELECT COUNT(*)::int n FROM trips WHERE source = 'demo' AND status = 'completed'")).n,
    out.trips,
  );
  assert.equal(
    (await t.db.get("SELECT COUNT(*)::int n FROM stop_passages WHERE source <> 'demo'")).n,
    0,
    'every passage says it is simulated',
  );
  assert.ok((await t.db.get('SELECT COUNT(*)::int n FROM sim_track_points')).n > 1000);
  assert.deepEqual(await generateSimHistory(t.db), { skipped: true });
  const r = await t.db.get("SELECT id FROM routes WHERE code = 'R1'");
  const tracks = await loadTracks(t.db, r.id, null);
  assert.equal(tracks.length, SIM.variants.length);
  assert.ok(tracks[0].points.length > 50);
  const n = (await t.db.get('SELECT COUNT(*)::int n FROM trips')).n;
  await removeSimHistory(t.db);
  assert.equal(await simHistoryExists(t.db), false);
  assert.ok((await t.db.get('SELECT COUNT(*)::int n FROM trips')).n < n);
  assert.equal((await t.db.get('SELECT COUNT(*)::int n FROM stop_passages')).n, 0);
});

test('SIM-04 the stored history feeds the smart ETA, which says it is simulated', async () => {
  await generateSimHistory(t.db);
  clearPredictionCache(t.db);
  const slot = await t.db.get(
    'SELECT route_id, stop_id, weekday, hour_bucket FROM stop_passages GROUP BY route_id, stop_id, weekday, hour_bucket HAVING COUNT(*) >= 8 LIMIT 1',
  );
  assert.ok(slot, 'some (route, stop, weekday, hour) has 8 or more past trips');
  const f = await correctionFactor(t.db, slot.route_id, slot.stop_id, slot.weekday, slot.hour_bucket);
  assert.ok(f && f.n >= 8);
  assert.equal(f.simulated, true);
  assert.ok(f.factor >= 0.7 && f.factor <= 1.6);
});

test('SIM-05 map tiles: the right tiles for the view, each placed by its own edges', () => {
  const view = { minLng: 31.44, maxLng: 31.47, minLat: 30.02, maxLat: 30.05 };
  const tiles = tilesFor(view, 20000);
  assert.ok(tiles.length > 0 && tiles.length <= 42);
  const z = tiles[0].z;
  assert.ok(tiles.every((x) => x.z === z));
  assert.ok(
    Math.min(...tiles.map((x) => x.lngW)) <= view.minLng && Math.max(...tiles.map((x) => x.lngE)) >= view.maxLng,
    'covers east-west',
  );
  assert.ok(
    Math.min(...tiles.map((x) => x.latS)) <= view.minLat && Math.max(...tiles.map((x) => x.latN)) >= view.maxLat,
    'covers north-south',
  );
  assert.ok(Math.abs(lngOfTileX(0, 1) + 180) < 1e-9 && Math.abs(latOfTileY(0, 1) - 85.0511) < 0.001);
  assert.equal(tileUrl({ z: 15, x: 1, y: 2 }), '/api/map/tiles/15/1/2.png');
  assert.deepEqual(tilesFor({ minLng: NaN, maxLng: 1, minLat: 0, maxLat: 1 }, 100), [], 'bad input draws nothing');
  assert.ok(
    tilesFor({ minLng: 20, maxLng: 40, minLat: 10, maxLat: 40 }, 30000).length <= 42,
    'a huge view never asks for more than the cap',
  );
});

test('SIM-06 tile proxy: validated, cached, identified, and honest when the upstream is down', async () => {
  const real = globalThis.fetch;
  const calls = [];
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  globalThis.fetch = async (url, opts) => {
    if (!String(url).includes('tile.openstreetmap.org')) return real(url, opts);
    calls.push({ url: String(url), ua: opts?.headers?.['User-Agent'] });
    return calls.length > 2
      ? new Response('no', { status: 503 })
      : new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } });
  };
  try {
    tileCache.clear();
    const get = (p) => fetch(`${t.base}${p}`);
    const ok = await get('/api/map/tiles/15/18000/13000.png');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await ok.arrayBuffer()).equals(png), true);
    assert.equal(calls[0].url, 'https://tile.openstreetmap.org/15/18000/13000.png');
    assert.match(calls[0].ua, /^CampusInMotion\//);
    assert.doesNotMatch(calls[0].ua, /@|gmail/i, 'no personal data to the outside service');
    await get('/api/map/tiles/15/18000/13000.png');
    assert.equal(calls.length, 1, 'second request served from the cache');
    assert.equal((await get('/api/map/tiles/3/1/1.png')).status, 400, 'world scale is refused');
    assert.equal((await get('/api/map/tiles/15/99999999/1.png')).status, 400);
    assert.equal((await get('/api/map/tiles/15/x/1.png')).status, 400);
    assert.equal(calls.length, 1, 'refused before any outside request');
    await get('/api/map/tiles/15/18001/13000.png');
    const down = await get('/api/map/tiles/15/18002/13000.png');
    assert.equal(down.status, 502, 'upstream failure is an error, not a blank tile');
  } finally {
    globalThis.fetch = real;
    tileCache.clear();
  }
});

test('SIM-06b a tile whose body times out half-way is a 502, not a 500', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (!String(url).includes('tile.openstreetmap.org')) return real(url, opts);
    // headers arrive, then the body stream fails the way AbortSignal.timeout makes it fail
    const body = new ReadableStream({
      start(c) {
        c.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'image/png' } });
  };
  try {
    tileCache.clear();
    const r = await fetch(`${t.base}/api/map/tiles/15/18003/13000.png`);
    assert.equal(r.status, 502);
    assert.equal(tileCache.size, 0, 'nothing broken is cached');
  } finally {
    globalThis.fetch = real;
    tileCache.clear();
  }
});
