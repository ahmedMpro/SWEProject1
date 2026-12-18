// M3 Sprint 3: every admin route refuses non-admins; admin lists page, filter and sort on the server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { boot, loginAs, Client, ADMIN, STUDENT } from './helper.js';
import { config } from '../src/config.js';
import { adminRoutes } from '../src/routes/admin.js';

let t, admin, s1;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  s1 = await loginAs(t.base, ...STUDENT);
});
after(async () => {
  await t.close();
});

/** Every route declared on the admin router, read from the router itself so new routes are covered automatically. */
function adminRouteList() {
  const out = [];
  for (const layer of adminRoutes(t.db).stack) {
    if (!layer.route) continue;
    for (const m of Object.keys(layer.route.methods))
      out.push([m.toUpperCase(), `/api/admin${layer.route.path.replace(/:\w+/g, '1')}`]);
  }
  return out;
}
// M3's admin routes that live in their own files (mounted at /api in app.js)
const EXTRA = [
  ['GET', '/api/admin/ratings'],
  ['GET', '/api/admin/lost-found'],
  ['POST', '/api/admin/lost-found/1/match'],
  ['PATCH', '/api/admin/lost-found/1'],
];
// GET /auth/session is the signed-out probe (A2-N24): it answers 200 { user: null } without a valid admin cookie and never
// reveals anything else. students-admin.test.js (A2-N24-*) checks that.
const PUBLIC = new Set([
  'POST /api/admin/auth/login',
  'POST /api/admin/auth/logout',
  'POST /api/admin/auth/forgot-password',
  'POST /api/admin/auth/reset-password',
  'GET /api/admin/auth/session',
]);

test('every admin route rejects a request without the admin cookie (401) and a non-admin token (401/403)', async () => {
  const routes = [...adminRouteList(), ...EXTRA].filter(([m, p]) => !PUBLIC.has(`${m} ${p}`));
  assert.ok(routes.length > 50, `found ${routes.length} admin routes`);
  const anon = new Client(t.base);
  // a validly signed token for a student, placed in the ADMIN cookie: right cookie, wrong role
  const student = await t.db.get("SELECT id FROM users WHERE email = 'student@campus.test'");
  const forged = new Client(t.base);
  forged.jar[config.cookieNames.admin] = jwt.sign({ sub: student.id, role: 'student' }, config.jwtSecret, {
    expiresIn: '1h',
    issuer: 'campus-motion',
  });
  const bad = [];
  for (const [m, p] of routes) {
    const body = m === 'GET' || m === 'DELETE' ? undefined : {};
    const a = await anon.req(m, p, body);
    const s = await s1.req(m, p, body);
    const f = await forged.req(m, p, body);
    if (a.status !== 401) bad.push(`${m} ${p} anonymous -> ${a.status}`);
    if (s.status !== 401) bad.push(`${m} ${p} student session -> ${s.status}`);
    if (f.status !== 403) bad.push(`${m} ${p} student token in admin cookie -> ${f.status}`);
  }
  assert.deepEqual(bad, []);
});

test('the admin login itself stays public and writes still need the CSRF header', async () => {
  assert.notEqual(
    (await new Client(t.base).post('/api/admin/auth/login', { email: 'x@y.z', password: 'nope' })).status,
    403,
  );
  assert.equal((await admin.post('/api/admin/drivers', { name: 'M3 test driver' }, { csrf: false })).status, 403);
});

test('buses list: paged with total, filtered, searched, sorted; without limit the full list stays available', async () => {
  const all = (await admin.get('/api/admin/buses')).body;
  assert.equal(all.buses.length, all.total);
  const p1 = (await admin.get('/api/admin/buses?limit=2')).body;
  assert.equal(p1.buses.length, 2);
  assert.equal(p1.total, all.total);
  const p2 = (await admin.get('/api/admin/buses?limit=2&offset=2')).body;
  assert.ok(!p2.buses.some((b) => p1.buses.some((x) => x.id === b.id)));
  const oos = (await admin.get('/api/admin/buses?status=out_of_service')).body;
  assert.ok(oos.buses.length >= 1 && oos.buses.every((b) => b.status === 'out_of_service'));
  assert.deepEqual(
    (await admin.get('/api/admin/buses?q=204')).body.buses.map((b) => b.number),
    ['204'],
  );
  const byCap = (await admin.get('/api/admin/buses?sort=capacity')).body.buses;
  assert.ok(byCap.every((b, i) => i === 0 || byCap[i - 1].capacity >= b.capacity));
  for (const q of ['limit=0', 'limit=101', 'offset=-1', 'sort=b.id;DROP', 'status=flying'])
    assert.equal((await admin.get(`/api/admin/buses?${q}`)).status, 400, q);
});

