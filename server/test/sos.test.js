import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT, ymd } from './helper.js';

let t, s, a;
before(async () => {
  t = await boot();
  s = await loginAs(t.base, ...STUDENT);
  a = await loginAs(t.base, ...ADMIN);
});
after(async () => {
  await t.close();
});

// Fixtures are written with SQL so these tests do not depend on another member's trip service.
const bus = async (number) => t.db.get('SELECT * FROM buses WHERE number = ?', number);
const trip = async (number, status = 'departed') => {
  const b = await bus(number);
  // a bus runs one trip at a time (migration 410): the previous open trip of this bus has arrived before a new one opens
  if (['preparing', 'departed'].includes(status)) {
    await t.db.run(
      "UPDATE trips SET status = 'completed', completed_at = now() WHERE bus_id = ? AND status IN ('preparing','departed')",
      b.id,
    );
  }
  return (
    await t.db.run(
      'INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, status) VALUES (?,?,?,?,?)',
      b.id,
      b.route_id,
      ymd(),
      new Date().toISOString(),
      status,
    )
  ).id;
};
const fix = async (number, ageSec = 20) => {
  const b = await bus(number);
  await t.db.run('DELETE FROM bus_positions WHERE bus_id = ?', b.id);
  await t.db.run(
    "INSERT INTO bus_positions (bus_id, lat, lng, ts, source) VALUES (?,?,?,?,'device')",
    b.id,
    30.0444,
    31.2357,
    new Date(Date.now() - ageSec * 1000).toISOString(),
  );
};
const noFix = async (number) => t.db.run('DELETE FROM bus_positions WHERE bus_id = ?', (await bus(number)).id);
const reset = async () => {
  await t.db.run('DELETE FROM sos_alerts');
  await t.db.run("DELETE FROM notifications WHERE kind = 'urgent'");
};
const audits = async (action) => {
  for (let i = 0; i < 20; i++) {
    // audit() belongs to M3; once it is async this is immediate
    const rows = await t.db.all('SELECT * FROM audit_log WHERE action = ?', action);
    if (rows.length) return rows;
    await new Promise((r) => setTimeout(r, 50));
  }
  return [];
};

test('SOS-01 auth: students raise alerts, only admins list or change them', async () => {
  const id = await trip('204');
  assert.equal((await new Client(t.base).post('/api/sos', { trip_id: id })).status, 401);
  assert.equal((await new Client(t.base).get('/api/sos')).status, 401);
  assert.equal((await s.get('/api/sos')).status, 401, 'a student session is not an admin session');
  assert.equal(
    (await a.post('/api/sos', { trip_id: id })).status,
    401,
    'an admin session cannot raise a student alert',
  );
  assert.equal((await s.patch('/api/sos/1', { status: 'resolved' })).status, 401);
});

test('SOS-02 validation: trip required, must exist and be running', async () => {
  await reset();
  assert.equal((await s.post('/api/sos', {})).status, 400);
  assert.equal((await s.post('/api/sos', { trip_id: 999999 })).status, 404);
  const waiting = await trip('204', 'scheduled');
  const r = await s.post('/api/sos', { trip_id: waiting });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'trip_not_running');
  assert.equal((await t.db.get('SELECT COUNT(*) AS c FROM sos_alerts')).c, 0);
});

test('SOS-03 an alert carries the last GPS fix with its age, reaches every admin, and is audited', async () => {
  await reset();
  await fix('204', 20);
  const id = await trip('204');
  const r = await s.post('/api/sos', { trip_id: id });
  assert.equal(r.status, 201);
  assert.equal(r.body.alert.status, 'new');
  assert.equal(r.body.alert.trip_id, id);
  assert.equal(r.body.alert.position.lat, 30.0444);
  assert.ok(
    r.body.alert.position.age_seconds >= 19 && r.body.alert.position.age_seconds < 60,
    'the fix keeps its own age',
  );
  assert.ok(r.body.notified >= 1);

  const admins = await t.db.get("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND active = 1");
  const notes = await t.db.all(
    "SELECT * FROM notifications WHERE kind = 'urgent' AND dedupe_key = ?",
    `sos:${r.body.alert.id}`,
  );
  assert.equal(notes.length, admins.c);
  assert.match(notes[0].title, /^SOS: bus 204/);
  assert.match(notes[0].body, /Last known position 30\.04440, 31\.23570/);

  const log = await audits('sos.create');
  assert.equal(log.length, 1);
  assert.equal(log[0].entity_id, r.body.alert.id);

  const list = await a.get('/api/sos');
  assert.equal(list.status, 200);
  assert.equal(list.body.counts.new, 1);
  assert.equal(list.body.alerts[0].user_name, 'Salma Ibrahim');
  assert.equal(list.body.alerts[0].bus_number, '204');
});

