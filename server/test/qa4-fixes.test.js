// Regression tests for the fourth QA audit (2026-12-17): each test pins one bug that was found and fixed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT, SUPERVISOR } from './helper.js';
import { bool } from '../src/util.js';
import { sessionKey } from '../src/middleware/rate-limit.js';
import { signSession } from '../src/services/auth.js';

const { config } = await import('../src/config.js');
let t, admin, student;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  student = await loginAs(t.base, ...STUDENT);
});
after(async () => {
  await t.close();
});

const SECRET_FIELDS = /password_hash|session_version|failed_logins|locked_until|\$2[aby]\$/;

test('QA4-01 the admin driver endpoints never send sign-in secrets', async () => {
  const id = (await t.db.get('SELECT id FROM drivers ORDER BY id LIMIT 1')).id;
  assert.equal(
    (await admin.put(`/api/driver/admin/drivers/${id}/login`, { username: 'qa4driver', password: 'Passw0rd!' })).status,
    200,
  );
  const list = await admin.get('/api/admin/drivers');
  assert.equal(list.status, 200);
  assert.ok(list.body.drivers.length > 0);
  assert.doesNotMatch(JSON.stringify(list.body), SECRET_FIELDS, 'list');
  assert.equal(list.body.drivers.find((d) => d.id === id).username, 'qa4driver', 'username is still shown');

  const created = await admin.post('/api/admin/drivers', { name: 'QA4 New Driver' });
  assert.equal(created.status, 201);
  assert.doesNotMatch(JSON.stringify(created.body), SECRET_FIELDS, 'create');
  const updated = await admin.put(`/api/admin/drivers/${id}`, { name: 'QA4 Renamed' });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.driver.name, 'QA4 Renamed');
  assert.doesNotMatch(JSON.stringify(updated.body), SECRET_FIELDS, 'update');
});

test('QA4-02 yes/no fields accept only clear yes or no values', () => {
  for (const v of [true, 1, 'true', '1']) assert.equal(bool(v, 'Active'), 1);
  for (const v of [false, 0, 'false', '0']) assert.equal(bool(v, 'Active'), 0);
  for (const v of [null, 'yes', 'no', '', 2, {}, [], 'on'])
    assert.throws(() => bool(v, 'Active'), { status: 400, message: 'Active must be true or false' });
});

test('QA4-03 a malformed "active" is refused instead of deactivating the record', async () => {
  const d = await t.db.get('SELECT id FROM drivers WHERE active = 1 ORDER BY id LIMIT 1');
  for (const active of [null, 'yes', {}]) {
    const r = await admin.put(`/api/admin/drivers/${d.id}`, { active });
    assert.equal(r.status, 400, JSON.stringify(active));
  }
  assert.equal((await t.db.get('SELECT active FROM drivers WHERE id = ?', d.id)).active, 1, 'still active');
  const stop = await t.db.get('SELECT id FROM stops WHERE active = 1 AND is_campus = 0 ORDER BY id LIMIT 1');
  assert.equal((await admin.put(`/api/admin/stops/${stop.id}`, { active: null })).status, 400);
  assert.equal((await t.db.get('SELECT active FROM stops WHERE id = ?', stop.id)).active, 1, 'stop still active');
  // real booleans keep working
  assert.equal((await admin.put(`/api/admin/drivers/${d.id}`, { active: false })).status, 200);
  assert.equal((await admin.put(`/api/admin/drivers/${d.id}`, { active: true })).status, 200);
  assert.equal((await t.db.get('SELECT active FROM drivers WHERE id = ?', d.id)).active, 1);
});

test('QA4-04 saving an errand plan with broken stops is a 400, never a 500', async () => {
  const place = (await t.db.get('SELECT id FROM places WHERE active = 1 ORDER BY id LIMIT 1')).id;
  for (const stops of [[null], [1, 2], [[place]], ['x']]) {
    const r = await student.post('/api/student/errands/save', { stops });
    assert.equal(r.status, 400, JSON.stringify(stops));
  }
  for (const stay_min of ['abc', -5, 481]) {
    const r = await student.post('/api/student/errands/save', { stops: [{ place_id: place, stay_min }] });
    assert.equal(r.status, 400, `stay_min ${stay_min}`);
  }
  const ok = await student.post('/api/student/errands/save', { stops: [{ place_id: place, stay_min: 20 }] });
  assert.equal(ok.status, 201);
});

test('QA4-05 after logout, a copy of the session cookie no longer works', async () => {
  for (const [role, email, password] of [STUDENT, ADMIN, SUPERVISOR]) {
    const c = await loginAs(t.base, role, email, password);
    const copy = new Client(t.base);
    copy.jar = { ...c.jar };
    assert.equal((await copy.get(`/api/${role}/auth/me`)).status, 200, `${role} copy works before logout`);
    assert.equal((await c.post(`/api/${role}/auth/logout`)).status, 200);
    assert.equal((await copy.get(`/api/${role}/auth/me`)).status, 401, `${role} copy is dead after logout`);
  }
  // the driver too
  const id = (await t.db.get('SELECT id FROM drivers ORDER BY id DESC LIMIT 1')).id;
  await admin.put(`/api/driver/admin/drivers/${id}/login`, { username: 'qa4logout', password: 'Passw0rd!' });
  const drv = new Client(t.base);
  assert.equal((await drv.post('/api/driver/auth/login', { username: 'qa4logout', password: 'Passw0rd!' })).status, 200);
  const copy = new Client(t.base);
  copy.jar = { ...drv.jar };
  assert.equal((await copy.get('/api/driver/auth/me')).status, 200);
  assert.equal((await drv.post('/api/driver/auth/logout')).status, 200);
  assert.equal((await copy.get('/api/driver/auth/me')).status, 401, 'driver copy is dead after logout');
});

test('QA4-06 replaying an old cookie at logout cannot sign the user out of a newer session', async () => {
  const old = await loginAs(t.base, ...STUDENT);
  const stale = { ...old.jar };
  assert.equal((await old.post('/api/student/auth/logout')).status, 200); // revokes `stale`
  const fresh = await loginAs(t.base, ...STUDENT);
  const replay = new Client(t.base);
  replay.jar = stale;
  assert.equal((await replay.post('/api/student/auth/logout')).status, 200);
  assert.equal((await fresh.get('/api/student/auth/me')).status, 200, 'the newer session survives');
});

test('QA4-07 the API rate limit is per signed-in user, and forged cookies fall back to the IP', () => {
  const token = signSession(42, 'student', 3);
  assert.equal(sessionKey({ cm_student: token }, config.jwtSecret), 'student:42');
  assert.equal(sessionKey({ cm_driver: signSession(7, 'driver', 0) }, config.jwtSecret), 'driver:7');
  assert.equal(sessionKey({ cm_student: token + 'x' }, config.jwtSecret), null, 'bad signature');
  assert.equal(sessionKey({ cm_student: token }, 'another-secret-entirely-0123456789'), null, 'other secret');
  assert.equal(sessionKey({}, config.jwtSecret), null);
  assert.equal(sessionKey(undefined, config.jwtSecret), null);
});
