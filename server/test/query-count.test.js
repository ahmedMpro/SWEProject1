// QA-PRF036: the heavy admin pages must read in bulk, not once per trip, and the bulk path must give identical results.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, ADMIN, futureTrip, sameDayNow } from './helper.js';

const NOW = sameDayNow();
import { tripView, tripContext } from '../src/services/transit.js';

let t, admin;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  for (const [bus, mins] of [
    ['204', 20],
    ['207', 25],
    ['204', 50],
    ['207', 55],
    ['204', 80],
    ['207', 85],
  ])
    await futureTrip(t.db, bus, mins, { from: NOW });
});
after(async () => {
  await t.close();
});

function counting(db) {
  let n = 0;
  for (const k of ['get', 'all', 'run']) {
    const f = db[k];
    db[k] = (...a) => {
      n++;
      return f(...a);
    };
  }
  return {
    get n() {
      return n;
    },
    reset() {
      n = 0;
    },
  };
}

test('PRF-01 tripView with a bulk context returns exactly what the per-trip path returns', async () => {
  const rows = await t.db.all('SELECT * FROM trips ORDER BY id');
  assert.ok(rows.length >= 6);
  const now = Date.now();
  const ctx = await tripContext(t.db, rows, now);
  for (const r of rows)
    assert.deepEqual(await tripView(t.db, r, now, ctx), await tripView(t.db, r, now), `trip ${r.id}`);
});

test('PRF-02 trips, capacity, monitor and routes pages use a fixed number of queries, not one batch per trip', async () => {
  const c = counting(t.db);
  const cost = async (path) => {
    c.reset();
    const r = await admin.get(path);
    assert.equal(r.status, 200, path);
    return c.n;
  };
  const before = {
    trips: await cost('/api/admin/trips'),
    capacity: await cost('/api/admin/capacity'),
    monitor: await cost('/api/admin/monitor'),
  };
  for (let i = 0; i < 6; i++) await futureTrip(t.db, i % 2 ? '204' : '207', 100 + i * 5, { from: NOW });
  const after = {
    trips: await cost('/api/admin/trips'),
    capacity: await cost('/api/admin/capacity'),
    monitor: await cost('/api/admin/monitor'),
  };
  // doubling the trips must not add queries (a few for auth/session are constant)
  for (const k of Object.keys(before))
    assert.ok(after[k] <= before[k] + 1, `${k}: ${before[k]} -> ${after[k]} queries`);
  assert.ok(after.trips < 30 && after.capacity < 15 && after.monitor < 20, JSON.stringify(after));
  assert.ok((await cost('/api/admin/routes')) < 8);
});
