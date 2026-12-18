// BUS_SUPERVISOR scope: a supervisor sees and changes only the buses assigned to them (docs/BUS_SUPERVISOR_PLAN.md §5.2).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, ADMIN, SUPERVISOR, ymd } from './helper.js';

let t, sup, admin, other, otherId;
const bus = (n) => t.db.get('SELECT * FROM buses WHERE number = ?', n);
const trip = async (number, status = 'scheduled') => {
  const b = await bus(number);
  if (['preparing', 'departed'].includes(status))
    await t.db.run(
      "UPDATE trips SET status = 'completed', completed_at = now() WHERE bus_id = ? AND status IN ('preparing','departed')",
      b.id,
    );
  return (
    await t.db.run(
      'INSERT INTO trips (bus_id, route_id, driver_id, service_date, scheduled_departure, status) VALUES (?,?,?,?,?,?)',
      b.id,
      b.route_id,
      b.driver_id,
      ymd(),
      new Date(Date.now() + 3600000).toISOString(),
      status,
    )
  ).id;
};
before(async () => {
  t = await boot();
  sup = await loginAs(t.base, ...SUPERVISOR);
  admin = await loginAs(t.base, ...ADMIN);
  const made = await admin.post('/api/admin/supervisors', {
    name: 'Second Supervisor',
    email: 'sup2@campus.test',
    phone: '+20 100 000 0202',
    password: 'Second#12345',
  });
  assert.equal(made.status, 201);
  otherId = made.body.supervisor.id;
  assert.equal(
    (await admin.put(`/api/admin/supervisors/${otherId}/buses`, { bus_ids: [(await bus('311')).id] })).status,
    200,
  );
  other = await loginAs(t.base, 'supervisor', 'sup2@campus.test', 'Second#12345');
});
after(async () => {
  await t.close();
});

test('SUP-SCOPE-01 /buses lists exactly the assigned buses with driver contact and live trip', async () => {
  const r = await sup.get('/api/supervisor/buses');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.buses.map((b) => b.number).sort(), ['204', '207']);
  assert.ok(r.body.buses[0].driver?.phone, 'the supervisor gets the driver phone');
  assert.deepEqual(
    (await other.get('/api/supervisor/buses')).body.buses.map((b) => b.number),
    ['311'],
  );
});

test("SUP-SCOPE-02 another supervisor's trip is invisible (404) and their bus is refused (403)", async () => {
  const id = await trip('311', 'preparing');
  assert.equal((await sup.get(`/api/supervisor/trips/${id}/manifest`)).status, 404);
  assert.equal((await sup.put(`/api/supervisor/trips/${id}/headcount`, { count: 3 })).status, 404);
  assert.equal((await sup.patch(`/api/supervisor/trips/${id}/delay`, { minutes: 5 })).status, 404);
  assert.equal((await sup.get(`/api/supervisor/buses/${(await bus('311')).id}`)).status, 403);
  assert.equal((await other.get(`/api/supervisor/trips/${id}/manifest`)).status, 200);
  const mine = await trip('204', 'preparing');
  const trips = (await sup.get('/api/supervisor/trips')).body.trips.map((x) => x.id);
  assert.ok(trips.includes(mine) && !trips.includes(id));
});

