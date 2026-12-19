// MIU QA dataset: real Greater-Cairo pickup points (from OpenStreetMap), 8 routes to Misr International University, drivers,
// buses, 122 students, 3 admins, timetables, simulated tracking history and operational records for testing.
//
//   npm run seed:miu                 add the dataset (safe to run again: anything already there is skipped)
//   npm run seed:miu -- --dry-run    do everything inside a transaction, print the summary, then roll back
//
// Rules this file follows:
//  * It only ADDS rows. It never deletes, and the only existing row it may change is the dev placeholder campus from seed.js
//    (moved to MIU's real coordinates, logged in audit_log with the old values).
//  * It refuses to run with NODE_ENV=production (it creates accounts with known development passwords).
//  * Simulated data is labelled the way the app already labels it: sim_tracks.source='simulated', past trips source='demo',
//    stop_passages source='demo', bus_positions source='demo'. Nothing is written to gps_fixes (real device history, which has
//    no source column to mark a fix as simulated).
//  * Emails use the reserved .test domain so no message can ever reach a real inbox.
import { hashPassword } from '../services/auth.js';
import { routeGeometry } from '../services/transit.js';
import { buildTrack, trackTimeAt, SIM } from '../services/simdata.js';
import { localToIso, ymd, dayKey } from '../util.js';
import {
  MIU_CAMPUS,
  PLACEHOLDER_CAMPUS,
  ROUTES,
  REVIEW,
  DRIVERS,
  INACTIVE_DRIVER,
  BUSES,
  STUDENTS_PER_ROUTE,
  UNASSIGNED_STUDENTS,
  INACTIVE_STUDENTS,
  ADMINS,
  MALE_FIRST,
  FEMALE_FIRST,
  FATHER,
  FAMILY,
  TO_CAMPUS,
  FROM_CAMPUS,
  DAYS,
} from './seed-miu-data.js';

export const SEED_TAG = 'seed:miu:v1';
const HISTORY_SERVICE_DAYS = 10; // past Sun–Thu days with completed (simulated) trips
const UPCOMING_SERVICE_DAYS = 3; // future Sun–Thu days that get trips and reservations

/** Deterministic PRNG so every database gets the same dataset. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const slug = (s) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z ]/g, '')
    .trim()
    .replace(/\s+/g, '.');

/** 122 unique Egyptian three-part names (first, father, family), alternating male/female, with student numbers by intake year. */
export function buildStudents() {
  const rnd = rng(2026);
  const total = Object.values(STUDENTS_PER_ROUTE).reduce((a, b) => a + b, 0) + UNASSIGNED_STUDENTS;
  const seen = new Set();
  const out = [];
  const serial = { 2022: 0, 2023: 0, 2024: 0, 2025: 0 };
  while (out.length < total) {
    const female = out.length % 2 === 1;
    const first = (female ? FEMALE_FIRST : MALE_FIRST)[Math.floor(rnd() * (female ? FEMALE_FIRST : MALE_FIRST).length)];
    const father = FATHER[Math.floor(rnd() * FATHER.length)];
    const family = FAMILY[Math.floor(rnd() * FAMILY.length)];
    if (first === father) continue;
    const name = `${first} ${father} ${family}`;
    if (seen.has(name)) continue;
    seen.add(name);
    const year = [2022, 2023, 2024, 2025][out.length % 4];
    const studentNo = `${year}${String(++serial[year] + 100).padStart(4, '0')}`; // e.g. 20230117
    const email = `${slug(first)}.${slug(family)}.${studentNo}@students.miu.test`;
    out.push({ name, email, studentNo, walk: 3 + Math.floor(rnd() * 9) });
  }
  return out;
}

/**
 * Add the MIU dataset. Runs in one transaction; returns a summary object. Every step skips what is already present,
 * so running it twice adds nothing the second time.
 */
