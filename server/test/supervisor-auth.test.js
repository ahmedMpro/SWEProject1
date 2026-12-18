// BUS_SUPERVISOR role: sign-in, isolation from the other roles, lockout, CSRF (docs/BUS_SUPERVISOR_PLAN.md §5.2).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { boot, loginAs, Client, ADMIN, STUDENT, SUPERVISOR } from './helper.js';

const { config } = await import('../src/config.js');
const { LOCKED_MESSAGE } = await import('../src/services/auth.js');
let t, sup, admin, student;
before(async () => {
  t = await boot();
  sup = await loginAs(t.base, ...SUPERVISOR);
  admin = await loginAs(t.base, ...ADMIN);
  student = await loginAs(t.base, ...STUDENT);
});
after(async () => {
  await t.close();
});

test('SUP-AUTH-01 the seeded supervisor signs in with its own cookie and sees its session', async () => {
  assert.ok(sup.jar.cm_supervisor, 'cm_supervisor cookie is set');
  assert.equal(sup.jar.cm_admin, undefined);
  const me = await sup.get('/api/supervisor/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.role, 'supervisor');
  assert.equal(me.body.user.email, 'supervisor@campus.test');
  assert.deepEqual(
    (await new Client(t.base).get('/api/supervisor/auth/session')).body,
    { user: null },
    'signed out is 200 { user: null }',
  );
  assert.ok(await t.db.get("SELECT 1 AS x FROM audit_log WHERE action = 'supervisor.login'"));
});

test('SUP-AUTH-02 a supervisor session opens no admin, student or driver area', async () => {
  for (const p of [
    '/api/admin/overview',
    '/api/admin/buses',
    '/api/student/auth/me',
    '/api/student/notifications',
    '/api/driver/trips',
    '/api/sos',
  ]) {
    const r = await sup.get(p);
    assert.ok([401, 403].includes(r.status), `${p} -> ${r.status}`);
  }
});

test('SUP-AUTH-03 admin and student sessions do not open the supervisor area; forged tokens are refused', async () => {
  assert.equal((await admin.get('/api/supervisor/buses')).status, 401);
  assert.equal((await student.get('/api/supervisor/buses')).status, 401);
  assert.equal((await new Client(t.base).get('/api/supervisor/buses')).status, 401);
  const supId = (await t.db.get("SELECT id FROM users WHERE role = 'supervisor'")).id;
  const adminId = (await t.db.get("SELECT id FROM users WHERE role = 'admin' LIMIT 1")).id;
  const wrongCookie = new Client(t.base);
  wrongCookie.jar[config.cookieNames.admin] = jwt.sign({ sub: supId, role: 'supervisor' }, config.jwtSecret, {
    issuer: 'campus-motion',
  });
  assert.equal(
    (await wrongCookie.get('/api/supervisor/buses')).status,
    401,
    'a supervisor token in the admin cookie is not a supervisor session',
  );
  const adminToken = new Client(t.base);
  adminToken.jar[config.cookieNames.supervisor] = jwt.sign({ sub: adminId, role: 'admin' }, config.jwtSecret, {
    issuer: 'campus-motion',
  });
  assert.equal(
    (await adminToken.get('/api/supervisor/buses')).status,
    403,
    'an admin token in the supervisor cookie is the wrong account type',
  );
});

test('SUP-AUTH-04 the role is part of the lookup: admin or student credentials do not sign in here', async () => {
  assert.equal(
    (await new Client(t.base).post('/api/supervisor/auth/login', { email: ADMIN[1], password: ADMIN[2] })).status,
    401,
  );
  assert.equal(
    (await new Client(t.base).post('/api/supervisor/auth/login', { email: STUDENT[1], password: STUDENT[2] })).status,
    401,
  );
  assert.equal(
    (await new Client(t.base).post('/api/admin/auth/login', { email: SUPERVISOR[1], password: SUPERVISOR[2] })).status,
    401,
  );
  assert.equal(
    (await new Client(t.base).post('/api/student/auth/login', { email: SUPERVISOR[1], password: SUPERVISOR[2] }))
      .status,
    401,
  );
});

test('SUP-AUTH-05 CSRF header is required on supervisor writes', async () => {
  const r = await sup.req(
    'POST',
    '/api/supervisor/incidents',
    { bus_id: 1, kind: 'other', description: 'test' },
    { csrf: false },
  );
  assert.equal(r.status, 403);
});

test('SUP-AUTH-06 password change checks the current password and the strength rules', async () => {
  assert.equal(
    (await sup.put('/api/supervisor/auth/password', { current_password: 'wrong', new_password: 'Newpass#123' })).status,
    401,
  );
  assert.equal(
    (await sup.put('/api/supervisor/auth/password', { current_password: SUPERVISOR[2], new_password: 'short' })).status,
    400,
  );
  assert.equal(
    (await sup.put('/api/supervisor/auth/password', { current_password: SUPERVISOR[2], new_password: 'Newpass#123' }))
      .status,
    200,
  );
  await loginAs(t.base, 'supervisor', SUPERVISOR[1], 'Newpass#123');
  assert.equal(
    (await sup.put('/api/supervisor/auth/password', { current_password: 'Newpass#123', new_password: SUPERVISOR[2] }))
      .status,
    200,
  );
});

test('SUP-AUTH-07 a deactivated supervisor loses the session at once; five wrong passwords lock the account', async () => {
  const c = await loginAs(t.base, ...SUPERVISOR);
  const id = (await t.db.get("SELECT id FROM users WHERE role = 'supervisor'")).id;
  assert.equal((await admin.del(`/api/admin/supervisors/${id}`)).status, 200);
  assert.equal((await c.get('/api/supervisor/buses')).status, 401);
  assert.equal(
    (await new Client(t.base).post('/api/supervisor/auth/login', { email: SUPERVISOR[1], password: SUPERVISOR[2] }))
      .status,
    401,
  );
  assert.equal((await admin.post(`/api/admin/supervisors/${id}/reactivate`)).status, 200);
  const signIn = (password) => new Client(t.base).post('/api/supervisor/auth/login', { email: SUPERVISOR[1], password });
  // wrong passwords 1-4 are refused as wrong; the 5th locks the account and says so at once (services/auth.js login)
  for (let i = 0; i < 4; i++) assert.equal((await signIn('Wrong#12345')).status, 401, `wrong password ${i + 1}`);
  const fifth = await signIn('Wrong#12345');
  assert.equal(fifth.status, 429, 'the 5th wrong password locks the account');
  assert.equal(fifth.body.error, LOCKED_MESSAGE, 'the lockout, not the rate limiter');
  assert.ok((await t.db.get('SELECT locked_until FROM users WHERE id = ?', id)).locked_until, 'locked_until is set');
  const correct = await signIn(SUPERVISOR[2]);
  assert.equal(correct.status, 429, 'locked: even the right password is refused');
  assert.equal(correct.body.error, LOCKED_MESSAGE);
  assert.equal((await admin.post(`/api/admin/supervisors/${id}/unlock`)).status, 200);
  // (no further sign-in here: the per-account rate limit of 10 attempts / 15 min is nearly used up by this file)
  assert.equal((await t.db.get('SELECT locked_until FROM users WHERE id = ?', id)).locked_until, null);
});

test('SUP-AUTH-08 supervisors are never in student or admin audiences', async () => {
  const { notifyAdmins, routeAudience } = await import('../src/services/notifier.js');
  const supId = (await t.db.get("SELECT id FROM users WHERE role = 'supervisor'")).id;
  await notifyAdmins(t.db, { title: 'x', body: 'y', key: 'sup-audience-check' });
  // db.get gives undefined when no row matches: the supervisor received no admin notification
  assert.equal(
    await t.db.get(
      'SELECT 1 AS x FROM notifications WHERE user_id = ? AND dedupe_key = ?',
      supId,
      'sup-audience-check',
    ),
    undefined,
  );
  assert.ok(!(await routeAudience(t.db, null)).some((u) => u.id === supId));
  const students = await admin.get('/api/admin/students?status=all');
  assert.ok(!students.body.students.some((u) => u.id === supId));
});
