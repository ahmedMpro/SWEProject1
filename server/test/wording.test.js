import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, loginAs, STUDENT, ADMIN, futureTrip, createTrip, ymd } from './helper.js';

const { config } = await import('../src/config.js');
const { wording, numbersIn, allowedNumbers, clearWordingCache } = await import('../src/services/wording.js');
const realFetch = globalThis.fetch;
let calls = 0;
const geminiSays = (sentence) => async (u, i) => {
  if (!String(u).includes('generativelanguage')) return realFetch(u, i);
  calls++;
  return new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ sentence }) }] } }] }),
    { status: 200 },
  );
};
async function withAi(fn) {
  const prev = { g: config.geminiKey, a: config.anthropicKey };
  config.geminiKey = 'g';
  config.anthropicKey = '';
  clearWordingCache();
  calls = 0;
  const origErr = console.error;
  console.error = () => {};
  try {
    await fn();
  } finally {
    config.geminiKey = prev.g;
    config.anthropicKey = prev.a;
    globalThis.fetch = realFetch;
    console.error = origErr;
  }
}

test('AIW-01 numbers are compared as numbers: Arabic digits, leading zeros, decimals', () => {
  assert.deepEqual(numbersIn('في ٨ دقايق و 08:05 و 2,5'), ['8', '8', '5', '2.5']);
  assert.ok(allowedNumbers({ a: 12, t: '08:30', note: 'about 3 trips' }).has('30'));
  assert.ok(allowedNumbers({ t: '08:30' }).has('8'));
});

test('AIW-02 a sentence that only uses numbers from the facts is accepted and cached', async () => {
  await withAi(async () => {
    globalThis.fetch = geminiSays('Your bus usually arrives about 4 minutes later than GPS says.');
    const facts = { gps_only_minutes: 6, predicted_minutes: 10, difference_minutes: 4 };
    const a = await wording({ kind: 't', facts, lang: 'en' });
    assert.equal(a.ai, true);
    assert.match(a.sentence, /4 minutes/);
    await wording({ kind: 't', facts, lang: 'en' });
    assert.equal(calls, 1, 'the second identical request is served from the cache');
  });
});

test('AIW-03 a sentence with an invented number, a link or no text is rejected and the caller gets null (never made-up text)', async () => {
  await withAi(async () => {
    const facts = { predicted_minutes: 10 };
    globalThis.fetch = geminiSays('It will arrive in 7 minutes.');
    assert.deepEqual(
      await wording({ kind: 'a', facts }),
      { sentence: null, ai: false, error: 'ai_bad_output' },
      'rejected, and the screen is told why',
    );
    clearWordingCache();
    globalThis.fetch = geminiSays('Your bus is reliable and fast.');
    assert.equal(
      (await wording({ kind: 'a2', facts })).sentence,
      null,
      'a sentence that states none of the figures is rejected',
    );
    clearWordingCache();
    globalThis.fetch = geminiSays('See https://evil.example for 10 minutes of info.');
    assert.equal((await wording({ kind: 'b', facts })).sentence, null);
    clearWordingCache();
    globalThis.fetch = geminiSays('');
    assert.equal((await wording({ kind: 'c', facts })).sentence, null);
    clearWordingCache();
    globalThis.fetch = async () => new Response('busy', { status: 503 });
    assert.equal(
      (await wording({ kind: 'd', facts })).sentence,
      null,
      'a failing model also gives null (with the reason), never a made-up sentence',
    );
  });
});

test('AIW-04 with AI off nothing is called and the answer is null', async () => {
  const prev = { g: config.geminiKey, a: config.anthropicKey };
  config.geminiKey = '';
  config.anthropicKey = '';
  calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error('no network');
  };
  try {
    assert.deepEqual(await wording({ kind: 'x', facts: { a: 1 } }), { sentence: null, ai: false });
    assert.equal(calls, 0);
  } finally {
    config.geminiKey = prev.g;
    config.anthropicKey = prev.a;
    globalThis.fetch = realFetch;
  }
});

test('AIW-05 endpoints: plan summary, crowd and suggestion explanations carry the model sentence or null; auth required', async () => {
  const { base, db, close } = await boot();
  try {
    const anon = await fetch(`${base}/api/student/trips/1/crowd-explain`);
    assert.equal(anon.status, 401);
    const s = await loginAs(base, ...STUDENT);
    const mosque = (await db.get("SELECT id FROM places WHERE name_en = 'Mosque'")).id;
    // AI off: null, the page keeps its own text
    const off = await s.post('/api/student/errands/summary', {
      stops: [{ place_id: mosque }],
      finish_by: '23:59',
      use_schedule: false,
    });
    assert.equal(off.status, 200);
    assert.deepEqual({ sentence: off.body.sentence, ai: off.body.ai }, { sentence: null, ai: false });
    await withAi(async () => {
      globalThis.fetch = geminiSays('You should finish by 23:59 with 1 stop to visit.');
      const on = await s.post('/api/student/errands/summary', {
        stops: [{ place_id: mosque }],
        finish_by: '23:59',
        use_schedule: false,
        lang: 'en',
      });
      assert.equal(on.body.ai, true);
      assert.match(on.body.sentence, /23:59/);
      globalThis.fetch = geminiSays('You will arrive in 99 minutes.');
      clearWordingCache();
      const bad = await s.post('/api/student/errands/summary', {
        stops: [{ place_id: mosque }],
        finish_by: '23:59',
        use_schedule: false,
        lang: 'en',
      });
      assert.equal(bad.body.sentence, null, 'the invented 99 is not in the facts');
      const t = await futureTrip(db, '207', 20);
      const nocrowd = await s.get(`/api/student/trips/${t.id}/crowd-explain`);
      assert.deepEqual(
        { sentence: nocrowd.body.sentence, ai: nocrowd.body.ai },
        { sentence: null, ai: false },
        'no forecast, nothing to explain',
      );
      assert.deepEqual((await s.post('/api/student/suggestions/explain', { key: 'nope' })).body, {
        sentence: null,
        ai: false,
      });
    });
  } finally {
    await close();
  }
});

