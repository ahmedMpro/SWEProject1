// M3 LF: lost and found (student reports, admin match/close/reopen, audit on every admin action, paging).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT } from './helper.js';

let t, admin, s1, s2, bus;
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  s1 = await loginAs(t.base, ...STUDENT);
  s2 = await loginAs(t.base, 'student', 'student2@campus.test', 'Student#12345');
  bus = await t.db.get("SELECT * FROM buses WHERE number = '204'");
});
after(async () => {
  await t.close();
});

const audits = async (action, id) =>
  (await t.db.get('SELECT COUNT(*) AS c FROM audit_log WHERE action = ? AND entity_id = ?', action, id)).c;

test('only signed-in students report; only admins manage', async () => {
  const anon = new Client(t.base);
  assert.equal((await anon.get('/api/student/lost-found')).status, 401);
  assert.equal(
    (await anon.post('/api/student/lost-found', { type: 'lost', description: 'Blue umbrella' })).status,
    401,
  );
  assert.equal(
    (await admin.post('/api/student/lost-found', { type: 'lost', description: 'Blue umbrella' })).status,
    401,
  );
  assert.equal((await anon.get('/api/admin/lost-found')).status, 401);
  assert.equal((await s1.get('/api/admin/lost-found')).status, 401);
  assert.equal((await s1.post('/api/admin/lost-found/1/match', { with_id: 2 })).status, 401);
  assert.equal((await s1.patch('/api/admin/lost-found/1', { status: 'closed' })).status, 401);
  // CSRF header is required for writes
  assert.equal(
    (await s1.post('/api/student/lost-found', { type: 'lost', description: 'Blue umbrella' }, { csrf: false })).status,
    403,
  );
});

test('student report is validated', async () => {
  assert.equal(
    (await s1.post('/api/student/lost-found', { type: 'stolen', description: 'Blue umbrella' })).status,
    400,
  );
  assert.equal((await s1.post('/api/student/lost-found', { type: 'lost', description: 'ab' })).status, 400);
  assert.equal((await s1.post('/api/student/lost-found', { type: 'lost', description: 'x'.repeat(501) })).status, 400);
  assert.equal(
    (await s1.post('/api/student/lost-found', { type: 'lost', description: 'Blue umbrella', bus_id: 999999 })).status,
    404,
  );
  assert.equal(
    (await s1.post('/api/student/lost-found', { type: 'lost', description: 'Blue umbrella', trip_id: 999999 })).status,
    404,
  );
});

test('Lost and Found attachments enforce type and 5 MB limits and are private to the reporter and admins', async () => {
  const maxBytes = 5 * 1024 * 1024;
  const png = Buffer.alloc(maxBytes);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  const report = await s1.post('/api/student/lost-found', {
    type: 'lost',
    description: 'Wallet with a red stripe',
    attachment_media_type: 'image/png',
    attachment_base64: png.toString('base64'),
  });
  assert.equal(report.status, 201);
  assert.equal(report.body.item.has_attachment, true);

  const headers = (client) => ({
    Cookie: Object.entries(client.jar)
      .map(([k, v]) => `${k}=${v}`)
      .join('; '),
    'X-CSRF': '1',
  });
  const downloadUrl = `${t.base}/api/student/lost-found/${report.body.item.id}/attachment`;
  const downloaded = await fetch(downloadUrl, { headers: headers(s1) });
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get('content-type'), 'image/png');
  assert.match(downloaded.headers.get('content-disposition'), /attachment; filename="lost-found-\d+\.png"/);
  assert.equal(downloaded.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);
  assert.equal((await s2.get(`/api/student/lost-found/${report.body.item.id}/attachment`)).status, 404);
  const adminDownload = await fetch(`${t.base}/api/admin/lost-found/${report.body.item.id}/attachment`, {
    headers: headers(admin),
  });
  assert.equal(adminDownload.status, 200);
  assert.equal(
    (await admin.get('/api/admin/lost-found')).body.items.find((x) => x.id === report.body.item.id).has_attachment,
    true,
  );

  const mismatch = await s1.post('/api/student/lost-found', {
    type: 'lost',
    description: 'A green notebook',
    attachment_media_type: 'image/jpeg',
    attachment_base64: Buffer.from('%PDF-1.7').toString('base64'),
  });
  assert.equal(mismatch.status, 400);
  const oversized = Buffer.alloc(maxBytes + 1);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(oversized);
  const tooLarge = await s1.post('/api/student/lost-found', {
    type: 'lost',
    description: 'A yellow notebook',
    attachment_media_type: 'image/png',
    attachment_base64: oversized.toString('base64'),
  });
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.body.error, 'The file is larger than 5 MB');
});

