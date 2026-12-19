// Single-instance guard for the background jobs (simulator, ensureTrips, notification, anomaly and reminder passes).
// Several servers may share one database (a teammate's laptop, a second deployment instance). Only one of them may run
// the jobs at a time, or they would move the simulated buses and create notifications twice. The server that holds a
// PostgreSQL session-level advisory lock is the leader; the others skip the jobs quietly and take over when it goes away.
//
// The lock belongs to one database connection, so that connection is kept out of the pool for as long as we lead. If it
// dies, PostgreSQL frees the lock by itself and another server (or this one, on its next check) takes it.
// Not compatible with a transaction-pooling proxy (a Neon "-pooler" host, pgbouncer): there a session lock is meaningless.
// Use the direct connection string for DATABASE_URL, or the jobs may run on every server.

export const JOBS_LOCK_KEY = 724164; // arbitrary constant; pool.js uses 724163 for migrations

export function createLeaderLock(db, { key = JOBS_LOCK_KEY, log = console } = {}) {
  let client = null;
  let announced = null; // last state we logged, so a change is reported once and not every 5 seconds

  const say = (leader) => {
    if (announced === leader) return;
    announced = leader;
    log.log(
      leader
        ? '[leader] this server runs the background jobs'
        : '[leader] another server runs the background jobs; this one skips them',
    );
  };

  function drop(c, destroy) {
    if (client === c) client = null;
    try {
      c.release(destroy ? true : undefined);
    } catch {
      /* already released */
    }
  }

  /** True when this server holds the lock (taking it if it is free). Never throws: a database error means "not leader". */
  async function check() {
    try {
      if (client) {
        await client.query('SELECT 1'); // still alive? a dead connection has already lost its lock
        say(true);
        return true;
      }
    } catch (e) {
      log.error('[leader] lock connection lost:', e?.message ?? e);
      drop(client, true);
    }
    let c;
    try {
      c = await db.pool.connect();
      const { rows } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [key]);
      if (!rows[0].ok) {
        c.release();
        say(false);
        return false;
      }
      c.on('error', (e) => {
        log.error('[leader] lock connection error:', e?.message ?? e);
        drop(c, true);
      });
      client = c;
      say(true);
      return true;
    } catch (e) {
      log.error('[leader] could not check the lock:', e?.message ?? e);
      if (c)
        try {
          c.release(true);
        } catch {
          /* ignore */
        }
      say(false);
      return false;
    }
  }

  /** Give the lock up (shutdown, tests). Safe to call when not leader. */
  async function release() {
    const c = client;
    if (!c) return;
    client = null;
    try {
      await c.query('SELECT pg_advisory_unlock($1)', [key]);
      c.release();
    } catch {
      c.release(true);
    }
    announced = null;
  }

  return { check, release, isLeader: () => client !== null };
}