test('AIW-06 an anomaly draft gets AI wording only when it passes the check; the admin still edits and publishes', async () => {
  const { base, db, close } = await boot();
  try {
    const bus = await db.get("SELECT * FROM buses WHERE number = '204'");
    const trip = await futureTrip(db, '204', 5);
    await db.run(
      'INSERT INTO anomalies (trip_id, bus_id, kind, severity, evidence, dedupe_key, detected_at) VALUES (?,?,?,?,?,?,?)',
      trip.id,
      bus.id,
      'stopped_too_long',
      'warning',
      'Bus 204 has been stopped for 5 min away from any collection point',
      'k1',
      new Date().toISOString(),
    );
    await db.run(
      'INSERT INTO anomalies (trip_id, bus_id, kind, severity, evidence, dedupe_key, detected_at) VALUES (?,?,?,?,?,?,?)',
      trip.id,
      bus.id,
      'stopped_too_long',
      'warning',
      'Bus 204 has been stopped for 6 min away from any collection point',
      'k2',
      new Date().toISOString(),
    );
    const a = await loginAs(base, ...ADMIN);
    const list = (await a.get('/api/admin/anomalies')).body.anomalies;
    const first = list.find((x) => /5 min/.test(x.evidence));
    const second = list.find((x) => /6 min/.test(x.evidence));
    await withAi(async () => {
      globalThis.fetch = geminiSays('Bus 204 has been stopped for 5 minutes. We are checking.');
      const ok = await a.patch(`/api/admin/anomalies/${first.id}`, { action: 'publish' });
      assert.equal(ok.body.draft.ai, true);
      assert.match(ok.body.draft.body, /stopped for 5 minutes/);
      globalThis.fetch = geminiSays('Bus 204 will be back in 20 minutes.');
      clearWordingCache();
      const bad = await a.patch(`/api/admin/anomalies/${second.id}`, { action: 'publish' });
      assert.equal(bad.body.draft.ai, undefined);
      assert.match(bad.body.draft.body, /We are looking into it/, 'falls back to the deterministic draft');
    });
    assert.equal((await db.get('SELECT COUNT(*) AS c FROM notifications')).c, 0, 'still nothing sent to students');
  } finally {
    await close();
  }
});

test('AIW-07 reminder preview adds a labelled AI first line while the bus and times stay deterministic', async () => {
  const { base, db, close } = await boot();
  try {
    const day = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date().getDay()];
    const start = new Date(Date.now() + 3 * 3600000);
    if (start.getDate() !== new Date().getDate()) return;
    const pad = (n) => String(n).padStart(2, '0');
    const u = (await db.get("SELECT id FROM users WHERE email = 'student@campus.test'")).id;
    await db.run(
      'INSERT INTO class_sessions (user_id, title, day, start, "end") VALUES (?,?,?,?,?)',
      u,
      'Anatomy',
      day,
      `${pad(start.getHours())}:${pad(start.getMinutes())}`,
      `${pad(start.getHours())}:59`,
    );
    await db.run("UPDATE users SET lang = 'en' WHERE id = ?", u);
    const s = await loginAs(base, ...STUDENT);
    const t = await createTrip(
      db,
      {
        busId: (await db.get("SELECT id FROM buses WHERE number = '207'")).id,
        routeId: (await db.get("SELECT id FROM routes WHERE code = 'R1'")).id,
        date: ymd(),
        time: `${pad(new Date(Date.now() + 3600000).getHours())}:00`,
        source: 'manual',
        direction: 'to_campus',
      },
      null,
    );
    void t;
    const plain = await s.post('/api/student/reminders/preview', {});
    assert.equal(plain.body.ai, false);
    await withAi(async () => {
      const startsAt = `${pad(start.getHours())}:${pad(start.getMinutes())}`;
      globalThis.fetch = geminiSays(`Time for Anatomy: it starts at ${startsAt}.`);
      const p = await s.post('/api/student/reminders/preview', {});
      assert.equal(p.body.ai, true);
      assert.match(p.body.text, /^Time for Anatomy/);
      assert.match(p.body.text, /written by AI/);
      assert.equal(
        p.body.recommendation.kind,
        plain.body.recommendation.kind,
        'the recommendation is unchanged by the wording',
      );
    });
  } finally {
    await close();
  }
});