test('a trip fills in its bus, and a mismatched bus is refused', async () => {
  const other = await t.db.get('SELECT id FROM buses WHERE id <> ? LIMIT 1', bus.id);
  const trip = (
    await t.db.run(
      "INSERT INTO trips (bus_id, route_id, service_date, scheduled_departure, status, source) VALUES (?,?,(now() AT TIME ZONE 'Africa/Cairo')::date,now(),'completed','manual')",
      bus.id,
      bus.route_id,
    )
  ).id;
  const ok = await s1.post('/api/student/lost-found', {
    type: 'lost',
    description: 'Black wallet with ID',
    trip_id: trip,
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.item.bus_id, bus.id);
  assert.equal(ok.body.item.status, 'open');
  assert.equal(
    (
      await s1.post('/api/student/lost-found', {
        type: 'lost',
        description: 'Black wallet with ID',
        trip_id: trip,
        bus_id: other.id,
      })
    ).status,
    400,
  );
  const opts = (await s1.get('/api/student/lost-found/options')).body;
  assert.ok(opts.buses.some((b) => b.id === bus.id));
});

test('students see only their own reports and can close them', async () => {
  const mine = (await s1.post('/api/student/lost-found', { type: 'lost', description: 'Grey headphones' })).body.item;
  const theirs = (
    await s2.post('/api/student/lost-found', {
      type: 'found',
      description: 'Grey headphones on seat 3',
      bus_id: bus.id,
    })
  ).body.item;
  const list1 = (await s1.get('/api/student/lost-found')).body.items;
  assert.ok(list1.some((x) => x.id === mine.id));
  assert.ok(!list1.some((x) => x.id === theirs.id));
  assert.equal((await s1.patch(`/api/student/lost-found/${theirs.id}/close`)).status, 404);
  assert.equal((await s1.patch(`/api/student/lost-found/${mine.id}/close`)).status, 200);
  assert.equal((await s1.patch(`/api/student/lost-found/${mine.id}/close`)).status, 409);
});

test('admin matches a lost report with a found one; wrong pairs are refused; every action is audited', async () => {
  const lost = (await s1.post('/api/student/lost-found', { type: 'lost', description: 'Red water bottle' })).body.item;
  const found = (
    await s2.post('/api/student/lost-found', { type: 'found', description: 'Red bottle under a seat', bus_id: bus.id })
  ).body.item;
  const lost2 = (await s2.post('/api/student/lost-found', { type: 'lost', description: 'Calculator' })).body.item;
  assert.equal((await admin.post(`/api/admin/lost-found/${lost.id}/match`, { with_id: lost2.id })).status, 400); // same type
  assert.equal((await admin.post(`/api/admin/lost-found/${lost.id}/match`, { with_id: lost.id })).status, 400);
  assert.equal((await admin.post(`/api/admin/lost-found/${lost.id}/match`, { with_id: 999999 })).status, 404);
  const m = await admin.post(`/api/admin/lost-found/${found.id}/match`, {
    with_id: lost.id,
    admin_note: 'At the office, desk 2',
  });
  assert.equal(m.status, 200);
  const both = await t.db.all(
    'SELECT id, status, matched_with, admin_note FROM lost_found WHERE id IN (?, ?) ORDER BY id',
    lost.id,
    found.id,
  );
  assert.deepEqual(
    both.map((x) => [x.status, x.matched_with]),
    [
      ['matched', found.id],
      ['matched', lost.id],
    ],
  );
  assert.ok(both.every((x) => x.admin_note === 'At the office, desk 2'));
  assert.equal(await audits('lostfound.match', found.id), 1);
  // already matched -> refused
  assert.equal((await admin.post(`/api/admin/lost-found/${lost2.id}/match`, { with_id: found.id })).status, 409);
  // the student sees the match on their own list
  assert.equal((await s1.get('/api/student/lost-found')).body.items.find((x) => x.id === lost.id).status, 'matched');

  // reopening one side undoes the match on both sides
  assert.equal((await admin.patch(`/api/admin/lost-found/${lost.id}`, { status: 'open' })).status, 200);
  const undone = await t.db.all('SELECT status, matched_with FROM lost_found WHERE id IN (?, ?)', lost.id, found.id);
  assert.ok(undone.every((x) => x.status === 'open' && x.matched_with === null));
  assert.equal(await audits('lostfound.reopen', lost.id), 1);

  // close with a note
  const c = await admin.patch(`/api/admin/lost-found/${found.id}`, { status: 'closed', admin_note: 'Handed to owner' });
  assert.equal(c.status, 200);
  assert.equal(c.body.item.status, 'closed');
  assert.equal(await audits('lostfound.close', found.id), 1);
  assert.equal(
    (await admin.patch(`/api/admin/lost-found/${found.id}`, { admin_note: 'Owner signed the log' })).status,
    200,
  );
  assert.equal(await audits('lostfound.note', found.id), 1);
  assert.equal((await admin.patch(`/api/admin/lost-found/${found.id}`, { status: 'matched' })).status, 400);
  assert.equal((await admin.patch(`/api/admin/lost-found/${found.id}`, {})).status, 400);
  assert.equal((await admin.patch('/api/admin/lost-found/999999', { status: 'closed' })).status, 404);
});

test('two admins matching the same found item at once: exactly one wins', async () => {
  const found = (await s2.post('/api/student/lost-found', { type: 'found', description: 'Keys with a blue tag' })).body
    .item;
  const a = (await s1.post('/api/student/lost-found', { type: 'lost', description: 'Keys, blue tag' })).body.item;
  const b = (await s2.post('/api/student/lost-found', { type: 'lost', description: 'My keys' })).body.item;
  const res = await Promise.all([
    admin.post(`/api/admin/lost-found/${found.id}/match`, { with_id: a.id }),
    admin.post(`/api/admin/lost-found/${found.id}/match`, { with_id: b.id }),
  ]);
  assert.deepEqual(res.map((x) => x.status).sort(), [200, 409]);
  assert.equal(
    (await t.db.get("SELECT COUNT(*) AS c FROM lost_found WHERE status = 'matched' AND id IN (?, ?)", a.id, b.id)).c,
    1,
  );
});

test('admin list: paged with total, filtered, searched, sorted', async () => {
  const p1 = await admin.get('/api/admin/lost-found?limit=3');
  assert.equal(p1.status, 200);
  assert.equal(p1.body.items.length, 3);
  assert.ok(p1.body.total > 3);
  assert.ok(p1.body.items[0].id > p1.body.items[1].id, 'newest first');
  const p2 = await admin.get('/api/admin/lost-found?limit=3&offset=3');
  assert.ok(!p2.body.items.some((x) => p1.body.items.some((y) => y.id === x.id)));
  assert.ok((await admin.get('/api/admin/lost-found?type=found')).body.items.every((x) => x.type === 'found'));
  assert.ok((await admin.get('/api/admin/lost-found?status=closed')).body.items.every((x) => x.status === 'closed'));
  const hit = (await admin.get('/api/admin/lost-found?q=BOTTLE')).body; // case-insensitive
  assert.ok(hit.total >= 1 && hit.items.every((x) => /bottle/i.test(x.description)));
  assert.equal((await admin.get('/api/admin/lost-found?q=100%25')).body.total, 0); // % is literal
  assert.ok(
    (await admin.get('/api/admin/lost-found?q=student2')).body.items.every(
      (x) => x.reporter_email === 'student2@campus.test',
    ),
  );
  const old = (await admin.get('/api/admin/lost-found?sort=oldest&limit=1')).body.items[0];
  assert.ok(old.id < p1.body.items[0].id);
  assert.equal((await admin.get('/api/admin/lost-found?sort=1;DROP')).status, 400);
  assert.equal((await admin.get('/api/admin/lost-found?type=x')).status, 400);
});

test('a student cannot flood the office with open reports', async () => {
  const c = await loginAs(t.base, 'student', 'student3@campus.test', 'Student#12345');
  for (let i = 0; i < 10; i++)
    assert.equal(
      (await c.post('/api/student/lost-found', { type: 'lost', description: `M3 test item ${i}` })).status,
      201,
    );
  const r = await c.post('/api/student/lost-found', { type: 'lost', description: 'M3 test item 11' });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'too_many');
});