export async function seedMiu(db, { now = new Date(), log = console.log, passwords } = {}) {
  const pw = passwords ?? {};
  const S = { campus: 'unchanged', added: {}, skipped: {}, review: REVIEW };
  const add = (k, n = 1) => {
    S.added[k] = (S.added[k] ?? 0) + n;
  };
  const skip = (k, n = 1) => {
    S.skipped[k] = (S.skipped[k] ?? 0) + n;
  };

  await db.tx(async () => {
    // ---------- campus ----------
    const campus = await db.get('SELECT * FROM stops WHERE is_campus = 1 ORDER BY id LIMIT 1');
    if (!campus) {
      await db.run(
        'INSERT INTO stops (name, lat, lng, area, is_campus) VALUES (?,?,?,?,1)',
        MIU_CAMPUS.name,
        MIU_CAMPUS.lat,
        MIU_CAMPUS.lng,
        MIU_CAMPUS.area,
      );
      S.campus = 'created at MIU';
    } else if (
      campus.name === PLACEHOLDER_CAMPUS.name &&
      Math.abs(campus.lat - PLACEHOLDER_CAMPUS.lat) < 1e-9 &&
      Math.abs(campus.lng - PLACEHOLDER_CAMPUS.lng) < 1e-9
    ) {
      await db.run(
        'UPDATE stops SET name = ?, lat = ?, lng = ?, area = ? WHERE id = ?',
        MIU_CAMPUS.name,
        MIU_CAMPUS.lat,
        MIU_CAMPUS.lng,
        MIU_CAMPUS.area,
        campus.id,
      );
      await db.run(
        'INSERT INTO audit_log (actor_name, action, entity, entity_id, detail) VALUES (?,?,?,?,?)',
        'seed',
        'stop.update',
        'stop',
        campus.id,
        `${SEED_TAG}: dev placeholder campus moved to MIU (${MIU_CAMPUS.osm}). Old: "${campus.name}" ${campus.lat},${campus.lng}`,
      );
      S.campus = `placeholder campus (stop ${campus.id}) moved to MIU`;
    } else if (campus.name === MIU_CAMPUS.name) {
      S.campus = 'already MIU';
    } else {
      S.campus = `left as "${campus.name}" (${campus.lat}, ${campus.lng}): not the dev placeholder, so not changed. Routes will end there.`;
      log(`WARNING: campus stop is "${campus.name}", not MIU. It was not changed.`);
    }

    // ---------- stops, routes, route_stops ----------
    const routeId = {};
    const stopId = {};
    for (const r of ROUTES) {
      for (const [name, lat, lng] of r.stops) {
        const ex = await db.get('SELECT id FROM stops WHERE name = ? AND is_campus = 0', name);
        if (ex) {
          stopId[name] = ex.id;
          skip('stops');
          continue;
        }
        stopId[name] = (
          await db.run('INSERT INTO stops (name, lat, lng, area) VALUES (?,?,?,?)', name, lat, lng, r.area)
        ).id;
        add('stops');
      }
      const ex = await db.get('SELECT id FROM routes WHERE code = ?', r.code);
      if (ex) {
        routeId[r.code] = ex.id;
        skip('routes');
      } else {
        routeId[r.code] = (
          await db.run(
            'INSERT INTO routes (code, name, area, active, avg_speed_kmh) VALUES (?,?,?,1,?)',
            r.code,
            r.name,
            r.area,
            r.avgKmh,
          )
        ).id;
        add('routes');
      }
      const has = (await db.get('SELECT COUNT(*) AS c FROM route_stops WHERE route_id = ?', routeId[r.code])).c;
      if (has) {
        skip('route_stops', has);
        continue;
      }
      const nearestFirst = [...r.stops].reverse(); // seq 1 = nearest campus (see seed-miu-data.js)
      for (const [i, [name]] of nearestFirst.entries()) {
        await db.run(
          'INSERT INTO route_stops (route_id, stop_id, seq) VALUES (?,?,?)',
          routeId[r.code],
          stopId[name],
          i + 1,
        );
        add('route_stops');
      }
    }

    // ---------- drivers + their logins ----------
    const driverId = {};
    const driverHash = hashPassword(pw.driver);
    for (const [name, phone, lic, username] of DRIVERS) {
      const ex = await db.get('SELECT id FROM drivers WHERE license_no = ?', lic);
      if (ex) {
        driverId[lic] = ex.id;
        skip('drivers');
      } else {
        driverId[lic] = (
          await db.run(
            'INSERT INTO drivers (name, phone, license_no, active) VALUES (?,?,?,?)',
            name,
            phone,
            lic,
            lic === INACTIVE_DRIVER ? 0 : 1,
          )
        ).id;
        add('drivers');
      }
      const owner = await db.get('SELECT id FROM drivers WHERE lower(username) = ?', username);
      if (owner) {
        if (owner.id !== driverId[lic])
          log(`WARNING: driver username ${username} belongs to another driver; no login created.`);
        skip('driver_logins');
        continue;
      }
      const r = await db.run(
        'UPDATE drivers SET username = ?, password_hash = ?, login_created_at = now(), login_updated_at = now() WHERE id = ? AND password_hash IS NULL',
        username,
        driverHash,
        driverId[lic],
      );
      r.changes ? add('driver_logins') : skip('driver_logins');
    }

    // ---------- buses ----------
    const busId = {};
    for (const [number, plate, cap, rc, lic, status, note] of BUSES) {
      const ex = await db.get('SELECT id FROM buses WHERE number = ?', number);
      if (ex) {
        busId[number] = ex.id;
        skip('buses');
        continue;
      }
      busId[number] = (
        await db.run(
          'INSERT INTO buses (number, plate, capacity, driver_id, route_id, status, status_note) VALUES (?,?,?,?,?,?,?)',
          number,
          plate,
          cap,
          lic ? driverId[lic] : null,
          rc ? routeId[rc] : null,
          status,
          note,
        )
      ).id;
      add('buses');
    }

    // ---------- accounts ----------
    const adminHash = hashPassword(pw.admin);
    const studentHash = hashPassword(pw.student);
    const adminId = [];
    for (const [email, name] of ADMINS) {
      const ex = await db.get('SELECT id FROM users WHERE email = ?', email);
      if (ex) {
        adminId.push(ex.id);
        skip('admins');
        continue;
      }
      adminId.push(
        (
          await db.run(
            "INSERT INTO users (role, email, name, password_hash, lang) VALUES ('admin',?,?,?, 'en')",
            email,
            name,
            adminHash,
          )
        ).id,
      );
      add('admins');
    }
    const people = buildStudents();
    const routeOrder = Object.entries(STUDENTS_PER_ROUTE).flatMap(([code, n]) => Array(n).fill(code));
    const inactiveAt = new Set([5, 37, 61, 90]); // spread over different routes
    const rnd = rng(17);
    const students = []; // { id, route, stop, active }
    for (const [i, p] of people.entries()) {
      const code = routeOrder[i] ?? null;
      const r = code ? ROUTES.find((x) => x.code === code) : null;
      const stopName = r ? r.stops[Math.floor(rnd() * r.stops.length)][0] : null;
      const active = inactiveAt.has(i) && code ? 0 : 1;
      const ex = await db.get('SELECT id, route_id, stop_id, active FROM users WHERE email = ?', p.email);
      if (ex) {
        students.push({ id: ex.id, route: ex.route_id, stop: ex.stop_id, active: ex.active, code });
        skip('students');
        continue;
      }
      const id = (
        await db.run(
          `INSERT INTO users (role, email, name, password_hash, active, student_no, route_id, stop_id, walk_minutes, lang, notif_eta, notif_departure, notif_updates)
         VALUES ('student',?,?,?,?,?,?,?,?,?,?,1,1)`,
          p.email,
          p.name,
          studentHash,
          active,
          p.studentNo,
          code ? routeId[code] : null,
          stopName ? stopId[stopName] : null,
          p.walk,
          i % 3 === 0 ? 'en' : 'ar',
          i % 7 === 0 ? 0 : 1,
        )
      ).id;
      students.push({ id, route: code ? routeId[code] : null, stop: stopName ? stopId[stopName] : null, active, code });
      add('students');
    }
    S.inactiveStudents = INACTIVE_STUDENTS;

    // ---------- weekly timetable for the MIU routes (only adds; never runs applyStandardTimetable, which deletes all) ----------
    const miuRouteIds = Object.values(routeId);
    const runningBuses = await db.all(
      `SELECT b.* FROM buses b JOIN routes r ON r.id = b.route_id WHERE r.id = ANY(?::int[]) AND r.active = 1 AND b.status != 'out_of_service' ORDER BY b.route_id, b.id`,
      miuRouteIds,
    );
    for (const b of runningBuses) {
      for (const [direction, times] of [
        ['to_campus', TO_CAMPUS],
        ['from_campus', FROM_CAMPUS],
      ]) {
        for (const t of times) {
          const ex = await db.get(
            'SELECT id FROM schedules WHERE route_id = ? AND bus_id = ? AND depart_time = ? AND direction = ?',
            b.route_id,
            b.id,
            t,
            direction,
          );
          if (ex) {
            skip('schedules');
            continue;
          }
          await db.run(
            'INSERT INTO schedules (route_id, bus_id, driver_id, depart_time, direction, days) VALUES (?,?,?,?,?,?)',
            b.route_id,
            b.id,
            b.driver_id,
            t,
            direction,
            DAYS,
          );
          add('schedules');
        }
      }
    }

    // ---------- simulated recorded tracks (what past trips are built from) ----------
    const tracks = new Map(); // `${routeId}|${direction}|${label}` -> { points, geom, avg }
    let seed = 501;
    for (const code of Object.keys(routeId)) {
      const rid = routeId[code];
      const route = await db.get('SELECT * FROM routes WHERE id = ?', rid);
      const stored = (await db.get('SELECT COUNT(*) AS c FROM sim_tracks WHERE route_id = ?', rid)).c;
      for (const direction of [null, 'from_campus', 'to_campus']) {
        const geom = await routeGeometry(db, rid, direction);
        if (!geom.path.length) continue;
        for (const [label, factor] of SIM.variants) {
          const points = buildTrack(geom, route.avg_speed_kmh, factor, (seed += 31));
          tracks.set(`${rid}|${direction}|${label}`, { points, geom, avg: (route.avg_speed_kmh * 1000) / 3600 });
          if (stored) continue;
          const ins = await db.run(
            'INSERT INTO sim_tracks (route_id, direction, label, speed_factor, duration_s) VALUES (?,?,?,?,?)',
            rid,
            direction,
            label,
            factor,
            points.at(-1).offset_s,
          );
          for (let i = 0; i < points.length; i += 400) {
            const chunk = points.slice(i, i + 400);
            await db.run(
              `INSERT INTO sim_track_points (track_id, offset_s, dist_m, lat, lng, speed_mps) VALUES ${chunk.map(() => '(?,?,?,?,?,?)').join(',')}`,
              ...chunk.flatMap((p) => [ins.id, p.offset_s, p.dist_m, p.lat, p.lng, p.speed_mps]),
            );
          }
          add('sim_tracks');
          add('sim_track_points', points.length);
        }
      }
      if (stored) skip('sim_tracks', stored);
    }
    S.durations = {};
    for (const code of Object.keys(routeId)) {
      const t = tracks.get(`${routeId[code]}|to_campus|normal`);
      if (t)
        S.durations[code] = {
          km: Math.round(t.geom.path.length / 100) / 10,
          min: Math.round(t.points.at(-1).offset_s / 60),
        };
    }

    // ---------- operational data: only once (skipped when the MIU routes already have reservations or demo history) ----------
    const already = (
      await db.get(
        `SELECT COUNT(*) AS c FROM trips t WHERE t.route_id = ANY(?::int[]) AND (t.source = 'demo' OR EXISTS (SELECT 1 FROM reservations r WHERE r.trip_id = t.id))`,
        miuRouteIds,
      )
    ).c;
    if (already) {
      skip('operational data (already seeded)');
      return;
    }
    await seedOperations(db, { now, routeId, stopId, busId, driverId, adminId, students, tracks, add, S });
  });
  return S;
}

