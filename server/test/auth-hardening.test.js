// Person 1 (authentication) regression tests:
//   AUTHX-01..04  the 5th wrong password locks the account for 10 minutes and says so at once (students, admins, drivers)
//   AUTHX-05..07  driver sign-in rate limit: per username, separate from students/admins, successful sign-ins not counted
//   AUTHX-08      removing a driver's sign-in ends an open session and blocks new sign-ins
//   AUTHX-09      there is no administrator sign-up, and student registration cannot create an administrator
//   AUTHX-10..11  session token: 8-hour JWT in an httpOnly SameSite cookie; expired, forged and unsigned tokens refused
//   AUTHX-12      reset links: SHA-256 hash stored, 30-minute life, one use, exact "invalid or has expired" message
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { boot, Client, loginAs, ADMIN } from './helper.js';
import { hashPassword } from '../src/services/auth.js';
import { config } from '../src/config.js';

let t, admin;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
});
after(async () => {
  await t.close();
});

const GENERIC = 'Invalid email or password';
const LOCKED = /Too many failed attempts/;
const RATE_LIMITED = 'Too many attempts. Try again later.';

/** A brand-new student made through the public registration form (its own rate-limit bucket). */
async function newStudent(tag, password = 'Lockout#2026') {
  const email = `${tag}@campus.test`;
  const r = await new Client(t.base).post('/api/student/auth/register', { name: `Test ${tag}`, email, password });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { id: r.body.user.id, email, password };
}

/** Give a seeded driver a sign-in (as the office does) and return it. */
async function driverLogin(username, password = 'Drive#2026x') {
  const row = await t.db.get('SELECT id FROM drivers WHERE active = 1 AND username IS NULL ORDER BY id LIMIT 1');
  assert.ok(row, 'a seeded driver without a sign-in');
  const r = await admin.put(`/api/driver/admin/drivers/${row.id}/login`, { username, password });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { id: row.id, username, password };
}

const minutesUntil = (ts) => (new Date(ts).getTime() - Date.now()) / 60000;

test('AUTHX-01 student: attempts 1-4 are generic, the 5th locks for 10 minutes and says so; the right password is refused while locked', async () => {
  const s = await newStudent('lock5');
  const c = new Client(t.base);
  for (let i = 1; i <= 4; i++) {
    const r = await c.post('/api/student/auth/login', { email: s.email, password: `Wrong#${i}x` });
    assert.equal(r.status, 401, `attempt ${i}`);
    assert.equal(r.body.error, GENERIC, `attempt ${i}`);
  }
  const fifth = await c.post('/api/student/auth/login', { email: s.email, password: 'Wrong#5x' });
  assert.equal(fifth.status, 429);
  assert.match(fifth.body.error, LOCKED);
  const row = await t.db.get('SELECT failed_logins, locked_until FROM users WHERE id = ?', s.id);
  const mins = minutesUntil(row.locked_until);
  assert.ok(mins > 9.5 && mins <= 10.05, `locked for 10 minutes (got ${mins.toFixed(2)})`);
  const right = await c.post('/api/student/auth/login', { email: s.email, password: s.password });
  assert.equal(right.status, 429, 'the correct password does not open a locked account');
  assert.match(right.body.error, LOCKED);
  const sixth = await c.post('/api/student/auth/login', { email: s.email, password: 'Wrong#6x' });
  assert.equal(sixth.status, 429);
});

test('AUTHX-02 the lock ends after 10 minutes: the right password then works and the counter is cleared', async () => {
  const s = await newStudent('lockexpiry');
  const c = new Client(t.base);
  for (let i = 1; i <= 5; i++) await c.post('/api/student/auth/login', { email: s.email, password: `Wrong#${i}x` });
  assert.equal((await c.post('/api/student/auth/login', { email: s.email, password: s.password })).status, 429);
  // test clock: move the stored lock just past its end instead of waiting 10 real minutes
  await t.db.run("UPDATE users SET locked_until = now() - interval '1 second' WHERE id = ?", s.id);
  const ok = await c.post('/api/student/auth/login', { email: s.email, password: s.password });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const row = await t.db.get('SELECT failed_logins, locked_until FROM users WHERE id = ?', s.id);
  assert.equal(row.failed_logins, 0);
  assert.equal(row.locked_until, null);
});