test('SUP-SCOPE-03 unassigning takes access away at once; reassigning moves it', async () => {
  const id = await trip('207');
  assert.equal((await sup.get(`/api/supervisor/trips/${id}/manifest`)).status, 200);
  const supId = (await t.db.get("SELECT id FROM users WHERE email = 'supervisor@campus.test'")).id;
  assert.equal(
    (await admin.put(`/api/admin/supervisors/${supId}/buses`, { bus_ids: [(await bus('204')).id] })).status,
    200,
  );
  assert.equal((await sup.get(`/api/supervisor/trips/${id}/manifest`)).status, 404);
  // 207 is free now: give it to the other supervisor, then try to take 311 without force
  assert.equal(
    (
      await admin.put(`/api/admin/supervisors/${otherId}/buses`, {
        bus_ids: [(await bus('311')).id, (await bus('207')).id],
      })
    ).status,
    200,
  );
  assert.equal((await other.get(`/api/supervisor/trips/${id}/manifest`)).status, 200);
  const taken = await admin.put(`/api/admin/supervisors/${supId}/buses`, {
    bus_ids: [(await bus('204')).id, (await bus('207')).id],
  });
  assert.equal(taken.status, 409);
  assert.equal(taken.body.code, 'bus_taken');
  const forced = await admin.put(`/api/admin/supervisors/${supId}/buses`, {
    bus_ids: [(await bus('204')).id, (await bus('207')).id],
    force: true,
  });
  assert.equal(forced.status, 200);
  assert.equal(
    (await other.get(`/api/supervisor/trips/${id}/manifest`)).status,
    404,
    'the old supervisor lost the bus',
  );
  assert.equal((await sup.get(`/api/supervisor/trips/${id}/manifest`)).status, 200, 'the new one has it');
  assert.ok((await t.db.all("SELECT 1 AS x FROM audit_log WHERE action = 'supervisor.unassign'")).length >= 2);
});

test('SUP-SCOPE-04 bus status from the field: note required, delay goes to the current trip, out of service refused on the road', async () => {
  const b = await bus('204');
  assert.equal(
    (await sup.patch(`/api/supervisor/buses/${b.id}/status`, { status: 'out_of_service' })).status,
    400,
    'note required',
  );
  assert.equal((await sup.patch(`/api/supervisor/buses/${b.id}/status`, { status: 'on_trip', note: 'x' })).status, 400);
  const id = await trip('204', 'departed');
  assert.equal(
    (await sup.patch(`/api/supervisor/buses/${b.id}/status`, { status: 'out_of_service', note: 'Flat tyre' })).status,
    409,
  );
  const d = await sup.patch(`/api/supervisor/buses/${b.id}/status`, {
    status: 'delayed',
    minutes: 12,
    note: 'Traffic at the ring road',
  });
  assert.equal(d.status, 200);
  assert.equal((await t.db.get('SELECT delay_minutes FROM trips WHERE id = ?', id)).delay_minutes, 12);
  assert.ok(await t.db.get("SELECT 1 AS x FROM audit_log WHERE action = 'bus.status.supervisor'"));
  await t.db.run("UPDATE trips SET status = 'completed' WHERE id = ?", id);
  const oos = await sup.patch(`/api/supervisor/buses/${b.id}/status`, { status: 'out_of_service', note: 'Flat tyre' });
  assert.equal(oos.status, 200);
  assert.equal(oos.body.bus.status, 'out_of_service');
  const back = await sup.patch(`/api/supervisor/buses/${b.id}/status`, { status: 'waiting', note: 'Tyre changed' });
  assert.equal(back.status, 200);
  assert.notEqual(back.body.bus.status, 'out_of_service');
});

test('SUP-SCOPE-05 trip status transitions stay with the driver and the admin', async () => {
  const id = await trip('204');
  assert.equal((await sup.patch(`/api/admin/trips/${id}/status`, { status: 'preparing' })).status, 401);
  assert.equal((await sup.patch(`/api/supervisor/trips/${id}/status`, { status: 'preparing' })).status, 404);
});

test('SUP-SCOPE-06 the admin bus list and monitor show the supervisor', async () => {
  const r = await admin.get('/api/admin/buses');
  const b204 = r.body.buses.find((b) => b.number === '204');
  assert.equal(b204.supervisor?.name, 'Hana Supervisor');
  assert.equal(r.body.buses.find((b) => b.number === '330').supervisor, null);
  const m = await admin.get('/api/admin/monitor');
  assert.equal(m.body.buses.find((x) => x.bus.number === '204').bus.supervisor?.name, 'Hana Supervisor');
});
