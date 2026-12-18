import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openTestDb } from './helper.js';

const { createLeaderLock } = await import('../src/leader.js');
const quiet = { log() {}, error() {} };

test('LEAD-01 only one server holds the background-jobs lock; another takes over when it lets go', async () => {
  const a = await openTestDb();
  const b = await openTestDb(); // a second "server" on the same database
  const lockA = createLeaderLock(a, { log: quiet });
  const lockB = createLeaderLock(b, { log: quiet });
  try {
    assert.equal(await lockA.check(), true);
    assert.equal(await lockB.check(), false, 'a second server skips the jobs');
    assert.equal(await lockA.check(), true, 'the leader stays leader');
    await lockA.release();
    assert.equal(lockA.isLeader(), false);
    assert.equal(await lockB.check(), true, 'the other server takes over');
    assert.equal(await lockA.check(), false);
  } finally {
    await lockA.release();
    await lockB.release();
    await a.close();
    await b.close();
  }
});

test('LEAD-02 a lost lock connection is noticed and the lock is taken again', async () => {
  const a = await openTestDb();
  const lock = createLeaderLock(a, { log: quiet });
  try {
    assert.equal(await lock.check(), true);
    // kill the leader's own backend connection, as a network drop would
    const { rows } = await a.pool.query(
      "SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND objid = 724164 AND granted",
    );
    await a.pool.query('SELECT pg_terminate_backend($1)', [rows[0].pid]);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await lock.check(), true, 'it re-acquires on a fresh connection');
  } finally {
    await lock.release();
    await a.close();
  }
});