test('AUTHX-03 a successful sign-in resets the failure count; unknown emails never reveal a lock; admin unlock still works', async () => {
  const s = await newStudent('resetcount');
  const c = new Client(t.base);
  for (let i = 1; i <= 3; i++) await c.post('/api/student/auth/login', { email: s.email, password: `Wrong#${i}x` });
  assert.equal((await t.db.get('SELECT failed_logins FROM users WHERE id = ?', s.id)).failed_logins, 3);
  assert.equal((await c.post('/api/student/auth/login', { email: s.email, password: s.password })).status, 200);
  assert.equal((await t.db.get('SELECT failed_logins FROM users WHERE id = ?', s.id)).failed_logins, 0);
  // 4 more wrong passwords after the reset: still below the lock
  for (let i = 1; i <= 4; i++)
    assert.equal((await c.post('/api/student/auth/login', { email: s.email, password: `Again#${i}x` })).status, 401);

  // an email with no account: the same generic answer on every attempt, never the lock message (no enumeration)
  for (let i = 1; i <= 6; i++) {
    const r = await c.post('/api/student/auth/login', {
      email: 'no-such-student@campus.test',
      password: `Wrong#${i}x`,
    });
    assert.equal(r.status, 401, `unknown email, attempt ${i}`);
    assert.equal(r.body.error, GENERIC);
  }

  // the office's unlock lifts a lock made by the 5th attempt
  const u = await newStudent('unlockme');
  for (let i = 1; i <= 4; i++) await c.post('/api/student/auth/login', { email: u.email, password: `Wrong#${i}x` });
  assert.equal((await c.post('/api/student/auth/login', { email: u.email, password: 'Wrong#5x' })).status, 429);
  const un = await admin.post(`/api/admin/students/${u.id}/unlock`);
  assert.equal(un.status, 200);
  assert.ok(
    await t.db.get("SELECT 1 AS x FROM audit_log WHERE action = 'student.unlock' AND entity_id = ?", u.id),
    'audited',
  );
  assert.equal((await c.post('/api/student/auth/login', { email: u.email, password: u.password })).status, 200);
});

test('AUTHX-04 administrators and drivers lock on the 5th wrong password too', async () => {
  // a second administrator, made directly in the test database so the main test admin stays usable
  await t.db.run(
    "INSERT INTO users (role, email, name, password_hash) VALUES ('admin', 'lock-admin@campus.test', 'Lock Admin', ?)",
    hashPassword('Admin#Lock2026'),
  );
  const c = new Client(t.base);
  for (let i = 1; i <= 4; i++)
    assert.equal(
      (await c.post('/api/admin/auth/login', { email: 'lock-admin@campus.test', password: `Wrong#${i}x` })).status,
      401,
    );
  const fifth = await c.post('/api/admin/auth/login', { email: 'lock-admin@campus.test', password: 'Wrong#5x' });
  assert.equal(fifth.status, 429);
  assert.match(fifth.body.error, LOCKED);
  assert.equal(
    (await c.post('/api/admin/auth/login', { email: 'lock-admin@campus.test', password: 'Admin#Lock2026' })).status,
    429,
  );

  const d = await driverLogin('lockdriver');
  for (let i = 1; i <= 4; i++) {
    const r = await c.post('/api/driver/auth/login', { username: d.username, password: `Wrong#${i}x` });
    assert.equal(r.status, 401);
    assert.equal(r.body.error, 'Invalid username or password');
  }
  const dfifth = await c.post('/api/driver/auth/login', { username: d.username, password: 'Wrong#5x' });
  assert.equal(dfifth.status, 429);
  assert.match(dfifth.body.error, LOCKED);
  const drow = await t.db.get('SELECT locked_until FROM drivers WHERE id = ?', d.id);
  const mins = minutesUntil(drow.locked_until);
  assert.ok(mins > 9.5 && mins <= 10.05, `driver locked for 10 minutes (got ${mins.toFixed(2)})`);
  assert.equal((await c.post('/api/driver/auth/login', { username: d.username, password: d.password })).status, 429);
  await t.db.run("UPDATE drivers SET locked_until = now() - interval '1 second' WHERE id = ?", d.id);
  assert.equal(
    (await c.post('/api/driver/auth/login', { username: d.username, password: d.password })).status,
    200,
    'works again after the lock',
  );
});

