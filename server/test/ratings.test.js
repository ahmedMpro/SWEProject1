// M3 RATE: trip ratings (eligibility, validation, one per trip, averages in reports, admin list).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, Client, ADMIN, STUDENT } from './helper.js';

let t, admin, s1, s2, me, other, bus, driver;
const DAY = '2031-04-05';
before(async () => {
  t = await boot();
  admin = await loginAs(t.base, ...ADMIN);
  s1 = await loginAs(t.base, ...STUDENT);
  s2 = await loginAs(t.base, 'student', 'student2@campus.test', 'Student#12345');
  me = await t.db.get("SELECT * FROM users WHERE email = 'student@campus.test'");
  other = await t.db.get("SELECT * FROM users WHERE email = 'student2@campus.test'");
  bus = await t.db.get("SELECT * FROM buses WHERE number = '204'");
  driver = await t.db.get('SELECT * FROM drivers ORDER BY id LIMIT 1');
});
after(async () => {
  await t.close();
});

let hh = 5;
/** A trip on DAY with `tripStatus`, and one reservation for `user` with `resStatus`. Returns the reservation id. */
async function ride(user, tripStatus = 'completed', resStatus = 'completed') {
  const trip = (
    await t.db.run(
      "INSERT INTO trips (bus_id, route_id, driver_id, service_date, scheduled_departure, status, source) VALUES (?,?,?,?,?,?,'manual')",
      bus.id,
      bus.route_id,
      driver.id,
      DAY,
      `${DAY}T${String(hh++).padStart(2, '0')}:00:00.000Z`,
      tripStatus,
    )
  ).id;
  return (
    await t.db.run('INSERT INTO reservations (user_id, trip_id, status) VALUES (?,?,?)', user.id, trip, resStatus)
  ).id;
}

test('only signed-in students can rate; an admin session is not a student session', async () => {
  assert.equal((await new Client(t.base).post('/api/student/ratings', { reservation_id: 1, stars: 5 })).status, 401);
  assert.equal((await admin.post('/api/student/ratings', { reservation_id: 1, stars: 5 })).status, 401);
  assert.equal((await new Client(t.base).get('/api/student/ratings/mine')).status, 401);
});

test('input is validated: stars 1-5 whole number, comment up to 500 characters', async () => {
  const id = await ride(me);
  for (const stars of [0, 6, 2.5, 'five', null]) {
    assert.equal((await s1.post('/api/student/ratings', { reservation_id: id, stars })).status, 400, `stars=${stars}`);
  }
  assert.equal(
    (await s1.post('/api/student/ratings', { reservation_id: id, stars: 4, comment: 'x'.repeat(501) })).status,
    400,
  );
  assert.equal((await s1.post('/api/student/ratings', { stars: 4 })).status, 400);
});

test('a trip can be rated only by a student who rode it to completion', async () => {
  const notYet = await ride(me, 'departed', 'confirmed');
  const cancelled = await ride(me, 'completed', 'cancelled');
  const noShow = await ride(me, 'completed', 'no_show');
  const theirs = await ride(other);
  for (const id of [notYet, cancelled, noShow]) {
    const r = await s1.post('/api/student/ratings', { reservation_id: id, stars: 5 });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'not_eligible');
  }
  assert.equal((await s1.post('/api/student/ratings', { reservation_id: theirs, stars: 5 })).status, 404);
  assert.equal((await s1.post('/api/student/ratings', { reservation_id: 999999, stars: 5 })).status, 404);
});

test('rating a finished trip works once; a second rating is refused', async () => {
  const id = await ride(me);
  const ok = await s1.post('/api/student/ratings', {
    reservation_id: id,
    stars: 4,
    comment: '  Clean bus, polite driver  ',
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.rating.stars, 4);
  assert.equal(ok.body.rating.comment, 'Clean bus, polite driver');
  const again = await s1.post('/api/student/ratings', { reservation_id: id, stars: 1 });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'already_rated');
  const mine = (await s1.get('/api/student/ratings/mine')).body.ratings;
  assert.ok(mine.some((x) => x.reservation_id === id && x.stars === 4));
  // another student's list does not include it
  assert.ok(!(await s2.get('/api/student/ratings/mine')).body.ratings.some((x) => x.reservation_id === id));
});

