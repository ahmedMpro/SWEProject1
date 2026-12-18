// Second QA audit (QA_Reports/Second_Audit): the remaining items, each replayed as the audit's own reproduction step.
//   A2-GAP1  the transport office manages student accounts
//   A2-N20   two identical "add an extra trip" requests at the same instant create only one trip
//   A2-N24   the first-load session probe answers 200 { user: null } when signed out (no red 401 in the console)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { boot, loginAs, Client, ADMIN, STUDENT, sameDayNow, ymd, futureTrip } from './helper.js';
import { config } from '../src/config.js';

let t, admin, student;
const NOW = sameDayNow(3 * 60);
const hm = (minsAhead) => {
  const d = new Date(NOW + minsAhead * 60000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const today = () => ymd(new Date(NOW));
const routeStop = async (code, i = 0) =>
  t.db.get(
    'SELECT r.id AS route_id, rs.stop_id FROM routes r JOIN route_stops rs ON rs.route_id = r.id WHERE r.code = ? ORDER BY rs.seq OFFSET ?',
    code,
    i,
  );

before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  student = await loginAs(t.base, ...STUDENT);
});
after(async () => {
  await t.close();
});

// ---------------- A2-GAP1 ----------------

test('A2-GAP1-01 an administrator creates a student with a route and stop; the student signs in and sees that route', async () => {
  const p = await routeStop('R1', 1);
  const r = await admin.post('/api/admin/students', {
    name: 'Office Made',
    email: 'Office.Made@campus.test',
    student_no: 'S-9001',
    route_id: p.route_id,
    stop_id: p.stop_id,
    password: 'First#pass1',
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.student.email, 'office.made@campus.test', 'email is stored in lower case');
  assert.equal(r.body.student.route_code, 'R1');
  assert.equal(r.body.student.stop_id, p.stop_id);
  assert.equal(r.body.invite_sent, false, 'a first password was given, so no invitation');
  const s = await loginAs(t.base, 'student', 'office.made@campus.test', 'First#pass1');
  const me = await s.get('/api/student/auth/me');
  assert.equal(me.body.user.route_id, p.route_id);
  assert.equal(me.body.user.stop_id, p.stop_id);
  const mine = await s.get('/api/student/my-trip');
  assert.equal(mine.status, 200);
  assert.notEqual(mine.body.reason, 'no_route');
  assert.equal(mine.body.my_stop_id, p.stop_id);
  assert.ok(
    await t.db.get("SELECT 1 AS x FROM audit_log WHERE action = 'student.create' AND entity_id = ?", r.body.student.id),
    'audited',
  );
});

test('A2-GAP1-02 without a first password the student is emailed a one-time link that lets them choose one', async () => {
  const r = await admin.post('/api/admin/students', { name: 'Invited One', email: 'invited@campus.test' });
  assert.equal(r.status, 201);
  assert.equal(r.body.invite_sent, true);
  assert.ok(r.body.test_token);
  const mail = await t.db.get(
    "SELECT subject, body_text AS body FROM email_outbox WHERE to_email = 'invited@campus.test' ORDER BY id DESC LIMIT 1",
  );
  assert.ok(mail, 'the invitation is recorded in the outbox');
  assert.match(mail.body, /72/);
  const pub = new Client(t.base);
  assert.equal(
    (await pub.post('/api/student/auth/reset-password', { token: r.body.test_token, new_password: 'Chosen#pass1' }))
      .status,
    200,
  );
  await loginAs(t.base, 'student', 'invited@campus.test', 'Chosen#pass1');
  assert.equal(
    (await pub.post('/api/student/auth/reset-password', { token: r.body.test_token, new_password: 'Again#pass12' }))
      .status,
    400,
    'the link works once',
  );
});

test('A2-GAP1-03 the same rules as registration and Settings: valid email, unique email and student number, stop on the route, active route', async () => {
  const r1 = await routeStop('R1');
  const r2 = await routeStop('R2');
  const r4 = await routeStop('R4');
  const bad = async (body, status, code) => {
    const r = await admin.post('/api/admin/students', {
      name: 'Rule Check',
      email: `rule${Math.random()}@campus.test`,
      ...body,
    });
    assert.equal(r.status, status, `${JSON.stringify(body)} -> ${r.status} ${JSON.stringify(r.body)}`);
    if (code) assert.equal(r.body.code, code);
    return r;
  };
  const invalidEmail = await bad({ email: 'not-an-email' }, 400);
  assert.equal(invalidEmail.body.error, 'Enter a valid email address');
  await bad({ email: 'STUDENT@campus.test' }, 409, 'email_taken');
  await bad({ email: 'admin@campus.test' }, 409, 'email_taken');
  await bad({ student_no: 'S-9001' }, 409, 'student_no_taken');
  await bad({ student_no: 's-9001' }, 409, 'student_no_taken');
  await bad({ route_id: r1.route_id, stop_id: r2.stop_id }, 400);
  await bad({ route_id: r4.route_id }, 400); // R4 is switched off in the seed
  await bad({ password: 'short1' }, 400);
  await bad({ name: '' }, 400);
  assert.equal(
    (
      await admin.post('/api/admin/students', {
        name: 'No Route Yet',
        email: 'noroute@campus.test',
        stop_id: r1.stop_id,
      })
    ).body.student.stop_id,
    null,
    'no route means no stop',
  );
});

test('A2-GAP1-04 the office corrects a wrong route; the student is told and their dashboard follows at once', async () => {
  const s = await t.db.get("SELECT * FROM users WHERE email = 'student@campus.test'");
  const r2 = await routeStop('R2', 2);
  const before = (await t.db.get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ?', s.id)).c;
  const r = await admin.put(`/api/admin/students/${s.id}`, { route_id: r2.route_id, stop_id: r2.stop_id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.student.route_code, 'R2');
  assert.equal(r.body.student.name, s.name, 'fields left out keep their value');
  assert.equal((await student.get('/api/student/auth/me')).body.user.route_id, r2.route_id);
  assert.equal((await student.get('/api/student/my-trip')).body.my_stop_id, r2.stop_id);
  const n = await t.db.get('SELECT title, body FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1', s.id);
  assert.equal((await t.db.get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ?', s.id)).c, before + 1);
  assert.equal(n.title, 'The transport office updated your bus');
  assert.match(n.body, /R2/);
  // changing only the route clears a stop that is not on the new one
  const r3 = await routeStop('R3');
  assert.equal((await admin.put(`/api/admin/students/${s.id}`, { route_id: r3.route_id })).body.student.stop_id, null);
  // a stop from another route is refused; an email used by someone else is refused
  assert.equal(
    (await admin.put(`/api/admin/students/${s.id}`, { route_id: r3.route_id, stop_id: r2.stop_id })).status,
    400,
  );
  assert.equal((await admin.put(`/api/admin/students/${s.id}`, { email: 'admin@campus.test' })).status, 409);
  // keeping their own email is fine; restore the seed route
  const r1 = await routeStop('R1');
  assert.equal(
    (await admin.put(`/api/admin/students/${s.id}`, { email: s.email, route_id: r1.route_id, stop_id: r1.stop_id }))
      .status,
    200,
  );
  assert.equal((await admin.put('/api/admin/students/999999', { name: 'Nobody' })).status, 404);
  const adminRow = await t.db.get("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
  assert.equal(
    (await admin.put(`/api/admin/students/${adminRow.id}`, { name: 'Not a student' })).status,
    404,
    'an admin account is not a student',
  );
});

test('A2-GAP1-05 deactivating a student who left ends their session, blocks sign-in and reset, frees their seats, keeps history', async () => {
  const p = await routeStop('R1');
  const made = (
    await admin.post('/api/admin/students', {
      name: 'Leaving Soon',
      email: 'leaving@campus.test',
      route_id: p.route_id,
      stop_id: p.stop_id,
      password: 'Leave#pass1',
    })
  ).body.student;
  const s = await loginAs(t.base, 'student', 'leaving@campus.test', 'Leave#pass1');
  const bus = await t.db.get(
    "SELECT b.* FROM buses b JOIN routes r ON r.id = b.route_id WHERE r.code = 'R1' AND b.status <> 'out_of_service' LIMIT 1",
  );
  const trip = await futureTrip(t.db, bus.number, 150);
  const res = await s.post('/api/student/reservations', { trip_id: trip.id, stop_id: p.stop_id });
  assert.equal(res.status, 201, JSON.stringify(res.body));

  const d = await admin.del(`/api/admin/students/${made.id}`);
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(d.body.student.active, 0);
  assert.equal(d.body.released_seats, 1);
  assert.equal((await s.get('/api/student/auth/me')).status, 401, 'the open session stops working at once');
  assert.equal(
    (
      await new Client(t.base).post('/api/student/auth/login', {
        email: 'leaving@campus.test',
        password: 'Leave#pass1',
      })
    ).status,
    401,
  );
  assert.equal(
    (await t.db.get('SELECT status FROM reservations WHERE id = ?', res.body.reservation.id)).status,
    'cancelled',
  );
  assert.ok(await t.db.get('SELECT id FROM users WHERE id = ?', made.id), 'the account and its history are kept');
  assert.equal((await admin.del(`/api/admin/students/${made.id}`)).status, 409, 'already deactivated');
  assert.equal((await admin.post(`/api/admin/students/${made.id}/password-link`)).body.code, 'student_inactive');
  // hidden from the seat picker, listed under "inactive"
  assert.equal((await admin.get('/api/admin/students?q=leaving')).body.total, 0);
  assert.equal((await admin.get('/api/admin/students?q=leaving&status=inactive')).body.total, 1);
  assert.equal((await admin.get('/api/admin/students?q=leaving&status=all')).body.total, 1);

  const back = await admin.post(`/api/admin/students/${made.id}/reactivate`);
  assert.equal(back.status, 200);
  assert.equal(back.body.student.active, 1);
  await loginAs(t.base, 'student', 'leaving@campus.test', 'Leave#pass1');
  assert.equal((await admin.post(`/api/admin/students/${made.id}/reactivate`)).status, 409);
  for (const a of ['student.deactivate', 'student.reactivate'])
    assert.ok(await t.db.get('SELECT 1 AS x FROM audit_log WHERE action = ? AND entity_id = ?', a, made.id), a);
});

test('A2-GAP1-06 the office helps a student who cannot sign in: unlock, and send a password link (at most 3 an hour)', async () => {
  const made = (
    await admin.post('/api/admin/students', {
      name: 'Forgetful One',
      email: 'forgetful@campus.test',
      password: 'Right#pass1',
    })
  ).body.student;
  const pub = new Client(t.base);
  for (let i = 0; i < 5; i++)
    await pub.post('/api/student/auth/login', { email: 'forgetful@campus.test', password: 'Wrong#pass1' });
  assert.equal(
    (await pub.post('/api/student/auth/login', { email: 'forgetful@campus.test', password: 'Right#pass1' })).status,
    429,
    'locked',
  );
  const listed = (await admin.get('/api/admin/students?q=forgetful')).body.students[0];
  assert.equal(listed.locked, true, 'the list shows the lock');
  assert.equal((await admin.post(`/api/admin/students/${made.id}/unlock`)).status, 200);
  await loginAs(t.base, 'student', 'forgetful@campus.test', 'Right#pass1');

  const link = await admin.post(`/api/admin/students/${made.id}/password-link`);
  assert.equal(link.status, 200);
  assert.ok(link.body.test_token);
  assert.ok(link.body.mail_provider);
  const mail = await t.db.get(
    "SELECT body_text AS body FROM email_outbox WHERE to_email = 'forgetful@campus.test' ORDER BY id DESC LIMIT 1",
  );
  assert.match(mail.body, /مكتب النقل|transport office/i, 'says the office sent it (new accounts default to Arabic)');
  await admin.post(`/api/admin/students/${made.id}/password-link`);
  await admin.post(`/api/admin/students/${made.id}/password-link`);
  assert.equal(
    (await admin.post(`/api/admin/students/${made.id}/password-link`)).status,
    429,
    'the same 3-per-hour limit as the public form',
  );
  assert.equal(
    (await pub.post('/api/student/auth/reset-password', { token: link.body.test_token, new_password: 'Brand#new12' }))
      .status,
    200,
  );
  await loginAs(t.base, 'student', 'forgetful@campus.test', 'Brand#new12');
});

test('A2-GAP1-07 only administrators can manage students', async () => {
  const anon = new Client(t.base);
  const id = (await t.db.get("SELECT id FROM users WHERE email = 'student@campus.test'")).id;
  for (const [m, p] of [
    ['POST', '/api/admin/students'],
    ['PUT', `/api/admin/students/${id}`],
    ['DELETE', `/api/admin/students/${id}`],
    ['POST', `/api/admin/students/${id}/reactivate`],
    ['POST', `/api/admin/students/${id}/unlock`],
    ['POST', `/api/admin/students/${id}/password-link`],
  ]) {
    const body = m === 'DELETE' ? undefined : { name: 'Hacker', email: 'h@campus.test' };
    assert.equal((await anon.req(m, p, body)).status, 401, `${m} ${p} anonymous`);
    assert.equal((await student.req(m, p, body)).status, 401, `${m} ${p} student`);
  }
  assert.equal((await t.db.get('SELECT active FROM users WHERE id = ?', id)).active, 1);
});

// ---------------- A2-N20 ----------------

test('A2-N20 two identical "add an extra trip" requests at the same instant create one trip; the other is a clash', async () => {
  const r1 = await t.db.get("SELECT id FROM routes WHERE code = 'R1'");
  const driver = await t.db.get('SELECT id FROM drivers WHERE active = 1 ORDER BY id LIMIT 1');
  for (let run = 1; run <= 3; run++) {
    const nb = (
      await admin.post('/api/admin/buses', {
        number: `RC-${run}`,
        plate: `RC ${run}`,
        capacity: 30,
        route_id: r1.id,
        status: 'waiting',
      })
    ).body.bus;
    const body = { bus_id: nb.id, route_id: r1.id, date: today(), time: hm(60 + run * 40) };
    const answers = await Promise.all([
      admin.post('/api/admin/trips', body),
      admin.post('/api/admin/trips', body),
      admin.post('/api/admin/trips', body),
    ]);
    const codes = answers.map((a) => a.status).sort();
    assert.deepEqual(
      codes,
      [201, 409, 409],
      `run ${run}: ${JSON.stringify(answers.map((a) => [a.status, a.body?.code]))}`,
    );
    assert.ok(answers.filter((a) => a.status === 409).every((a) => a.body.code === 'bus_clash'));
    assert.equal(
      (await t.db.get("SELECT COUNT(*) AS c FROM trips WHERE bus_id = ? AND status = 'scheduled'", nb.id)).c,
      1,
      `run ${run}: one trip`,
    );
  }
  // one driver on two different buses at the same instant: one wins, the other is a driver clash
  const a = (
    await admin.post('/api/admin/buses', {
      number: 'RC-DA',
      plate: 'RC DA',
      capacity: 30,
      route_id: r1.id,
      status: 'waiting',
    })
  ).body.bus;
  const b = (
    await admin.post('/api/admin/buses', {
      number: 'RC-DB',
      plate: 'RC DB',
      capacity: 30,
      route_id: r1.id,
      status: 'waiting',
    })
  ).body.bus;
  const at = hm(230);
  const two = await Promise.all([
    admin.post('/api/admin/trips', { bus_id: a.id, route_id: r1.id, driver_id: driver.id, date: today(), time: at }),
    admin.post('/api/admin/trips', { bus_id: b.id, route_id: r1.id, driver_id: driver.id, date: today(), time: at }),
  ]);
  assert.deepEqual(two.map((x) => x.status).sort(), [201, 409], JSON.stringify(two.map((x) => x.body)));
  assert.equal(two.find((x) => x.status === 409).body.code, 'driver_clash');
});

// ---------------- A2-N24 ----------------

test('A2-N24-01 the session probe answers 200 { user: null } when signed out, for both roles, and the user when signed in', async () => {
  const anon = new Client(t.base);
  for (const role of ['student', 'admin']) {
    const r = await anon.get(`/api/${role}/auth/session`);
    assert.equal(r.status, 200, `${role} signed out`);
    assert.deepEqual(r.body, { user: null });
  }
  const s = await student.get('/api/student/auth/session');
  assert.equal(s.status, 200);
  assert.equal(s.body.user.email, 'student@campus.test');
  assert.ok('unread' in s.body);
  const a = await admin.get('/api/admin/auth/session');
  assert.equal(a.status, 200);
  assert.equal(a.body.user.role, 'admin');
  assert.ok(a.body.mail.provider);
  // /auth/me keeps its old meaning (401 when signed out) for everything else that uses it
  assert.equal((await anon.get('/api/student/auth/me')).status, 401);
});

test('A2-N24-02 the probe never turns a wrong or forged cookie into a session', async () => {
  const sid = (await t.db.get("SELECT id FROM users WHERE email = 'student@campus.test'")).id;
  const forged = new Client(t.base);
  forged.jar[config.cookieNames.admin] = jwt.sign({ sub: sid, role: 'student' }, config.jwtSecret, {
    expiresIn: '1h',
    issuer: 'campus-motion',
  });
  assert.deepEqual((await forged.get('/api/admin/auth/session')).body, { user: null });
  const unsigned = new Client(t.base);
  unsigned.jar[config.cookieNames.admin] = jwt.sign({ sub: 1, role: 'admin' }, 'not-the-secret', {
    issuer: 'campus-motion',
  });
  assert.deepEqual((await unsigned.get('/api/admin/auth/session')).body, { user: null });
  assert.deepEqual(
    (await student.get('/api/admin/auth/session')).body,
    { user: null },
    'a student session is not an admin session',
  );
});
