// Small, fully connected demo dataset (replaces the layered dev + MIU datasets for testing and the demonstration).
//
// Everything links to everything else in the obvious way, so a tester can predict what each screen should show:
//   3 routes  x 3 collection points (real OSM coordinates from seed-miu-data.js)
//   3 drivers, each assigned to exactly one bus; each bus serves exactly one route
//   1 spare bus, out of service with a reason, no driver and no departures
//   3 departures per route per service day (Sun–Thu): 07:30 to campus, 14:00 and 19:00 from campus,
//     run by that route's bus and that bus's driver; plus one lent run: Heliopolis bus 506 does Nasr City's 11:00 to campus
//   9 students (3 per route), each with a collection point that is ON their route
//   2 admins; 3 driver sign-ins
//   6 weeks of past service days of completed trips with seat bookings, labelled simulated (source = 'demo'): enough history for
//     Admin > Optimise (4 weeks for "add", 6 for "remove"). Occupancy follows a plain pattern so its suggestions are predictable:
//     MIU-01 07:30 is full Sun–Wed (-> "add a departure"), MIU-06 19:00 is almost empty (-> "merge or remove"), the rest is
//     moderate. Those seats are booked by 91 past-rider students (r.<name>.<nn>@campus.test, notifications off) besides the 9 below
//   one or two rows for every other feature so each screen can be checked: class timetable (reminders), favourites,
//   accessibility, off-campus places (errand planner), ratings (one trip left unrated to try it), a matchable lost/found
//   pair, a resolved SOS alert, notifications (read + unread), open and resolved issue reports, a booked upcoming seat
//
// Accounts (development passwords, refused in production):
//   admin@campus.test / Admin#12345        operations@campus.test / Admin#12345
//   student@campus.test / Student#12345    (route MIU-01, Point 90 Mall)  + 8 more students, same password
//   drivers: driver1 / driver2 / driver3, password Driver#12345
//   bus supervisor: supervisor@campus.test / Supervisor#12345 (watches buses 501 and 505)
import { hashPassword } from '../services/auth.js';
import { ensureTrips } from '../services/transit.js';
import { localToIso, ymd, dayKey } from '../util.js';
import { MIU_CAMPUS, ROUTES as MIU_ROUTES } from './seed-miu-data.js';

export const DEMO_PASSWORDS = {
  admin: 'Admin#12345',
  student: 'Student#12345',
  driver: 'Driver#12345',
  supervisor: 'Supervisor#12345',
};
const SERVICE_DAYS = 'sun,mon,tue,wed,thu';
const DEPARTURES = [
  ['07:30', 'to_campus'],
  ['14:00', 'from_campus'],
  ['19:00', 'from_campus'],
];
const HISTORY_WEEKS = 6;
// Past riders per route, besides the 3 named students: enough for a full 40-seat bus on MIU-01's morning run.
const RIDERS = { 'MIU-01': 37, 'MIU-05': 29, 'MIU-06': 25 };
const FIRST = [
  'Ahmed',
  'Mohamed',
  'Mostafa',
  'Omar',
  'Youssef',
  'Hassan',
  'Karim',
  'Tarek',
  'Amr',
  'Ziad',
  'Sara',
  'Nada',
  'Habiba',
  'Malak',
  'Farida',
  'Jana',
  'Rana',
  'Yasmin',
  'Aya',
  'Dina',
];
const LAST = [
  'Fathy',
  'Mansour',
  'Soliman',
  'Hegazy',
  'Ragab',
  'Shalaby',
  'Abdallah',
  'Saad',
  'Lotfy',
  'Kamel',
  'Zaki',
  'Hamdy',
  'Badawy',
  'Farouk',
  'Saleh',
  'Gaber',
  'Ezzat',
];

/**
 * How many seats were booked on a past departure (named students included), for an Optimise pattern that a tester can
 * predict: MIU-01 07:30 is over 90 % full Sun–Wed, MIU-06 19:00 stays under 25 %, everything else is in between.
 * Deterministic (no random), so every reset gives the same suggestions.
 */
