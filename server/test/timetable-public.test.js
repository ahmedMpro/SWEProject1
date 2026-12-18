// M5 OFFL: the public weekly timetable the service worker saves for offline use.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, Client } from './helper.js';

let t, anon;
before(async () => {
  t = await boot();
  anon = new Client(t.base);
});
after(async () => {
  await t.close();
});

test('OFFL-01 the weekly timetable is public and comes only from active schedules on active routes', async () => {
  const r = await anon.get('/api/public/timetable');
  assert.equal(r.status, 200);
  assert.equal(r.body.kind, 'weekly_timetable');
  assert.ok(!Number.isNaN(Date.parse(r.body.generated_at)));
  const active = await t.db.all('SELECT id FROM routes WHERE active = 1');
  assert.deepEqual(r.body.routes.map((x) => x.id).sort(), active.map((x) => x.id).sort());
  assert.ok(
    r.body.routes.every((x) => Array.isArray(x.stops) && x.stops.every((s, i, a) => i === 0 || a[i - 1].seq < s.seq)),
    'stops in route order',
  );
  const expected = await t.db.get(
    `SELECT COUNT(DISTINCT (s.route_id::text || s.direction || s.depart_time)) AS c FROM schedules s JOIN routes r ON r.id = s.route_id WHERE s.active = 1 AND r.active = 1`,
  );
  assert.equal(r.body.departures.length, expected.c, 'one row per route, direction and time');
  assert.ok(r.body.departures.length > 0, 'the seed has a timetable');
});

test('OFFL-02 departures group the buses per day; nothing live or personal is included', async () => {
  const r = (await anon.get('/api/public/timetable')).body;
  const d = r.departures[0];
  assert.match(d.time, /^\d{2}:\d{2}$/);
  assert.ok(['to_campus', 'from_campus'].includes(d.direction));
  assert.ok(d.days.length > 0 && d.days.every((x) => d.buses_by_day[x] >= 1));
  const flat = JSON.stringify(r);
  for (const k of ['driver', 'eta', 'position', 'reserved', 'email', 'phone', 'lat', 'lng'])
    assert.ok(!flat.includes(`"${k}`), `no ${k} field`);
});

test('OFFL-03 an inactive schedule or route disappears from the timetable', async () => {
  const before = (await anon.get('/api/public/timetable')).body;
  const route = before.routes[0];
  await t.db.run('UPDATE routes SET active = 0 WHERE id = ?', route.id);
  const after1 = (await anon.get('/api/public/timetable')).body;
  assert.ok(!after1.routes.some((x) => x.id === route.id));
  assert.ok(!after1.departures.some((x) => x.route_id === route.id));
  await t.db.run('UPDATE routes SET active = 1 WHERE id = ?', route.id);
  const slot = before.departures.find((x) => x.route_id === route.id);
  await t.db.run('UPDATE schedules SET active = 0 WHERE route_id = ? AND depart_time = ?', route.id, slot.time);
  const after2 = (await anon.get('/api/public/timetable')).body;
  assert.ok(!after2.departures.some((x) => x.route_id === route.id && x.time === slot.time));
});
