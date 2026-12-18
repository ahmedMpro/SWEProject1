// Timetable photo/PDF reading against a mocked live model, and the one-tap chat actions' "only when possible" rule.
// Nothing here spends an AI key; the route test uses a real (seeded) database and the real auth guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { openTestDb } from './helper.js';
import { seedReference, seedUsers } from '../src/db/seed.js';

await import('../src/middleware/async-errors.js');
const { config } = await import('../src/config.js');
const { HttpError } = await import('../src/util.js');
const { readTimetable } = await import('../src/services/timetable.js');
const { timetableRoutes } = await import('../src/routes/timetable.js');
const { buildActions } = await import('../src/services/chat.js');
const { AiError, AiOffError, AiRateLimitError, resetModelCooldowns, resetAiRateLimits } =
  await import('../src/services/llm.js');

const realFetch = globalThis.fetch;
const model = (obj) => async () =>
  new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] } }],
    }),
    { status: 200 },
  );
const file = { mediaType: 'image/png', base64: 'AAAA' };

async function withAi(fn, { on = true } = {}) {
  const prev = {
    g: config.geminiKey,
    a: config.anthropicKey,
    p: config.aiProvider,
    ai: { ...config.ai },
    m: config.geminiModels,
  };
  config.geminiKey = on ? 'g-key' : '';
  config.anthropicKey = '';
  config.aiProvider = '';
  config.geminiModels = ['m1'];
  Object.assign(config.ai, { retryBaseMs: 0, maxRetries: 0, ratePerMin: 100, ratePerHour: 1000 });
  resetModelCooldowns();
  resetAiRateLimits();
  const origErr = console.error;
  console.error = () => {};
  try {
    await fn();
  } finally {
    Object.assign(config, { geminiKey: prev.g, anthropicKey: prev.a, aiProvider: prev.p, geminiModels: prev.m });
    Object.assign(config.ai, prev.ai);
    globalThis.fetch = realFetch;
    console.error = origErr;
    resetModelCooldowns();
    resetAiRateLimits();
  }
}

test('TT-01 a readable timetable becomes clean rows, labelled as AI-read, with nothing saved', async () => {
  await withAi(async () => {
    let sent;
    globalThis.fetch = async (u, init) => {
      sent = JSON.parse(init.body);
      return model({
        classes: [
          { title: ' Anatomy ', day: 'sun', start: '09:00', end: '10:30', location_text: 'Hall 2', confidence: 0.95 },
          { title: 'Physics', day: 'mon', start: '12:00', end: '13:00', location_text: null, confidence: 0.9 },
        ],
      })();
    };
    const out = await readTimetable({ ...file, userId: 1 });
    assert.equal(out.ai, true);
    assert.deepEqual(
      out.rows.map((r) => [r.title, r.day, r.start, r.end, r.source, r.needs_review]),
      [
        ['Anatomy', 'sun', '09:00', '10:30', 'ai', false],
        ['Physics', 'mon', '12:00', '13:00', 'ai', false],
      ],
    );
    assert.equal(out.dropped, 0);
    assert.deepEqual(out.warnings, []);
    assert.equal(sent.contents[0].parts[0].inlineData.mimeType, 'image/png', 'the file really goes to the model');
  });
});

test('TT-02 invalid rows are dropped and counted; duplicates, overlaps and low confidence are flagged for the student, not hidden', async () => {
  await withAi(async () => {
    globalThis.fetch = model({
      classes: [
        { title: 'Anatomy', day: 'sun', start: '09:00', end: '10:30', confidence: 0.9 },
        { title: 'Anatomy', day: 'sun', start: '09:00', end: '10:30', confidence: 0.9 }, // exact duplicate
        { title: 'Lab', day: 'sun', start: '10:00', end: '11:00', confidence: 0.4 }, // overlaps Anatomy, low confidence
        { title: 'No end', day: 'mon', start: '09:00', end: '08:00', confidence: 1 }, // ends before it starts
        { title: '', day: 'tue', start: '09:00', end: '10:00' }, // no title
        { title: 'Funday', day: 'someday', start: '09:00', end: '10:00' }, // unknown day
        { title: 'Late', day: 'wed', start: '25:00', end: '26:00' }, // not a time
        'not an object',
      ],
    });
    const out = await readTimetable({ ...file, userId: 1 });
    assert.deepEqual(
      out.rows.map((r) => r.title),
      ['Anatomy', 'Lab'],
    );
    assert.equal(out.dropped, 6);
    const [anatomy, lab] = out.rows;
    assert.deepEqual(anatomy.issues, ['overlap']);
    assert.deepEqual(lab.issues.sort(), ['low_confidence', 'overlap']);
    assert.equal(lab.needs_review, true);
    assert.deepEqual(out.warnings.sort(), ['dropped', 'low_confidence', 'overlap']);
  });
});