test('reports show averages per route and per driver, flagged while the sample is small', async () => {
  await s2.post('/api/student/ratings', { reservation_id: await ride(other), stars: 2 });
  const rep = (await admin.get(`/api/admin/reports?from=${DAY}&to=${DAY}`)).body;
  // ratings so far on DAY: 4 (me) and 2 (other)
  assert.equal(rep.ratings.overall.count, 2);
  assert.equal(rep.ratings.overall.avg_stars, 3);
  assert.equal(rep.ratings.overall.small_sample, true);
  assert.equal(rep.ratings.min_sample, 5);
  const route = rep.ratings.routes.find((x) => x.id === bus.route_id);
  assert.deepEqual([route.count, route.avg_stars, route.small_sample], [2, 3, true]);
  const d = rep.ratings.drivers.find((x) => x.id === driver.id);
  assert.deepEqual([d.count, d.avg_stars], [2, 3]);
  // a period with no ratings has no average (null), not zero
  const empty = (await admin.get('/api/admin/reports?from=2030-01-01&to=2030-01-01')).body;
  assert.equal(empty.ratings.overall.count, 0);
  assert.equal(empty.ratings.overall.avg_stars, null);
  assert.deepEqual(empty.ratings.routes, []);
  // enough ratings clears the small-sample flag
  for (const stars of [5, 5, 5]) {
    const u = (
      await t.db.run(
        "INSERT INTO users (role, email, name, password_hash, route_id) VALUES ('student', ?, 'M3 test rater', 'x', ?)",
        `m3-rater-${stars}-${hh}@campus.test`,
        bus.route_id,
      )
    ).id;
    const res = await ride({ id: u });
    const trip = (await t.db.get('SELECT trip_id FROM reservations WHERE id = ?', res)).trip_id;
    await t.db.run(
      'INSERT INTO trip_ratings (trip_id, user_id, reservation_id, stars) VALUES (?,?,?,?)',
      trip,
      u,
      res,
      stars,
    );
  }
  const more = (await admin.get(`/api/admin/reports?from=${DAY}&to=${DAY}`)).body;
  assert.equal(more.ratings.overall.count, 5);
  assert.equal(more.ratings.overall.small_sample, false);
  assert.equal(more.ratings.overall.avg_stars, 4.2);
});

test('admin ratings list: paged, filtered, sorted, admin-only', async () => {
  const all = await admin.get(`/api/admin/ratings?from=${DAY}&to=${DAY}&limit=2`);
  assert.equal(all.status, 200);
  assert.equal(all.body.ratings.length, 2);
  assert.equal(all.body.total, 5);
  const p2 = await admin.get(`/api/admin/ratings?from=${DAY}&to=${DAY}&limit=2&offset=2`);
  assert.notEqual(p2.body.ratings[0].id, all.body.ratings[0].id);
  const low = (await admin.get(`/api/admin/ratings?from=${DAY}&to=${DAY}&sort=lowest`)).body.ratings;
  assert.equal(low[0].stars, 2);
  assert.ok(
    (await admin.get(`/api/admin/ratings?stars=5&from=${DAY}&to=${DAY}`)).body.ratings.every((x) => x.stars === 5),
  );
  const commented = (await admin.get(`/api/admin/ratings?with_comment=1&from=${DAY}&to=${DAY}`)).body;
  assert.equal(commented.total, 1);
  assert.equal(commented.ratings[0].driver_name, driver.name);
  assert.equal((await admin.get('/api/admin/ratings?sort=evil;DROP')).status, 400);
  assert.equal((await admin.get('/api/admin/ratings?limit=1000')).status, 400);
  assert.equal((await admin.get('/api/admin/ratings?from=2031-02-02&to=2031-01-01')).status, 400);
  assert.equal((await s1.get('/api/admin/ratings')).status, 401);
  assert.equal((await new Client(t.base).get('/api/admin/ratings')).status, 401);
});

test('RATE-PROMPT the dashboard offers the latest unrated finished ride of the last 3 days, and nothing once it is rated', async () => {
  const client = await loginAs(t.base, 'student', 'student3@campus.test', 'Student#12345'); // nobody else's rides in the way
  const who = await t.db.get("SELECT * FROM users WHERE email = 'student3@campus.test'");
  const at = async (hoursAgo) => {
    const when = new Date(Date.now() - hoursAgo * 3600e3).toISOString();
    const trip = (
      await t.db.run(
        "INSERT INTO trips (bus_id, route_id, driver_id, service_date, scheduled_departure, completed_at, status, source) VALUES (?,?,?,?,?,?,'completed','manual')",
        bus.id,
        bus.route_id,
        driver.id,
        when.slice(0, 10),
        when,
        when,
      )
    ).id;
    return {
      trip,
      res: (
        await t.db.run("INSERT INTO reservations (user_id, trip_id, status) VALUES (?,?,'completed')", who.id, trip)
      ).id,
    };
  };
  assert.equal((await new Client(t.base).get('/api/student/ratings/prompt')).status, 401);
  await at(24 * 5); // too old to ask about
  assert.deepEqual((await client.get('/api/student/ratings/prompt')).body, { trip: null });
  const older = await at(30);
  const latest = await at(2);
  let p = (await client.get('/api/student/ratings/prompt')).body.trip;
  assert.equal(p.reservation_id, latest.res, 'the most recent ride first');
  assert.equal(p.bus_number, bus.number);
  assert.ok(p.route_code);
  assert.equal((await client.post('/api/student/ratings', { reservation_id: latest.res, stars: 5 })).status, 201);
  p = (await client.get('/api/student/ratings/prompt')).body.trip;
  assert.equal(p.reservation_id, older.res, 'then the next unrated one');
  assert.equal((await client.post('/api/student/ratings', { reservation_id: older.res, stars: 3 })).status, 201);
  assert.deepEqual((await client.get('/api/student/ratings/prompt')).body, { trip: null });
});
