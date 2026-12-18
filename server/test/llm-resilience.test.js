// AI model API: model fallback, bounded retry with backoff, timeout, per-user rate limit, the "AI is off" error and streaming.
// Everything runs against a mocked provider (globalThis.fetch); no key is spent and no database is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
const { config } = await import('../src/config.js');
const llm = await import('../src/services/llm.js');
const {
  askJson,
  streamText,
  sseData,
  aiEnabled,
  takeAiToken,
  AiError,
  AiOffError,
  AiRateLimitError,
  resetModelCooldowns,
  resetAiRateLimits,
} = llm;

const realFetch = globalThis.fetch;
const origErr = console.error;
const saved = {};

function setup({ provider = 'gemini', models = ['m1', 'm2'], retries = 2 } = {}) {
  Object.assign(saved, {
    g: config.geminiKey,
    a: config.anthropicKey,
    p: config.aiProvider,
    gm: config.geminiModels,
    am: config.anthropicModels,
    ai: { ...config.ai },
  });
  config.geminiKey = provider === 'gemini' ? 'g-key' : '';
  config.anthropicKey = provider === 'anthropic' ? 'a-key' : '';
  config.aiProvider = '';
  config.geminiModels = models;
  config.anthropicModels = models;
  Object.assign(config.ai, {
    maxRetries: retries,
    retryBaseMs: 1,
    ratePerMin: 100,
    ratePerHour: 1000,
    streamIdleMs: 200,
  });
  resetModelCooldowns();
  resetAiRateLimits();
  console.error = () => {};
}
function teardown() {
  Object.assign(config, {
    geminiKey: saved.g,
    anthropicKey: saved.a,
    aiProvider: saved.p,
    geminiModels: saved.gm,
    anthropicModels: saved.am,
  });
  Object.assign(config.ai, saved.ai);
  globalThis.fetch = realFetch;
  console.error = origErr;
  resetModelCooldowns();
  resetAiRateLimits();
}
async function scenario(opts, fn) {
  setup(opts);
  try {
    await fn();
  } finally {
    teardown();
  }
}

const modelOf = (url) => /models\/([^:]+):/.exec(String(url))[1];
const ok = (obj) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }), {
    status: 200,
  });
const status = (code, headers) => new Response('nope', { status: code, headers });

// SSE body for Gemini / Anthropic, cut into arbitrary byte pieces so line buffering is exercised.
const geminiSse = (texts) =>
  texts.map((t) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}\n\n`).join('');
const anthropicSse = (texts) =>
  texts
    .map(
      (t) =>
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } })}\n\n`,
    )
    .join('') + 'event: message_stop\ndata: {"type":"message_stop"}\n\n';
