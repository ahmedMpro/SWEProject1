import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT, ymd } from './helper.js';
import { optimise } from '../src/services/optimise.js';
import { localToIso } from '../src/util.js';

const route = (db) => db.get("SELECT * FROM routes WHERE code = 'R1'");
const bus = (db) => db.get("SELECT * FROM buses WHERE number = '207'");
const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return ymd(d);
};

/** one trip `weeksAgo` weeks back (same weekday as today) with `pct` of seats booked; inserted directly (independent of M2's createTrip) */
async function trip(db, time, weeksAgo, pct, status = 'completed') {
  const b = await bus(db);
  const date = daysAgo(weeksAgo * 7);
  const tr = await db.get(
    "INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, status, source) VALUES (?,?,?,?,?,'manual') RETURNING *",
    b.id,
    (await route(db)).id,
    date,
    localToIso(date, time),
    status,
  );
  const uid = (await db.get("SELECT id FROM users WHERE email = 'student@campus.test'")).id;
  const n = Math.round((b.capacity * pct) / 100);
  if (status === 'completed')
    for (let i = 0; i < n; i++)
      await db.run("INSERT INTO reservations (user_id, trip_id, status) VALUES (?,?, 'completed')", uid, tr.id);
}

test('OPT-01 short history returns the reason, never suggestions', async () => {
  const { db, close } = await boot();
  try {
    await trip(db, '08:00', 1, 100);
    await trip(db, '08:00', 2, 100);
    const r = await optimise(db);
    assert.deepEqual(r.suggestions, []);
    assert.equal(r.reason, 'not_enough_history');
    assert.equal(r.weeks_missing, 2);
  } finally {
    await close();
  }
});

test('OPT-02 "add a departure" threshold: half of the weeks above 90%, over at least 4 weeks', async () => {
  const { db, close } = await boot();
  try {
    for (const [w, pct] of [
      [1, 100],
      [2, 100],
      [3, 40],
      [4, 40],
    ])
      await trip(db, '08:00', w, pct); // 2 of 4 = 50%
    const r = await optimise(db);
    assert.equal(r.suggestions.length, 1);
    const s = r.suggestions[0];
    assert.equal(s.type, 'add');
    assert.equal(s.time, '08:00');
    assert.equal(s.above_90_pct, 50);
    assert.equal(s.weeks, 4);
    assert.equal(s.evidence.length, 4);
    assert.equal(s.impact_seats_per_week, (await bus(db)).capacity);
    assert.match(s.sentence, /more than 90% booked in 2 of 4 weeks/);
  } finally {
    await close();
  }
  const b = await boot();
  try {
    for (const [w, pct] of [
      [1, 100],
      [2, 40],
      [3, 40],
      [4, 40],
    ])
      await trip(b.db, '08:00', w, pct); // 1 of 4 = 25%
    assert.equal((await optimise(b.db)).suggestions.length, 0);
    const c = await boot();
    try {
      for (const w of [1, 2, 3]) await trip(c.db, '08:00', w, 100); // only 3 weeks of the slot (and 3 weeks of history)
      assert.equal((await optimise(c.db)).reason, 'not_enough_history');
    } finally {
      await c.close();
    }
  } finally {
    await b.close();
  }
});

test('OPT-03 "consider removing" needs 6 weeks below 25%', async () => {
  const a = await boot();
  try {
    for (let w = 1; w <= 5; w++) await trip(a.db, '14:00', w, 10);
    assert.equal((await optimise(a.db)).suggestions.length, 0, '5 weeks is not enough for a removal');
    await trip(a.db, '14:00', 6, 10);
    const r = await optimise(a.db);
    assert.equal(r.suggestions.length, 1);
    assert.equal(r.suggestions[0].type, 'remove');
    assert.equal(r.suggestions[0].impact_seats_per_week, -(await bus(a.db)).capacity);
  } finally {
    await a.close();
  }
});

test('OPT-04 cancelled trips feed the cancellation rate, not the occupancy', async () => {
  const { db, close } = await boot();
  try {
    for (const w of [1, 2, 3, 4]) await trip(db, '08:00', w, 100);
    await trip(db, '08:00', 5, 0, 'cancelled');
    const s = (await optimise(db)).suggestions[0];
    assert.equal(s.weeks, 4);
    assert.equal(s.cancel_rate_pct, 20);
    assert.equal(s.avg_occupancy_pct, 100);
  } finally {
    await close();
  }
});

test('OPT-05 apply creates an inactive draft only, audited; removals and stale keys are refused; students cannot call it', async () => {
  const { db, base, close } = await boot();
  try {
    for (const w of [1, 2, 3, 4]) await trip(db, '08:00', w, 100);
    for (let w = 1; w <= 6; w++) await trip(db, '14:00', w, 5);
    const a = await loginAs(base, ...ADMIN);
    const list = (await a.get('/api/admin/optimise')).body;
    assert.equal(list.suggestions.length, 2);
    const add = list.suggestions.find((s) => s.type === 'add');
    const rem = list.suggestions.find((s) => s.type === 'remove');
    const before = (await db.get('SELECT COUNT(*) AS c FROM schedules')).c;
    const ok = await a.post('/api/admin/optimise/apply', { suggestion_key: add.key });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.schedule.active, 0, 'a draft: it still needs the normal admin activation');
    assert.equal(ok.body.schedule.bus_id, null);
    assert.equal(ok.body.schedule.depart_time, '08:15');
    assert.equal((await db.get('SELECT COUNT(*) AS c FROM schedules')).c, before + 1);
    assert.ok(await db.get("SELECT 1 AS x FROM audit_log WHERE action = 'optimise.apply'"));
    assert.equal((await a.post('/api/admin/optimise/apply', { suggestion_key: rem.key })).status, 409);
    assert.equal((await a.post('/api/admin/optimise/apply', { suggestion_key: 'add:1:1:99:99' })).status, 404);
    assert.equal((await a.get(`/api/admin/optimise?route=${(await route(db)).id}`)).body.suggestions.length, 2);
    assert.equal((await a.get('/api/admin/optimise?route=9999')).body.suggestions.length, 0);

    assert.equal((await new Client(base).get('/api/admin/optimise')).status, 401);
    const s = await loginAs(base, ...STUDENT);
    assert.equal((await s.get('/api/admin/optimise')).status, 401);
    assert.equal((await s.post('/api/admin/optimise/apply', { suggestion_key: add.key })).status, 401);
  } finally {
    await close();
  }
});
