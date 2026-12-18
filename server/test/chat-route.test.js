// POST /api/student/chat/stream mounted in a small Express app with the real auth guard, a real (seeded) database, a mocked
// model provider and a fixed context. This does not need the live board (M2), so it runs now: SSE framing, the final
// "done" event, errors before and after the first token, the per-user limit and a client that leaves.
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
const { chatRoutes } = await import('../src/routes/chat.js');
const { resetModelCooldowns, resetAiRateLimits } = await import('../src/services/llm.js');

const realFetch = globalThis.fetch;
const FAKE_CTX = {
  now: new Date().toISOString(),
  student: { name: 'T' },
  live_trips_today: [{ trip_id: 5 }],
  routes: [],
};
const hi = { messages: [{ role: 'user', content: 'hi' }], lang: 'en' };

const gemini = (texts, { signal, stall = false } = {}) => {
  const enc = new TextEncoder();
  const chunks = texts.map((t) =>
    enc.encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}\n\n`),
  );
  let i = 0;
  return new Response(
    new ReadableStream({
      start(ctl) {
        signal?.addEventListener('abort', () => {
          try {
            ctl.error(signal.reason);
          } catch {
            /* closed */
          }
        });
      },
      async pull(ctl) {
        if (i < chunks.length) ctl.enqueue(chunks[i++]);
        else if (!stall) ctl.close();
        else await new Promise(() => {});
      },
    }),
    { status: 200 },
  );
};
const toProvider = (make) => async (url, init) =>
  String(url).includes('generativelanguage') ? make(init) : realFetch(url, init);

async function withRoute(fn) {
  const prev = {
    g: config.geminiKey,
    a: config.anthropicKey,
    p: config.aiProvider,
    ai: { ...config.ai },
    m: config.geminiModels,
  };
  config.geminiKey = 'g-key';
  config.anthropicKey = '';
  config.aiProvider = '';
  config.geminiModels = ['m1'];
  Object.assign(config.ai, { retryBaseMs: 0, maxRetries: 0, ratePerMin: 100, ratePerHour: 1000, streamIdleMs: 150 });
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
  app.use('/chat/stream', chatRoutes(db, { context: async () => FAKE_CTX }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) {
      if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
      return res
        .status(err.status)
        .json({ error: err.message, code: err.code, ...(err.retryAfter ? { retry_after: err.retryAfter } : {}) });
    }
    return res.status(500).json({ error: String(err) });
  });
  const server = await new Promise((r) => {
    const s = app.listen(0, () => r(s));
  });
  const cookie = `${config.cookieNames.student}=${jwt.sign({ sub: user.id, role: 'student' }, config.jwtSecret, { issuer: 'campus-motion' })}`;
  const post = (body, init = {}) =>
    realFetch(`http://127.0.0.1:${server.address().port}/chat/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(body),
      ...init,
    });
  try {
    await fn({ post });
  } finally {
    Object.assign(config, { geminiKey: prev.g, anthropicKey: prev.a, aiProvider: prev.p, geminiModels: prev.m });
    Object.assign(config.ai, prev.ai);
    globalThis.fetch = realFetch;
    console.error = origErr;
    resetModelCooldowns();
    resetAiRateLimits();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    await db.close();
  }
}

async function events(res) {
  const out = [];
  let name = null;
  for (const line of (await res.text()).split('\n')) {
    if (line.startsWith('event: ')) name = line.slice(7);
    else if (line.startsWith('data: ')) out.push({ event: name, data: JSON.parse(line.slice(6)) });
  }
  return out;
}