function sseResponse(text, { pieces = 7, then = null, signal = null } = {}) {
  const bytes = new TextEncoder().encode(text);
  const size = Math.max(1, Math.ceil(bytes.length / pieces));
  let at = 0;
  return new Response(
    new ReadableStream({
      start(ctl) {
        signal?.addEventListener('abort', () => {
          try {
            ctl.error(signal.reason);
          } catch {
            /* already closed */
          }
        });
      }, // like a real fetch body
      async pull(ctl) {
        if (at < bytes.length) {
          ctl.enqueue(bytes.slice(at, at + size));
          at += size;
          return;
        }
        if (then) await then(ctl);
        ctl.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}
async function collect(it) {
  const out = [];
  for await (const p of it) out.push(p);
  return out;
}

// ---------- AI is off ----------
test('RES-01 with no key the AI is off: a typed AiOffError, no request, no fake output', async () => {
  await scenario({ provider: 'none' }, async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return ok({});
    };
    assert.equal(aiEnabled(), false);
    await assert.rejects(
      askJson({ system: 's', user: 'u' }),
      (e) =>
        e instanceof AiOffError &&
        e instanceof AiError &&
        e.kind === 'off' &&
        e.status === 409 &&
        e.code === 'ai_disabled',
    );
    await assert.rejects(
      collect(streamText({ system: 's', messages: [{ role: 'user', content: 'hi' }] })),
      (e) => e instanceof AiOffError,
    );
    assert.equal(calls, 0);
  });
});

// ---------- fallback ----------
test('RES-02 model fallback: a busy first model hands the same request to the next one, in list order', async () => {
  await scenario({ models: ['m1', 'm2', 'm3'] }, async () => {
    const seen = [];
    globalThis.fetch = async (url) => {
      const m = modelOf(url);
      seen.push(m);
      return m === 'm3' ? ok({ a: 1 }) : status(503);
    };
    assert.deepEqual(await askJson({ system: 's', user: 'u' }), { a: 1 });
    assert.deepEqual(seen, ['m1', 'm2', 'm3']);
  });
});

test('RES-03 Anthropic uses its own ordered model list', async () => {
  await scenario({ provider: 'anthropic', models: ['claude-a', 'claude-b'] }, async () => {
    const seen = [];
    globalThis.fetch = async (_u, init) => {
      const m = JSON.parse(init.body).model;
      seen.push(m);
      return m === 'claude-a'
        ? status(529)
        : new Response(JSON.stringify({ content: [{ type: 'text', text: '{"ok":true}' }] }), { status: 200 });
    };
    assert.deepEqual(await askJson({ system: 's', user: 'u' }), { ok: true });
    assert.deepEqual(seen, ['claude-a', 'claude-b']);
  });
});

// ---------- retry ----------
test('RES-04 retry: after the whole list failed on 5xx it waits, goes again and succeeds; the number of passes is bounded', async () => {
  await scenario({ models: ['m1'], retries: 2 }, async () => {
    let calls = 0;
    globalThis.fetch = async () => (++calls < 3 ? status(500) : ok({ done: true }));
    assert.deepEqual(await askJson({ system: 's', user: 'u' }), { done: true });
    assert.equal(calls, 3, 'first try + 2 retries');

    calls = 0;
    resetModelCooldowns();
    globalThis.fetch = async () => {
      calls++;
      return status(502);
    };
    await assert.rejects(
      askJson({ system: 's', user: 'u' }),
      (e) => e instanceof AiError && e.kind === 'unavailable' && e.status === 502,
    );
    assert.equal(calls, 3, 'never more than 1 + maxRetries tries per model');
  });
});

test('RES-05 retry waits with growing backoff and honours Retry-After; 429 is retried too', async () => {
  await scenario({ models: ['m1'], retries: 2 }, async () => {
    config.ai.retryBaseMs = 40;
    const times = [];
    globalThis.fetch = async () => {
      times.push(Date.now());
      return times.length < 3 ? status(429) : ok({ ok: 1 });
    };
    await askJson({ system: 's', user: 'u' });
    assert.ok(times[1] - times[0] >= 35, `first wait ~40ms, was ${times[1] - times[0]}`);
    assert.ok(times[2] - times[1] >= 75, `second wait ~80ms (doubled), was ${times[2] - times[1]}`);

    config.ai.retryBaseMs = 1;
    times.length = 0;
    resetModelCooldowns();
    globalThis.fetch = async () => {
      times.push(Date.now());
      return times.length < 2 ? status(429, { 'retry-after': '0.1' }) : ok({ ok: 2 });
    };
    await askJson({ system: 's', user: 'u' });
    assert.ok(times[1] - times[0] >= 90, `Retry-After 0.1s respected, was ${times[1] - times[0]}`);
  });
});

test('RES-06 no retry for a bad key or a bad request; a bad key stops the fallback list too', async () => {
  await scenario({ models: ['m1', 'm2'] }, async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return status(401);
    };
    await assert.rejects(askJson({ system: 's', user: 'u' }), (e) => e instanceof AiError && e.kind === 'unavailable');
    assert.equal(calls, 1, 'a rejected key is not asked again, on any model');

    calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return status(400);
    };
    await assert.rejects(askJson({ system: 's', user: 'u' }), (e) => e instanceof AiError);
    assert.equal(calls, 2, 'each model once, no extra passes for a 400');
  });
});

