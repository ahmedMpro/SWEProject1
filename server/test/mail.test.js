import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, Client, loginAs, ADMIN, STUDENT } from './helper.js';

const { sendEmail, setMailProvider, mailProvider, unsubToken, buildEmailTemplate } =
  await import('../src/services/mailer.js');

const uid = async (db) => (await db.get("SELECT id FROM users WHERE email = 'student@campus.test'")).id;

test('MAIL-00 branded template is responsive and includes the primary action', () => {
  const html = buildEmailTemplate({
    subject: 'Reset your password',
    text: 'Use the secure link below.',
    actionUrl: 'https://example.test/reset-password?token=abc',
    actionLabel: 'Choose a new password',
  });
  assert.match(html, /<!doctype html>/);
  assert.match(html, /Campus in Motion/);
  assert.match(html, /#2b63d9/);
  assert.match(html, /Choose a new password/);
  assert.match(html, /https:\/\/example\.test\/reset-password\?token=abc/);
});

test('MAIL-01 default provider is outbox: recorded as skipped, never claimed as sent', async () => {
  const { db, close } = await boot();
  try {
    assert.equal(mailProvider(), 'outbox');
    const r = await sendEmail(db, { userId: await uid(db), subject: 'Hi', text: 'Body', key: 'k1' });
    assert.equal(r.status, 'skipped');
    const row = await db.get('SELECT * FROM email_outbox WHERE dedupe_key = ?', 'k1');
    assert.equal(row.status, 'skipped');
    assert.equal(row.error, 'not sent: email provider not configured');
    assert.match(row.body_text, /unsubscribe\?token=/);
  } finally {
    await close();
  }
});

test('MAIL-02 duplicate key sends once; provider failure does not throw', async () => {
  const { db, close } = await boot();
  const origErr = console.error;
  console.error = () => {};
  try {
    let sent = 0;
    setMailProvider({
      name: 'fake',
      send: async () => {
        sent++;
        return {};
      },
    });
    const a = await sendEmail(db, { userId: await uid(db), subject: 'S', text: 'T', key: 'dup' });
    const b = await sendEmail(db, { userId: await uid(db), subject: 'S', text: 'T', key: 'dup' });
    assert.equal(a.status, 'sent');
    assert.equal(b.duplicate, true);
    assert.equal(sent, 1);
    setMailProvider({
      name: 'fake',
      send: async () => {
        throw new Error('smtp down');
      },
    });
    const c = await sendEmail(db, { userId: await uid(db), subject: 'S', text: 'T', key: 'fail' });
    assert.equal(c.status, 'queued', 'a transient failure is retried, not given up on');
    assert.match((await db.get("SELECT error FROM email_outbox WHERE dedupe_key='fail'")).error, /smtp down/);
  } finally {
    setMailProvider(null);
    console.error = origErr;
    await close();
  }
});

test('MAIL-03 unsubscribe works without login, rejects bad tokens, is idempotent', async () => {
  const { db, base, close } = await boot();
  try {
    const id = await uid(db);
    await db.run('UPDATE users SET email_reminders = 1 WHERE id = ?', id);
    assert.equal((await fetch(`${base}/api/public/unsubscribe?token=garbage`)).status, 400);
    assert.equal((await fetch(`${base}/api/public/unsubscribe`)).status, 400);
    assert.equal((await db.get('SELECT email_reminders AS e FROM users WHERE id = ?', id)).e, 1);
    const url = `${base}/api/public/unsubscribe?token=${encodeURIComponent(unsubToken(id))}`;
    for (let i = 0; i < 2; i++) {
      const r = await fetch(url);
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type'), /html/);
    }
    assert.equal((await db.get('SELECT email_reminders AS e FROM users WHERE id = ?', id)).e, 0);
  } finally {
    await close();
  }
});

test('MAIL-04 preferences validated; mail provider exposed; outbox is admin-only', async () => {
  const { base, close } = await boot();
  try {
    const s = await loginAs(base, ...STUDENT);
    const me = await s.get('/api/student/auth/me');
    assert.equal(me.body.mail.provider, 'outbox');
    assert.equal(me.body.user.email_reminders, false);
    assert.equal((await s.put('/api/student/profile', { email_reminders: true, email_lead_minutes: 50 })).status, 400);
    const ok = await s.put('/api/student/profile', { email_reminders: true, email_lead_minutes: 60 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.email_reminders, true);
    assert.equal(ok.body.user.email_lead_minutes, 60);

    assert.equal((await new Client(base).get('/api/admin/outbox')).status, 401);
    assert.equal((await s.get('/api/admin/outbox')).status, 401);
    const a = await loginAs(base, ...ADMIN);
    const ob = await a.get('/api/admin/outbox');
    assert.equal(ob.status, 200);
    assert.equal(ob.body.provider, 'outbox');
    assert.ok(Array.isArray(ob.body.emails));
    assert.equal((await a.get('/api/admin/auth/me')).body.mail.provider, 'outbox');
  } finally {
    await close();
  }
});
