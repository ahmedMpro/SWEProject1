import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT, futureTrip, ymd } from './helper.js';
import { setTripStatus } from '../src/services/transit.js';

let t, admin, s1;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  s1 = await loginAs(t.base, ...STUDENT);
});
after(async () => {
  await t.close();
});

test('buses: create, validate, update status, protect history', async () => {
  const routes = (await admin.get('/api/admin/routes')).body.routes;
  // Final Phase II audit (6.5): a new bus may only get a driver who drives no other bus (every seeded driver already has one,
  // so this test now hires one first; giving it drivers[0] is refused with 409 driver_has_bus, see phase2-integrity P2-ASSIGN-03).
  const free = (
    await admin.post('/api/admin/drivers', { name: 'Bus Test Driver', phone: '+20 100 400 4000', license_no: 'L-400' })
  ).body.driver;
  const ok = await admin.post('/api/admin/buses', {
    number: '400',
    plate: 'TST 400',
    capacity: 30,
    driver_id: free.id,
    route_id: routes[0].id,
    status: 'active',
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.bus.route_code, routes[0].code);
  assert.equal((await admin.post('/api/admin/buses', { number: '400', plate: 'TST 400', capacity: 30 })).status, 409);
  assert.equal((await admin.post('/api/admin/buses', { number: '401', plate: 'TST 401', capacity: 0 })).status, 400);
  assert.equal((await admin.post('/api/admin/buses', { number: '401', plate: 'TST 401', capacity: -1 })).status, 400);
  assert.equal(
    (await admin.post('/api/admin/buses', { number: '401', plate: 'TST 401', capacity: 'many' })).status,
    400,
  );
  assert.equal(
    (await admin.post('/api/admin/buses', { number: '401', plate: 'TST 401', capacity: 20, status: 'flying' })).status,
    400,
  );
  assert.equal(
    (await admin.post('/api/admin/buses', { number: '401', plate: 'TST 401', capacity: 20, route_id: 9999 })).status,
    404,
  );
  assert.equal((await admin.post('/api/admin/buses', { capacity: 20 })).status, 400);
  assert.equal((await admin.post('/api/admin/buses', {})).status, 400);
  // the plate is mandatory: missing or blank is refused on create, and it can never be blanked by an edit
  const noPlate = await admin.post('/api/admin/buses', { number: '402', capacity: 20 });
  assert.equal(noPlate.status, 400);
  assert.match(noPlate.body.error, /Plate is required/);
  assert.equal((await admin.post('/api/admin/buses', { number: '402', plate: '   ', capacity: 20 })).status, 400);
  assert.equal((await admin.put(`/api/admin/buses/${ok.body.bus.id}`, { plate: '' })).status, 400);
  assert.equal(
    (await admin.put(`/api/admin/buses/${ok.body.bus.id}`, { plate: 'TST 4000' })).body.bus.plate,
    'TST 4000',
  );
  assert.equal((await admin.get('/api/admin/buses?q=402')).body.buses.length, 0); // nothing was created by the refused calls
  const up = await admin.put(`/api/admin/buses/${ok.body.bus.id}`, { status: 'out_of_service', status_note: 'Engine' });
  assert.equal(up.status, 200);
  assert.equal(up.body.bus.status, 'out_of_service');
  assert.equal((await admin.del(`/api/admin/buses/${ok.body.bus.id}`)).status, 200);
  // a bus with trips cannot be deleted
  const withTrips = (await t.db.get("SELECT id FROM buses WHERE number='204'")).id;
  await futureTrip(t.db, '204', 20);
  assert.equal((await admin.del(`/api/admin/buses/${withTrips}`)).status, 409);
});

test('routes & collection points: ordered stops, coordinates validated, in-use protection', async () => {
  const route = await admin.post('/api/admin/routes', { code: 'r9', name: 'Maadi', area: 'Maadi' });
  assert.equal(route.status, 201);
  assert.equal(route.body.route.code, 'R9');
  assert.equal((await admin.post('/api/admin/routes', { code: 'R9', name: 'Dup' })).status, 409);
  const s = [];
  for (const [n, lat, lng] of [
    ['Maadi Gate', 29.96, 31.25],
    ['Corniche', 29.97, 31.26],
    ['Metro', 29.98, 31.27],
  ]) {
    const r = await admin.post('/api/admin/stops', { name: n, lat, lng });
    assert.equal(r.status, 201);
    s.push(r.body.stop.id);
  }
  assert.equal((await admin.post('/api/admin/stops', { name: 'Bad', lat: 123, lng: 31 })).status, 400);
  assert.equal((await admin.post('/api/admin/stops', { name: 'Zero', lat: 0, lng: 0 })).status, 400);
  const order = await admin.put(`/api/admin/routes/${route.body.route.id}/stops`, { stop_ids: [s[2], s[0], s[1]] });
  assert.equal(order.status, 200);
  assert.deepEqual(
    order.body.route.stops.map((x) => x.name),
    ['Metro', 'Maadi Gate', 'Corniche'],
  );
  assert.equal(
    (await admin.put(`/api/admin/routes/${route.body.route.id}/stops`, { stop_ids: [s[0], s[0]] })).status,
    400,
  );
  const campus = (await t.db.get('SELECT id FROM stops WHERE is_campus = 1')).id;
  assert.equal((await admin.put(`/api/admin/routes/${route.body.route.id}/stops`, { stop_ids: [campus] })).status, 400);
  assert.equal(
    (await admin.put(`/api/admin/routes/${route.body.route.id}/stops`, { stop_ids: [s[0], 999999] })).status,
    404,
    'an unknown collection point',
  );
  assert.deepEqual(
    (await t.db.all('SELECT stop_id FROM route_stops WHERE route_id = ? ORDER BY seq', route.body.route.id)).map(
      (x) => x.stop_id,
    ),
    [s[2], s[0], s[1]],
    'a refused change leaves the order as it was',
  );
  assert.equal((await admin.del(`/api/admin/stops/${s[0]}`)).status, 409); // still on a route
  assert.equal((await admin.del(`/api/admin/stops/${campus}`)).status, 409);
  assert.equal((await admin.del(`/api/admin/routes/${route.body.route.id}`)).status, 200);
  assert.equal((await admin.del(`/api/admin/stops/${s[0]}`)).status, 200);
  const scheduledRoute = (await t.db.get("SELECT id FROM routes WHERE code='R1'")).id;
  assert.equal((await admin.del(`/api/admin/routes/${scheduledRoute}`)).status, 409);
});

test('route stops cannot be edited while a trip on the route is running', async () => {
  const route = await t.db.get("SELECT id FROM routes WHERE code='R1'");
  const stops = await t.db.all('SELECT stop_id FROM route_stops WHERE route_id = ? ORDER BY seq', route.id);
  const trip = await futureTrip(t.db, '204', 20);
  await setTripStatus(t.db, trip.id, 'departed', null);

  const response = await admin.put(`/api/admin/routes/${route.id}/stops`, {
    stop_ids: stops.map((s) => s.stop_id).reverse(),
  });
  assert.equal(response.status, 409);
  assert.match(response.body.error, /trip on this route is in progress/i);
  assert.deepEqual(
    (await t.db.all('SELECT stop_id FROM route_stops WHERE route_id = ? ORDER BY seq', route.id)).map((s) => s.stop_id),
    stops.map((s) => s.stop_id),
  );
});

test('students can browse routes and find the nearest collection point from their location', async () => {
  const cat = await s1.get('/api/student/catalog');
  assert.equal(cat.status, 200);
  assert.ok(cat.body.routes.length >= 3);
  const near = await s1.get('/api/student/stops/nearest?lat=30.0425&lng=31.4305'); // right at New Cairo Hub
  assert.equal(near.status, 200);
  assert.equal(near.body.stops[0].name, 'New Cairo Hub');
  assert.ok(near.body.stops[0].distance_m < 100);
  assert.equal((await s1.get('/api/student/stops/nearest?lat=abc&lng=1')).status, 400);
  assert.equal((await s1.get('/api/student/stops/nearest')).status, 400);
});

test('drivers: CRUD, assignment to bus/route updates upcoming trips, protected deletes', async () => {
  const d = await admin.post('/api/admin/drivers', { name: 'Hany Adel', phone: '+20 100 111 2222', license_no: 'L-9' });
  assert.equal(d.status, 201);
  assert.equal((await admin.post('/api/admin/drivers', { phone: '1' })).status, 400);
  const bus = await t.db.get("SELECT * FROM buses WHERE number='207'");
  const trip = await futureTrip(t.db, '207', 45);
  const route2 = (await t.db.get("SELECT id FROM routes WHERE code='R2'")).id;
  const as = await admin.post(`/api/admin/drivers/${d.body.driver.id}/assign`, { bus_id: bus.id, route_id: route2 });
  assert.equal(as.status, 200);
  assert.equal(as.body.bus.driver_name, 'Hany Adel');
  assert.equal(as.body.bus.route_id, route2);
  assert.equal((await t.db.get('SELECT driver_id FROM trips WHERE id = ?', trip.id)).driver_id, d.body.driver.id);
  assert.equal((await admin.del(`/api/admin/drivers/${d.body.driver.id}`)).status, 409);
  const off = await admin.put(`/api/admin/drivers/${d.body.driver.id}`, { active: false });
  assert.equal(off.status, 200);
  assert.equal((await admin.post(`/api/admin/drivers/${d.body.driver.id}/assign`, { bus_id: bus.id })).status, 409);
});

test('students see the responsible driver and bus details for a trip', async () => {
  const trip = await futureTrip(t.db, '156', 33);
  const r = await s1.get(`/api/student/trips/${trip.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.trip.bus.number, '156');
  assert.ok(r.body.trip.driver.name);
  assert.equal((await s1.get('/api/student/trips/999999')).status, 404);
});

test('schedules: validated, clash-protected, generate trips idempotently', async () => {
  const bus = await t.db.get("SELECT * FROM buses WHERE number='156'");
  const bad1 = await admin.post('/api/admin/schedules', {
    route_id: bus.route_id,
    bus_id: bus.id,
    depart_time: '25:99',
  });
  assert.equal(bad1.status, 400);
  assert.equal(
    (await admin.post('/api/admin/schedules', { route_id: bus.route_id, bus_id: bus.id, depart_time: '9am' })).status,
    400,
  );
  const day = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const ok = await admin.post('/api/admin/schedules', {
    route_id: bus.route_id,
    bus_id: bus.id,
    depart_time: '23:15',
    days: day,
  });
  assert.equal(ok.status, 201);
  assert.equal(
    (
      await admin.post('/api/admin/schedules', {
        route_id: bus.route_id,
        bus_id: bus.id,
        depart_time: '23:15',
        days: day,
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await admin.post('/api/admin/schedules', {
        route_id: bus.route_id,
        bus_id: bus.id,
        depart_time: '10:00',
        days: ['someday'],
      })
    ).status,
    400,
  );
  const g1 = await admin.post('/api/admin/trips/generate', { date: ymd() });
  const g2 = await admin.post('/api/admin/trips/generate', { date: ymd() });
  assert.equal(g2.body.created, 0);
  assert.ok(g1.body.created >= 0);
  const list = await admin.get(`/api/admin/trips?date=${ymd()}`);
  assert.equal(list.status, 200);
  assert.ok(list.body.trips.some((x) => x.scheduled_departure && 'departure_variance_min' in x));
});

test('scheduled vs actual: departure variance is computed from the real departure time', async () => {
  const trip = await futureTrip(t.db, '118', -10);
  await admin.patch(`/api/admin/trips/${trip.id}/status`, { status: 'departed' });
  const list = (await admin.get(`/api/admin/trips?date=${ymd(new Date(trip.scheduled_departure))}`)).body.trips;
  const row = list.find((x) => x.id === trip.id);
  assert.ok(row.departure_variance_min >= 9 && row.departure_variance_min <= 11);
});

test('monitor flags problems honestly (no GPS, out of service, late and unreported)', async (tc) => {
  // needs a departure 15 min overdue TODAY; in the first minutes after midnight that would be yesterday (QA-TST001)
  {
    const d = new Date();
    if (d.getHours() * 60 + d.getMinutes() < 20) {
      tc.skip('too soon after midnight for an overdue departure today');
      return;
    }
  }
  await futureTrip(t.db, '311', -15);
  const m = (await admin.get('/api/admin/monitor')).body;
  const by = Object.fromEntries(m.buses.map((x) => [x.bus.number, x]));
  assert.ok(by['330'].problems.includes('Out of service'));
  assert.ok(by['311'].problems.some((p) => /late and not reported/.test(p)));
  assert.ok(by['118'].problems.some((p) => /no GPS/.test(p)));
});

test('issue reports: students submit, admins review, student is notified', async () => {
  assert.equal((await s1.post('/api/student/issues', { category: 'bus', description: 'short' })).status, 400);
  const overlong = await s1.post('/api/student/issues', { category: 'bus', description: 'x'.repeat(1001) });
  assert.equal(overlong.status, 400);
  assert.match(overlong.body.error, /at most 1000 characters/);
  const maxLength = await s1.post('/api/student/issues', { category: 'bus', description: 'x'.repeat(1000) });
  assert.equal(maxLength.status, 201);
  assert.equal(
    (await s1.post('/api/student/issues', { category: 'rocket', description: 'long enough description' })).status,
    400,
  );
  const r = await s1.post('/api/student/issues', {
    category: 'collection_point',
    description: 'The shelter at the stop is broken and unsafe.',
  });
  assert.equal(r.status, 201);
  const list = await admin.get('/api/admin/issues?status=open');
  assert.ok(list.body.issues.some((i) => i.id === r.body.issue.id && i.student_email === 'student@campus.test'));
  assert.equal((await s1.get('/api/admin/issues')).status, 401);
  const up = await admin.patch(`/api/admin/issues/${r.body.issue.id}`, {
    status: 'resolved',
    admin_note: 'Repaired on site.',
  });
  assert.equal(up.status, 200);
  const notes = (await s1.get('/api/student/notifications')).body.notifications;
  assert.ok(notes.some((n) => /resolved/.test(n.title) && /Repaired/.test(n.body)));
  // the admin alone cannot close it: it waits for the student's confirmation (issue-thread.test.js covers the whole conversation)
  const mine = (await s1.get('/api/student/issues')).body.issues[0];
  assert.equal(mine.status, 'in_review');
  assert.equal(mine.admin_resolved, true);
  assert.equal(mine.waiting_for, 'student');
  assert.equal((await s1.post(`/api/student/issues/${mine.id}/resolve`)).body.issue.status, 'resolved');
  for (let i = 0; i < 8; i++) {
    assert.equal(
      (await s1.post('/api/student/issues', { category: 'other', description: `Rate limit check ${i}` })).status,
      201,
    );
  }
  const limited = await s1.post('/api/student/issues', { category: 'other', description: 'One report too many' });
  assert.equal(limited.status, 429);
  assert.match(limited.body.error, /Please wait before sending more/);
});

test('student profile: route/stop consistency enforced, preferences saved', async () => {
  const r1 = (await t.db.get("SELECT id FROM routes WHERE code='R1'")).id;
  const r2stop = (
    await t.db.get(
      "SELECT stop_id AS id FROM route_stops rs JOIN routes r ON r.id=rs.route_id WHERE r.code='R2' LIMIT 1",
    )
  ).id;
  assert.equal((await s1.put('/api/student/profile', { route_id: r1, stop_id: r2stop })).status, 400);
  assert.equal((await s1.put('/api/student/profile', { walk_minutes: 500 })).status, 400);
  const ok = await s1.put('/api/student/profile', { walk_minutes: 9, notif_updates: false });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.walk_minutes, 9);
  assert.equal(ok.body.user.notif_updates, false);
  await s1.put('/api/student/profile', { notif_updates: true, walk_minutes: 6 });
});

test('reports aggregate real data: trips, delays, reservations, utilisation', async () => {
  const trip = await futureTrip(t.db, '204', 180);
  await s1.post('/api/student/reservations', { trip_id: trip.id });
  await admin.patch(`/api/admin/trips/${trip.id}/delay`, { minutes: 7 });
  // Ask for the trip's own service date: after 21:00 "now + 3 h" is already tomorrow (QA-TST001).
  const day = trip.service_date;
  const rep = await admin.get(`/api/admin/reports?from=${day}&to=${day}`);
  assert.equal(rep.status, 200);
  const total = (await t.db.get('SELECT COUNT(*) AS c FROM trips WHERE service_date = ?', day)).c;
  assert.equal(rep.body.summary.trips, total);
  assert.ok(rep.body.summary.delayed_trips >= 1);
  assert.ok(rep.body.summary.reservations_active >= 1);
  const b204 = rep.body.buses.find((b) => b.number === '204');
  assert.ok(b204.seats_reserved >= 1 && b204.utilisation_pct > 0);
  assert.equal(
    rep.body.routes.reduce((a, r) => a + r.trips, 0),
    total,
  );
  assert.equal((await admin.get('/api/admin/reports?from=2025-02-01&to=2025-01-01')).status, 400);
  assert.equal((await admin.get('/api/admin/reports?from=nope')).status, 400);
  assert.equal((await s1.get('/api/admin/reports')).status, 401);
});

test('trip history for a student lists their reservations with outcomes', async () => {
  const trip = await futureTrip(t.db, '207', 200);
  const r = await s1.post('/api/student/reservations', { trip_id: trip.id });
  await s1.del(`/api/student/reservations/${r.body.reservation.id}`);
  const h = (await s1.get('/api/student/history')).body;
  assert.ok(h.reservations.some((x) => x.id === r.body.reservation.id && x.status === 'cancelled'));
});

test('admin actions are audited, malformed JSON gives 400, unknown API route gives 404', async () => {
  const a = (await admin.get('/api/admin/audit')).body.entries;
  assert.ok(a.some((e) => e.action === 'bus.create'));
  const raw = await fetch(`${t.base}/api/admin/buses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF': '1', Cookie: `cm_admin=${admin.jar.cm_admin}` },
    body: '{bad',
  });
  assert.equal(raw.status, 400);
  assert.equal((await new Client(t.base).get('/api/nothing-here')).status, 404);
});