/** Service days (Sun–Thu) before / after `now`, nearest first. */
function serviceDays(now, n, step) {
  const out = [];
  const d = new Date(now);
  while (out.length < n) {
    d.setDate(d.getDate() + step);
    if (DAYS.split(',').includes(dayKey(d))) out.push(ymd(d));
  }
  return out;
}

async function seedOperations(db, { now, routeId, stopId, busId, adminId, students, tracks, add, S }) {
  const rnd = rng(4242);
  const schedules = await db.all(
    `SELECT s.*, b.number AS bus_number, b.capacity FROM schedules s JOIN buses b ON b.id = s.bus_id WHERE s.route_id = ANY(?::int[]) AND s.active = 1 ORDER BY s.route_id, s.depart_time, s.bus_id`,
    Object.values(routeId),
  );
  const byRoute = (rid) => students.filter((s) => s.route === rid && s.active === 1);
  const codeOf = Object.fromEntries(Object.entries(routeId).map(([c, id]) => [id, c]));
  const notify = (userId, kind, title, body, tripId, key, createdAt, read = 0) =>
    db.run(
      'INSERT INTO notifications (user_id, kind, title, body, trip_id, dedupe_key, read, created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (user_id, dedupe_key) DO NOTHING',
      userId,
      kind,
      title,
      body,
      tripId,
      key,
      read,
      createdAt,
    );
  const audit = (actor, action, entity, id, detail, ts) =>
    db.run(
      'INSERT INTO audit_log (actor_id, actor_name, action, entity, entity_id, detail, ts) VALUES (?,?,?,?,?,?,?)',
      actor?.id ?? null,
      actor?.name ?? 'seed',
      action,
      entity,
      id,
      detail,
      ts,
    );
  const admins = await db.all('SELECT id, name FROM users WHERE id = ANY(?::int[]) ORDER BY id', adminId);

  // ---- past service days: completed trips driven by the simulated tracks ----
  const past = serviceDays(now, HISTORY_SERVICE_DAYS, -1);
  const completedRes = [];
  const lastTripOfBus = new Map();
  const cancelledPast = new Set([`${past[2]}|MIU-04|15:05`, `${past[6]}|MIU-08|07:15`]);
  for (const date of [...past].reverse()) {
    for (const s of schedules) {
      const code = codeOf[s.route_id];
      const dep = localToIso(date, s.depart_time);
      const depMs = new Date(dep).getTime();
      if (cancelledPast.has(`${date}|${code}|${s.depart_time}`)) {
        const t = await db.run(
          `INSERT INTO trips (schedule_id, bus_id, route_id, driver_id, service_date, scheduled_departure, direction, status, source)
          VALUES (?,?,?,?,?,?,?, 'cancelled', 'demo') ON CONFLICT (schedule_id, service_date) DO NOTHING`,
          s.id,
          s.bus_id,
          s.route_id,
          s.driver_id,
          date,
          dep,
          s.direction,
        );
        if (t.id) {
          add('trips');
          add('trips:cancelled');
          await db.run(
            `INSERT INTO service_updates (kind, title, message, route_id, bus_id, trip_id, active, created_by, created_at, resolved_at) VALUES ('cancellation',?,?,?,?,?,0,?,?,?)`,
            `${s.depart_time} ${code} trip cancelled`,
            `Bus ${s.bus_number} could not run the ${s.depart_time} trip (driver called in sick). Please use the next departure.`,
            s.route_id,
            s.bus_id,
            t.id,
            admins[0].id,
            new Date(depMs - 3600000).toISOString(),
            new Date(depMs + 6 * 3600000).toISOString(),
          );
          add('service_updates');
        }
        continue;
      }
      const hour = Number(s.depart_time.slice(0, 2));
      const rush = SIM.rush.some(([a, b]) => hour >= a && hour < b);
      const label = rush ? 'rush hour' : rnd() < 0.2 ? 'light traffic' : 'normal';
      const tk = tracks.get(`${s.route_id}|${s.direction}|${label}`);
      if (!tk) continue;
      const delay = rnd() < 0.15 ? 2 + Math.floor(rnd() * 9) : 0;
      const actualMs = depMs + delay * 60000;
      const doneMs = actualMs + tk.points.at(-1).offset_s * 1000;
      const t = await db.run(
        `INSERT INTO trips (schedule_id, bus_id, route_id, driver_id, service_date, scheduled_departure, direction, status, delay_minutes,
          actual_departure, completed_at, source, progress_m) VALUES (?,?,?,?,?,?,?, 'completed', ?,?,?, 'demo', ?) ON CONFLICT (schedule_id, service_date) DO NOTHING`,
        s.id,
        s.bus_id,
        s.route_id,
        s.driver_id,
        date,
        dep,
        s.direction,
        delay,
        new Date(actualMs).toISOString(),
        new Date(doneMs).toISOString(),
        tk.geom.path.length,
      );
      if (!t.id) continue;
      add('trips');
      add('trips:completed');
      lastTripOfBus.set(s.bus_id, { id: t.id, doneMs, tk, route: s.route_id });
      const weekday = new Date(dep).getDay();
      for (const st of tk.geom.stops) {
        if (st.dist == null) continue;
        const scheduled = st.dist / tk.avg / 60;
        const actual = trackTimeAt(tk.points, st.dist) / 60 + delay;
        if (scheduled < 0.5 || actual <= 0) continue;
        await db.run(
          `INSERT INTO stop_passages (trip_id, route_id, stop_id, weekday, hour_bucket, scheduled_offset_min, actual_offset_min, source, created_at)
          VALUES (?,?,?,?,?,?,?, 'demo', ?) ON CONFLICT (trip_id, stop_id) DO NOTHING`,
          t.id,
          s.route_id,
          st.id,
          weekday,
          hour,
          scheduled,
          actual,
          new Date(depMs + actual * 60000).toISOString(),
        );
        add('stop_passages');
      }
      // Riders: the morning 08:30 run of each bus carries part of its route's students.
      if (s.depart_time === '08:30') {
        const pool = byRoute(s.route_id);
        const busesOnRoute = schedules.filter((x) => x.route_id === s.route_id && x.depart_time === '08:30');
        const share = pool.filter((_, i) => i % busesOnRoute.length === busesOnRoute.findIndex((x) => x.id === s.id));
        for (const st of share) {
          if (rnd() > 0.6) continue;
          const status = rnd() < 0.1 ? 'no_show' : 'completed';
          const r = await db.run(
            `INSERT INTO reservations (user_id, trip_id, stop_id, status, created_at) VALUES (?,?,?,?,?)`,
            st.id,
            t.id,
            st.stop,
            status,
            new Date(depMs - 20 * 3600000).toISOString(),
          );
          add(`reservations:${status}`);
          if (status === 'completed') completedRes.push({ resId: r.id, tripId: t.id, userId: st.id, doneMs });
        }
      }
    }
  }
  // Ratings for about a third of completed rides.
  const comments = [
    null,
    null,
    'Driver was on time and very polite.',
    'The AC was not working well today.',
    'Bus was crowded but we arrived on time.',
    'Smooth ride, thank you.',
    'Waited 10 minutes at the stop.',
    null,
    'Driver drove too fast on the Ring Road.',
    'Clean bus, good music volume.',
  ];
  for (const c of completedRes) {
    if (rnd() > 0.33) continue;
    const stars = [5, 5, 4, 4, 4, 3, 5, 2, 4, 1][Math.floor(rnd() * 10)];
    await db.run(
      'INSERT INTO trip_ratings (trip_id, user_id, reservation_id, stars, comment, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT (trip_id, user_id) DO NOTHING',
      c.tripId,
      c.userId,
      c.resId,
      stars,
      comments[Math.floor(rnd() * comments.length)],
      new Date(c.doneMs + 30 * 60000).toISOString(),
    );
    add('trip_ratings');
  }

  // ---- today + upcoming service days: the trips ensureTrips would create (source 'schedule') ----
  const today = ymd(now);
  const future = [
    ...(DAYS.split(',').includes(dayKey(now)) ? [today] : []),
    ...serviceDays(now, UPCOMING_SERVICE_DAYS, 1),
  ];
  const tripAt = {};
  for (const date of future) {
    for (const s of schedules) {
      const r = await db.run(
        `INSERT INTO trips (schedule_id, bus_id, route_id, driver_id, service_date, scheduled_departure, source, direction)
        VALUES (?,?,?,?,?,?, 'schedule', ?) ON CONFLICT (schedule_id, service_date) DO NOTHING`,
        s.id,
        s.bus_id,
        s.route_id,
        s.driver_id,
        date,
        localToIso(date, s.depart_time),
        s.direction,
      );
      if (r.id) {
        add('trips');
        add('trips:scheduled');
      }
      const id =
        r.id ?? (await db.get('SELECT id FROM trips WHERE schedule_id = ? AND service_date = ?', s.id, date)).id;
      tripAt[`${date}|${s.bus_number}|${s.depart_time}`] = { id, s };
    }
  }
  const [d1, d2] = future.filter((d) => d !== today);
  const createdBefore = (date, h) =>
    new Date(new Date(localToIso(date, '07:15')).getTime() - h * 3600000).toISOString();

  // Full bus: every seat of the 25-seat bus 506 (Nasr City) on the first upcoming morning. A 26th Nasr City student is left without one.
  const full = tripAt[`${d1}|506|07:15`];
  const nasr = byRoute(routeId['MIU-05']);
  for (const st of nasr.slice(0, 25)) {
    await db.run(
      'INSERT INTO reservations (user_id, trip_id, stop_id, status, created_at) VALUES (?,?,?,?,?)',
      st.id,
      full.id,
      st.stop,
      'confirmed',
      createdBefore(d1, 14),
    );
    add('reservations:confirmed');
  }
  S.fullTrip = {
    trip_id: full.id,
    bus: '506',
    date: d1,
    time: '07:15',
    capacity: 25,
    studentWithoutSeat: nasr[25]?.id ?? null,
  };

  // Ordinary confirmed seats on the other routes' morning trips (well under capacity), plus some cancellations.
  for (const [code, rid] of Object.entries(routeId)) {
    if (code === 'MIU-05') continue;
    const pool = byRoute(rid);
    const morning = schedules.filter((x) => x.route_id === rid && x.depart_time === '08:30');
    for (const [i, st] of pool.entries()) {
      if (rnd() > 0.55) continue;
      const sch = morning[i % morning.length];
      if (!sch) continue;
      const trip = tripAt[`${d1}|${sch.bus_number}|08:30`];
      const roll = rnd();
      if (roll < 0.1) {
        await db.run(
          `INSERT INTO reservations (user_id, trip_id, stop_id, status, cancelled_by, cancelled_at, created_at) VALUES (?,?,?, 'cancelled', 'student', ?, ?)`,
          st.id,
          trip.id,
          st.stop,
          createdBefore(d1, 3),
          createdBefore(d1, 20),
        );
        add('reservations:cancelled');
      } else {
        await db.run(
          'INSERT INTO reservations (user_id, trip_id, stop_id, status, created_at) VALUES (?,?,?,?,?)',
          st.id,
          trip.id,
          st.stop,
          'confirmed',
          createdBefore(d1, 18),
        );
        add('reservations:confirmed');
      }
    }
  }
  // Admin-made seat + admin cancellation, and two students riding outside their own route (Heliopolis students on the Downtown route).
  const ain = byRoute(routeId['MIU-07']);
  const helio = byRoute(routeId['MIU-06']);
  const t509 = tripAt[`${d2}|509|07:15`];
  const elNozha = stopId[ROUTES.find((r) => r.code === 'MIU-07').stops.at(-1)[0]];
  for (const st of helio.slice(0, 2)) {
    await db.run(
      `INSERT INTO reservations (user_id, trip_id, stop_id, status, outside_route, created_at) VALUES (?,?,?, 'confirmed', 1, ?)`,
      st.id,
      t509.id,
      elNozha,
      createdBefore(d2, 30),
    );
    add('reservations:outside_route');
  }
  const byAdmin = await db.run(
    `INSERT INTO reservations (user_id, trip_id, stop_id, status, made_by, note, created_at) VALUES (?,?,?, 'confirmed', 'admin', ?, ?)`,
    ain[0].id,
    t509.id,
    ain[0].stop,
    'Reserved by the transport office: student has a medical certificate.',
    createdBefore(d2, 26),
  );
  add('reservations:confirmed');
  await notify(
    ain[0].id,
    'reservation',
    'A seat was reserved for you',
    'An administrator reserved a seat on bus 509 (Downtown – Abbassia – Ain Shams).',
    t509.id,
    `resadd:${byAdmin.id}`,
    createdBefore(d2, 26),
  );
  add('notifications');
  const cancelledByAdmin = await db.run(
    `INSERT INTO reservations (user_id, trip_id, stop_id, status, made_by, cancelled_by, cancelled_at, created_at) VALUES (?,?,?, 'cancelled', 'student', 'admin', ?, ?)`,
    ain[1].id,
    t509.id,
    ain[1].stop,
    createdBefore(d2, 20),
    createdBefore(d2, 40),
  );
  add('reservations:cancelled');
  await notify(
    ain[1].id,
    'reservation',
    'Your reservation was cancelled',
    'An administrator cancelled your seat. Check the live dashboard for another bus.',
    t509.id,
    `rescan:${cancelledByAdmin.id}`,
    createdBefore(d2, 20),
  );
  add('notifications');

  // A cancelled upcoming trip (route MIU-08, 13:30) and a delayed one (route MIU-07, 07:15), with the notices students get.
  const cancelled = tripAt[`${d1}|510|13:30`];
  await db.run("UPDATE trips SET status = 'cancelled' WHERE id = ?", cancelled.id);
  const cu = await db.run(
    `INSERT INTO service_updates (kind, title, message, route_id, bus_id, trip_id, active, created_by, created_at) VALUES ('cancellation',?,?,?,?,?,1,?,?)`,
    '13:30 New Cairo West trip cancelled',
    'Bus 510 will not run the 13:30 trip. Please take the 15:05 departure.',
    routeId['MIU-08'],
    busId['510'],
    cancelled.id,
    admins[1].id,
    createdBefore(d1, 16),
  );
  add('service_updates');
  for (const st of byRoute(routeId['MIU-08'])) {
    await notify(
      st.id,
      'update',
      '13:30 New Cairo West trip cancelled',
      'Bus 510 will not run the 13:30 trip. Please take the 15:05 departure.',
      cancelled.id,
      `su:${cu.id}`,
      createdBefore(d1, 16),
    );
    add('notifications');
  }
  await audit(admins[1], 'trip.status', 'trip', cancelled.id, 'cancelled', createdBefore(d1, 16));
  const delayed = tripAt[`${d1}|509|07:15`];
  await db.run('UPDATE trips SET delay_minutes = 15 WHERE id = ?', delayed.id);
  const du = await db.run(
    `INSERT INTO service_updates (kind, title, message, route_id, bus_id, trip_id, delay_minutes, active, created_by, created_at) VALUES ('delay',?,?,?,?,?,15,1,?,?)`,
    'Bus 509 delayed 15 minutes',
    'Heavy traffic on Ramses St.: the 07:15 Downtown – Abbassia – Ain Shams bus will leave about 15 minutes late.',
    routeId['MIU-07'],
    busId['509'],
    delayed.id,
    admins[0].id,
    createdBefore(d1, 1),
  );
  add('service_updates');
  for (const st of byRoute(routeId['MIU-07'])) {
    await notify(
      st.id,
      'delay',
      'Bus 509 delayed 15 minutes',
      'The 07:15 bus will leave about 15 minutes late.',
      delayed.id,
      `su:${du.id}`,
      createdBefore(d1, 1),
    );
    add('notifications');
  }
  await audit(admins[0], 'trip.delay', 'trip', delayed.id, '15 min', createdBefore(d1, 1));
  // Breakdown notice for the bus in maintenance, and a resolved temporary notice.
  await db.run(
    `INSERT INTO service_updates (kind, title, message, route_id, bus_id, active, created_by, created_at) VALUES ('breakdown',?,?,?,?,1,?,?)`,
    'Bus 512 in maintenance',
    'Bus 512 is at the depot for brake service. Heliopolis students ride bus 508 until it returns.',
    routeId['MIU-06'],
    busId['512'],
    admins[2].id,
    new Date(now.getTime() - 2 * 86400000).toISOString(),
  );
  await db.run(
    `INSERT INTO service_updates (kind, title, message, route_id, active, created_by, created_at, resolved_at) VALUES ('temporary',?,?,?,0,?,?,?)`,
    'Pickup moved during roadworks',
    'During the Obour Axis roadworks the El Obour Club pickup was at the club car park. Normal pickup has resumed.',
    routeId['MIU-04'],
    admins[2].id,
    new Date(now.getTime() - 9 * 86400000).toISOString(),
    new Date(now.getTime() - 5 * 86400000).toISOString(),
  );
  add('service_updates', 2);

  // ---- latest positions (all simulated, source 'demo'): parked at MIU after the last run; bus 509 last seen mid-route (GPS dropout) ----
  for (const [bid, last] of lastTripOfBus) {
    const number = (await db.get('SELECT number FROM buses WHERE id = ?', bid)).number;
    let p = last.tk.points.at(-1);
    let ts = new Date(last.doneMs).toISOString();
    let speed = 0;
    if (number === '509') {
      p = last.tk.points[Math.floor(last.tk.points.length * 0.4)];
      speed = p.speed_mps;
      ts = new Date(last.doneMs - (last.tk.points.at(-1).offset_s - p.offset_s) * 1000).toISOString();
      await db.run("INSERT INTO gps_events (bus_id, trip_id, kind, ts) VALUES (?,?, 'gap', ?)", bid, last.id, ts);
      await db.run(
        `INSERT INTO anomalies (trip_id, bus_id, kind, severity, evidence, status, dedupe_key, detected_at) VALUES (?,?, 'gps_dropouts', 'warning', ?, 'open', ?, ?)`,
        last.id,
        bid,
        'Simulated test case: no GPS fix for the last part of the trip (seed data).',
        `${SEED_TAG}:gap:${last.id}`,
        new Date(new Date(ts).getTime() + 5 * 60000).toISOString(),
      );
      add('gps_events');
      add('anomalies');
    }
    await db.run(
      `INSERT INTO bus_positions (bus_id, lat, lng, speed_mps, heading, ts, source) VALUES (?,?,?,?,NULL,?, 'demo') ON CONFLICT (bus_id) DO NOTHING`,
      bid,
      p.lat,
      p.lng,
      speed,
      ts,
    );
    add('bus_positions');
  }

  // ---- bus accessibility (our fleet only: nothing is claimed about the real places used as stops) ----
  const acc = [
    ['501', 1, 1, 1, 'Low-floor rear door with fold-out ramp'],
    ['503', 0, 1, 0, null],
    ['504', 1, 1, 1, 'Kneeling suspension'],
    ['506', 0, 1, 0, 'Minibus: two high steps'],
    ['508', 0, 1, null, null],
    ['511', 1, 1, 1, null],
  ];
  for (const [num, ramp, prio, stepFree, note] of acc) {
    await db.run(
      'INSERT INTO bus_accessibility (bus_id, ramp, priority_seats, step_free, note, updated_by) VALUES (?,?,?,?,?,?) ON CONFLICT (bus_id) DO NOTHING',
      busId[num],
      ramp,
      prio,
      stepFree,
      note,
      admins[0].id,
    );
    add('bus_accessibility');
  }

  // ---- favourites, issue reports, lost & found, SOS ----
  const active = students.filter((s) => s.active === 1 && s.route);
  for (const st of active.filter((_, i) => i % 9 === 0)) {
    await db.run(
      'INSERT INTO favorites (user_id, route_id, stop_id, label) VALUES (?,?,?,?) ON CONFLICT DO NOTHING',
      st.id,
      st.route,
      st.stop,
      'Home',
    );
    add('favorites');
  }
  const pick = (code, n = 0) => byRoute(routeId[code])[n];
  const day = (n) => new Date(now.getTime() - n * 86400000).toISOString();
  const issues = [
    [
      pick('MIU-01'),
      'bus',
      busId['502'],
      null,
      routeId['MIU-01'],
      'Air conditioning in bus 502 was not working on the morning trip.',
      'open',
      null,
    ],
    [
      pick('MIU-03'),
      'collection_point',
      null,
      stopId['Open Air Mall, Madinaty'],
      routeId['MIU-03'],
      'The pickup point at Open Air Mall has no shade; students wait in the sun.',
      'in_review',
      'Asked Madinaty management about a shaded waiting area.',
    ],
    [
      pick('MIU-05', 3),
      'service',
      null,
      null,
      routeId['MIU-05'],
      'The 07:15 Nasr City bus is always full, please add a second bus at that time.',
      'open',
      null,
    ],
    [
      pick('MIU-06'),
      'route',
      null,
      null,
      routeId['MIU-06'],
      'Could the Heliopolis route also stop at Merryland Park?',
      'dismissed',
      'Not on the approved route plan for this term.',
    ],
    [
      pick('MIU-04'),
      'bus',
      busId['505'],
      null,
      routeId['MIU-04'],
      'Driver left the Golf City Mall stop two minutes early.',
      'resolved',
      'Spoke with the driver; departure times reviewed.',
    ],
  ];
  for (const [i, [st, cat, bus, stop, route, desc, status, note]] of issues.entries()) {
    const done = status === 'resolved'; // a resolved report has been confirmed by both sides
    const rep = await db.run(
      'INSERT INTO issue_reports (user_id, category, bus_id, stop_id, route_id, description, status, admin_note, admin_resolved, student_resolved, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      st.id,
      cat,
      bus,
      stop,
      route,
      desc,
      status,
      note,
      done,
      done,
      day(8 - i),
      note ? day(6 - i) : null,
    );
    add('issue_reports');
    if (note) {
      await db.run(
        "INSERT INTO issue_messages (issue_id, sender, body, created_at) VALUES (?, 'admin', ?, ?)",
        rep.id,
        note,
        day(6 - i),
      );
      add('issue_messages');
    }
  }
  const lostTrip = lastTripOfBus.get(busId['501']);
  const lost = await db.run(
    `INSERT INTO lost_found (type, description, bus_id, trip_id, status, reporter_id, created_at) VALUES ('lost', ?, ?, ?, 'matched', ?, ?)`,
    'Black Casio fx-991ES calculator left on a seat near the back door.',
    busId['501'],
    lostTrip?.id ?? null,
    pick('MIU-01', 1).id,
    day(3),
  );
  const found = await db.run(
    `INSERT INTO lost_found (type, description, bus_id, trip_id, status, reporter_id, matched_with, admin_note, created_at) VALUES ('found', ?, ?, ?, 'matched', ?, ?, ?, ?)`,
    'Found a black scientific calculator on bus 501 after the morning trip.',
    busId['501'],
    lostTrip?.id ?? null,
    pick('MIU-01', 2).id,
    lost.id,
    'Held at the transport office, Building A.',
    day(3),
  );
  await db.run('UPDATE lost_found SET matched_with = ? WHERE id = ?', found.id, lost.id);
  await db.run(
    `INSERT INTO lost_found (type, description, bus_id, status, reporter_id, created_at) VALUES ('lost', ?, ?, 'open', ?, ?)`,
    'Navy blue umbrella with a wooden handle, Heliopolis bus.',
    busId['508'],
    pick('MIU-06', 2).id,
    day(1),
  );
  add('lost_found', 3);
  const sosTrip = lastTripOfBus.get(busId['504']);
  const sp = sosTrip.tk.points[Math.floor(sosTrip.tk.points.length / 2)];
  const sosTs = new Date(sosTrip.doneMs - (sosTrip.tk.points.at(-1).offset_s - sp.offset_s) * 1000).toISOString();
  const sosUser = pick('MIU-03', 1);
  const sosName = (await db.get('SELECT name FROM users WHERE id = ?', sosUser.id)).name;
  await db.run(
    `INSERT INTO sos_alerts (user_id, user_name, bus_id, trip_id, lat, lng, fix_ts, status, created_at, acknowledged_by, acknowledged_at, resolved_by, resolved_at)
    VALUES (?,?,?,?,?,?,?, 'resolved', ?, ?, ?, ?, ?)`,
    sosUser.id,
    sosName,
    busId['504'],
    sosTrip.id,
    sp.lat,
    sp.lng,
    sosTs,
    sosTs,
    admins[0].id,
    new Date(new Date(sosTs).getTime() + 120000).toISOString(),
    admins[0].id,
    new Date(new Date(sosTs).getTime() + 900000).toISOString(),
  );
  const sos2User = pick('MIU-02', 1);
  await db.run(
    `INSERT INTO sos_alerts (user_id, user_name, bus_id, status, created_at, acknowledged_by, acknowledged_at) VALUES (?,?,?, 'acknowledged', ?, ?, ?)`,
    sos2User.id,
    (await db.get('SELECT name FROM users WHERE id = ?', sos2User.id)).name,
    busId['503'],
    day(1),
    admins[1].id,
    day(1),
  );
  add('sos_alerts', 2);

  // ---- admin activity trail ----
  await audit(admins[2], 'bus.update', 'bus', busId['512'], 'status out_of_service: brake service', day(2));
  await audit(admins[2], 'bus.update', 'bus', busId['513'], 'status out_of_service: AC compressor', day(4));
  await audit(admins[0], 'driver.login', 'driver', null, 'Driver logins created for the MIU fleet', day(12));
  await audit(null, 'seed', 'system', null, `${SEED_TAG}: MIU QA dataset loaded`, now.toISOString());
  add('audit_log', 6); // the 4 above + trip.status and trip.delay earlier
}

