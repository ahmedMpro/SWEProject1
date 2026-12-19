import { config } from './config.js';
import { openDb } from './db/pool.js';
import { createApp } from './app.js';
import { seedReference, seedUsers } from './db/seed.js';
import { ensureTrips, closeMissedTrips } from './services/transit.js';
import { runNotificationPass, settleNotifications } from './services/notifier.js';
import { runAnomalyPass } from './services/anomaly.js';
import { releaseAbandonedSimKeys } from './services/simulator.js';
import { runReminderPass } from './services/reminders.js';
import { ymd } from './util.js';
import { createLeaderLock } from './leader.js';
import { startMailWorker, stopMailWorker } from './services/mailer.js';
import { purgeRevokedSessions } from './services/auth.js';
import { MINUTE_MS, DAY_MS } from './units.js';

// While services move to async (Sprint 1), a not-yet-converted one can leave a rejected promise behind. Log it instead
// of crashing the server, so every member can keep running the app while the others convert their files.
process.on('unhandledRejection', (e) => console.error('[unhandled]', e?.message ?? e));

/** Run a startup/background job; a failure is logged and never stops the server. */
async function job(name, fn) {
  try {
    await fn();
  } catch (e) {
    console.error(`[${name}]`, e?.message ?? e);
  }
}

const db = await openDb();
await seedReference(db);
if (!config.isProd) await seedUsers(db);

// Only one server at a time runs the background jobs (PostgreSQL advisory lock); the others skip them quietly.
const leader = createLeaderLock(db);
let tripsEnsuredOn = null; // the day ensureTrips last ran on this server; a server that becomes leader later runs it too
if (await leader.check()) {
  tripsEnsuredOn = ymd();
  await job('closeMissedTrips', () => closeMissedTrips(db));
  await job('ensureTrips', () => ensureTrips(db));
}

const app = createApp(db);
// Email retry worker: safe on every server (claims rows with FOR UPDATE SKIP LOCKED), so it is not leader-only.
// Recovers messages still queued from before a restart.
startMailWorker(db);
const server = app.listen(config.port, () => {
  console.log(`Campus in Motion API on http://localhost:${config.port}`);
  if (config.simKey) console.log('Campus Simulator API is on (/api/sim). Start the simulator app with: npm run sim');
});

let lastReminder = 0;
let lastRevokedSessionPurge = 0;
let ticking = false; // a slow pass (e.g. on a remote database) never overlaps the next one
const timer = setInterval(async () => {
  if (ticking) return;
  ticking = true;
  try {
    const isLeader = await leader.check();
    if (!isLeader) return;
    if (tripsEnsuredOn !== ymd()) {
      tripsEnsuredOn = ymd();
      await job('closeMissedTrips', () => closeMissedTrips(db));
      await job('ensureTrips', () => ensureTrips(db));
    }
    await job('notifications', () => runNotificationPass(db));
    await job('anomalies', () => runAnomalyPass(db));
    await job('simulatorCleanup', () => releaseAbandonedSimKeys(db)); // a closed simulator tab never holds a bus for ever
    if (Date.now() - lastReminder > MINUTE_MS) {
      lastReminder = Date.now();
      await job('reminders', () => runReminderPass(db));
    }
    if (Date.now() - lastRevokedSessionPurge > DAY_MS) {
      lastRevokedSessionPurge = Date.now();
      await job('revokedSessionCleanup', () => purgeRevokedSessions(db));
    }
  } finally {
    ticking = false;
  }
}, 5000);

function shutdown() {
  stopMailWorker();
  clearInterval(timer);
  server.close(() => {
    settleNotifications()
      .finally(() => leader.release())
      .finally(() => db.close())
      .finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