test('unexpected server errors return a friendly response without stack details', async () => {
  const originalAll = t.db.all;
  const originalError = console.error;
  t.db.all = async () => {
    throw new Error('private database diagnostic');
  };
  console.error = () => {};
  try {
    const response = await admin.get('/api/admin/buses');
    assert.equal(response.status, 500);
    assert.deepEqual(response.body, { error: 'Something went wrong on our side' });
    assert.ok(!JSON.stringify(response.body).includes('private database diagnostic'));
  } finally {
    t.db.all = originalAll;
    console.error = originalError;
  }
});

test('audit log: filterable, paginated, searchable, admin-only', async () => {
  await admin.post('/api/admin/drivers', { name: 'Audit 100%_Driver' });
  const all = await admin.get('/api/admin/audit?limit=2');
  assert.equal(all.status, 200);
  assert.equal(all.body.entries.length, 2);
  assert.ok(all.body.total > 2);
  assert.ok(all.body.entries[0].id > all.body.entries[1].id, 'newest first');
  assert.ok(all.body.actions.includes('driver.create') && all.body.entities.includes('driver'));
  const page2 = await admin.get('/api/admin/audit?limit=2&offset=2');
  assert.notEqual(page2.body.entries[0].id, all.body.entries[0].id);
  const byAction = await admin.get('/api/admin/audit?action=driver.create');
  assert.ok(byAction.body.entries.length >= 1 && byAction.body.entries.every((e) => e.action === 'driver.create'));
  const byEntity = await admin.get('/api/admin/audit?entity=bus');
  assert.ok(byEntity.body.entries.every((e) => e.entity === 'bus'));
  // wildcard characters in the search are literal, not LIKE patterns
  assert.equal((await admin.get('/api/admin/audit?q=100%25_Driver')).body.total, 1);
  assert.equal((await admin.get('/api/admin/audit?q=%25')).body.total, 1);
  assert.equal((await admin.get(`/api/admin/audit?from=${ymd()}&to=${ymd()}`)).status, 200);
  assert.equal((await admin.get('/api/admin/audit?from=2030-01-02&to=2030-01-01')).status, 400);
  assert.equal((await admin.get('/api/admin/audit?from=bad')).status, 400);
  assert.equal((await admin.get('/api/admin/audit?limit=0')).status, 400);
  assert.equal((await s1.get('/api/admin/audit')).status, 401); // student session is not an admin session
  assert.equal((await new Client(t.base).get('/api/admin/audit')).status, 401);
});

