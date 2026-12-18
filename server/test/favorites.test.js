import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, STUDENT, futureTrip } from './helper.js';
import { setTripStatus, ingestPosition, routeGeometry } from '../src/services/transit.js';
import { runNotificationPass } from '../src/services/notifier.js';
import { pointAt } from '../src/geo.js';
import { hashPassword } from '../src/services/auth.js';

let t, s1, s2;
before(async () => {
  t = await boot();
  s1 = await loginAs(t.base, ...STUDENT); // R1
  s2 = await loginAs(t.base, 'student', 'student2@campus.test', 'Student#12345'); // R2
});
after(async () => {
  await t.close();
});

const stopsOf = async (routeId) =>
  (await t.db.all('SELECT stop_id AS id FROM route_stops WHERE route_id = ? ORDER BY seq', routeId)).map((x) => x.id);
const r1 = async () => (await t.db.get("SELECT id FROM routes WHERE code = 'R1'")).id;
const r2 = async () => (await t.db.get("SELECT id FROM routes WHERE code = 'R2'")).id;

test('FAV-01 auth required', async () => {
  const anon = new Client(t.base);
  assert.equal((await anon.get('/api/student/favorites')).status, 401);
  assert.equal((await anon.post('/api/student/favorites', { route_id: 1, stop_id: 1 })).status, 401);
});

test('FAV-02 add, list, rename, remove; duplicates and foreign stops rejected', async () => {
  const stop = (await stopsOf(await r1()))[0];
  const add = await s1.post('/api/student/favorites', { route_id: await r1(), stop_id: stop, label: 'Home' });
  assert.equal(add.status, 201);
  assert.equal(add.body.favorite.label, 'Home');
  assert.ok(add.body.favorite.stop_name);
  assert.equal((await s1.post('/api/student/favorites', { route_id: await r1(), stop_id: stop })).status, 409);
  const mine = await stopsOf(await r1());
  const foreign = (await stopsOf(await r2())).find((id) => !mine.includes(id));
  assert.equal((await s1.post('/api/student/favorites', { route_id: await r1(), stop_id: foreign })).status, 400);
  assert.equal((await s1.post('/api/student/favorites', { route_id: 99999, stop_id: stop })).status, 400);
  const id = add.body.favorite.id;
  assert.equal((await s1.patch(`/api/student/favorites/${id}`, { label: 'Uni' })).body.favorite.label, 'Uni');
  assert.equal((await s1.get('/api/student/favorites')).body.favorites.length, 1);
  assert.equal((await s1.del(`/api/student/favorites/${id}`)).status, 200);
  assert.equal((await s1.get('/api/student/favorites')).body.favorites.length, 0);
});

test('FAV-03 student A cannot read or change student B favourites', async () => {
  const stop = (await stopsOf(await r1()))[0];
  const id = (await s1.post('/api/student/favorites', { route_id: await r1(), stop_id: stop })).body.favorite.id;
  assert.equal((await s2.del(`/api/student/favorites/${id}`)).status, 404);
  assert.equal((await s2.patch(`/api/student/favorites/${id}`, { label: 'x' })).status, 404);
  assert.equal(
    (await s2.get('/api/student/favorites')).body.favorites.some((f) => f.id === id),
    false,
  );
  await s1.del(`/api/student/favorites/${id}`);
});

test('FAV-04 limit of 10 favourites', async () => {
  const u = (
    await t.db.run(
      "INSERT INTO users (role, email, name, password_hash) VALUES ('student','many@campus.test','Many',?)",
      hashPassword('Student#12345'),
    )
  ).id;
  const c = await loginAs(t.base, 'student', 'many@campus.test', 'Student#12345');
  let n = 0;
  const base = (await t.db.get('SELECT MAX(seq) AS m FROM route_stops WHERE route_id = ?', await r1())).m;
  for (let i = 0; i < 12; i++) {
    const sid = (await t.db.run('INSERT INTO stops (name, lat, lng) VALUES (?,?,?)', `Extra ${i}`, 30 + i / 1000, 31))
      .id;
    await t.db.run('INSERT INTO route_stops (route_id, stop_id, seq) VALUES (?,?,?)', await r1(), sid, base + 1 + i);
  }
  const rid1 = await r1();
  const pairs = (await stopsOf(rid1)).map((sid) => [rid1, sid]);
  assert.ok(pairs.length >= 11);
  for (const [rid, sid] of pairs.slice(0, 10)) {
    assert.equal((await c.post('/api/student/favorites', { route_id: rid, stop_id: sid })).status, 201);
    n++;
  }
  assert.equal((await c.post('/api/student/favorites', { route_id: pairs[10][0], stop_id: pairs[10][1] })).status, 409);
  assert.equal(n, 10);
  void u;
});

test('FAV-05 arrival alerts fire once per trip per favourite and respect notif_eta', async () => {
  // student2 is on R2 with a primary stop there; favourite a stop on R1 (not their primary route)
  const user = await t.db.get("SELECT * FROM users WHERE email = 'student2@campus.test'");
  const g1 = await stopsOf(await r1());
  const favStop = g1[2];
  const fav = (await s2.post('/api/student/favorites', { route_id: await r1(), stop_id: favStop })).body.favorite;
  const bus = await t.db.get("SELECT * FROM buses WHERE number = '204'");
  const run = await t.db.get("SELECT id FROM trips WHERE bus_id = ? AND status = 'departed'", bus.id);
  if (run) await setTripStatus(t.db, run.id, 'completed', null);
  const trip = await futureTrip(t.db, '204', 1);
  await setTripStatus(t.db, trip.id, 'departed', null);
  const g = await routeGeometry(t.db, bus.route_id);
  const dist = g.stops[2].dist;
  const T0 = Date.now();
  const place = async (d, off) => {
    const p = pointAt(g.path, d);
    await ingestPosition(t.db, {
      busId: bus.id,
      lat: p.lat,
      lng: p.lng,
      speed: 10,
      ts: new Date(T0 + off * 1000).toISOString(),
    });
  };
  await place(dist - 3000, 1);
  await place(dist - 2990, 2);
  await t.db.run('UPDATE trips SET speed_mps = 10 WHERE id = ?', trip.id);
  const keys = async () =>
    (await t.db.all('SELECT dedupe_key FROM notifications WHERE user_id = ? AND trip_id = ?', user.id, trip.id)).map(
      (x) => x.dedupe_key,
    );

  await t.db.run('UPDATE users SET notif_eta = 0 WHERE id = ?', user.id);
  await runNotificationPass(t.db);
  assert.deepEqual(await keys(), [], 'disabled when notif_eta is off');

  await t.db.run('UPDATE users SET notif_eta = 1 WHERE id = ?', user.id);
  await place(dist - 2000, 20);
  await t.db.run('UPDATE trips SET speed_mps = 10 WHERE id = ?', trip.id);
  await runNotificationPass(t.db);
  await runNotificationPass(t.db);
  assert.equal((await keys()).filter((k) => k === `eta5:fav${fav.id}:${trip.id}`).length, 1);
  await setTripStatus(t.db, trip.id, 'completed', null);
});
