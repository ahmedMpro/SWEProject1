import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helper.js';

const { sendEmail, setMailProvider, runMailTick, backoffSeconds, isPermanentFailure, SKIP_LABEL, RESERVED_LABEL } =
  await import('../src/services/mailer.js');

let t;
before(async () => {
  t = await boot();
});
after(async () => {
  setMailProvider(null);
  await t.close();
});
beforeEach(async () => {
  await t.db.run('DELETE FROM email_outbox');
  setMailProvider(null);
});

const uid = async () => (await t.db.get("SELECT id FROM users WHERE email = 'student@campus.test'")).id;
const send = async (key) => sendEmail(t.db, { userId: await uid(), subject: 'M4 test mail', text: 'Body', key });
const queue = (id) => t.db.get('SELECT * FROM email_queue WHERE outbox_id = ?', id);
const outbox = (id) => t.db.get('SELECT status, error, sent_at FROM email_outbox WHERE id = ?', id);
const quiet = () => {
  const e = console.error;
  console.error = () => {};
  return () => {
    console.error = e;
  };
};

test('MAILQ-01 success: sent on the first attempt, with attempts and time recorded', async () => {
  const seen = [];
  setMailProvider({
    name: 'fake',
    send: async (m) => {
      seen.push(m.to);
      return {};
    },
  });
  const r = await send('q1');
  assert.equal(r.status, 'sent');
  assert.equal(seen.length, 1);
  const q = await queue(r.id);
  assert.equal(q.state, 'sent');
  assert.equal(q.attempts, 1);
  assert.equal(q.last_error, null);
  const o = await outbox(r.id);
  assert.equal(o.status, 'sent');
  assert.ok(o.sent_at);
  assert.equal((await runMailTick(t.db)).processed, 0, 'nothing left to do');
});

test('MAILQ-02 transient failure is retried after a growing delay, then sent', async () => {
  const restore = quiet();
  try {
    let calls = 0;
    setMailProvider({
      name: 'fake',
      send: async () => {
        calls++;
        if (calls < 3) throw new Error('connection reset');
        return {};
      },
    });
    const t0 = Date.now();
    const r = await send('q2');
    assert.equal(r.status, 'queued');
    let q = await queue(r.id);
    assert.equal(q.state, 'queued');
    assert.equal(q.attempts, 1);
    assert.match(q.last_error, /connection reset/);
    assert.match((await outbox(r.id)).error, /retrying/);
    const first = new Date(q.next_retry_at).getTime();
    assert.ok(first >= t0 + backoffSeconds(1) * 1000 - 2000, 'first retry waits the base delay');

    assert.equal((await runMailTick(t.db, { now: t0 + 1000 })).processed, 0, 'not due yet: nothing is sent early');
    assert.equal(calls, 1);

    const second = await runMailTick(t.db, { now: first + 1000 });
    assert.equal(second.queued, 1);
    q = await queue(r.id);
    assert.equal(q.attempts, 2);
    assert.ok(
      new Date(q.next_retry_at).getTime() >= first + 1000 + backoffSeconds(2) * 1000 - 2000,
      'the delay doubles',
    );
    assert.ok(backoffSeconds(2) === 2 * backoffSeconds(1));

    const third = await runMailTick(t.db, { now: new Date(q.next_retry_at).getTime() + 1000 });
    assert.equal(third.sent, 1);
    q = await queue(r.id);
    assert.equal(q.state, 'sent');
    assert.equal(q.attempts, 3);
    assert.equal((await outbox(r.id)).status, 'sent');
    assert.equal(calls, 3);
  } finally {
    restore();
  }
});

test('MAILQ-03 permanent failure is not retried', async () => {
  const restore = quiet();
  try {
    let calls = 0;
    setMailProvider({
      name: 'fake',
      send: async () => {
        calls++;
        throw Object.assign(new Error('550 mailbox unavailable'), { responseCode: 550 });
      },
    });
    const r = await send('q3');
    assert.equal(r.status, 'failed');
    const q = await queue(r.id);
    assert.equal(q.state, 'failed');
    assert.equal(q.attempts, 1);
    assert.match((await outbox(r.id)).error, /permanent failure: 550/);
    assert.equal((await runMailTick(t.db, { now: Date.now() + 86400000 })).processed, 0);
    assert.equal(calls, 1);
    assert.equal(isPermanentFailure(Object.assign(new Error('x'), { responseCode: 421 })), false, '4xx is transient');
    assert.equal(isPermanentFailure(Object.assign(new Error('x'), { code: 'EAUTH' })), true);
  } finally {
    restore();
  }
});