// ---------- timeout and bad output ----------
test('RES-07 timeout: a model that never answers is cut at timeoutMs and the error says so', async () => {
  await scenario({ models: ['m1'] }, async () => {
    globalThis.fetch = (_u, init) =>
      new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)));
    const t0 = Date.now();
    await assert.rejects(
      askJson({ system: 's', user: 'u', timeoutMs: 60 }),
      (e) => e instanceof AiError && e.kind === 'timeout' && e.code === 'ai_timeout' && e.status === 502,
    );
    assert.ok(Date.now() - t0 < 1500, 'a timeout is not retried in a loop');
  });
});

test('RES-08 garbled or invalid output is kind bad_output and never returned as an answer', async () => {
  await scenario({ models: ['m1'] }, async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'sorry, no json here' }] } }] }), {
        status: 200,
      });
    await assert.rejects(
      askJson({ system: 's', user: 'u' }),
      (e) => e.kind === 'bad_output' && e.code === 'ai_bad_output',
    );
    globalThis.fetch = async () => ok({ a: 'wrong type' });
    await assert.rejects(
      askJson({
        system: 's',
        user: 'u',
        validate: (o) => {
          if (typeof o.a !== 'number') throw new Error('shape');
        },
      }),
      (e) => e.kind === 'bad_output',
    );
  });
});

// ---------- rate limit ----------
test('RES-09 per-user rate limit: the limit is per user, per minute and per hour, with a retry-after', async () => {
  await scenario({}, async () => {
    config.ai.ratePerMin = 2;
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return ok({ a: 1 });
    };
    await askJson({ system: 's', user: 'u', userId: 7 });
    await askJson({ system: 's', user: 'u', userId: 7 });
    await assert.rejects(
      askJson({ system: 's', user: 'u', userId: 7 }),
      (e) =>
        e instanceof AiRateLimitError &&
        e.kind === 'rate_limited' &&
        e.status === 429 &&
        e.code === 'ai_rate_limited' &&
        e.retryAfter >= 1 &&
        e.retryAfter <= 60,
    );
    assert.equal(calls, 2, 'the third call never reached the provider');
    await askJson({ system: 's', user: 'u', userId: 8 }); // another user is unaffected
    await askJson({ system: 's', user: 'u' }); // a system call without a user is not limited
    assert.equal(calls, 4);

    resetAiRateLimits();
    config.ai.ratePerMin = 100;
    config.ai.ratePerHour = 3;
    const t = 1_000_000;
    takeAiToken(1, t);
    takeAiToken(1, t + 1000);
    takeAiToken(1, t + 2000);
    assert.throws(
      () => takeAiToken(1, t + 3000),
      (e) => e instanceof AiRateLimitError && e.retryAfter > 3000,
    );
    assert.doesNotThrow(() => takeAiToken(1, t + 3600001), 'the window slides');
  });
});

// ---------- streaming ----------
test('RES-10 stream (Gemini): pieces arrive in order, even when events are split across network chunks', async () => {
  await scenario({}, async () => {
    let url, body;
    globalThis.fetch = async (u, init) => {
      url = String(u);
      body = JSON.parse(init.body);
      return sseResponse(geminiSse(['Hel', 'lo ', 'there']), { pieces: 11 });
    };
    const out = await collect(streamText({ system: 'sys', messages: [{ role: 'user', content: 'hi' }] }));
    assert.deepEqual(out, ['Hel', 'lo ', 'there']);
    assert.match(url, /:streamGenerateContent\?alt=sse$/);
    assert.equal(body.generationConfig.responseMimeType, undefined, 'a stream is plain text, not JSON mode');
    assert.equal(body.systemInstruction.parts[0].text, 'sys', 'no JSON-only suffix on a streamed answer');
  });
});

