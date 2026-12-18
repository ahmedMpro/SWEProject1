import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, Client } from './helper.js';

const { config } = await import('../src/config.js');
const { aiEnabled, askJson, askVision, extractJson, resetModelCooldowns, resetAiRateLimits } =
  await import('../src/services/llm.js');

const realFetch = globalThis.fetch;
const reply =
  (text, status = 200) =>
  async () =>
    new Response(JSON.stringify(status === 200 ? { content: [{ type: 'text', text }] } : { error: 'x' }), { status });
async function withKey(fn) {
  const prev = config.anthropicKey;
  const prevBase = config.ai.retryBaseMs;
  config.anthropicKey = 'test-key';
  config.ai.retryBaseMs = 0;
  resetModelCooldowns();
  resetAiRateLimits();
  try {
    await fn();
  } finally {
    config.anthropicKey = prev;
    config.ai.retryBaseMs = prevBase;
    globalThis.fetch = realFetch;
  }
}

test('AI-01 no key: disabled, status endpoint says so, no outbound request', async () => {
  const prev = config.anthropicKey;
  config.anthropicKey = '';
  let anthropicCalls = 0;
  globalThis.fetch = async (u, ...a) => {
    if (String(u).includes('anthropic.com')) anthropicCalls++;
    return realFetch(u, ...a);
  };
  const { base, close } = await boot();
  try {
    assert.equal(aiEnabled(), false);
    await assert.rejects(askJson({ system: 's', user: 'u' }), (e) => e.status === 409 && e.code === 'ai_disabled');
    const anon = new Client(base);
    assert.equal((await anon.get('/api/student/ai/status')).status, 401);
    const c = new Client(base);
    await c.post('/api/student/auth/login', { email: 'student@campus.test', password: 'Student#12345' });
    const r = await c.get('/api/student/ai/status');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ai: false });
    assert.equal(anthropicCalls, 0);
  } finally {
    config.anthropicKey = prev;
    globalThis.fetch = realFetch;
    await close();
  }
});

test('AI-02 valid JSON passes, extra prose around it is tolerated', async () => {
  await withKey(async () => {
    let sent;
    globalThis.fetch = async (url, init) => {
      sent = { url, init };
      return reply('Sure! {"a":1,"s":"} brace"} done')();
    };
    const out = await askJson({
      system: 'sys',
      user: 'hi',
      validate: (o) => {
        if (typeof o.a !== 'number') throw new Error('bad');
      },
    });
    assert.deepEqual(out, { a: 1, s: '} brace' });
    assert.match(sent.url, /anthropic\.com/);
    assert.equal(sent.init.headers['x-api-key'], 'test-key');
    assert.equal(JSON.parse(sent.init.body).model, config.chatModel);
  });
  assert.deepEqual(extractJson('x {"k":{"n":[1,2]}} y {"z":1}'), { k: { n: [1, 2] } });
});

test('AI-03 invalid JSON, non-200, timeout and failed validate all give a safe 502', async () => {
  const origErr = console.error;
  console.error = () => {};
  try {
    await withKey(async () => {
      const safe = (e) => e.status === 502 && e.message === 'The assistant is unavailable right now. Please try again.';
      globalThis.fetch = reply('not json at all');
      await assert.rejects(askJson({ system: 's', user: 'u' }), safe);
      globalThis.fetch = reply('', 500);
      await assert.rejects(askJson({ system: 's', user: 'u' }), safe);
      globalThis.fetch = async () => {
        throw new DOMException('timed out', 'TimeoutError');
      };
      await assert.rejects(askJson({ system: 's', user: 'u' }), safe);
      globalThis.fetch = reply('{"a":"wrong"}');
      await assert.rejects(
        askJson({
          system: 's',
          user: 'u',
          validate: (o) => {
            if (typeof o.a !== 'number') throw new Error('shape');
          },
        }),
        safe,
      );
    });
  } finally {
    console.error = origErr;
  }
});

test('AI-04 askVision sends image and PDF content blocks and uses the vision model', async () => {
  await withKey(async () => {
    const bodies = [];
    globalThis.fetch = async (_u, init) => {
      bodies.push(JSON.parse(init.body));
      return reply('{"ok":true}')();
    };
    await askVision({ system: 's', user: 'read', file: { mediaType: 'image/png', base64: 'AAAA' } });
    await askVision({ system: 's', user: 'read', file: { mediaType: 'application/pdf', base64: 'BBBB' } });
    assert.equal(bodies[0].messages[0].content[0].type, 'image');
    assert.equal(bodies[0].messages[0].content[0].source.media_type, 'image/png');
    assert.equal(bodies[1].messages[0].content[0].type, 'document');
    assert.equal(bodies[0].model, config.visionModel);
  });
});