test('ROUTE-01 tokens as SSE in order, then one done event; markers and non-whitelisted actions never reach the client', async () => {
  await withRoute(async ({ post }) => {
    globalThis.fetch = toProvider(() =>
      gemini([
        'Your bus ',
        'leaves ',
        'soon.',
        '\n<<ACT',
        'IONS>>["open_track","https://evil.example",{"id":"open_reserve","trip_id":5}]',
      ]),
    );
    const res = await post(hi);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/event-stream/);
    assert.equal(res.headers.get('x-accel-buffering'), 'no');
    const ev = await events(res);
    const text = ev
      .filter((e) => e.event === 'token')
      .map((e) => e.data.text)
      .join('');
    assert.equal(text.trim(), 'Your bus leaves soon.');
    assert.ok(!text.includes('ACTIONS') && !text.includes('evil'), 'the marker and the shortcut list are never shown');
    assert.ok(ev.filter((e) => e.event === 'token').length >= 3, 'several tokens, not one blob');
    const done = ev.at(-1);
    assert.equal(done.event, 'done');
    assert.equal(ev.filter((e) => e.event === 'done').length, 1);
    assert.equal(done.data.reply, 'Your bus leaves soon.');
    assert.equal(done.data.ai, true);
    assert.deepEqual(
      done.data.actions.map((a) => a.to),
      ['/student/track', '/student/reserve?trip=5'],
      'the URL is dropped; the server builds the targets, with the trip id only when that trip is in the context',
    );
  });
});

test('ROUTE-02 Arabic passes through intact, including when a letter is split across network chunks', async () => {
  await withRoute(async ({ post }) => {
    globalThis.fetch = toProvider(() => gemini(['الأتوبيس ', 'هيوصل ', 'كمان ٥ دقايق']));
    const res = await post({ ...hi, lang: 'ar' });
    const ev = await events(res);
    assert.equal(ev.at(-1).data.reply, 'الأتوبيس هيوصل كمان ٥ دقايق');
  });
});

test('ROUTE-03 errors before the first token are plain JSON with the right status (off 409, down 502, limited 429 + Retry-After)', async () => {
  await withRoute(async ({ post }) => {
    globalThis.fetch = toProvider(() => new Response('down', { status: 503 }));
    const down = await post(hi);
    assert.equal(down.status, 502);
    assert.equal((await down.json()).code, 'ai_unavailable');

    resetModelCooldowns();
    resetAiRateLimits();
    config.ai.ratePerMin = 1;
    globalThis.fetch = toProvider(() => gemini(['ok']));
    assert.equal((await (await post(hi)).text()).includes('event: done'), true);
    const limited = await post(hi);
    assert.equal(limited.status, 429);
    const body = await limited.json();
    assert.equal(body.code, 'ai_rate_limited');
    assert.ok(body.retry_after >= 1 && Number(limited.headers.get('retry-after')) >= 1);

    config.geminiKey = '';
    config.ai.ratePerMin = 100;
    const off = await post(hi);
    assert.equal(off.status, 409);
    assert.equal((await off.json()).code, 'ai_disabled');
    assert.equal((await post({ messages: [] })).status, 400);
  });
});

test('ROUTE-04 a stream that stalls after text started ends with an error event; the text already sent is kept, there is no done event', async () => {
  await withRoute(async ({ post }) => {
    globalThis.fetch = toProvider((init) => gemini(['The bus '], { signal: init.signal, stall: true }));
    const res = await post(hi);
    assert.equal(res.status, 200);
    const ev = await events(res);
    assert.equal(ev[0].event, 'token');
    assert.equal(ev[0].data.text, 'The bus ');
    const err = ev.at(-1);
    assert.equal(err.event, 'error');
    assert.equal(err.data.kind, 'timeout');
    assert.equal(err.data.code, 'ai_timeout');
    assert.ok(!ev.some((e) => e.event === 'done'));
  });
});

test('ROUTE-05 when the client leaves, the upstream model request is aborted', async () => {
  await withRoute(async ({ post }) => {
    config.ai.streamIdleMs = 10000;
    let upstream = null;
    const aborted = new Promise((r) => {
      upstream = r;
    });
    globalThis.fetch = toProvider((init) => {
      init.signal.addEventListener('abort', () => upstream(true));
      return gemini(['one '], { signal: init.signal, stall: true });
    });
    const ctl = new AbortController();
    const res = await post(hi, { signal: ctl.signal });
    const reader = res.body.getReader();
    await reader.read(); // first bytes arrived
    ctl.abort();
    await reader.read().catch(() => {});
    assert.equal(await Promise.race([aborted, new Promise((r) => setTimeout(() => r('still running'), 3000))]), true);
  });
});
