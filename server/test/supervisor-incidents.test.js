// BUS_SUPERVISOR incidents: logging, admin alerts, triage (docs/BUS_SUPERVISOR_PLAN.md §5.2).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, ADMIN, SUPERVISOR, ymd } from './helper.js';

let t, sup, admin;
const bus = (n) => t.db.get('SELECT * FROM buses WHERE number = ?', n);
const trip = async (number) => {
  const b = await bus(number);
  return (
    await t.db.run(
      "INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, status) VALUES (?,?,?,?, 'scheduled')",
      b.id,
      b.route_id,
      ymd(),
      new Date().toISOString(),
    )
  ).id;
};
before(async () => {
  t = await boot();
  sup = await loginAs(t.base, ...SUPERVISOR);
  admin = await loginAs(t.base, ...ADMIN);
});
after(async () => {
  await t.close();
});

test('SUP-INC-01 a low incident is stored without alerting; a critical one alerts each active admin once', async () => {
  const b = await bus('204');
  const low = await sup.post('/api/supervisor/incidents', {
    bus_id: b.id,
    kind: 'cleanliness',
    severity: 'low',
    description: 'Seats need cleaning',
  });
  assert.equal(low.status, 201);
  assert.equal(low.body.notified, 0);
  const crit = await sup.post('/api/supervisor/incidents', {
    bus_id: b.id,
    trip_id: await trip('204'),
    kind: 'accident',
    severity: 'critical',
    description: 'Minor collision at the gate, nobody hurt',
  });
  assert.equal(crit.status, 201);
  const admins = (await t.db.get("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND active = 1")).c;
  assert.equal(crit.body.notified, admins);
  const notes = await t.db.all('SELECT * FROM notifications WHERE dedupe_key = ?', `incident:${crit.body.incident.id}`);
  assert.equal(notes.length, admins, 'one per admin, none for students or the supervisor');
  assert.ok(await t.db.get("SELECT 1 AS x FROM audit_log WHERE action = 'incident.create'"));
  assert.equal((await admin.get('/api/admin/overview')).body.open_incidents, 2);
});

test('SUP-INC-02 out-of-scope bus, mismatched trip and bad values are refused', async () => {
  const mine = await bus('204');
  const theirs = await bus('311');
  assert.equal(
    (await sup.post('/api/supervisor/incidents', { bus_id: theirs.id, kind: 'other', description: 'not mine' })).status,
    403,
  );
  assert.equal(
    (
      await sup.post('/api/supervisor/incidents', {
        bus_id: mine.id,
        trip_id: await trip('207'),
        kind: 'other',
        description: 'wrong trip',
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await sup.post('/api/supervisor/incidents', {
        bus_id: mine.id,
        trip_id: await trip('311'),
        kind: 'other',
        description: 'hidden trip',
      })
    ).status,
    404,
  );
  assert.equal(
    (await sup.post('/api/supervisor/incidents', { bus_id: mine.id, kind: 'fire', description: 'bad kind' })).status,
    400,
  );
  assert.equal(
    (
      await sup.post('/api/supervisor/incidents', {
        bus_id: mine.id,
        kind: 'other',
        severity: 'extreme',
        description: 'bad severity',
      })
    ).status,
    400,
  );
});

test('SUP-INC-03 admin acknowledges then resolves; the supervisor sees it and is notified', async () => {
  const list = await admin.get('/api/admin/incidents?status=open');
  assert.equal(list.status, 200);
  const id = list.body.incidents[0].id;
  assert.equal(list.body.incidents[0].severity, 'critical', 'priority sort puts the critical one first');
  assert.equal(
    (await admin.patch(`/api/admin/incidents/${id}`, { status: 'acknowledged' })).body.incident.status,
    'acknowledged',
  );
  assert.equal((await admin.patch(`/api/admin/incidents/${id}`, { status: 'acknowledged' })).status, 409);
  const done = await admin.patch(`/api/admin/incidents/${id}`, {
    status: 'resolved',
    admin_note: 'Insurance informed',
  });
  assert.equal(done.body.incident.status, 'resolved');
  assert.equal(done.body.incident.admin_note, 'Insurance informed');
  const mine = await sup.get('/api/supervisor/incidents');
  assert.equal(mine.body.incidents.find((x) => x.id === id).status, 'resolved');
  assert.equal(mine.body.open, 1);
  const n = await sup.get('/api/supervisor/notifications');
  assert.ok(n.body.notifications.some((x) => x.dedupe_key === `incident:${id}:resolved`));
});

test('SUP-INC-04 an SOS on a supervised bus also reaches its supervisor', async () => {
  const { createAlert } = await import('../src/services/sos.js');
  const b = await bus('204');
  await t.db.run("UPDATE trips SET status = 'completed' WHERE bus_id = ? AND status IN ('preparing','departed')", b.id);
  const tid = (
    await t.db.run(
      "INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, status) VALUES (?,?,?,?, 'departed')",
      b.id,
      b.route_id,
      ymd(),
      new Date().toISOString(),
    )
  ).id;
  const student = await t.db.get("SELECT * FROM users WHERE role = 'student' LIMIT 1");
  const out = await createAlert(t.db, student, tid);
  const supId = (await t.db.get("SELECT id FROM users WHERE role = 'supervisor'")).id;
  assert.ok(
    await t.db.get(
      'SELECT 1 AS x FROM notifications WHERE user_id = ? AND dedupe_key = ?',
      supId,
      `sos:${out.alert.id}:supervisor`,
    ),
  );
});