test('reports: route and bus filters narrow the figures', async () => {
  const bus = await t.db.get("SELECT * FROM buses WHERE number='204'");
  const route = await t.db.get('SELECT * FROM routes WHERE id = ?', bus.route_id);
  const other = await t.db.get('SELECT id FROM routes WHERE id != ? LIMIT 1', route.id);
  await futureTrip(t.db, '204', 90);
  const q = `from=${ymd()}&to=${ymd()}`;
  const full = (await admin.get(`/api/admin/reports?${q}`)).body;
  const byRoute = (await admin.get(`/api/admin/reports?${q}&route_id=${route.id}`)).body;
  const byOther = (await admin.get(`/api/admin/reports?${q}&route_id=${other.id}`)).body;
  const byBus = (await admin.get(`/api/admin/reports?${q}&bus_id=${bus.id}`)).body;
  assert.ok(full.summary.trips >= 1);
  assert.ok(byRoute.summary.trips >= 1 && byRoute.summary.trips <= full.summary.trips);
  assert.deepEqual(
    byRoute.routes.map((x) => x.id),
    [route.id],
  );
  assert.deepEqual(
    byBus.buses.map((x) => x.id),
    [bus.id],
  );
  assert.ok(byBus.summary.trips >= 1);
  assert.equal(byRoute.filters.route_id, route.id);
  assert.equal(byOther.routes.length, 1);
  assert.ok(byOther.summary.trips <= full.summary.trips - byRoute.summary.trips + byOther.summary.trips);
  assert.equal((await admin.get(`/api/admin/reports?${q}&route_id=9999`)).status, 404);
  assert.equal((await admin.get(`/api/admin/reports?${q}&bus_id=abc`)).status, 400);
});