test('AUTHX-05 driver sign-in is rate limited per username: 10 refused attempts in 15 minutes, then 429 (case and spaces ignored)', async () => {
  const c = new Client(t.base);
  // a username with no sign-in never locks, so this isolates the rate limit from the lockout
  const spellings = ['ghost.driver', 'GHOST.DRIVER', '  ghost.driver  ', 'Ghost.Driver'];
  for (let i = 0; i < 10; i++) {
    const r = await c.post('/api/driver/auth/login', {
      username: spellings[i % spellings.length],
      password: `Wrong#${i}x`,
    });
    assert.equal(r.status, 401, `attempt ${i + 1}`);
  }
  const eleventh = await c.post('/api/driver/auth/login', { username: 'ghost.driver', password: 'Wrong#11x' });
  assert.equal(eleventh.status, 429);
  assert.equal(eleventh.body.error, RATE_LIMITED);
  // another driver account keeps its own counter
  const d = await driverLogin('independent.driver');
  const ok = await c.post('/api/driver/auth/login', { username: d.username, password: d.password });
  assert.equal(ok.status, 200, 'another username from the same machine still signs in');
});

test('AUTHX-06 driver, student and admin sign-in limits are separate counters', async () => {
  const c = new Client(t.base);
  const id = 'shared-name@campus.test';
  for (let i = 0; i < 10; i++) await c.post('/api/driver/auth/login', { username: id, password: `Wrong#${i}x` });
  assert.equal(
    (await c.post('/api/driver/auth/login', { username: id, password: 'x' })).status,
    429,
    'driver bucket is full',
  );
  const s = await c.post('/api/student/auth/login', { email: id, password: 'Wrong#1x' });
  assert.equal(s.status, 401, 'the student bucket for the same identifier is untouched');
  assert.equal(s.body.error, GENERIC);
  const a = await c.post('/api/admin/auth/login', { email: id, password: 'Wrong#1x' });
  assert.equal(a.status, 401, 'the admin bucket for the same identifier is untouched');

  // and the other way round: a full student bucket does not affect the admin or driver ones
  const other = 'student-bucket@campus.test';
  for (let i = 0; i < 10; i++) await c.post('/api/student/auth/login', { email: other, password: `Wrong#${i}x` });
  const full = await c.post('/api/student/auth/login', { email: other, password: 'x' });
  assert.equal(full.status, 429);
  assert.equal(full.body.error, RATE_LIMITED);
  assert.equal((await c.post('/api/admin/auth/login', { email: other, password: 'Wrong#1x' })).status, 401);
  assert.equal((await c.post('/api/driver/auth/login', { username: other, password: 'Wrong#1x' })).status, 401);
});

test('AUTHX-07 a driver signing in many times in one shift is never rate limited (only refused attempts count)', async () => {
  const d = await driverLogin('busy.driver');
  for (let i = 0; i < 12; i++) {
    const c = new Client(t.base);
    assert.equal(
      (await c.post('/api/driver/auth/login', { username: d.username, password: d.password })).status,
      200,
      `sign-in ${i + 1}`,
    );
  }
});

