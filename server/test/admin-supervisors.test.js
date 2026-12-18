// Admin management of bus supervisor accounts and assignments (docs/BUS_SUPERVISOR_PLAN.md §2.4).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT } from './helper.js';

let t, admin;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
});
after(async () => {
  await t.close();
});
const bus = (n) => t.db.get('SELECT * FROM buses WHERE number = ?', n);

test('ADM-SUP-01 only admins manage supervisors', async () => {
  assert.equal((await new Client(t.base).get('/api/admin/supervisors')).status, 401);
  assert.equal((await (await loginAs(t.base, ...STUDENT)).get('/api/admin/supervisors')).status, 401);
});

test('ADM-SUP-02 list shows the seeded supervisor with buses and open incidents', async () => {
  const r = await admin.get('/api/admin/supervisors');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  const s = r.body.supervisors[0];
  assert.equal(s.email, 'supervisor@campus.test');
  assert.deepEqual(
    s.buses.map((b) => b.number),
    ['204', '207'],
  );
  assert.equal(s.open_incidents, 0);
});

test('ADM-SUP-03 create with and without a password; unique email; validation', async () => {
  const a = await admin.post('/api/admin/supervisors', {
    name: 'Nour Ali',
    email: 'Nour@Campus.test',
    phone: '+20 111 222 3333',
    password: 'Nour#123456',
  });
  assert.equal(a.status, 201);
  assert.equal(a.body.supervisor.email, 'nour@campus.test');
  assert.equal(a.body.invite_sent, false);
  await loginAs(t.base, 'supervisor', 'nour@campus.test', 'Nour#123456');
  const b = await admin.post('/api/admin/supervisors', { name: 'Invited Person', email: 'invited@campus.test' });
  assert.equal(b.status, 201);
  assert.equal(b.body.invite_sent, true);
  assert.ok(b.body.test_token);
  const reset = await new Client(t.base).post('/api/supervisor/auth/reset-password', {
    token: b.body.test_token,
    new_password: 'Chosen#12345',
  });
  assert.equal(reset.status, 200);
  await loginAs(t.base, 'supervisor', 'invited@campus.test', 'Chosen#12345');
  assert.equal(
    (await admin.post('/api/admin/supervisors', { name: 'Dup', email: 'student@campus.test' })).status,
    409,
    'email taken by any account',
  );
  assert.equal((await admin.post('/api/admin/supervisors', { name: 'Bad', email: 'not-an-email' })).status, 400);
  assert.equal(
    (await admin.post('/api/admin/supervisors', { name: 'Bad', email: 'bad@campus.test', phone: 'abc' })).status,
    400,
  );
  assert.ok(
    !(await admin.get('/api/admin/students?status=all')).body.students.some((s) => s.email === 'nour@campus.test'),
  );
});

test('ADM-SUP-04 update, deactivate releases buses, reactivate', async () => {
  const id = (await t.db.get("SELECT id FROM users WHERE email = 'nour@campus.test'")).id;
  assert.equal(
    (await admin.put(`/api/admin/supervisors/${id}`, { phone: '+20 111 222 4444' })).body.supervisor.phone,
    '+20 111 222 4444',
  );
  assert.equal(
    (await admin.put(`/api/admin/supervisors/${id}/buses`, { bus_ids: [(await bus('311')).id] })).status,
    200,
  );
  const off = await admin.del(`/api/admin/supervisors/${id}`);
  assert.equal(off.status, 200);
  assert.equal(off.body.released_buses, 1);
  assert.equal(
    (await admin.put(`/api/admin/supervisors/${id}/buses`, { bus_ids: [] })).status,
    409,
    'inactive supervisors get no buses',
  );
  assert.equal((await admin.post(`/api/admin/supervisors/${id}/reactivate`)).body.supervisor.active, 1);
  assert.equal((await admin.get(`/api/admin/supervisors/${id}`)).body.supervisor.buses.length, 0);
});

test('ADM-SUP-05 deleting a bus removes its assignments (cascade)', async () => {
  const made = await admin.post('/api/admin/buses', { number: '901', plate: 'CM 901', capacity: 20 });
  assert.equal(made.status, 201);
  const supId = (await t.db.get("SELECT id FROM users WHERE email = 'supervisor@campus.test'")).id;
  const ids = [(await bus('204')).id, (await bus('207')).id, made.body.bus.id];
  assert.equal(
    (await admin.put(`/api/admin/supervisors/${supId}/buses`, { bus_ids: ids })).body.supervisor.buses.length,
    3,
  );
  assert.equal((await admin.del(`/api/admin/buses/${made.body.bus.id}`)).status, 200);
  assert.equal((await admin.get(`/api/admin/supervisors/${supId}`)).body.supervisor.buses.length, 2);
});