test('SOS-04 no GPS fix: the position is unknown, never a guess', async () => {
  await reset();
  await noFix('207');
  const id = await trip('207');
  const r = await s.post('/api/sos', { trip_id: id });
  assert.equal(r.status, 201);
  assert.equal(r.body.alert.position, null);
  const row = await t.db.get('SELECT lat, lng, fix_ts FROM sos_alerts WHERE id = ?', r.body.alert.id);
  assert.deepEqual([row.lat, row.lng, row.fix_ts], [null, null, null]);
  const note = await t.db.get('SELECT body FROM notifications WHERE dedupe_key = ?', `sos:${r.body.alert.id}`);
  assert.match(note.body, /Last position unknown/);
  assert.doesNotMatch(note.body, /\d\d\.\d{5}/, 'no coordinates are shown');
});

test('SOS-05 admin acknowledges then resolves; each step is audited and the student is told', async () => {
  await reset();
  await fix('204');
  const id = await trip('204');
  const {
    body: { alert },
  } = await s.post('/api/sos', { trip_id: id });
  assert.equal((await a.patch(`/api/sos/${alert.id}`, { status: 'bogus' })).status, 400);
  assert.equal((await a.patch('/api/sos/999999', { status: 'resolved' })).status, 404);

  const ack = await a.patch(`/api/sos/${alert.id}`, { status: 'acknowledged' });
  assert.equal(ack.status, 200);
  assert.equal(ack.body.alert.status, 'acknowledged');
  assert.equal(ack.body.alert.acknowledged_by_name, 'Transport Admin');
  assert.equal(
    (await a.patch(`/api/sos/${alert.id}`, { status: 'acknowledged' })).status,
    409,
    'cannot acknowledge twice',
  );
  assert.equal((await audits('sos.acknowledge')).length, 1);
  const mine = await s.get('/api/sos/mine');
  assert.equal(mine.body.alert.status, 'acknowledged');
  assert.ok(
    await t.db.get('SELECT 1 AS x FROM notifications WHERE dedupe_key = ?', `sos:${alert.id}:ack`),
    'student is told an admin has seen it',
  );

  const done = await a.patch(`/api/sos/${alert.id}`, { status: 'resolved' });
  assert.equal(done.body.alert.status, 'resolved');
  assert.equal((await a.patch(`/api/sos/${alert.id}`, { status: 'resolved' })).status, 409);
  assert.equal((await audits('sos.resolve')).length, 1);
  assert.equal((await a.get('/api/sos?status=new')).body.alerts.length, 0);
  assert.equal((await a.get('/api/sos?status=nonsense')).status, 400);
});

test('SOS-06 pressing twice for the same trip does not create a second alert', async () => {
  await reset();
  const id = await trip('204');
  const first = await s.post('/api/sos', { trip_id: id });
  const again = await s.post('/api/sos', { trip_id: id });
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.alert.id, first.body.alert.id);
  assert.equal((await t.db.get('SELECT COUNT(*) AS c FROM sos_alerts')).c, 1);
});

test('SOS-07 per-user rate limit, with a message that points to campus security', async () => {
  await reset();
  for (let i = 0; i < 3; i++) assert.equal((await s.post('/api/sos', { trip_id: await trip('204') })).status, 201);
  const blocked = await s.post('/api/sos', { trip_id: await trip('204') });
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error, /campus security/);
  // another student is not affected
  const other = await loginAs(t.base, 'student', 'student2@campus.test', 'Student#12345');
  assert.equal((await other.post('/api/sos', { trip_id: await trip('204') })).status, 201);
});