/**
 * Integrity checks over the whole database (not only the MIU rows). Each returns the offending rows; an empty list is a pass.
 * Returns [{ name, ok, bad }].
 */
export async function verifyMiu(db) {
  const checks = [
    [
      "every student stop belongs to the student's route",
      `SELECT u.id, u.email FROM users u WHERE u.role='student' AND u.stop_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM route_stops rs WHERE rs.route_id = u.route_id AND rs.stop_id = u.stop_id)`,
    ],
    [
      'no student has a stop without a route',
      "SELECT id, email FROM users WHERE role='student' AND stop_id IS NOT NULL AND route_id IS NULL",
    ],
    [
      "every reservation stop is on the trip's route",
      `SELECT r.id FROM reservations r JOIN trips t ON t.id = r.trip_id WHERE r.stop_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM route_stops rs WHERE rs.route_id = t.route_id AND rs.stop_id = r.stop_id)`,
    ],
    [
      'no trip has more confirmed seats than its bus capacity',
      `SELECT t.id, b.number, b.capacity, COUNT(*) AS seats FROM reservations r JOIN trips t ON t.id = r.trip_id JOIN buses b ON b.id = t.bus_id
       WHERE r.status = 'confirmed' GROUP BY t.id, b.number, b.capacity HAVING COUNT(*) > b.capacity`,
    ],
    [
      "outside-route flag matches the student's route",
      `SELECT r.id FROM reservations r JOIN trips t ON t.id = r.trip_id JOIN users u ON u.id = r.user_id
       WHERE r.outside_route <> CASE WHEN u.route_id IS DISTINCT FROM t.route_id THEN 1 ELSE 0 END`,
    ],
    [
      'no duplicate confirmed reservation',
      "SELECT user_id, trip_id FROM reservations WHERE status='confirmed' GROUP BY 1,2 HAVING COUNT(*) > 1",
    ],
    [
      'no driver is assigned to two buses',
      'SELECT driver_id FROM buses WHERE driver_id IS NOT NULL GROUP BY driver_id HAVING COUNT(*) > 1',
    ],
    [
      'buses with a route have an active driver (except out of service)',
      `SELECT b.number FROM buses b LEFT JOIN drivers d ON d.id = b.driver_id WHERE b.route_id IS NOT NULL AND b.status <> 'out_of_service' AND (d.id IS NULL OR d.active = 0)`,
    ],
    [
      'no out-of-service MIU bus has an open trip or a schedule',
      `SELECT b.number FROM buses b JOIN routes r ON r.id = b.route_id WHERE r.code LIKE 'MIU-%' AND b.status = 'out_of_service'
       AND (EXISTS (SELECT 1 FROM schedules s WHERE s.bus_id = b.id AND s.active = 1)
         OR EXISTS (SELECT 1 FROM trips t WHERE t.bus_id = b.id AND t.status IN ('scheduled','preparing','departed')))`,
    ],
    [
      'trip route matches its bus route (MIU routes)',
      `SELECT t.id FROM trips t JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id WHERE r.code LIKE 'MIU-%' AND b.route_id <> t.route_id`,
    ],
    [
      'every route stop sequence is 1..n without gaps',
      'SELECT route_id FROM route_stops GROUP BY route_id HAVING MIN(seq) <> 1 OR MAX(seq) <> COUNT(*)',
    ],
    [
      'no stop appears twice on one route',
      'SELECT route_id, stop_id FROM route_stops GROUP BY 1,2 HAVING COUNT(*) > 1',
    ],
    [
      'every MIU route has stops and a running bus',
      `SELECT r.code FROM routes r WHERE r.code LIKE 'MIU-%' AND (NOT EXISTS (SELECT 1 FROM route_stops rs WHERE rs.route_id = r.id)
       OR NOT EXISTS (SELECT 1 FROM buses b WHERE b.route_id = r.id AND b.status <> 'out_of_service'))`,
    ],
    [
      'stop coordinates are inside Greater Cairo',
      'SELECT id, name FROM stops WHERE lat NOT BETWEEN 29.9 AND 30.3 OR lng NOT BETWEEN 31.1 AND 31.8',
    ],
    [
      'simulated positions are inside Greater Cairo',
      'SELECT bus_id FROM bus_positions WHERE lat NOT BETWEEN 29.9 AND 30.3 OR lng NOT BETWEEN 31.1 AND 31.8',
    ],
    [
      'completed trips have departure and completion times',
      "SELECT id FROM trips WHERE status='completed' AND (actual_departure IS NULL OR completed_at IS NULL OR completed_at < actual_departure)",
    ],
    [
      'ratings belong to a completed reservation of the same student',
      `SELECT tr.id FROM trip_ratings tr LEFT JOIN reservations r ON r.id = tr.reservation_id
       WHERE r.id IS NULL OR r.user_id <> tr.user_id OR r.trip_id <> tr.trip_id OR r.status <> 'completed'`,
    ],
    ['no duplicate emails (case-insensitive)', 'SELECT lower(email) FROM users GROUP BY 1 HAVING COUNT(*) > 1'],
    [
      'no duplicate student numbers',
      'SELECT student_no FROM users WHERE student_no IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1',
    ],
    [
      'no duplicate driver phones or licences',
      'SELECT x FROM (SELECT phone AS x FROM drivers WHERE phone IS NOT NULL UNION ALL SELECT license_no FROM drivers WHERE license_no IS NOT NULL) q GROUP BY x HAVING COUNT(*) > 1',
    ],
    ['no duplicate bus plates', 'SELECT plate FROM buses WHERE plate IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1'],
    [
      'notifications point at existing trips',
      'SELECT n.id FROM notifications n WHERE n.trip_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.id = n.trip_id)',
    ],
    [
      "stop_passages point at a stop of the trip's route",
      'SELECT p.id FROM stop_passages p WHERE NOT EXISTS (SELECT 1 FROM route_stops rs WHERE rs.route_id = p.route_id AND rs.stop_id = p.stop_id)',
    ],
    ['exactly one campus stop', 'SELECT COUNT(*) AS n FROM stops WHERE is_campus = 1 HAVING COUNT(*) <> 1'],
  ];
  const out = [];
  for (const [name, sql] of checks) {
    const bad = await db.all(sql);
    out.push({ name, ok: bad.length === 0, bad: bad.slice(0, 5) });
  }
  return out;
}