test('drivers, places, students, updates, issues and reservations lists page on the server', async () => {
  for (const [path, key] of [
    ['drivers', 'drivers'],
    ['places', 'places'],
    ['students', 'students'],
    ['updates', 'updates'],
    ['issues', 'issues'],
    ['reservations', 'reservations'],
  ]) {
    const r = await admin.get(`/api/admin/${path}?limit=1`);
    assert.equal(r.status, 200, path);
    assert.ok(Array.isArray(r.body[key]) && r.body[key].length <= 1, path);
    assert.equal(typeof r.body.total, 'number', path);
    assert.equal(r.body.limit, 1, path);
  }
  assert.ok((await admin.get('/api/admin/drivers?active=1')).body.drivers.every((d) => d.active === 1));
  const st = (await admin.get('/api/admin/students?q=STUDENT2')).body;
  assert.ok(st.total >= 1 && st.students.every((s) => /student2/i.test(s.email)));
  assert.equal((await admin.get('/api/admin/students?q=100%25')).body.total, 0);
  assert.ok((await admin.get('/api/admin/places?area=campus')).body.places.every((p) => p.area === 'campus'));
  assert.equal((await admin.get('/api/admin/issues?category=rocket')).status, 400);
  assert.equal((await admin.get('/api/admin/updates?kind=meteor')).status, 400);
  assert.equal((await admin.get('/api/admin/reservations?status=lost')).status, 400);
});

test('issues list: search and sort', async () => {
  // inserted directly: creating issues is M4's student route, this test is about the admin list
  const me = await t.db.get("SELECT id FROM users WHERE email = 'student@campus.test'");
  await t.db.run(
    "INSERT INTO issue_reports (user_id, category, description) VALUES (?, 'bus', 'M3 test: broken window near the door')",
    me.id,
  );
  await t.db.run(
    "INSERT INTO issue_reports (user_id, category, description) VALUES (?, 'route', 'M3 test: the route skips a stop')",
    me.id,
  );
  const hit = (await admin.get('/api/admin/issues?q=WINDOW')).body;
  assert.equal(hit.total, 1);
  assert.ok(hit.issues.every((i) => /window/i.test(i.description)));
  assert.ok((await admin.get('/api/admin/issues?category=route')).body.issues.every((i) => i.category === 'route'));
  const oldest = (await admin.get('/api/admin/issues?sort=oldest')).body.issues;
  assert.ok(oldest.every((x, i) => i === 0 || oldest[i - 1].id < x.id));
});

test('audit log: filter by actor, action and date; sort oldest first', async () => {
  await admin.post('/api/admin/drivers', { name: 'M3 test audit driver' });
  const actor = (await t.db.get("SELECT name FROM users WHERE email = 'admin@campus.test'")).name;
  const byActor = (await admin.get(`/api/admin/audit?actor=${encodeURIComponent(actor)}`)).body;
  assert.ok(byActor.actors.includes(actor));
  assert.ok(byActor.total >= 1 && byActor.entries.every((e) => e.actor_name === actor));
  const combo = (await admin.get(`/api/admin/audit?actor=${encodeURIComponent(actor)}&action=driver.create`)).body;
  assert.ok(combo.total >= 1 && combo.entries.every((e) => e.action === 'driver.create'));
  const old = (await admin.get('/api/admin/audit?sort=oldest&limit=5')).body.entries;
  assert.ok(old.every((e, i) => i === 0 || old[i - 1].id < e.id));
  assert.equal((await admin.get('/api/admin/audit?sort=sideways')).status, 400);
  assert.equal((await admin.get('/api/admin/audit?actor=nobody-here')).body.total, 0);
});
