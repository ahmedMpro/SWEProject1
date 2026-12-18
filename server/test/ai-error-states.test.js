// What a screen is told when the AI is on but cannot give a usable sentence (instead of silently showing nothing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
const { config } = await import('../src/config.js');
const { wording, clearWordingCache } = await import('../src/services/wording.js');
const { resetModelCooldowns, resetAiRateLimits } = await import('../src/services/llm.js');

const realFetch = globalThis.fetch;
const model = (obj) => async () =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }), {
    status: 200,
  });
async function withAi(fn, { on = true } = {}) {
  const prev = {
    g: config.geminiKey,
    a: config.anthropicKey,
    p: config.aiProvider,
    m: config.geminiModels,
    ai: { ...config.ai },
  };
  config.geminiKey = on ? 'g' : '';
  config.anthropicKey = '';
  config.aiProvider = '';
  config.geminiModels = ['m1'];
  Object.assign(config.ai, { retryBaseMs: 0, maxRetries: 0 });
  resetModelCooldowns();
  resetAiRateLimits();
  clearWordingCache();
  const origErr = console.error;
  console.error = () => {};
  try {
    await fn();
  } finally {
    Object.assign(config, { geminiKey: prev.g, anthropicKey: prev.a, aiProvider: prev.p, geminiModels: prev.m });
    Object.assign(config.ai, prev.ai);
    globalThis.fetch = realFetch;
    console.error = origErr;
    clearWordingCache();
    resetModelCooldowns();
  }
}
const facts = { minutes: 5 };

test('ERR-01 wording says why it failed: unavailable, timeout, bad output (invented number); success and AI-off carry no error', async () => {
  await withAi(async () => {
    globalThis.fetch = async () => new Response('down', { status: 503 });
    assert.deepEqual(await wording({ kind: 'a', facts }), { sentence: null, ai: false, error: 'ai_unavailable' });
    globalThis.fetch = async () => {
      throw new DOMException('timed out', 'TimeoutError');
    };
    assert.equal((await wording({ kind: 'b', facts })).error, 'ai_timeout');
    globalThis.fetch = model({ sentence: 'The bus comes in 99 minutes' });
    assert.deepEqual(await wording({ kind: 'c', facts }), { sentence: null, ai: false, error: 'ai_bad_output' });
    globalThis.fetch = model({ sentence: 'The bus is about 5 minutes away.' });
    assert.deepEqual(await wording({ kind: 'd', facts }), { sentence: 'The bus is about 5 minutes away.', ai: true });
  });
  await withAi(
    async () => {
      assert.deepEqual(
        await wording({ kind: 'e', facts }),
        { sentence: null, ai: false },
        'AI off is not an error: the screen uses its own text',
      );
    },
    { on: false },
  );
});
