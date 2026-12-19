// npm run seed:miu                    add the MIU QA dataset to DATABASE_URL, then run the integrity checks
// npm run seed:miu -- --dry-run       same, inside a transaction that is rolled back (nothing is saved)
// npm run seed:miu -- --verify-only   only the integrity checks and the per-route report
// See seed-miu.js and docs/SEED_MIU.md.
import { config } from '../config.js';
import { openDb } from './pool.js';
import { seedMiu, verifyMiu, reportMiu } from './seed-miu.js';

const args = new Set(process.argv.slice(2));
if (config.isProd) {
  console.error('seed:miu refuses to run with NODE_ENV=production (it creates accounts with development passwords).');
  process.exit(1);
}
const dry = args.has('--dry-run');
console.log(`database: ${new URL(config.databaseUrl).hostname}${dry ? '  (dry run: everything is rolled back)' : ''}`);

class DryRun extends Error {}
const db = await openDb();
try {
  if (args.has('--verify-only')) {
    print(null, await verifyMiu(db), await reportMiu(db));
  } else {
    const passwords = {
      admin: config.seedAdminPassword,
      student: config.seedStudentPassword,
      driver: process.env.SEED_DRIVER_PASSWORD || 'Driver#12345',
    };
    try {
      await db.tx(async () => {
        const summary = await seedMiu(db, { passwords });
        print(summary, await verifyMiu(db), await reportMiu(db));
        if (dry) throw new DryRun();
      });
      console.log('\nSaved.');
    } catch (e) {
      if (!(e instanceof DryRun)) throw e;
      console.log('\nDry run: rolled back, nothing was saved.');
    }
  }
} catch (e) {
  console.error(`seed:miu failed, nothing was saved: ${e.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}

function print(summary, checks, report) {
  if (summary) {
    console.log(`\ncampus: ${summary.campus}`);
    console.log('added:', JSON.stringify(summary.added, null, 1));
    if (Object.keys(summary.skipped).length) console.log('skipped (already present):', JSON.stringify(summary.skipped));
    if (summary.fullTrip) console.log('full-bus test trip:', JSON.stringify(summary.fullTrip));
    if (summary.durations)
      console.log('morning run length (normal traffic, straight-line path):', JSON.stringify(summary.durations));
  }
  console.log('\ntotals:', JSON.stringify(report.counts));
  for (const r of report.routes) {
    console.log(
      `\n${r.code} ${r.name}  [${r.active ? 'active' : 'inactive'}, ${r.avg_speed_kmh} km/h]  students ${r.students} (${r.active_students} active)  buses: ${r.buses ?? '-'}`,
    );
    for (const [i, s] of r.stops.entries()) console.log(`   ${i + 1}. ${s.name}  (${s.lat}, ${s.lng})`);
    console.log(`   ${r.stops.length + 1}. MIU campus`);
  }
  console.log('\nintegrity checks:');
  for (const c of checks)
    console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : `  -> ${JSON.stringify(c.bad)}`}`);
  if (checks.some((c) => !c.ok)) {
    process.exitCode = 1;
    throw new Error('integrity checks failed');
  }
}