export function pastBookings(code, time, date) {
  const wiggle = [...`${code}${time}${date}`].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 9973, 7) % 4; // 0..3
  const weekday = new Date(`${date}T12:00:00`).getDay(); // 0 Sun .. 4 Thu
  if (code === 'MIU-01' && time === '07:30') return weekday <= 3 ? 37 + wiggle : 26 + wiggle; // 92.5–100 % Sun–Wed; Thursdays lighter
  if (code === 'MIU-06' && time === '19:00') return 3 + wiggle; // 7.5–15 %
  if (time === '07:30') return 24 + wiggle * 2; // 60–75 %
  if (time === '14:00') return 16 + wiggle * 2; // 40–55 %
  return 12 + wiggle; // 19:00: 30–37.5 %
}

/** Three routes, three stops each, picked from the OSM-verified MIU list (farthest stop first, like seed-miu-data.js). */
function pickRoutes() {
  const want = { 'MIU-01': [0, 1, 3], 'MIU-05': [0, 2, 4], 'MIU-06': [0, 2, 4] };
  return MIU_ROUTES.filter((r) => want[r.code]).map((r) => ({ ...r, stops: want[r.code].map((i) => r.stops[i]) }));
}

const DRIVERS = [
  // name, phone (Egyptian mobile format), licence, username, route code, bus number
  ['Mahmoud Abdel Rahman', '+201007342186', 'EG-DL-48210', 'driver1', 'MIU-01', '501'],
  ['Khaled Samir El Naggar', '+201116452098', 'EG-DL-50122', 'driver2', 'MIU-05', '505'],
  ['Emad Gamal Zaki', '+201142387765', 'EG-DL-51349', 'driver3', 'MIU-06', '506'],
];
const SPARE_BUS = {
  number: '599',
  plate: 'ق س م 5990',
  capacity: 30,
  note: 'Brake service at the depot until further notice',
};

const STUDENTS = [
  // name, email, student no, route code, stop index on that route (0 = farthest), walk minutes, lang
  ['Salma Ibrahim', 'student@campus.test', '20230001', 'MIU-01', 1, 6, 'ar'],
  ['Youssef Adel Hamed', 'youssef.hamed@campus.test', '20230002', 'MIU-01', 0, 4, 'en'],
  ['Nour El Din Fathy', 'nour.fathy@campus.test', '20240003', 'MIU-01', 2, 8, 'ar'],
  ['Omar Nasser', 'student2@campus.test', '20230004', 'MIU-05', 0, 5, 'ar'],
  ['Mariam Hossam', 'mariam.hossam@campus.test', '20220005', 'MIU-05', 1, 3, 'en'],
  ['Ahmed Tarek Shawky', 'ahmed.shawky@campus.test', '20250006', 'MIU-05', 2, 7, 'ar'],
  ['Laila Mostafa', 'student3@campus.test', '20230007', 'MIU-06', 0, 5, 'ar'],
  ['Hana Walid Saber', 'hana.saber@campus.test', '20240008', 'MIU-06', 1, 6, 'en'],
  ['Karim Ehab Lotfy', 'karim.lotfy@campus.test', '20220009', 'MIU-06', 2, 4, 'ar'],
];

const PLACES = [
  // name_en, name_ar, category, walk min from the campus bus stop, stay min, opens, closes
  ['Central Library', 'المكتبة المركزية', 'library', 4, 30, '08:00', '18:00'],
  ['Student Affairs (Registrar)', 'شؤون الطلاب', 'registrar', 3, 20, '09:00', '15:00'],
  ['Campus Clinic', 'العيادة', 'clinic', 5, 20, '08:30', '16:00'],
  ['Print Centre', 'مركز الطباعة', 'printing', 2, 10, '08:00', '17:00'],
];

