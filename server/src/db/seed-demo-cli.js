// npm run db:reset-demo -- --yes                        wipe a LOCAL database and load the small connected demo dataset
// npm run db:reset-demo -- --yes --allow-remote         same, on a hosted database (e.g. the shared Neon one) — DESTRUCTIVE
// npm run db:reset-demo -- --verify-only                only run the connectivity checks and print the summary (read-only)
// npm run db:reset-demo -- --url=postgres://…           target another database than DATABASE_URL
//
// What it does: empties every table (schema and migration history are kept), then inserts seed-demo.js, then runs the
// connectivity checks and prints a per-route summary so you can see that routes, stops, buses, drivers, students and trips
// all point at each other. See docs/DEMO_DATA.md.
import { config } from '../config.js';
import { openDb } from './pool.js';
import { wipeAll, seedDemo, verifyDataset, DEMO_PASSWORDS } from './seed-demo.js';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const url = (args.find((a) => a.startsWith('--url=')) ?? '').slice(6) || config.databaseUrl;
const host = new URL(url).hostname;
const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);

if (config.isProd) {
  console.error('db:reset-demo refuses to run with NODE_ENV=production.');
  process.exit(1);
}
console.log(`database: ${host}/${new URL(url).pathname.slice(1)}${local ? ' (local)' : ' (REMOTE)'}`);

const db = await openDb(url);
try {
  if (!has('--verify-only')) {
    if (!has('--yes')) throw new Error('This deletes ALL rows in that database. Re-run with --yes to confirm.');
    if (!local && !has('--allow-remote'))
      throw new Error(
        `"${host}" is not this machine. To wipe a hosted/shared database add --allow-remote (tell your team first, and take a backup or a Neon branch).`,
      );
    const wiped = await db.tx(() => wipeAll(db));
    console.log(`emptied ${wiped} tables`);
    console.log('loaded:', JSON.stringify(await seedDemo(db)));
    console.log(
      `accounts: admin@campus.test / ${DEMO_PASSWORDS.admin} · student@campus.test / ${DEMO_PASSWORDS.student} · driver1..driver3 / ${DEMO_PASSWORDS.driver} · supervisor@campus.test / ${DEMO_PASSWORDS.supervisor}`,
    );
  }
  await printSummary(db);
  const checks = await verifyDataset(db);
  console.log('\nconnectivity checks:');
  for (const c of checks)
    console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : `  -> ${JSON.stringify(c.bad)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(failed ? `\n${failed} check(s) failed.` : `\nall ${checks.length} checks passed.`);
  if (failed) process.exitCode = 1;
} catch (e) {
  console.error(`db:reset-demo: ${e.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}

async function printSummary(db) {
  const n = async (sql) => (await db.get(sql)).c;
  console.log(
    `\ntotals: routes ${await n('SELECT COUNT(*) AS c FROM routes')}, collection points ${await n('SELECT COUNT(*) AS c FROM stops WHERE is_campus = 0')}, buses ${await n('SELECT COUNT(*) AS c FROM buses')}, drivers ${await n('SELECT COUNT(*) AS c FROM drivers')}, students ${await n("SELECT COUNT(*) AS c FROM users WHERE role = 'student'")}, admins ${await n("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'")}, trips ${await n('SELECT COUNT(*) AS c FROM trips')}, bookings ${await n('SELECT COUNT(*) AS c FROM reservations')}`,
  );
  for (const r of await db.all('SELECT * FROM routes ORDER BY code')) {
    const stops = await db.all(
      'SELECT s.name FROM route_stops rs JOIN stops s ON s.id = rs.stop_id WHERE rs.route_id = ? ORDER BY rs.seq DESC',
      r.id,
    );
    const buses = await db.all(
      'SELECT b.number, b.status, d.name AS driver, d.username FROM buses b LEFT JOIN drivers d ON d.id = b.driver_id WHERE b.route_id = ? ORDER BY b.number',
      r.id,
    );
    const students = await db.all(
      "SELECT u.name, s.name AS stop FROM users u LEFT JOIN stops s ON s.id = u.stop_id WHERE u.role = 'student' AND u.route_id = ? ORDER BY u.name",
      r.id,
    );
    const sched = await db.all(
      `SELECT s.depart_time, s.direction, b.number, CASE WHEN b.route_id <> s.route_id THEN hr.code END AS lent_from
      FROM schedules s JOIN buses b ON b.id = s.bus_id LEFT JOIN routes hr ON hr.id = b.route_id WHERE s.route_id = ? AND s.active = 1 ORDER BY s.depart_time`,
      r.id,
    );
    console.log(`\n${r.code} ${r.name} [${r.active ? 'running' : 'off'}]`);
    console.log(`  path (morning): ${stops.map((s) => s.name).join(' -> ')} -> campus`);
    console.log(
      `  bus: ${buses.map((b) => `${b.number} (${b.status}) driven by ${b.driver ?? 'NOBODY'}${b.username ? ` [login ${b.username}]` : ''}`).join('; ') || 'none'}`,
    );
    console.log(
      `  departures: ${sched.map((s) => `${s.depart_time} ${s.direction === 'to_campus' ? 'to campus' : 'from campus'}${s.lent_from ? ` (bus ${s.number} lent from ${s.lent_from})` : ''}`).join(', ') || 'none'}`,
    );
    console.log(`  students: ${students.map((s) => `${s.name} @ ${s.stop}`).join('; ') || 'none'}`);
  }
  const spare = await db.all(
    "SELECT number, status, status_note FROM buses WHERE route_id IS NULL OR status = 'out_of_service'",
  );
  for (const b of spare) console.log(`\nspare/out of service: bus ${b.number} (${b.status}) ${b.status_note ?? ''}`);
}
