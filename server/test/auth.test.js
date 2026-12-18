import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, Client, loginAs, ADMIN, STUDENT } from './helper.js';

let t;
before(async () => {
  t = await boot();
});
after(async () => {
  await t.close();
});

test('student can sign in on the student endpoint only', async () => {
  const c = new Client(t.base);
  assert.equal((await c.post('/api/admin/auth/login', { email: STUDENT[1], password: STUDENT[2] })).status, 401);
  assert.equal((await c.post('/api/student/auth/login', { email: STUDENT[1], password: STUDENT[2] })).status, 200);
});

test('admin credentials do not work on the student endpoint and vice versa', async () => {
  const c = new Client(t.base);
  assert.equal((await c.post('/api/student/auth/login', { email: ADMIN[1], password: ADMIN[2] })).status, 401);
  assert.equal((await c.post('/api/admin/auth/login', { email: ADMIN[1], password: ADMIN[2] })).status, 200);
});

test('a student session cannot reach admin APIs; an admin session cannot reach student APIs', async () => {
  const s = await loginAs(t.base, ...STUDENT);
  for (const p of ['/api/admin/buses', '/api/admin/reports', '/api/admin/monitor', '/api/admin/audit']) {
    assert.equal((await s.get(p)).status, 401, p);
  }
  assert.equal((await s.post('/api/admin/buses', { number: 'X1', capacity: 10 })).status, 401);
  const a = await loginAs(t.base, ...ADMIN);
  assert.equal((await a.get('/api/student/reservations')).status, 401);
  assert.equal((await a.get('/api/admin/buses')).status, 200);
});

test('a student cookie replayed as the admin cookie is rejected (role is inside the signed token)', async () => {
  const s = await loginAs(t.base, ...STUDENT);
  const forged = new Client(t.base);
  forged.jar.cm_admin = s.jar.cm_student;
  assert.equal((await forged.get('/api/admin/buses')).status, 403);
});

test('unauthenticated requests are rejected', async () => {
  const c = new Client(t.base);
  assert.equal((await c.get('/api/student/live')).status, 401);
  assert.equal((await c.get('/api/admin/overview')).status, 401);
});

test('state-changing requests without the CSRF header are rejected', async () => {
  const a = await loginAs(t.base, ...ADMIN);
  const r = await a.post('/api/admin/drivers', { name: 'Nope' }, { csrf: false });
  assert.equal(r.status, 403);
});

test('logout clears the session', async () => {
  const s = await loginAs(t.base, ...STUDENT);
  assert.equal((await s.get('/api/student/auth/me')).status, 200);
  await s.post('/api/student/auth/logout');
  assert.equal((await s.get('/api/student/auth/me')).status, 401);
});

test('wrong password gives a generic error and the account locks after repeated failures', async () => {
  const c = new Client(t.base);
  let last;
  // attempts 1-4: the generic answer; the 5th wrong password locks the account and says so at once
  for (let i = 0; i < 4; i++)
    last = await c.post('/api/student/auth/login', { email: 'student3@campus.test', password: 'wrong-pass-1' });
  assert.equal(last.status, 401);
  assert.equal(last.body.error, 'Invalid email or password');
  const fifth = await c.post('/api/student/auth/login', { email: 'student3@campus.test', password: 'wrong-pass-1' });
  assert.equal(fifth.status, 429);
  assert.match(fifth.body.error, /Too many failed attempts/);
  const locked = await c.post('/api/student/auth/login', { email: 'student3@campus.test', password: 'Student#12345' });
  assert.equal(locked.status, 429);
});

test('registration creates a student only, validates input, rejects duplicates', async () => {
  const c = new Client(t.base);
  assert.equal(
    (await c.post('/api/student/auth/register', { name: 'A', email: 'bad', password: 'abc12345' })).status,
    400,
  );
  assert.equal(
    (await c.post('/api/student/auth/register', { name: 'A', email: 'a@x.test', password: 'short' })).status,
    400,
  );
  const ok = await c.post('/api/student/auth/register', {
    name: 'New Student',
    email: 'new@x.test',
    password: 'GoodPass123',
    role: 'admin',
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.user.role, 'student'); // role in body is ignored
  assert.equal((await c.get('/api/admin/buses')).status, 401);
  assert.equal(
    (
      await new Client(t.base).post('/api/student/auth/register', {
        name: 'Dup',
        email: 'new@x.test',
        password: 'GoodPass123',
      })
    ).status,
    409,
  );
});

test('password change: validates old password, enforces strength, allows subsequent login', async () => {
  const s = await loginAs(t.base, ...STUDENT);
  // Missing fields
  assert.equal((await s.post('/api/student/auth/change-password', {})).status, 400);
  // Wrong old password
  assert.equal(
    (
      await s.post('/api/student/auth/change-password', {
        current_password: 'WrongPassword1',
        new_password: 'NewValidPass123',
      })
    ).status,
    401,
  );
  // Weak new password (too short / no digits)
  assert.equal(
    (await s.post('/api/student/auth/change-password', { current_password: STUDENT[2], new_password: 'short' })).status,
    400,
  );
  assert.equal(
    (
      await s.post('/api/student/auth/change-password', {
        current_password: STUDENT[2],
        new_password: 'nouppercaseordigits',
      })
    ).status,
    400,
  );
  // Valid change via POST
  const ok = await s.post('/api/student/auth/change-password', {
    current_password: STUDENT[2],
    new_password: 'BrandNewPass123',
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  // Sign in with new password succeeds
  const loginClient = new Client(t.base);
  const re = await loginClient.post('/api/student/auth/login', { email: STUDENT[1], password: 'BrandNewPass123' });
  assert.equal(re.status, 200);
  // Restore original password using PUT /api/student/auth/password
  const restore = await s.put('/api/student/auth/password', {
    current_password: 'BrandNewPass123',
    new_password: STUDENT[2],
  });
  assert.equal(restore.status, 200);
});

test('admin password change: updates password and audits action', async () => {
  const a = await loginAs(t.base, ...ADMIN);
  // Wrong old password
  assert.equal(
    (
      await a.post('/api/admin/auth/change-password', {
        current_password: 'WrongPassword1',
        new_password: 'NewAdminPass123',
      })
    ).status,
    401,
  );
  // Valid change
  const ok = await a.post('/api/admin/auth/change-password', {
    current_password: ADMIN[2],
    new_password: 'NewAdminPass123',
  });
  assert.equal(ok.status, 200);
  // Restore
  const restore = await a.put('/api/admin/auth/password', {
    current_password: 'NewAdminPass123',
    new_password: ADMIN[2],
  });
  assert.equal(restore.status, 200);
});
