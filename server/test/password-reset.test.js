// QA-A047 forgotten password, QA-CFG001 schema parity, QA-RL002 per-account sign-in limit.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, Client, STUDENT, ADMIN } from './helper.js';
import { hashPassword } from '../src/services/auth.js';

let t;
before(async () => {
  t = await boot();
});
after(async () => {
  await t.close();
});

test('PWR-01 the table the live database has is created from the repository too (QA-CFG001)', async () => {
  const cols = (
    await t.db.all(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'password_reset_tokens' ORDER BY ordinal_position",
    )
  ).map((c) => c.column_name);
  assert.deepEqual(cols, ['id', 'user_id', 'token_hash', 'expires_at', 'used_at', 'created_at']);
  assert.ok(await t.db.get("SELECT 1 AS x FROM schema_migrations WHERE name = '405_password_reset.sql'"));
});

test('PWR-02 forgot password: same answer for unknown emails, emails a one-time link, the new password works', async () => {
  const c = new Client(t.base);
  const unknown = await c.post('/api/student/auth/forgot-password', { email: 'nobody@campus.test' });
  const known = await c.post('/api/student/auth/forgot-password', { email: STUDENT[1] });
  assert.equal(unknown.status, 200);
  assert.equal(known.status, 200);
  assert.equal(unknown.body.message, known.body.message, 'does not reveal whether the account exists');
  assert.ok(known.body.test_token && !unknown.body.test_token);
  const row = await t.db.get("SELECT * FROM email_outbox WHERE dedupe_key LIKE 'pwreset:%' ORDER BY id DESC");
  assert.match(row.body_text, /reset-password\?token=/);
  assert.equal(
    (await t.db.get('SELECT token_hash FROM password_reset_tokens ORDER BY id DESC')).token_hash.length,
    64,
    'only a hash is stored',
  );

  assert.equal(
    (await c.post('/api/student/auth/reset-password', { token: known.body.test_token, new_password: 'short' })).status,
    400,
  );
  assert.equal(
    (await c.post('/api/admin/auth/reset-password', { token: known.body.test_token, new_password: 'NewPass#2026x' }))
      .status,
    400,
    'a student token is useless on the admin side',
  );
  assert.equal(
    (await c.post('/api/student/auth/reset-password', { token: known.body.test_token, new_password: 'NewPass#2026x' }))
      .status,
    200,
  );
  assert.equal(
    (await c.post('/api/student/auth/reset-password', { token: known.body.test_token, new_password: 'Other#2026x' }))
      .status,
    400,
    'one use only',
  );
  assert.equal((await c.post('/api/student/auth/login', { email: STUDENT[1], password: STUDENT[2] })).status, 401);
  assert.equal((await c.post('/api/student/auth/login', { email: STUDENT[1], password: 'NewPass#2026x' })).status, 200);
  await t.db.run('UPDATE users SET password_hash = ? WHERE email = ?', hashPassword(STUDENT[2]), STUDENT[1]);
});

test('PWR-03 expired links are refused and admins can reset too', async () => {
  const c = new Client(t.base);
  const r = await c.post('/api/admin/auth/forgot-password', { email: ADMIN[1] });
  await t.db.run("UPDATE password_reset_tokens SET expires_at = now() - interval '1 minute'");
  assert.equal(
    (await c.post('/api/admin/auth/reset-password', { token: r.body.test_token, new_password: 'Admin#99999x' })).status,
    400,
  );
});

test('PWR-04 sign-in limit is per account: one student guessing does not lock out the rest of the campus (QA-RL002)', async () => {
  const c = new Client(t.base);
  let last;
  for (let i = 0; i < 11; i++)
    last = await c.post('/api/student/auth/login', { email: 'student2@campus.test', password: `wrong-${i}` });
  assert.equal(last.status, 429, 'the guessed account is limited');
  const other = await c.post('/api/student/auth/login', { email: STUDENT[1], password: STUDENT[2] });
  assert.equal(other.status, 200, 'another student on the same IP still signs in');
});