// ---- Gemini provider ----
const geminiReply = (text) => async () =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
async function withGemini(fn) {
  const prev = { g: config.geminiKey, a: config.anthropicKey, p: config.aiProvider };
  const prevBase = config.ai.retryBaseMs;
  config.geminiKey = 'g-key';
  config.anthropicKey = '';
  config.aiProvider = '';
  config.ai.retryBaseMs = 0;
  resetModelCooldowns();
  resetAiRateLimits();
  try {
    await fn();
  } finally {
    Object.assign(config, { geminiKey: prev.g, anthropicKey: prev.a, aiProvider: prev.p });
    config.ai.retryBaseMs = prevBase;
    globalThis.fetch = realFetch;
  }
}

test('AI-05 Gemini: request shape (system, roles, JSON mode, key header) and response parsing', async () => {
  await withGemini(async () => {
    let sent;
    globalThis.fetch = async (url, init) => {
      sent = { url: String(url), init, body: JSON.parse(init.body) };
      return geminiReply('{"a":1}')();
    };
    assert.equal(aiEnabled(), true);
    const out = await askJson({
      system: 'sys',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'again' },
      ],
    });
    assert.deepEqual(out, { a: 1 });
    assert.match(sent.url, /generativelanguage\.googleapis\.com\/v1beta\/models\/.+:generateContent$/);
    assert.equal(sent.init.headers['x-goog-api-key'], 'g-key');
    assert.ok(!sent.url.includes('g-key'), 'the key is never put in the URL');
    assert.equal(sent.body.systemInstruction.parts[0].text.startsWith('sys'), true);
    assert.deepEqual(
      sent.body.contents.map((c) => c.role),
      ['user', 'model', 'user'],
      'assistant turns become model turns',
    );
    assert.equal(sent.body.generationConfig.responseMimeType, 'application/json');
    assert.ok(sent.body.generationConfig.maxOutputTokens >= 1024);
  });
});

test('AI-06 Gemini: vision parts, thought parts ignored, safety block and busy model handled', async () => {
  await withGemini(async () => {
    const origErr = console.error;
    console.error = () => {};
    try {
      let body;
      globalThis.fetch = async (_u, init) => {
        body = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: '{"ok":true}' }] } }],
          }),
          { status: 200 },
        );
      };
      assert.deepEqual(
        await askVision({ system: 's', user: 'read', file: { mediaType: 'application/pdf', base64: 'QQ==' } }),
        { ok: true },
      );
      assert.deepEqual(body.contents[0].parts[0], { inlineData: { mimeType: 'application/pdf', data: 'QQ==' } });
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), { status: 200 });
      await assert.rejects(askJson({ system: 's', user: 'u' }), (e) => e.status === 502);
      let calls = 0;
      globalThis.fetch = async () =>
        ++calls === 1 ? new Response('busy', { status: 503 }) : geminiReply('{"retry":"worked"}')();
      assert.deepEqual(await askJson({ system: 's', user: 'u' }), { retry: 'worked' });
      assert.equal(calls, 2, 'one retry after a 503');
      globalThis.fetch = async () => new Response('busy', { status: 503 });
      await assert.rejects(askJson({ system: 's', user: 'u' }), (e) => e.status === 502 && !/busy/.test(e.message));
    } finally {
      console.error = origErr;
    }
  });
});

test('AI-07 provider choice: Gemini wins when both keys are set unless AI_PROVIDER forces one', async () => {
  const { aiProvider } = await import('../src/services/llm.js');
  const prev = { g: config.geminiKey, a: config.anthropicKey, p: config.aiProvider };
  try {
    config.geminiKey = 'g';
    config.anthropicKey = 'a';
    config.aiProvider = '';
    assert.equal(aiProvider(), 'gemini');
    config.aiProvider = 'anthropic';
    assert.equal(aiProvider(), 'anthropic');
    config.aiProvider = 'gemini';
    config.geminiKey = '';
    assert.equal(aiProvider(), null, 'a forced provider without its key is off');
    config.aiProvider = '';
    assert.equal(aiProvider(), 'anthropic');
    config.anthropicKey = '';
    assert.equal(aiProvider(), null);
  } finally {
    Object.assign(config, { geminiKey: prev.g, anthropicKey: prev.a, aiProvider: prev.p });
  }
});

test('AI-08 a model that is over quota or busy rests, so the next request skips it', async () => {
  await withGemini(async () => {
    resetModelCooldowns();
    const origErr = console.error;
    console.error = () => {};
    const prevModels = config.geminiModels;
    config.geminiModels = ['m-quota', 'm-ok'];
    try {
      const seen = [];
      globalThis.fetch = async (url) => {
        const m = /models\/([^:]+):/.exec(String(url))[1];
        seen.push(m);
        return m === 'm-quota' ? new Response('{"error":{"code":429}}', { status: 429 }) : geminiReply('{"a":1}')();
      };
      assert.deepEqual(await askJson({ system: 's', user: 'u' }), { a: 1 });
      assert.deepEqual(seen, ['m-quota', 'm-ok'], 'first request tries the quota-limited model, then moves on');
      seen.length = 0;
      assert.deepEqual(await askJson({ system: 's', user: 'u' }), { a: 1 });
      assert.deepEqual(seen, ['m-ok'], 'the resting model is not asked again straight away');
    } finally {
      config.geminiModels = prevModels;
      console.error = origErr;
      resetModelCooldowns();
    }
  });
});
