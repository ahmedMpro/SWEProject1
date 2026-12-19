import { hashPassword } from '../services/auth.js';
import { config } from '../config.js';
import { applyStandardTimetable } from '../services/timetable.js';

const CAMPUS = { name: 'University Campus', lat: 30.017, lng: 31.478, area: 'University' };
const ROUTES = [
  {
    code: 'R1',
    name: 'New Cairo',
    area: 'New Cairo',
    stops: [
      ['New Cairo Hub', 30.042, 31.43],
      ['Mall Corner', 30.036, 31.445],
      ['Ring Road Link', 30.029, 31.46],
    ],
  },
  {
    code: 'R2',
    name: 'Heliopolis',
    area: 'Heliopolis',
    stops: [
      ['Heliopolis Square', 30.078, 31.405],
      ['Garden Corner', 30.065, 31.43],
      ['Airport Road Link', 30.05, 31.45],
    ],
  },
  {
    code: 'R3',
    name: 'Nasr City',
    area: 'Nasr City',
    stops: [
      ['Nasr City Hub', 30.02, 31.405],
      ['Stadium Corner', 30.023, 31.425],
      ['Bridge Link', 30.02, 31.45],
    ],
  },
  {
    code: 'R4',
    name: '6th of October',
    area: '6th of October',
    active: 0,
    stops: [
      ['October Plaza', 30.0, 31.38],
      ['Gardens Gate', 30.005, 31.395],
      ['Mehwar Link', 30.01, 31.42],
    ],
  },
];
const DRIVERS = [
  ['Ahmed Hassan', '+20 100 000 0101', 'L-48210'],
  ['Mahmoud Saleh', '+20 100 000 0102', 'L-48377'],
  ['Omar Khaled', '+20 100 000 0103', 'L-50122'],
  ['Youssef Adel', '+20 100 000 0104', 'L-50871'],
  ['Karim Nabil', '+20 100 000 0105', 'L-51349'],
  ['Tarek Samir', '+20 100 000 0106', 'L-52004'],
];
const BUSES = [
  // number, capacity, driverIdx, routeCode, status
  ['204', 40, 0, 'R1', 'waiting'],
  ['311', 35, 1, 'R2', 'waiting'],
  ['156', 45, 2, 'R3', 'waiting'],
  ['207', 40, 3, 'R1', 'waiting'],
  ['118', 35, 4, 'R2', 'waiting'],
  ['330', 30, 5, 'R3', 'out_of_service'],
];

/** Reference data (routes, stops, buses, drivers, schedules). Idempotent: skipped when stops already exist. */
export async function seedReference(db) {
  if ((await db.get('SELECT COUNT(*) AS c FROM stops')).c > 0) return false;
  await db.tx(async () => {
    await db.run(
      'INSERT INTO stops (name, lat, lng, area, is_campus) VALUES (?,?,?,?,1)',
      CAMPUS.name,
      CAMPUS.lat,
      CAMPUS.lng,
      CAMPUS.area,
    );
    const routeIds = {};
    for (const r of ROUTES) {
      const rid = (
        await db.run(
          'INSERT INTO routes (code, name, area, active) VALUES (?,?,?,?)',
          r.code,
          r.name,
          r.area,
          r.active ?? 1,
        )
      ).id;
      routeIds[r.code] = rid;
      for (const [i, [name, lat, lng]] of r.stops.entries()) {
        const sid = (await db.run('INSERT INTO stops (name, lat, lng, area) VALUES (?,?,?,?)', name, lat, lng, r.area))
          .id;
        await db.run('INSERT INTO route_stops (route_id, stop_id, seq) VALUES (?,?,?)', rid, sid, i + 1);
      }
    }
    const driverIds = [];
    for (const [n, p, l] of DRIVERS)
      driverIds.push((await db.run('INSERT INTO drivers (name, phone, license_no) VALUES (?,?,?)', n, p, l)).id);
    for (const [i, [num, cap, di, rc, st]] of BUSES.entries()) {
      await db.run(
        'INSERT INTO buses (number, plate, capacity, driver_id, route_id, status) VALUES (?,?,?,?,?,?)',
        num,
        `CM ${1000 + i * 37}`,
        cap,
        driverIds[di],
        routeIds[rc],
        st,
      );
    }
    await applyStandardTimetable(db);
    await db.run("UPDATE buses SET status_note = 'Brake inspection scheduled' WHERE number = '330'");
  });
  return true;
}

/** Development/demo accounts. Never created automatically in production. */
export async function seedUsers(db) {
  if ((await db.get('SELECT COUNT(*) AS c FROM users')).c > 0) return false;
  const r1 = (await db.get("SELECT id FROM routes WHERE code='R1'")).id;
  const r2 = (await db.get("SELECT id FROM routes WHERE code='R2'")).id;
  const stopOf = async (rid, seq) =>
    (await db.get('SELECT stop_id AS id FROM route_stops WHERE route_id=? AND seq=?', rid, seq)).id;
  const add = (role, email, name, pw, extra = {}) =>
    db.run(
      'INSERT INTO users (role, email, name, password_hash, student_no, route_id, stop_id, walk_minutes) VALUES (?,?,?,?,?,?,?,?)',
      role,
      email,
      name,
      hashPassword(pw),
      extra.no ?? null,
      extra.route ?? null,
      extra.stop ?? null,
      extra.walk ?? 5,
    );
  await add('admin', 'admin@campus.test', 'Transport Admin', config.seedAdminPassword);
  await add('admin', 'operations@campus.test', 'Operations Desk', config.seedAdminPassword);
  await add('student', 'student@campus.test', 'Salma Ibrahim', config.seedStudentPassword, {
    no: '20230001',
    route: r1,
    stop: await stopOf(r1, 3),
    walk: 6,
  });
  await add('student', 'student2@campus.test', 'Omar Nasser', config.seedStudentPassword, {
    no: '20230002',
    route: r2,
    stop: await stopOf(r2, 2),
    walk: 4,
  });
  await add('student', 'student3@campus.test', 'Laila Mostafa', config.seedStudentPassword, { no: '20230003' });
  // Bus supervisor (docs/BUS_SUPERVISOR_PLAN.md): watches the two R1 buses, 204 and 207.
  if (config.seedSupervisorPassword) {
    const sup = (await add('supervisor', 'supervisor@campus.test', 'Hana Supervisor', config.seedSupervisorPassword))
      .id;
    await db.run("UPDATE users SET phone = '+20 100 000 0201' WHERE id = ?", sup);
    const admin = (await db.get("SELECT id FROM users WHERE email = 'admin@campus.test'")).id;
    for (const number of ['204', '207']) {
      const bus = await db.get('SELECT id FROM buses WHERE number = ?', number);
      if (bus)
        await db.run(
          'INSERT INTO bus_supervisors (supervisor_id, bus_id, assigned_by) VALUES (?,?,?)',
          sup,
          bus.id,
          admin,
        );
    }
  }
  return true;
}

export async function createAdmin(db, email, name, password) {
  return (
    await db.run(
      'INSERT INTO users (role, email, name, password_hash) VALUES (?,?,?,?)',
      'admin',
      email.toLowerCase(),
      name,
      hashPassword(password),
    )
  ).id;
}
