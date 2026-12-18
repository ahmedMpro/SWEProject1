// The demonstration dataset (npm run db:reset-demo): connected, and with enough history for every screen to show something real,
// including Admin > Optimise (third audit R1/R2).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestDb } from './helper.js';

const { wipeAll, seedDemo, verifyDataset, pastBookings } = await import('../src/db/seed-demo.js');
const { optimise } = await import('../src/services/optimise.js');
const { nextDepartureOnRoute } = await import('../src/services/board.js');

let db;
let counts;
before(async () => {
  db = await openTestDb();
  await wipeAll(db);
  counts = await seedDemo(db);
});
after(async () => {
  await db.close();
});

test('DEMO-01 every connectivity check passes on the demo dataset', async () => {
  const failed = (await verifyDataset(db)).filter((c) => !c.ok);
  assert.deepEqual(failed, []);
  assert.equal(counts.students, 9);
  assert.equal(counts.history_weeks, 6);
});

test('DEMO-02 Optimise has enough history and makes the expected suggestions', async () => {
  const o = await optimise(db);
  assert.equal(o.reason, undefined, 'not "not enough history"');
  assert.ok(o.weeks_have >= 4);
  const add = o.suggestions
    .filter((s) => s.type === 'add')
    .map((s) => `${s.route.split(' ')[0]} ${s.weekday_name} ${s.time}`);
  const remove = o.suggestions
    .filter((s) => s.type === 'remove')
    .map((s) => `${s.route.split(' ')[0]} ${s.weekday_name} ${s.time}`);
  assert.deepEqual(add.sort(), [
    'MIU-01 Monday 07:30',
    'MIU-01 Sunday 07:30',
    'MIU-01 Tuesday 07:30',
    'MIU-01 Wednesday 07:30',
  ]);
  assert.ok(
    remove.length >= 5 && remove.every((x) => x.startsWith('MIU-06') && x.endsWith('19:00')),
    remove.join(', '),
  );
});

test('DEMO-03 no past trip is overbooked, and the occupancy pattern is what the header promises', async () => {
  const over = await db.all(`SELECT t.id FROM trips t JOIN buses b ON b.id = t.bus_id
    WHERE (SELECT COUNT(*) FROM reservations r WHERE r.trip_id = t.id) > b.capacity`);
  assert.deepEqual(over, []);
  assert.ok(pastBookings('MIU-01', '07:30', '2026-12-13') >= 37, 'Sunday morning on MIU-01 is full');
  assert.ok(pastBookings('MIU-06', '19:00', '2026-12-13') < 10, 'MIU-06 evenings are nearly empty');
});

test('DEMO-04 past riders exist only for the history: notifications off, never mailed reminders', async () => {
  const noisy = await db.get(
    "SELECT COUNT(*) AS c FROM users WHERE email LIKE 'r.%@campus.test' AND (notif_eta = 1 OR notif_departure = 1 OR notif_updates = 1 OR email_reminders = 1)",
  );
  assert.equal(Number(noisy.c), 0);
  assert.equal(
    Number((await db.get("SELECT COUNT(*) AS c FROM users WHERE email LIKE 'r.%@campus.test'")).c),
    counts.past_riders,
  );
});

test('DEMO-05 every route has a next departure in the coming week (the dashboard never shows an empty demo)', async () => {
  for (const r of await db.all('SELECT id, code FROM routes WHERE active = 1'))
    assert.ok(await nextDepartureOnRoute(db, r.id), r.code);
});