/** Counts and per-route listing for the final report (stops listed in morning driving order). */
export async function reportMiu(db) {
  const n = async (sql) => (await db.get(sql)).c;
  const routes = await db.all(`SELECT r.id, r.code, r.name, r.active, r.avg_speed_kmh,
      (SELECT COUNT(*) FROM users u WHERE u.route_id = r.id AND u.role='student') AS students,
      (SELECT COUNT(*) FROM users u WHERE u.route_id = r.id AND u.role='student' AND u.active = 1) AS active_students,
      (SELECT string_agg(b.number || ' (' || b.capacity || ' seats, ' || b.status || ')', ', ' ORDER BY b.number) FROM buses b WHERE b.route_id = r.id) AS buses
    FROM routes r WHERE r.code LIKE 'MIU-%' ORDER BY r.code`);
  for (const r of routes) {
    r.stops = await db.all(
      'SELECT rs.seq, s.name, s.lat, s.lng FROM route_stops rs JOIN stops s ON s.id = rs.stop_id WHERE rs.route_id = ? ORDER BY rs.seq DESC',
      r.id,
    );
  }
  return {
    counts: {
      students: await n("SELECT COUNT(*) AS c FROM users WHERE role='student' AND email LIKE '%@students.miu.test'"),
      admins: await n("SELECT COUNT(*) AS c FROM users WHERE role='admin' AND email LIKE '%@miu.test'"),
      drivers: await n("SELECT COUNT(*) AS c FROM drivers WHERE license_no LIKE 'EG-PRO%'"),
      buses: await n("SELECT COUNT(*) AS c FROM buses WHERE number BETWEEN '501' AND '514'"),
      routes: routes.length,
      route_stops: await n(
        "SELECT COUNT(*) AS c FROM route_stops rs JOIN routes r ON r.id = rs.route_id WHERE r.code LIKE 'MIU-%'",
      ),
      schedules: await n(
        "SELECT COUNT(*) AS c FROM schedules s JOIN routes r ON r.id = s.route_id WHERE r.code LIKE 'MIU-%'",
      ),
      trips: await n("SELECT COUNT(*) AS c FROM trips t JOIN routes r ON r.id = t.route_id WHERE r.code LIKE 'MIU-%'"),
    },
    routes,
  };
}