test('MAILQ-04 transient failures stop at max attempts and say so', async () => {
  const restore = quiet();
  try {
    let calls = 0;
    setMailProvider({
      name: 'fake',
      send: async () => {
        calls++;
        throw new Error('timeout');
      },
    });
    const r = await send('q4');
    const max = (await queue(r.id)).max_attempts;
    let now = Date.now();
    for (let i = 1; i < max + 3; i++) {
      now += 3700 * 1000;
      await runMailTick(t.db, { now });
    }
    const q = await queue(r.id);
    assert.equal(q.state, 'failed');
    assert.equal(q.attempts, max);
    assert.equal(calls, max);
    assert.match((await outbox(r.id)).error, new RegExp(`gave up after ${max} attempts`));
  } finally {
    restore();
  }
});

test('MAILQ-05 without an email provider (Brevo or SMTP) the message stays in the outbox, labelled not sent', async () => {
  const r = await send('q5');
  assert.equal(r.status, 'skipped');
  const o = await outbox(r.id);
  assert.equal(o.status, 'skipped');
  assert.equal(o.error, SKIP_LABEL);
  assert.match(o.error, /^not sent: /);
  assert.equal(o.sent_at, null);
  assert.equal((await queue(r.id)).state, 'skipped');
});

test('MAILQ-06 two workers never send the same message twice (SKIP LOCKED)', async () => {
  const restore = quiet();
  try {
    let calls = 0;
    // Queue 6 messages that fail once, so they all become due together.
    setMailProvider({
      name: 'fake',
      send: async () => {
        throw new Error('down');
      },
    });
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push((await send(`q6-${i}`)).id);
    setMailProvider({
      name: 'fake',
      send: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 30));
        return {};
      },
    });
    const later = Date.now() + 3700 * 1000;
    const [a, b] = await Promise.all([
      runMailTick(t.db, { now: later, limit: 3 }),
      runMailTick(t.db, { now: later, limit: 3 }),
    ]);
    assert.equal(a.processed + b.processed, 6);
    assert.equal(calls, 6, 'each message was sent exactly once');
    for (const id of ids) assert.equal((await queue(id)).attempts, 2);
  } finally {
    restore();
  }
});

test('MAILQ-07 a message stuck in "sending" (worker died) is picked up again', async () => {
  const restore = quiet();
  try {
    setMailProvider({
      name: 'fake',
      send: async () => {
        throw new Error('down');
      },
    });
    const r = await send('q7');
    await t.db.run(
      "UPDATE email_queue SET state = 'sending', locked_at = ? WHERE outbox_id = ?",
      new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      r.id,
    );
    setMailProvider({ name: 'fake', send: async () => ({}) });
    const out = await runMailTick(t.db);
    assert.equal(out.sent, 1);
    assert.equal((await queue(r.id)).state, 'sent');
  } finally {
    restore();
  }
});

test('MAILQ-08 after a restart the worker picks up messages that were still queued', async () => {
  const { startMailWorker, stopMailWorker } = await import('../src/services/mailer.js');
  const restore = quiet();
  try {
    setMailProvider({
      name: 'fake',
      send: async () => {
        throw new Error('down');
      },
    });
    const r = await send('q8');
    assert.equal((await queue(r.id)).state, 'queued');
    // "restart": the old process is gone, only the database remembers the message; its retry time has now passed
    stopMailWorker();
    await t.db.run(
      'UPDATE email_queue SET next_retry_at = ? WHERE outbox_id = ?',
      new Date(Date.now() - 1000).toISOString(),
      r.id,
    );
    setMailProvider({ name: 'fake', send: async () => ({}) });
    startMailWorker(t.db, 40, { force: true });
    let state = 'queued';
    for (let i = 0; i < 60 && state !== 'sent'; i++) {
      await new Promise((ok) => setTimeout(ok, 50));
      state = (await queue(r.id)).state;
    }
    assert.equal(state, 'sent', 'the new worker delivered it without any new email being sent');
    assert.equal((await queue(r.id)).attempts, 2);
  } finally {
    stopMailWorker();
    restore();
  }
});

test('MAILQ-09 a real provider never sends to a reserved test address (demo accounts), and still sends to real ones', async () => {
  const seen = [];
  setMailProvider({
    name: 'fake-real',
    real: true,
    send: async (m) => {
      seen.push(m.to);
      return {};
    },
  });
  const demo = await send('q9-demo'); // student@campus.test
  assert.equal(demo.status, 'skipped');
  assert.equal((await outbox(demo.id)).error, RESERVED_LABEL);
  assert.equal(seen.length, 0, 'nothing reached the provider');
  const realUser = await t.db.get(
    "INSERT INTO users (name, email, password_hash, role) VALUES ('Real Person', 'real.person@university.edu', 'x', 'student') RETURNING id",
  );
  try {
    const r = await sendEmail(t.db, { userId: realUser.id, subject: 'M4 test mail', text: 'Body', key: 'q9-real' });
    assert.equal(r.status, 'sent');
    assert.deepEqual(seen, ['real.person@university.edu']);
  } finally {
    await t.db.run('DELETE FROM email_outbox WHERE user_id = ?', realUser.id);
    await t.db.run('DELETE FROM users WHERE id = ?', realUser.id);
  }
});
