// The real nodemailer path (no fake provider) against a tiny in-process SMTP server: it proves the app really speaks SMTP,
// that a rejected recipient (550) is a permanent failure, and that an unreachable server is retried.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { boot } from './helper.js';

const { config } = await import('../src/config.js');
const { sendEmail, setMailProvider, mailProvider, runMailTick, RESERVED_LABEL } =
  await import('../src/services/mailer.js');

let t, sink, port, recipient;
let received = [];
let rejectRcpt = false;
function startSink() {
  return new Promise((resolve) => {
    sink = net.createServer((sock) => {
      let data = false;
      let buf = '';
      const msg = { from: null, to: [], body: '' };
      const say = (s) => sock.write(`${s}\r\n`);
      say('220 sink ESMTP');
      sock.on('data', (chunk) => {
        buf += chunk.toString();
        if (data) {
          if (buf.endsWith('\r\n.\r\n')) {
            data = false;
            msg.body = buf;
            buf = '';
            received.push(msg);
            say('250 queued');
          }
          return;
        }
        let i;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const up = line.toUpperCase();
          if (up.startsWith('EHLO') || up.startsWith('HELO')) {
            sock.write('250-sink\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
          } else if (up.startsWith('AUTH PLAIN')) say('235 ok');
          else if (up.startsWith('AUTH LOGIN')) {
            say('334 VXNlcm5hbWU6');
          } else if (up.startsWith('MAIL FROM')) {
            msg.from = line;
            say('250 ok');
          } else if (up.startsWith('RCPT TO')) {
            if (rejectRcpt) say('550 5.1.1 mailbox unavailable');
            else {
              msg.to.push(line);
              say('250 ok');
            }
          } else if (up === 'DATA') {
            data = true;
            say('354 go ahead');
            if (buf) {
              sock.emit('data', Buffer.alloc(0));
            }
          } else if (up === 'QUIT') {
            say('221 bye');
            sock.end();
          } else if (up === 'RSET' || up === 'NOOP') say('250 ok');
          else if (buf === '' && !line.includes(' '))
            say('235 ok'); // base64 credential lines of AUTH LOGIN
          else say('250 ok');
        }
      });
      sock.on('error', () => {});
    });
    sink.listen(0, '127.0.0.1', () => resolve(sink.address().port));
  });
}

before(async () => {
  t = await boot();
  port = await startSink();
  Object.assign(config.mail, { host: '127.0.0.1', port, user: 'u', pass: 'p', from: 'Campus <noreply@campus.test>' });
  // A real provider never sends to reserved demo addresses (@campus.test), so these tests mail a normal-looking address.
  recipient = (
    await t.db.get(
      "INSERT INTO users (name, email, password_hash, role) VALUES ('Mail Test', 'mail.test@university.edu', 'x', 'student') RETURNING id",
    )
  ).id;
});
after(async () => {
  setMailProvider(null);
  await new Promise((r) => sink.close(r));
  await t.close();
});
beforeEach(async () => {
  received = [];
  rejectRcpt = false;
  setMailProvider(null);
  await t.db.run('DELETE FROM email_outbox');
});

const uid = async () => recipient;
const queue = (id) => t.db.get('SELECT * FROM email_queue WHERE outbox_id = ?', id);
const quiet = () => {
  const e = console.error;
  console.error = () => {};
  return () => {
    console.error = e;
  };
};

test('MAILSMTP-01 with SMTP_* set the provider is smtp and a message is really delivered', async () => {
  assert.equal(mailProvider(), 'smtp');
  const r = await sendEmail(t.db, {
    userId: await uid(),
    subject: 'M4 smtp test',
    text: 'Hello from the outbox',
    key: 'smtp1',
  });
  assert.equal(r.status, 'sent');
  assert.equal(received.length, 1);
  assert.match(received[0].from, /noreply@campus\.test/);
  assert.match(received[0].to[0], /mail\.test@university\.edu/);
  assert.match(received[0].body, /Subject: M4 smtp test/);
  assert.match(received[0].body, /Hello from the outbox/);
  const q = await queue(r.id);
  assert.equal(q.state, 'sent');
  assert.equal(q.attempts, 1);
});

test('MAILSMTP-02 a rejected recipient (550) is a permanent failure and is not retried', async () => {
  const restore = quiet();
  try {
    rejectRcpt = true;
    const r = await sendEmail(t.db, { userId: await uid(), subject: 'M4 smtp reject', text: 'x', key: 'smtp2' });
    assert.equal(r.status, 'failed');
    const row = await t.db.get('SELECT error FROM email_outbox WHERE id = ?', r.id);
    assert.match(row.error, /permanent failure/);
    assert.equal((await runMailTick(t.db, { now: Date.now() + 86400000 })).processed, 0);
    assert.equal((await queue(r.id)).attempts, 1);
  } finally {
    restore();
  }
});

test('MAILSMTP-03 an unreachable SMTP server is retried, then delivered once it is back', async () => {
  const restore = quiet();
  const good = config.mail.port;
  try {
    config.mail.port = 1; // nothing listens here: connection refused
    const r = await sendEmail(t.db, { userId: await uid(), subject: 'M4 smtp down', text: 'x', key: 'smtp3' });
    assert.equal(r.status, 'queued', 'a dead server is a transient failure');
    const q = await queue(r.id);
    assert.equal(q.state, 'queued');
    assert.equal(q.attempts, 1);
    assert.equal(received.length, 0);
    config.mail.port = good; // the server is back
    const out = await runMailTick(t.db, { now: new Date(q.next_retry_at).getTime() + 1000 });
    assert.equal(out.sent, 1);
    assert.equal(received.length, 1);
    assert.equal((await queue(r.id)).state, 'sent');
  } finally {
    config.mail.port = good;
    restore();
  }
});

test('MAILSMTP-04 the real SMTP path never contacts the server for a reserved demo address (@campus.test)', async () => {
  const demo = (await t.db.get("SELECT id FROM users WHERE email = 'student@campus.test'")).id;
  const r = await sendEmail(t.db, { userId: demo, subject: 'M4 smtp demo', text: 'x', key: 'smtp4' });
  assert.equal(r.status, 'skipped');
  assert.equal((await t.db.get('SELECT error FROM email_outbox WHERE id = ?', r.id)).error, RESERVED_LABEL);
  assert.equal(received.length, 0, 'nothing reached the SMTP server');
});
