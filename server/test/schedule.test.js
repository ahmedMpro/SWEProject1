import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, Client, loginAs, STUDENT } from './helper.js';

const { config } = await import('../src/config.js');
const realFetch = globalThis.fetch;
const modelSays = (obj) => async () =>
  new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(obj) }] }), { status: 200 });
const PNG = Buffer.from('not-really-a-png').toString('base64');
const good = { title: 'Anatomy', day: 'sun', start: '09:00', end: '10:30', location_text: 'S12' };

test('SCH-01 timetable endpoints require a student', async () => {
  const { base, close } = await boot();
  try {
    const anon = new Client(base);
    assert.equal((await anon.get('/api/student/schedule')).status, 401);
    assert.equal((await anon.put('/api/student/schedule', { classes: [] })).status, 401);
    assert.equal((await anon.post('/api/student/schedule/parse', {})).status, 401);
  } finally {
    await close();
  }
});

test('SCH-02 save replaces the list; invalid rows are rejected with row numbers', async () => {
  const { base, close } = await boot();
  try {
    const c = await loginAs(base, ...STUDENT);
    const ok = await c.put('/api/student/schedule', {
      classes: [good, { ...good, title: 'Physio', day: 'mon', start: '11:00', end: '12:00' }],
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.classes.length, 2);
    for (const bad of [
      { ...good, day: 'funday' },
      { ...good, end: '08:00' },
      { ...good, start: '9am' },
      { ...good, title: '' },
      { ...good, title: 'x'.repeat(81) },
    ]) {
      const r = await c.put('/api/student/schedule', { classes: [good, bad] });
      assert.equal(r.status, 400);
      assert.match(r.body.error, /Row 2/);
    }
    assert.equal((await c.get('/api/student/schedule')).body.classes.length, 2, 'failed save changes nothing');
    assert.equal((await c.put('/api/student/schedule', { classes: Array(61).fill(good) })).status, 400);
    assert.equal((await c.del('/api/student/schedule')).status, 200);
    assert.equal((await c.get('/api/student/schedule')).body.classes.length, 0);
  } finally {
    await close();
  }
});

test('SCH-03 parse: AI off gives 409 ai_disabled; wrong type / bad data rejected', async () => {
  const { base, close } = await boot();
  const prev = config.anthropicKey;
  config.anthropicKey = '';
  try {
    const c = await loginAs(base, ...STUDENT);
    const r = await c.post('/api/student/schedule/parse', { media_type: 'image/png', data_base64: PNG });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'ai_disabled');
    assert.equal(
      (await c.post('/api/student/schedule/parse', { media_type: 'image/gif', data_base64: PNG })).status,
      400,
    );
    assert.equal(
      (await c.post('/api/student/schedule/parse', { media_type: 'image/png', data_base64: '***' })).status,
      400,
    );
  } finally {
    config.anthropicKey = prev;
    await close();
  }
});

test('SCH-04 parse with a mocked model: good rows kept, hallucinated rows dropped, nothing saved, malformed gives 502', async () => {
  const { base, db, close } = await boot();
  const prev = config.anthropicKey;
  config.anthropicKey = 'k';
  const origErr = console.error;
  console.error = () => {};
  try {
    const c = await loginAs(base, ...STUDENT);
    globalThis.fetch = (u, i) =>
      String(u).includes('anthropic')
        ? modelSays({
            classes: [
              { ...good, confidence: 0.9 },
              { ...good, day: 'funday', confidence: 1 },
              { ...good, title: 'Bad time', start: '25:00' },
            ],
          })()
        : realFetch(u, i);
    const r = await c.post('/api/student/schedule/parse', { media_type: 'image/png', data_base64: PNG });
    assert.equal(r.status, 200);
    assert.equal(r.body.rows.length, 1);
    assert.equal(r.body.dropped, 2);
    assert.equal(r.body.rows[0].source, 'ai');
    assert.equal(
      (await db.get('SELECT COUNT(*) AS c FROM class_sessions')).c,
      0,
      'the review step is the only thing that saves',
    );
    globalThis.fetch = (u, i) => (String(u).includes('anthropic') ? modelSays({ nope: true })() : realFetch(u, i));
    assert.equal(
      (await c.post('/api/student/schedule/parse', { media_type: 'image/png', data_base64: PNG })).status,
      502,
    );
  } finally {
    config.anthropicKey = prev;
    globalThis.fetch = realFetch;
    console.error = origErr;
    await close();
  }
});

test('SCH-05 files over 5 MB are rejected', async () => {
  const { base, close } = await boot();
  try {
    const c = await loginAs(base, ...STUDENT);
    const big = 'A'.repeat(Math.ceil((5 * 1024 * 1024 + 10) / 0.75));
    assert.equal(
      (await c.post('/api/student/schedule/parse', { media_type: 'image/png', data_base64: big })).status,
      413,
    );
  } finally {
    await close();
  }
});