test('RES-11 stream (Anthropic): text deltas only', async () => {
  await scenario({ provider: 'anthropic', models: ['claude-a'] }, async () => {
    let body;
    globalThis.fetch = async (_u, init) => {
      body = JSON.parse(init.body);
      return sseResponse(anthropicSse(['مرحبا ', 'يا طالب']), { pieces: 9 });
    };
    assert.deepEqual(await collect(streamText({ system: 's', messages: [{ role: 'user', content: 'hi' }] })), [
      'مرحبا ',
      'يا طالب',
    ]);
    assert.equal(body.stream, true);
  });
});

test('RES-12 stream fallback: a model that fails before its first text hands over to the next one', async () => {
  await scenario({ models: ['m1', 'm2'] }, async () => {
    const seen = [];
    globalThis.fetch = async (url) => {
      const m = modelOf(url);
      seen.push(m);
      return m === 'm1' ? status(503) : sseResponse(geminiSse(['ok']));
    };
    assert.deepEqual(await collect(streamText({ system: 's', messages: [{ role: 'user', content: 'hi' }] })), ['ok']);
    assert.deepEqual(seen, ['m1', 'm2']);
    // an empty stream counts as a failure of that model too
    seen.length = 0;
    resetModelCooldowns();
    globalThis.fetch = async (url) => {
      const m = modelOf(url);
      seen.push(m);
      return m === 'm1' ? sseResponse('') : sseResponse(geminiSse(['second']));
    };
    assert.deepEqual(await collect(streamText({ system: 's', messages: [{ role: 'user', content: 'hi' }] })), [
      'second',
    ]);
  });
});

test('RES-13 a stream that stalls after text started is cut with a timeout error; the text already sent stays valid', async () => {
  await scenario({ models: ['m1'] }, async () => {
    globalThis.fetch = async (_u, init) =>
      sseResponse(geminiSse(['partial ']), { signal: init.signal, then: () => new Promise(() => {}) }); // never finishes
    const got = [];
    await assert.rejects(
      (async () => {
        for await (const p of streamText({ system: 's', messages: [{ role: 'user', content: 'hi' }] })) got.push(p);
      })(),
      (e) => e instanceof AiError && e.kind === 'timeout',
    );
    assert.deepEqual(got, ['partial ']);
  });
});

test('RES-14 aborting (the client left) stops the upstream request and frees the slot', async () => {
  await scenario({ models: ['m1'] }, async () => {
    let upstreamAborted = false;
    globalThis.fetch = async (_u, init) => {
      init.signal.addEventListener('abort', () => {
        upstreamAborted = true;
      });
      return sseResponse(geminiSse(['one ', 'two ', 'three']), {
        signal: init.signal,
        then: () => new Promise(() => {}),
      });
    };
    const ctl = new AbortController();
    const got = [];
    for await (const p of streamText({
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      signal: ctl.signal,
    })) {
      got.push(p);
      if (got.length === 1) ctl.abort();
    }
    assert.ok(got.length >= 1 && got.length <= 3);
    assert.equal(upstreamAborted, true);
    // slots are free again: more than MAX_PARALLEL streams in a row still work
    globalThis.fetch = async () => sseResponse(geminiSse(['x']));
    for (let i = 0; i < 5; i++)
      assert.deepEqual(await collect(streamText({ system: 's', messages: [{ role: 'user', content: 'hi' }] })), ['x']);
  });
});

test('RES-15 streaming counts against the per-user limit before any request is made', async () => {
  await scenario({}, async () => {
    config.ai.ratePerMin = 1;
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return sseResponse(geminiSse(['x']));
    };
    await collect(streamText({ system: 's', messages: [{ role: 'user', content: 'hi' }], userId: 3 }));
    await assert.rejects(
      collect(streamText({ system: 's', messages: [{ role: 'user', content: 'hi' }], userId: 3 })),
      (e) => e instanceof AiRateLimitError,
    );
    assert.equal(calls, 1);
  });
});

test('RES-16 sseData ignores comments, CRLF and a last line without a newline', async () => {
  const body = new Response(': ping\r\ndata: {"a":1}\r\n\r\nevent: x\ndata: [DONE]').body;
  const out = [];
  for await (const d of sseData(body)) out.push(d);
  assert.deepEqual(out, ['{"a":1}', '[DONE]']);
});