test('TT-03 an unreadable file gives zero rows, never invented ones; a garbled answer is a bad_output error, not a timetable', async () => {
  await withAi(async () => {
    globalThis.fetch = model({ classes: [] });
    assert.deepEqual((await readTimetable({ ...file, userId: 1 })).rows, []);
    globalThis.fetch = model('I could not read it, sorry');
    await assert.rejects(readTimetable({ ...file, userId: 1 }), (e) => e instanceof AiError && e.kind === 'bad_output');
    globalThis.fetch = model({ classes: 'nope' });
    await assert.rejects(readTimetable({ ...file, userId: 1 }), (e) => e.kind === 'bad_output');
    await assert.rejects(readTimetable({ mediaType: 'image/gif', base64: 'AAAA', userId: 1 }), (e) => e.status === 400);
  });
});

test('TT-04 AI off and the per-user limit are real errors, not canned output', async () => {
  await withAi(
    async () => {
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        return model({ classes: [] })();
      };
      await assert.rejects(readTimetable({ ...file, userId: 1 }), (e) => e instanceof AiOffError);
      assert.equal(calls, 0);
    },
    { on: false },
  );
  await withAi(async () => {
    config.ai.ratePerMin = 1;
    globalThis.fetch = model({ classes: [] });
    await readTimetable({ ...file, userId: 9 });
    await assert.rejects(
      readTimetable({ ...file, userId: 9 }),
      (e) => e instanceof AiRateLimitError && e.retryAfter >= 1,
    );
  });
});

test('TT-05 POST /api/student/timetable/read: needs a student, a valid file; returns rows for review', async () => {
  await withAi(async () => {
    const db = await openTestDb();
    await seedReference(db);
    await seedUsers(db);
    const user = await db.get("SELECT * FROM users WHERE email = 'student@campus.test'");
    const app = express();
    app.use(express.json({ limit: '9mb' }));
    app.use(cookieParser());
    app.use('/timetable', timetableRoutes(db));
    // eslint-disable-next-line no-unused-vars
    app.use((err, _req, res, _next) =>
      res.status(err instanceof HttpError ? err.status : 500).json({ error: err.message, code: err.code }),
    );
    const server = await new Promise((r) => {
      const s = app.listen(0, () => r(s));
    });
    const url = `http://127.0.0.1:${server.address().port}/timetable/read`;
    const cookie = `${config.cookieNames.student}=${jwt.sign({ sub: user.id, role: 'student' }, config.jwtSecret, { issuer: 'campus-motion' })}`;
    const post = (body, c = cookie) =>
      realFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(c ? { cookie: c } : {}) },
        body: JSON.stringify(body),
      });
    try {
      assert.equal((await post({ media_type: 'image/png', data_base64: 'AAAA' }, null)).status, 401);
      assert.equal((await post({ media_type: 'image/gif', data_base64: 'AAAA' })).status, 400);
      assert.equal((await post({ media_type: 'image/png', data_base64: '' })).status, 400);
      assert.equal((await post({ media_type: 'image/png', data_base64: '!!not base64!!' })).status, 400);
      globalThis.fetch = async (u, init) =>
        String(u).includes('generativelanguage')
          ? model({ classes: [{ title: 'Anatomy', day: 'sun', start: '09:00', end: '10:00', confidence: 0.9 }] })()
          : realFetch(u, init);
      const ok = await post({ media_type: 'image/png', data_base64: 'AAAA' });
      assert.equal(ok.status, 200);
      const body = await ok.json();
      assert.equal(body.rows[0].title, 'Anatomy');
      assert.equal(
        (await db.get('SELECT COUNT(*) AS c FROM class_sessions WHERE user_id = ?', user.id)).c,
        0,
        'reading saves nothing',
      );
      config.geminiKey = '';
      const off = await post({ media_type: 'image/png', data_base64: 'AAAA' });
      assert.equal(off.status, 409);
      assert.equal((await off.json()).code, 'ai_disabled');
    } finally {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
      await db.close();
    }
  });
});