/** Empty every table except the migration record. Callers decide WHICH database (see seed-demo-cli.js). */
export async function wipeAll(db) {
  const tables = (
    await db.all("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'")
  ).map((r) => `"${r.tablename}"`);
  if (tables.length) await db.exec(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`);
  return tables.length;
}

/** Insert the demo dataset into an EMPTY database (run wipeAll first). Returns counts. */
export async function seedDemo(db, { now = new Date(), passwords = DEMO_PASSWORDS } = {}) {
  if ((await db.get('SELECT COUNT(*) AS c FROM stops')).c > 0)
    throw new Error('seedDemo needs an empty database: run wipeAll first');
  const routes = pickRoutes();
  const id = {};
  return db.tx(async () => {
    const campusId = (
      await db.run(
        'INSERT INTO stops (name, lat, lng, area, is_campus) VALUES (?,?,?,?,1)',
        MIU_CAMPUS.name,
        MIU_CAMPUS.lat,
        MIU_CAMPUS.lng,
        MIU_CAMPUS.area,
      )
    ).id;

    for (const r of routes) {
      const rid = (
        await db.run(
          'INSERT INTO routes (code, name, area, active, avg_speed_kmh) VALUES (?,?,?,1,?)',
          r.code,
          r.name,
          r.area,
          r.avgKmh ?? 28,
        )
      ).id;
      id[r.code] = { route: rid, stops: [] };
      for (const [name, lat, lng] of r.stops)
        id[r.code].stops.push(
          (await db.run('INSERT INTO stops (name, lat, lng, area) VALUES (?,?,?,?)', name, lat, lng, r.area)).id,
        );
      // seq 1 = nearest campus (the convention transit.js routeGeometry expects; see seed-miu-data.js)
      for (const [i, sid] of [...id[r.code].stops].reverse().entries())
        await db.run('INSERT INTO route_stops (route_id, stop_id, seq) VALUES (?,?,?)', rid, sid, i + 1);
    }

    const adminPw = hashPassword(passwords.admin);
    const adminId = (
      await db.run(
        "INSERT INTO users (role, email, name, password_hash, lang) VALUES ('admin',?,?,?,'en')",
        'admin@campus.test',
        'Transport Admin',
        adminPw,
      )
    ).id;
    await db.run(
      "INSERT INTO users (role, email, name, password_hash, lang) VALUES ('admin',?,?,?,'ar')",
      'operations@campus.test',
      'Operations Desk',
      adminPw,
    );

    const driverPw = hashPassword(passwords.driver);
    for (const [name, phone, licence, username, code, number] of DRIVERS) {
      const did = (
        await db.run(
          'INSERT INTO drivers (name, phone, license_no, active, username, password_hash, login_created_by, login_created_at) VALUES (?,?,?,1,?,?,?,now())',
          name,
          phone,
          licence,
          username,
          driverPw,
          adminId,
        )
      ).id;
      const bid = (
        await db.run(
          "INSERT INTO buses (number, plate, capacity, driver_id, route_id, status) VALUES (?,?,?,?,?,'waiting')",
          number,
          `ق ل م ${number}0`,
          40,
          did,
          id[code].route,
        )
      ).id;
      Object.assign(id[code], { driver: did, bus: bid, busNumber: number });
    }
    await db.run(
      "INSERT INTO buses (number, plate, capacity, status, status_note) VALUES (?,?,?,'out_of_service',?)",
      SPARE_BUS.number,
      SPARE_BUS.plate,
      SPARE_BUS.capacity,
      SPARE_BUS.note,
    );

    for (const r of routes) {
      const x = id[r.code];
      x.schedules = [];
      for (const [time, direction] of DEPARTURES) {
        x.schedules.push(
          (
            await db.run(
              'INSERT INTO schedules (route_id, bus_id, driver_id, depart_time, direction, days, active) VALUES (?,?,?,?,?,?,1)',
              x.route,
              x.bus,
              x.driver,
              time,
              direction,
              SERVICE_DAYS,
            )
          ).id,
        );
      }
    }
    // QA-BR004 example: Heliopolis bus 506 is lent to Nasr City for an extra 11:00 run to campus. It is free then (its own
    // runs are 07:30, 14:00, 19:00, more than 60 min away), so the lending rule allows it; its own driver drives it.
    await db.run(
      "INSERT INTO schedules (route_id, bus_id, driver_id, depart_time, direction, days, active) VALUES (?,?,?, '11:00', 'to_campus', ?, 1)",
      id['MIU-05'].route,
      id['MIU-06'].bus,
      id['MIU-06'].driver,
      SERVICE_DAYS,
    );

    // Bus supervisor (docs/BUS_SUPERVISOR_PLAN.md): watches MIU-01 bus 501 and MIU-05 bus 505.
    const supId = (
      await db.run(
        "INSERT INTO users (role, email, name, password_hash, phone, lang) VALUES ('supervisor',?,?,?,?,'en')",
        'supervisor@campus.test',
        'Hana Supervisor',
        hashPassword(passwords.supervisor ?? DEMO_PASSWORDS.supervisor),
        '+201005550201',
      )
    ).id;
    for (const code of ['MIU-01', 'MIU-05'])
      await db.run(
        'INSERT INTO bus_supervisors (supervisor_id, bus_id, assigned_by) VALUES (?,?,?)',
        supId,
        id[code].bus,
        adminId,
      );

    const studentPw = hashPassword(passwords.student);
    const students = [];
    for (const [name, email, no, code, stopIdx, walk, lang] of STUDENTS) {
      const uid = (
        await db.run(
          'INSERT INTO users (role, email, name, password_hash, student_no, route_id, stop_id, walk_minutes, lang) VALUES (?,?,?,?,?,?,?,?,?)',
          'student',
          email,
          name,
          studentPw,
          no,
          id[code].route,
          id[code].stops[stopIdx],
          walk,
          lang,
        )
      ).id;
      students.push({ uid, code, stop: id[code].stops[stopIdx] });
    }

    for (const [en, ar, cat, walk, stay, opens, closes] of PLACES) {
      await db.run(
        "INSERT INTO places (name_en, name_ar, area, category, walk_min_from_campus_stop, default_stay_min, opens, closes, closed_days) VALUES (?,?, 'campus', ?,?,?,?,?, 'fri,sat')",
        en,
        ar,
        cat,
        walk,
        stay,
        opens,
        closes,
      );
    }

    // past riders: real-looking accounts on each route, notifications off (they exist for the occupancy history only)
    const riders = {};
    let k = 0;
    for (const r of routes) {
      riders[r.code] = [];
      for (let i = 0; i < RIDERS[r.code]; i++, k++) {
        const first = FIRST[k % FIRST.length];
        const last = LAST[(k * 7) % LAST.length];
        const stop = id[r.code].stops[i % 3];
        const uid = (
          await db.run(
            `INSERT INTO users (role, email, name, password_hash, student_no, route_id, stop_id, walk_minutes, lang, notif_eta, notif_departure, notif_updates)
           VALUES ('student',?,?,?,?,?,?,?, 'ar', 0, 0, 0)`,
            `r.${first}.${last}.${String(k + 1).padStart(2, '0')}@campus.test`.toLowerCase(),
            `${first} ${last}`,
            studentPw,
            `2021${String(k + 1).padStart(4, '0')}`,
            id[r.code].route,
            stop,
            3 + (i % 6),
          )
        ).id;
        riders[r.code].push({ uid, stop });
      }
    }

    // ---- history: every service day of the last HISTORY_WEEKS weeks, every departure completed ----
    // The route's named students are on every past trip of their route; past riders fill the seats up to pastBookings().
    const past = [];
    for (let d = 1; d <= HISTORY_WEEKS * 7; d++) {
      const day = new Date(now.getTime() - d * 86400000);
      if (SERVICE_DAYS.split(',').includes(dayKey(day))) past.push(ymd(day));
    }
    let history = 0;
    const hist = []; // { tid, code, date, time, bookings: Map(uid -> reservation id) }
    for (const date of past.reverse()) {
      for (const r of routes) {
        const x = id[r.code];
        for (const [i, [time, direction]] of DEPARTURES.entries()) {
          const dep = localToIso(date, time);
          const late = (i + date.length) % 3 === 0 ? 4 : 0; // a few departures left a little late, so reports have something to show
          const actual = new Date(new Date(dep).getTime() + late * 60000).toISOString();
          const done = new Date(new Date(actual).getTime() + 55 * 60000).toISOString();
          const tid = (
            await db.run(
              `INSERT INTO trips (bus_id, route_id, driver_id, service_date, scheduled_departure, actual_departure, completed_at, status, source, direction, delay_minutes)
             VALUES (?,?,?,?,?,?,?, 'completed', 'demo', ?, ?)`,
              x.bus,
              x.route,
              x.driver,
              date,
              dep,
              actual,
              done,
              direction,
              late,
            )
          ).id;
          history++;
          const bookings = new Map();
          for (const s of students.filter((st) => st.code === r.code)) {
            bookings.set(
              s.uid,
              (
                await db.run(
                  "INSERT INTO reservations (trip_id, user_id, stop_id, status, made_by) VALUES (?,?,?, 'completed', 'student')",
                  tid,
                  s.uid,
                  s.stop,
                )
              ).id,
            );
          }
          const fill = riders[r.code].slice(0, Math.max(0, pastBookings(r.code, time, date) - bookings.size));
          if (fill.length) {
            await db.run(
              `INSERT INTO reservations (trip_id, user_id, stop_id, status, made_by)
              SELECT ?, u, s, 'completed', 'student' FROM unnest(?::int[], ?::int[]) AS x(u, s)`,
              tid,
              fill.map((f) => f.uid),
              fill.map((f) => f.stop),
            );
          }
          hist.push({ tid, code: r.code, date, time, bookings });
        }
      }
    }

    // ---- today and the next service day: trips come from the schedules, exactly as in production ----
    let upcoming = 0;
    for (let d = 0, n = 0; n < 2 && d < 7; d++) {
      const day = new Date(now.getTime() + d * 86400000);
      if (!SERVICE_DAYS.split(',').includes(dayKey(day))) continue;
      upcoming += await ensureTrips(db, ymd(day));
      n++;
    }
    const nextMorning = await db.get(
      "SELECT id FROM trips WHERE route_id = ? AND direction = 'to_campus' AND status = 'scheduled' AND scheduled_departure > ? ORDER BY scheduled_departure LIMIT 1",
      id['MIU-05'].route,
      now.toISOString(),
    );
    const omar = students[3];
    if (nextMorning)
      await db.run(
        "INSERT INTO reservations (trip_id, user_id, stop_id, status, made_by) VALUES (?,?,?, 'confirmed', 'student')",
        nextMorning.id,
        omar.uid,
        omar.stop,
      );

    await featureRows(db, { id, students, hist, adminId });

    await db.run(
      "INSERT INTO service_updates (kind, title, message, route_id, created_by) VALUES ('temporary', ?, ?, ?, ?)",
      'Bus 599 at the depot',
      'The spare bus 599 is out of service for brake work. All routes run as normal with their own buses.',
      null,
      adminId,
    );
    const salma = students[0];
    await db.run(
      "INSERT INTO issue_reports (user_id, category, stop_id, route_id, description) VALUES (?, 'collection_point', ?, ?, ?)",
      salma.uid,
      salma.stop,
      id['MIU-01'].route,
      'The shelter at this collection point has no shade in the afternoon.',
    );

    return {
      campus: campusId,
      routes: routes.length,
      stops: routes.length * 3,
      drivers: DRIVERS.length,
      buses: DRIVERS.length + 1,
      schedules: routes.length * DEPARTURES.length + 1,
      students: STUDENTS.length,
      past_riders: Object.values(RIDERS).reduce((a, n) => a + n, 0),
      admins: 2,
      supervisors: 1,
      history_trips: history,
      history_weeks: HISTORY_WEEKS,
      upcoming_trips: upcoming,
    };
  });
}

/** One or two rows per feature, all tied to the people, buses, stops and trips above. */
async function featureRows(db, { id, students, hist, adminId }) {
  const [salma, youssef, , omar, mariam] = students; // see STUDENTS: 0 Salma MIU-01, 1 Youssef MIU-01, 3 Omar MIU-05, 4 Mariam MIU-05
  const stopsOf = (code) => id[code].stops;

  // timetable for Salma (Sun–Thu): the 07:30 bus reaches campus before 09:00, so reminders can recommend it
  for (const day of SERVICE_DAYS.split(',')) {
    await db.run(
      'INSERT INTO class_sessions (user_id, title, day, start, "end", location_text) VALUES (?,?,?,?,?,?)',
      salma.uid,
      'Software Engineering',
      day,
      '09:00',
      '10:30',
      'Building B, Room 204',
    );
    await db.run(
      'INSERT INTO class_sessions (user_id, title, day, start, "end", location_text) VALUES (?,?,?,?,?,?)',
      salma.uid,
      'Web Development Lab',
      day,
      '12:00',
      '13:30',
      'Lab 3',
    );
  }
  // favourites: her own stop and one on another route (visiting family in Heliopolis)
  await db.run(
    'INSERT INTO favorites (user_id, route_id, stop_id, label) VALUES (?,?,?,?)',
    salma.uid,
    id['MIU-01'].route,
    salma.stop,
    'Home',
  );
  await db.run(
    'INSERT INTO favorites (user_id, route_id, stop_id, label) VALUES (?,?,?,?)',
    salma.uid,
    id['MIU-06'].route,
    stopsOf('MIU-06')[0],
    "Grandma's",
  );

  // accessibility: recorded for two buses and two stops; the rest stay "not recorded" (honest default)
  await db.run(
    'INSERT INTO bus_accessibility (bus_id, ramp, priority_seats, step_free, note, updated_by) VALUES (?,1,1,1,?,?)',
    id['MIU-01'].bus,
    'Low floor with a folding ramp at the middle door',
    adminId,
  );
  await db.run(
    'INSERT INTO bus_accessibility (bus_id, ramp, priority_seats, step_free, note, updated_by) VALUES (?,0,1,0,?,?)',
    id['MIU-05'].bus,
    'Two high steps; priority seats at the front',
    adminId,
  );
  await db.run(
    'INSERT INTO stop_accessibility (stop_id, ramp, priority_seats, step_free, note, updated_by) VALUES (?,1,0,1,?,?)',
    salma.stop,
    'Level pavement, kerb ramp at the crossing',
    adminId,
  );
  await db.run(
    'INSERT INTO stop_accessibility (stop_id, ramp, priority_seats, step_free, note, updated_by) VALUES (?,0,0,0,?,?)',
    omar.stop,
    'High kerb, no ramp',
    adminId,
  );

  // off-campus places near collection points, with real coordinates offset ~100 m from the stop (errand planner)
  const near = async (stopId, en, ar, cat, opens, closes) => {
    const st = await db.get('SELECT lat, lng FROM stops WHERE id = ?', stopId);
    await db.run(
      "INSERT INTO places (name_en, name_ar, area, category, lat, lng, default_stay_min, opens, closes, closed_days) VALUES (?,?, 'off_campus', ?,?,?,15,?,?, 'fri')",
      en,
      ar,
      cat,
      st.lat + 0.0009,
      st.lng,
      opens,
      closes,
    );
  };
  await near(salma.stop, 'Pharmacy next to Point 90 Mall', 'صيدلية جنب بوينت 90', 'pharmacy', '09:00', '23:00');
  await near(omar.stop, 'Bank branch near Tiba Mall', 'فرع بنك جنب تيبا مول', 'bank', '08:30', '15:00');

  // ratings: older trips rated; Salma's most recent trip is left unrated so the rating screen can be tried
  const mine = (uid) => hist.filter((h) => h.bookings.has(uid));
  const salmaTrips = mine(salma.uid);
  for (const [i, h] of salmaTrips.slice(0, 2).entries()) {
    await db.run(
      'INSERT INTO trip_ratings (trip_id, user_id, reservation_id, stars, comment) VALUES (?,?,?,?,?)',
      h.tid,
      salma.uid,
      h.bookings.get(salma.uid),
      i ? 4 : 5,
      i ? 'A bit late but comfortable' : 'On time, friendly driver',
    );
  }
  const omarTrip = mine(omar.uid)[0];
  await db.run(
    'INSERT INTO trip_ratings (trip_id, user_id, reservation_id, stars, comment) VALUES (?,?,?,?,?)',
    omarTrip.tid,
    omar.uid,
    omarTrip.bookings.get(omar.uid),
    3,
    'Air conditioning was weak',
  );

  // lost and found: a pair an admin can match (same bus, same day), plus one unrelated item
  const lastMiu01 = salmaTrips.at(-1);
  await db.run(
    "INSERT INTO lost_found (type, description, bus_id, trip_id, reporter_id) VALUES ('lost', ?, ?, ?, ?)",
    'Black umbrella with a wooden handle',
    id['MIU-01'].bus,
    lastMiu01.tid,
    salma.uid,
  );
  await db.run(
    "INSERT INTO lost_found (type, description, bus_id, trip_id, reporter_id) VALUES ('found', ?, ?, ?, ?)",
    'Black umbrella left on a back seat',
    id['MIU-01'].bus,
    lastMiu01.tid,
    youssef.uid,
  );
  await db.run(
    "INSERT INTO lost_found (type, description, bus_id, reporter_id) VALUES ('lost', ?, ?, ?)",
    'Blue student ID card holder',
    id['MIU-05'].bus,
    mariam.uid,
  );

  // SOS: one resolved alert from history (a new one would look like a real emergency); no GPS was known, so no position
  const sosTrip = mine(omar.uid)[1];
  await db.run(
    `INSERT INTO sos_alerts (user_id, user_name, bus_id, trip_id, status, created_at, acknowledged_by, acknowledged_at, resolved_by, resolved_at)
    VALUES (?,?,?,?, 'resolved', ?, ?, ?, ?, ?)`,
    omar.uid,
    'Omar Nasser',
    id['MIU-05'].bus,
    sosTrip.tid,
    `${sosTrip.date}T06:00:00Z`,
    adminId,
    `${sosTrip.date}T06:02:00Z`,
    adminId,
    `${sosTrip.date}T06:20:00Z`,
  );

  // a resolved issue report (the open one is added below)
  const resolvedIssue = await db.run(
    "INSERT INTO issue_reports (user_id, category, bus_id, route_id, description, status, admin_note, admin_resolved, student_resolved, updated_at) VALUES (?, 'bus', ?, ?, ?, 'resolved', ?, true, true, now())",
    omar.uid,
    id['MIU-05'].bus,
    id['MIU-05'].route,
    'The air conditioning on bus 505 is not cooling.',
    'Serviced at the depot; cooling checked.',
  );
  await db.run(
    "INSERT INTO issue_messages (issue_id, sender, body) VALUES (?, 'admin', ?)",
    resolvedIssue.id,
    'Serviced at the depot; cooling checked.',
  );

  // notifications for Salma: one read, one unread
  await db.run(
    "INSERT INTO notifications (user_id, kind, title, body, dedupe_key, read) VALUES (?, 'report', ?, ?, 'seed:welcome', 1)",
    salma.uid,
    'Welcome to Campus in Motion',
    'Your route and collection point are set. Open Track to follow your bus.',
  );
  await db.run(
    "INSERT INTO notifications (user_id, kind, title, body, dedupe_key, read) VALUES (?, 'update', ?, ?, 'seed:599', 0)",
    salma.uid,
    'Bus 599 at the depot',
    'The spare bus is out of service. Your route runs as normal.',
  );
}

/**
 * Connectivity checks for ANY dataset (not only this one): each returns the rows that break a rule, so an empty list = pass.
 * These are the "is the data logically connected" rules the QA audit found missing from the old data.
 */
export const CONNECTIVITY_CHECKS = [
  ['exactly one campus', 'SELECT COUNT(*) AS campuses FROM stops WHERE is_campus = 1 HAVING COUNT(*) <> 1'],
  [
    'every active route has at least 2 collection points',
    'SELECT r.code FROM routes r WHERE r.active = 1 AND (SELECT COUNT(*) FROM route_stops rs WHERE rs.route_id = r.id) < 2',
  ],
  [
    'every active route has an in-service bus',
    "SELECT r.code FROM routes r WHERE r.active = 1 AND NOT EXISTS (SELECT 1 FROM buses b WHERE b.route_id = r.id AND b.status <> 'out_of_service')",
  ],
  [
    'every in-service bus has a route and a driver',
    "SELECT number FROM buses WHERE status <> 'out_of_service' AND (route_id IS NULL OR driver_id IS NULL)",
  ],
  [
    'no driver is assigned to two buses',
    'SELECT driver_id FROM buses WHERE driver_id IS NOT NULL GROUP BY driver_id HAVING COUNT(*) > 1',
  ],
  [
    'no two drivers share a phone or licence number',
    'SELECT phone FROM drivers WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) > 1 UNION ALL SELECT license_no FROM drivers WHERE license_no IS NOT NULL GROUP BY license_no HAVING COUNT(*) > 1',
  ],
  [
    'every collection point is on a route',
    'SELECT s.name FROM stops s WHERE s.is_campus = 0 AND NOT EXISTS (SELECT 1 FROM route_stops rs WHERE rs.stop_id = s.id)',
  ],
  [
    'every active student has a route and a collection point on it',
    `SELECT u.email FROM users u WHERE u.role = 'student' AND u.active = 1
     AND (u.route_id IS NULL OR u.stop_id IS NULL OR NOT EXISTS (SELECT 1 FROM route_stops rs WHERE rs.route_id = u.route_id AND rs.stop_id = u.stop_id))`,
  ],
  [
    'no student is on an inactive route',
    "SELECT u.email FROM users u JOIN routes r ON r.id = u.route_id WHERE u.role = 'student' AND r.active = 0",
  ],
  // QA-BR004: a bus may be lent to another route, so "schedule route = bus route" is no longer a rule. What must hold is that
  // nobody is needed in two places: same bus, a shared day, same route within 15 min or another route within 60 min.
  [
    "every active schedule has a driver (its own or its bus's)",
    `SELECT s.id FROM schedules s JOIN buses b ON b.id = s.bus_id
     WHERE s.active = 1 AND COALESCE(s.driver_id, b.driver_id) IS NULL`,
  ],
  [
    'no bus is scheduled in two places at once (lending included)',
    `SELECT a.id, b.id AS other FROM schedules a JOIN schedules b
     ON a.bus_id = b.bus_id AND a.id < b.id AND a.active = 1 AND b.active = 1 AND string_to_array(a.days, ',') && string_to_array(b.days, ',')
     WHERE abs(extract(epoch FROM (a.depart_time::time - b.depart_time::time)) / 60) < CASE WHEN a.route_id = b.route_id THEN 16 ELSE 60 END`,
  ],
  [
    'no active schedule is on an out-of-service bus',
    "SELECT s.id FROM schedules s JOIN buses b ON b.id = s.bus_id WHERE s.active = 1 AND b.status = 'out_of_service'",
  ],
  [
    'no bus has two live trips in two places at once (lending included)',
    `SELECT a.id, b.id AS other FROM trips a JOIN trips b
     ON a.bus_id = b.bus_id AND a.id < b.id AND a.service_date = b.service_date
     AND a.status IN ('scheduled','preparing','departed') AND b.status IN ('scheduled','preparing','departed')
     WHERE abs(extract(epoch FROM (a.scheduled_departure - b.scheduled_departure)) / 60) < CASE WHEN a.route_id = b.route_id THEN 16 ELSE 60 END`,
  ],
  [
    'every trip that ran or will run has a driver',
    "SELECT t.id FROM trips t WHERE t.status <> 'cancelled' AND t.driver_id IS NULL",
  ],
  [
    'no trip is left "departed" from an earlier day',
    "SELECT t.id FROM trips t WHERE t.status = 'departed' AND t.service_date < (now() AT TIME ZONE 'Africa/Cairo')::date",
  ],
  [
    'no trip is left "scheduled" from an earlier day',
    "SELECT t.id FROM trips t WHERE t.status IN ('scheduled','preparing') AND t.service_date < (now() AT TIME ZONE 'Africa/Cairo')::date",
  ],
  [
    "every booking is at a collection point on the trip's route",
    `SELECT rs.id FROM reservations rs JOIN trips t ON t.id = rs.trip_id
     WHERE rs.stop_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM route_stops x WHERE x.route_id = t.route_id AND x.stop_id = rs.stop_id)`,
  ],
  [
    'no trip has more confirmed seats than its bus',
    `SELECT t.id FROM trips t JOIN buses b ON b.id = t.bus_id
     WHERE (SELECT COUNT(*) FROM reservations r WHERE r.trip_id = t.id AND r.status = 'confirmed') > b.capacity`,
  ],
  [
    'finished trips hold no confirmed seats',
    "SELECT r.id FROM reservations r JOIN trips t ON t.id = r.trip_id WHERE r.status = 'confirmed' AND t.status IN ('completed','cancelled')",
  ],
];

export async function verifyDataset(db) {
  const out = [];
  for (const [name, sql] of CONNECTIVITY_CHECKS) {
    const bad = await db.all(sql);
    out.push({ name, ok: bad.length === 0, bad: bad.slice(0, 5) });
  }
  return out;
}