test('AUTHX-08 removing a driver sign-in ends the open session and blocks signing in again', async () => {
  const d = await driverLogin('removed.driver');
  const drv = new Client(t.base);
  assert.equal((await drv.post('/api/driver/auth/login', { username: d.username, password: d.password })).status, 200);
  assert.equal((await drv.get('/api/driver/auth/me')).status, 200);
  assert.equal(
    (await new Client(t.base).del(`/api/driver/admin/drivers/${d.id}/login`)).status,
    401,
    'only an admin may remove it',
  );
  assert.equal((await drv.get('/api/driver/auth/me')).status, 200, 'and that refused attempt changed nothing');
  const del = await admin.del(`/api/driver/admin/drivers/${d.id}/login`);
  assert.equal(del.status, 200, JSON.stringify(del.body));
  assert.equal((await drv.get('/api/driver/auth/me')).status, 401, 'the open session stops working at once');
  assert.equal((await drv.get('/api/driver/trips')).status, 401);
  const again = await new Client(t.base).post('/api/driver/auth/login', { username: d.username, password: d.password });
  assert.equal(again.status, 401);
  assert.equal(again.body.error, 'Invalid username or password');
});

test('AUTHX-09 there is no administrator sign-up; registration only ever creates students', async () => {
  const admins = async () => (await t.db.get("SELECT COUNT(*)::int AS n FROM users WHERE role = 'admin'")).n;
  const before = await admins();
  const anon = new Client(t.base);
  const body = { name: 'Mallory', email: 'mallory@campus.test', password: 'Mallory#2026', role: 'admin' };
  // the admin router has only /auth/login, /auth/logout, /auth/forgot-password, /auth/reset-password in public
  for (const path of [
    '/api/admin/auth/register',
    '/api/admin/auth/signup',
    '/api/admin/register',
    '/api/admin/users',
    '/api/admin/admins',
    '/api/admin/students',
  ]) {
    const r = await anon.post(path, body);
    assert.ok(r.status === 401 || r.status === 404, `${path} answered ${r.status}`);
    assert.ok(!anon.jar.cm_admin, `${path} gave no admin session`);
  }
  // a student session cannot reach the office's account management either
  const stu = await loginAs(t.base, 'student', 'student@campus.test', 'Student#12345');
  assert.equal((await stu.post('/api/admin/students', body)).status, 401);
  assert.equal(await admins(), before, 'no administrator was created');
  assert.equal((await t.db.get("SELECT COUNT(*)::int AS n FROM users WHERE email = 'mallory@campus.test'")).n, 0);

  // student registration ignores a smuggled role and still works
  const reg = await anon.post('/api/student/auth/register', body);
  assert.equal(reg.status, 201);
  assert.equal(reg.body.user.role, 'student');
  assert.equal((await t.db.get("SELECT role FROM users WHERE email = 'mallory@campus.test'")).role, 'student');
  assert.ok(anon.jar.cm_student && !anon.jar.cm_admin, 'a student session, not an admin one');
  assert.equal((await anon.get('/api/admin/overview')).status, 401);
  const asAdmin = await new Client(t.base).post('/api/admin/auth/login', {
    email: 'mallory@campus.test',
    password: 'Mallory#2026',
  });
  assert.equal(asAdmin.status, 401, 'the new account cannot sign in as an administrator');
  assert.equal(
    (
      await new Client(t.base).post('/api/student/auth/login', {
        email: 'mallory@campus.test',
        password: 'Mallory#2026',
      })
    ).status,
    200,
  );
  assert.equal(await admins(), before);
});