// ---- one-tap chat actions: a chip exists only when the action is possible ----
const trip = (o) => ({
  trip_id: 1,
  route: 'R1 North',
  bus_status: 'active',
  status: 'scheduled',
  seats_available: 5,
  ...o,
});
const ctx = (trips, o = {}) => ({
  student: { route: 'R1 North', collection_point_id: 7 },
  live_trips_today: trips,
  my_reservations: [],
  ...o,
});
const ids = (raw, c) => buildActions(raw, c, 'en').map((a) => `${a.id}:${a.kind}`);

test("TT-06 do_reserve appears only for an open trip on the student's route with seats left and no seat yet", () => {
  assert.deepEqual(ids([{ id: 'do_reserve', trip_id: 1 }], ctx([trip()])), ['do_reserve:reserve']);
  assert.deepEqual(ids([{ id: 'do_reserve', trip_id: 1 }], ctx([trip({ status: 'departed' })])), [], 'already left');
  assert.deepEqual(ids([{ id: 'do_reserve', trip_id: 1 }], ctx([trip({ seats_available: 0 })])), [], 'full');
  assert.deepEqual(
    ids([{ id: 'do_reserve', trip_id: 1 }], ctx([trip({ bus_status: 'out_of_service' })])),
    [],
    'bus out of service',
  );
  assert.deepEqual(
    ids([{ id: 'do_reserve', trip_id: 1 }], ctx([trip({ route: 'R2 South' })])),
    [],
    "not the student's route",
  );
  assert.deepEqual(
    ids([{ id: 'do_reserve', trip_id: 1 }], ctx([trip()], { my_reservations: [{ trip_id: 1 }] })),
    [],
    'already has a seat',
  );
  assert.deepEqual(
    ids([{ id: 'do_reserve', trip_id: 99 }], ctx([trip()])),
    [],
    'a trip id outside the context is not trusted',
  );
  assert.deepEqual(ids([{ id: 'do_reserve' }], ctx([trip()])), [], 'no trip id');
  const [a] = buildActions([{ id: 'do_reserve', trip_id: 1 }], ctx([trip()]), 'ar');
  assert.deepEqual(
    { trip_id: a.trip_id, stop_id: a.stop_id, to: a.to, label: a.label },
    { trip_id: 1, stop_id: 7, to: '/student/reserve?trip=1', label: 'احجز المقعد ده' },
  );
});

test("TT-07 do_track only for a departed trip on the student's route with a known collection point; do_plan needs real text", () => {
  assert.deepEqual(ids([{ id: 'do_track', trip_id: 1 }], ctx([trip({ status: 'departed' })])), ['do_track:track']);
  assert.deepEqual(
    ids([{ id: 'do_track', trip_id: 1 }], ctx([trip({ status: 'scheduled' })])),
    [],
    'no live position before departure',
  );
  assert.deepEqual(
    ids(
      [{ id: 'do_track', trip_id: 1 }],
      ctx([trip({ status: 'departed' })], { student: { route: 'R1 North', collection_point_id: null } }),
    ),
    [],
    'no collection point to give an ETA for',
  );
  assert.deepEqual(ids([{ id: 'do_plan', prefill_text: 'bank then back for my 1 pm class' }], ctx([])), [
    'do_plan:plan',
  ]);
  assert.deepEqual(ids([{ id: 'do_plan', prefill_text: '  ' }, { id: 'do_plan' }], ctx([])), []);
  const [p] = buildActions([{ id: 'do_plan', prefill_text: 'bank  then\nback' }], ctx([]), 'en');
  assert.equal(p.text, 'bank then back');
  assert.match(p.to, /^\/student\/errands\?text=/);
  // nav shortcuts still work and are tagged
  assert.deepEqual(ids(['open_track', 'open_routes'], ctx([])), ['open_track:nav', 'open_routes:nav']);
});
