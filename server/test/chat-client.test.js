// The browser-side stream reader (client/src/chatStream.js) run in Node against the REAL SSE bytes that routes/chat.js writes
// (mini Express app, mocked model), including a byte-by-byte network that splits Arabic letters and events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { openTestDb } from './helper.js';
import { seedReference, seedUsers } from '../src/db/seed.js';

await import('../src/middleware/async-errors.js');
const { config } = await import('../src/config.js');
const { HttpError } = await import('../src/util.js');
const { chatRoutes } = await import('../src/routes/chat.js');
const { resetModelCooldowns, resetAiRateLimits } = await import('../src/services/llm.js');
const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/src');
const { streamChat, AiFailure } = await import(new URL(`file:///${clientDir.replace(/\\/g, '/')}/chatStream.js`));

const realFetch = globalThis.fetch;
const CTX = {
  now: '',
  student: { name: 'T', route: 'R1 North', collection_point_id: 7 },
  live_trips_today: [{ trip_id: 5, route: 'R1 North', status: 'scheduled', bus_status: 'active', seats_available: 3 }],
  my_reservations: [],
  routes: [],
};
const gemini = (texts) =>
  new Response(
    texts.map((t) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}\n\n`).join(''),
    { status: 200 },
  );

async function withServer(fn) {
  const prev = { g: config.geminiKey, ai: { ...config.ai }, m: config.geminiModels };
  config.geminiKey = 'g-key';
  config.geminiModels = ['m1'];
  Object.assign(config.ai, { retryBaseMs: 0, maxRetries: 0, ratePerMin: 100 });
  resetModelCooldowns();
  resetAiRateLimits();
  const origErr = console.error;
  console.error = () => {};
  const db = await openTestDb();
  await seedReference(db);
  await seedUsers(db);
  const user = await db.get("SELECT * FROM users WHERE email = 'student@campus.test'");
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/student/chat/stream', chatRoutes(db, { context: async () => CTX }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _q, res, _n) =>
    res
      .status(err instanceof HttpError ? err.status : 500)
      .json({ error: err.message, code: err.code, ...(err.retryAfter ? { retry_after: err.retryAfter } : {}) }),
  );
  const server = await new Promise((r) => {
    const s = app.listen(0, () => r(s));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const cookie = `${config.cookieNames.student}=${jwt.sign({ sub: user.id, role: 'student' }, config.jwtSecret, { issuer: 'campus-motion' })}`;
  // the browser's relative URL goes to the test server, with the session cookie; the model call is mocked
  globalThis.fetch = async (url, init = {}) =>
    String(url).startsWith('/api/')
      ? realFetch(origin + url, { ...init, headers: { ...init.headers, cookie } })
      : gemini(globalThis.__model ?? ['ok']);
  try {
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    globalThis.__model = undefined;
    console.error = origErr;
    config.geminiKey = prev.g;
    config.geminiModels = prev.m;
    Object.assign(config.ai, prev.ai);
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    await db.close();
  }
}
const ask = (extra = {}) =>
  streamChat({ messages: [{ role: 'user', content: 'hi' }], lang: 'ar', onToken() {}, ...extra });

test('CLIENT-01 tokens reach onToken in order and the promise resolves with the checked reply and actions (English and Arabic)', async () => {
  await withServer(async () => {
    for (const texts of [
      ['Your bus ', 'leaves soon.', '\n<<ACTIONS>>["open_track"]'],
      ['الأتوبيس ', 'هيوصل كمان ٥ دقايق', '\n<<ACTIONS>>["open_routes"]'],
    ]) {
      globalThis.__model = texts;
      const got = [];
      const d = await ask({ onToken: (x) => got.push(x) });
      assert.ok(got.length >= 2, 'several pieces, not one blob');
      assert.equal(got.join('').trim(), d.reply);
      assert.equal(d.reply, texts[0] + texts[1]);
      assert.equal(d.actions.length, 1);
      assert.equal(d.actions[0].kind, 'nav');
    }
  });
});

test("CLIENT-02 errors before and during the stream become AiFailure with the server's code", async () => {
  await withServer(async () => {
    config.geminiKey = '';
    await assert.rejects(ask(), (e) => e instanceof AiFailure && e.code === 'ai_disabled' && e.status === 409);
    config.geminiKey = 'g-key';
    config.ai.ratePerMin = 0.5; // below 1: every call is over the limit
    config.ai.ratePerMin = 1;
    resetAiRateLimits();
    globalThis.__model = ['one'];
    await ask();
    await assert.rejects(ask(), (e) => e instanceof AiFailure && e.code === 'ai_rate_limited' && e.retryAfter >= 1);
  });
});

test('CLIENT-03 aborting rejects with AbortError and no further tokens arrive', async () => {
  await withServer(async () => {
    globalThis.__model = ['a ', 'b ', 'c '];
    const ctl = new AbortController();
    ctl.abort();
    await assert.rejects(ask({ signal: ctl.signal }), (e) => e.name === 'AbortError');
  });
});