test('AUTHX-10 the session is an 8-hour signed JWT in an httpOnly, SameSite=Lax cookie, one cookie per role', async () => {
  const raw = await fetch(`${t.base}/api/student/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
    body: JSON.stringify({ email: 'student@campus.test', password: 'Student#12345' }),
  });
  assert.equal(raw.status, 200);
  const cookie = raw.headers.getSetCookie().find((c) => c.startsWith('cm_student='));
  assert.ok(cookie, 'cm_student cookie');
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Max-Age=28800/, 'cookie lives 8 hours');
  const token = cookie.split(';')[0].slice('cm_student='.length);
  const p = jwt.verify(token, config.jwtSecret, { issuer: 'campus-motion' });
  assert.equal(p.exp - p.iat, 8 * 3600, 'token expires after 8 hours');
  assert.equal(p.role, 'student');
  assert.ok(!raw.headers.getSetCookie().some((c) => c.startsWith('cm_admin=')));
});

test('AUTHX-11 expired, forged, unsigned and wrong-issuer tokens are refused', async () => {
  const sid = (await t.db.get("SELECT id FROM users WHERE email = 'student@campus.test'")).id;
  const tryToken = async (token) => {
    const c = new Client(t.base);
    c.jar.cm_student = token;
    return c.get('/api/student/auth/me');
  };
  const good = jwt.sign({ sub: sid, role: 'student' }, config.jwtSecret, { expiresIn: '8h', issuer: 'campus-motion' });
  assert.equal((await tryToken(good)).status, 200, 'control: a valid token works');
  const expired = jwt.sign(
    { sub: sid, role: 'student', iat: Math.floor(Date.now() / 1000) - 9 * 3600 },
    config.jwtSecret,
    { expiresIn: '8h', issuer: 'campus-motion' },
  );
  const r1 = await tryToken(expired);
  assert.equal(r1.status, 401);
  assert.match(r1.body.error, /Session expired/);
  assert.equal(
    (
      await tryToken(
        jwt.sign({ sub: sid, role: 'student' }, 'not-the-server-secret-0123456789', {
          expiresIn: '8h',
          issuer: 'campus-motion',
        }),
      )
    ).status,
    401,
    'forged',
  );
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  assert.equal(
    (await tryToken(`${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: sid, role: 'student', iss: 'campus-motion' })}.`))
      .status,
    401,
    'unsigned',
  );
  assert.equal(
    (
      await tryToken(
        jwt.sign({ sub: sid, role: 'student' }, config.jwtSecret, { expiresIn: '8h', issuer: 'someone-else' }),
      )
    ).status,
    401,
    'wrong issuer',
  );
});

test('AUTHX-12 reset links: SHA-256 stored, 30-minute life, one use, and the exact "invalid or has expired" message', async () => {
  const s = await newStudent('resetflow', 'Before#2026x');
  const c = new Client(t.base);
  const asked = await c.post('/api/student/auth/forgot-password', { email: s.email });
  assert.equal(asked.status, 200);
  const token = asked.body.test_token;
  const row = await t.db.get(
    'SELECT token_hash, expires_at, created_at FROM password_reset_tokens WHERE user_id = ? ORDER BY id DESC',
    s.id,
  );
  assert.equal(
    row.token_hash,
    crypto.createHash('sha256').update(token).digest('hex'),
    'only the SHA-256 of the token is stored',
  );
  const life = (new Date(row.expires_at) - new Date(row.created_at)) / 60000;
  assert.ok(Math.abs(life - 30) < 0.1, `30-minute life (got ${life})`);
  const mail = await t.db.get(
    "SELECT status FROM email_outbox WHERE user_id = ? AND dedupe_key LIKE 'pwreset:%'",
    s.id,
  );
  assert.ok(mail, 'the link is in the outbox');

  const MSG = 'This reset link is invalid or has expired. Ask for a new one.';
  assert.equal((await c.post('/api/student/auth/reset-password', { token, new_password: 'After#2026x' })).status, 200);
  const reuse = await c.post('/api/student/auth/reset-password', { token, new_password: 'Again#2026x' });
  assert.equal(reuse.status, 400);
  assert.equal(reuse.body.error, MSG);
  assert.equal(
    (await c.post('/api/student/auth/login', { email: s.email, password: 'After#2026x' })).status,
    200,
    'the new password works',
  );
  assert.equal(
    (await c.post('/api/student/auth/login', { email: s.email, password: 'Again#2026x' })).status,
    401,
    'the reused link changed nothing',
  );

  const second = (await c.post('/api/student/auth/forgot-password', { email: s.email })).body.test_token;
  // test clock: age the stored link past its 30 minutes
  await t.db.run(
    "UPDATE password_reset_tokens SET expires_at = now() - interval '1 second' WHERE user_id = ? AND used_at IS NULL",
    s.id,
  );
  const expired = await c.post('/api/student/auth/reset-password', { token: second, new_password: 'Late#2026x' });
  assert.equal(expired.status, 400);
  assert.equal(expired.body.error, MSG);
  assert.equal(
    (await c.post('/api/student/auth/login', { email: s.email, password: 'Late#2026x' })).status,
    401,
    'an expired link changes nothing',
  );
});