test('standard timetable: 3 morning and 4 afternoon slots per route, direction set, trips carry it', async () => {
  const r = await admin.post('/api/admin/schedules/standard', {});
  assert.equal(r.status, 200);
  const rows = (await admin.get('/api/admin/schedules')).body.schedules;
  const times = (dir) => [...new Set(rows.filter((s) => s.direction === dir).map((s) => s.depart_time))].sort();
  assert.deepEqual(times('to_campus'), ['07:15', '08:30', '10:00']);
  assert.deepEqual(times('from_campus'), ['13:30', '15:05', '16:45', '18:15']);
  // every running route follows all 7 slots with all of its buses on each
  const running = await t.db.all(
    "SELECT r.id FROM routes r WHERE r.active = 1 AND EXISTS (SELECT 1 FROM buses b WHERE b.route_id = r.id AND b.status != 'out_of_service')",
  );
  assert.ok(running.length > 0);
  for (const { id } of running) {
    const n = (await t.db.get("SELECT COUNT(*) AS c FROM buses WHERE route_id = ? AND status != 'out_of_service'", id))
      .c;
    const mine = rows.filter((s) => s.route_id === id);
    assert.equal(new Set(mine.map((s) => `${s.direction}${s.depart_time}`)).size, 7);
    assert.equal(mine.length, 7 * n);
  }
  // direction is inferred from the time when not given, and validated when given
  const bus = await t.db.get("SELECT * FROM buses WHERE number='156'");
  const inferred = await admin.post('/api/admin/schedules', {
    route_id: bus.route_id,
    bus_id: bus.id,
    depart_time: '11:45',
    days: ['sun'],
  });
  assert.equal(inferred.body.schedule.direction, 'to_campus');
  assert.equal(
    (
      await admin.post('/api/admin/schedules', {
        route_id: bus.route_id,
        bus_id: bus.id,
        depart_time: '11:50',
        direction: 'sideways',
      })
    ).status,
    400,
  );
  await admin.post('/api/admin/trips/generate', { date: ymd() });
  const trips = (await admin.get(`/api/admin/trips?date=${ymd()}`)).body.trips;
  assert.ok(
    trips
      .filter((x) => x.source === 'schedule')
      .every((x) => x.direction === 'to_campus' || x.direction === 'from_campus'),
  );
});
