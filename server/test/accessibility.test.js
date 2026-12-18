import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT } from './helper.js';

let t, s, a;
before(async () => {
  t = await boot();
  s = await loginAs(t.base, ...STUDENT);
  a = await loginAs(t.base, ...ADMIN);
});
after(async () => {
  await t.close();
});

const busId = async (n = '204') => (await t.db.get('SELECT id FROM buses WHERE number = ?', n)).id;
const stopId = async () => (await t.db.get('SELECT id FROM stops WHERE active = 1 ORDER BY id LIMIT 1')).id;
const audits = async (action) => {
  for (let i = 0; i < 20; i++) {
    // audit() is M3's; immediate once it is async
    const rows = await t.db.all('SELECT * FROM audit_log WHERE action = ?', action);
    if (rows.length) return rows;
    await new Promise((r) => setTimeout(r, 50));
  }
  return [];
};

test('ACC-01 auth: signed-in users read, only admins write', async () => {
  const id = await busId();
  assert.equal((await new Client(t.base).get('/api/accessibility')).status, 401);
  assert.equal((await s.get('/api/accessibility')).status, 200);
  assert.equal((await a.get('/api/accessibility')).status, 200);
  assert.equal((await new Client(t.base).put(`/api/accessibility/buses/${id}`, { ramp: true })).status, 401);
  assert.equal(
    (await s.put(`/api/accessibility/buses/${id}`, { ramp: true })).status,
    401,
    'a student session cannot write',
  );
  assert.equal((await s.del(`/api/accessibility/buses/${id}`)).status, 401);
});

test('ACC-02 nothing recorded means "not recorded" (null), never "no"', async () => {
  const r = await s.get('/api/accessibility');
  assert.ok(r.body.buses.length > 0 && r.body.stops.length > 0);
  for (const x of [...r.body.buses, ...r.body.stops]) {
    assert.deepEqual([x.ramp, x.priority_seats, x.step_free, x.recorded, x.note], [null, null, null, false, null]);
  }
});

test('ACC-03 admin records a bus: yes, no and not-recorded stay distinct; audited', async () => {
  const id = await busId();
  const put = await a.put(`/api/accessibility/buses/${id}`, {
    ramp: true,
    priority_seats: false,
    note: 'Ramp on the rear door',
  });
  assert.equal(put.status, 200);
  assert.deepEqual(
    [put.body.item.ramp, put.body.item.priority_seats, put.body.item.step_free],
    [true, false, null],
    'step_free was left out: not recorded, not "no"',
  );
  const row = await t.db.get('SELECT * FROM bus_accessibility WHERE bus_id = ?', id);
  assert.deepEqual([row.ramp, row.priority_seats, row.step_free], [1, 0, null]);

  const seen = (await s.get('/api/accessibility')).body.buses.find((b) => b.bus_id === id);
  assert.deepEqual(
    [seen.ramp, seen.priority_seats, seen.step_free, seen.note, seen.recorded],
    [true, false, null, 'Ramp on the rear door', true],
  );
  const other = (await s.get('/api/accessibility')).body.buses.find((b) => b.bus_id !== id);
  assert.equal(other.ramp, null, 'other buses are untouched');

  const log = await audits('accessibility.update');
  assert.equal(log.length, 1);
  assert.match(log[0].detail, /ramp=yes, priority_seats=no, step_free=not recorded/);
});

test('ACC-04 replacing a record overwrites it and clearing returns to not recorded', async () => {
  const id = await busId();
  await a.put(`/api/accessibility/buses/${id}`, { ramp: false, step_free: true });
  const now = (await s.get('/api/accessibility')).body.buses.find((b) => b.bus_id === id);
  assert.deepEqual([now.ramp, now.priority_seats, now.step_free, now.note], [false, null, true, null]);
  assert.equal((await a.del(`/api/accessibility/buses/${id}`)).status, 200);
  const gone = (await s.get('/api/accessibility')).body.buses.find((b) => b.bus_id === id);
  assert.deepEqual([gone.ramp, gone.step_free, gone.recorded], [null, null, false]);
  assert.equal((await a.del(`/api/accessibility/buses/${id}`)).status, 404, 'nothing left to clear');
  assert.equal((await audits('accessibility.clear')).length, 1);
});

test('ACC-05 stops work the same way', async () => {
  const id = await stopId();
  const put = await a.put(`/api/accessibility/stops/${id}`, { step_free: true, ramp: null });
  assert.equal(put.status, 200);
  const x = (await s.get('/api/accessibility')).body.stops.find((z) => z.stop_id === id);
  assert.deepEqual([x.step_free, x.ramp, x.recorded], [true, null, true]);
});

test('ACC-06 validation: unknown ids 404, strings and numbers are not booleans, note is capped', async () => {
  const id = await busId();
  assert.equal((await a.put('/api/accessibility/buses/999999', { ramp: true })).status, 404);
  assert.equal((await a.put('/api/accessibility/stops/999999', { ramp: true })).status, 404);
  for (const bad of ['yes', 'no', 0, 1, 'false', {}]) {
    assert.equal(
      (await a.put(`/api/accessibility/buses/${id}`, { ramp: bad })).status,
      400,
      `ramp: ${JSON.stringify(bad)}`,
    );
  }
  assert.equal((await a.put(`/api/accessibility/buses/${id}`, { note: 'x'.repeat(301) })).status, 400);
  assert.equal((await a.put('/api/accessibility/buses/abc', { ramp: true })).status, 400);
});
