// Shared helper for structured AI calls. Two providers sit behind the same interface: Gemini (Google) and Anthropic.
// The key never leaves the server. Numbers are computed by code; callers use the model for language only.
import { config } from '../config.js';
import { HttpError, HTTP } from '../util.js';
import { SECOND_MS, MINUTE_MS, HOUR_MS } from '../units.js';

const UNAVAILABLE = 'The assistant is unavailable right now. Please try again.';
const DEFAULT_TIMEOUT = config.ai.timeoutMs;
/** Wall clock for one question across every model and retry: a slept laptop or a stuck socket must not hold it for minutes. */
const DEADLINE_MS = 90 * SECOND_MS;
/** With more than one model to try, each one gets at most this long so the next still has time. */
const PER_TRY_MAX_MS = 25 * SECOND_MS;
const MIN_TRY_MS = SECOND_MS;
/** A model that said "over quota" rests this long; one that was busy or slow rests REST_BUSY_MS. */
const REST_OVER_QUOTA_MS = 2 * MINUTE_MS;
const REST_BUSY_MS = 20 * SECOND_MS;
const MAX_BACKOFF_MS = 5 * SECOND_MS;
const BACKOFF_JITTER = 0.5;
/** Past this many users in the rate-limit map, users with no call in the last hour are dropped. */
const MAX_TRACKED_USERS = 5000;
/** How much of a provider's error body goes into the server log. */
const LOG_SNIPPET = 160;

/**
 * Every AI failure is an AiError with a machine-readable `kind` (also sent to the client as `code`), so a screen can say
 * exactly what happened and never has to invent output: off | rate_limited | timeout | bad_output | unavailable.
 */
export class AiError extends HttpError {
  constructor(status, message, kind) {
    super(status, message, `ai_${kind}`);
    this.kind = kind;
  }
}
/** The AI is not configured on this server (no key, or the forced provider has none). Code stays 'ai_disabled'. */
export class AiOffError extends AiError {
  constructor() {
    super(HTTP.CONFLICT, 'AI is not enabled on this server.', 'off');
    this.code = 'ai_disabled';
  }
}
export class AiRateLimitError extends AiError {
  constructor(retryAfter) {
    super(
      HTTP.TOO_MANY_REQUESTS,
      `You are asking the assistant too fast. Try again in ${retryAfter} seconds.`,
      'rate_limited',
    );
    this.retryAfter = retryAfter;
  }
  /** Over the limit until `oldest` (ms) leaves a window of `windowMs`: wait at least a second. */
  static until(oldest, windowMs, now) {
    return new AiRateLimitError(Math.max(1, Math.ceil((oldest + windowMs - now) / SECOND_MS)));
  }
}

// ---- per-user rate limit: IN MEMORY, per server process (no table) ----
// Why not a table: it would add a write to the shared database on every AI call and need a migration, for a limit whose
// job is only to stop one user from burning the AI quota. The cost of "in memory" is that it resets when the server
// restarts and that N server instances allow N times the limit; the provider's own quota stays the hard ceiling.
const userCalls = new Map(); // userId -> ascending timestamps of recent calls (last hour)
export const resetAiRateLimits = () => userCalls.clear();
/** Count one AI call for `userId`; throws AiRateLimitError when they are over the per-minute or per-hour limit. No userId = system call, not limited. */
export function takeAiToken(userId, now = Date.now()) {
  if (userId == null) return;
  const { ratePerMin, ratePerHour } = config.ai;
  const hits = (userCalls.get(userId) ?? []).filter((t) => now - t < HOUR_MS);
  const lastMin = hits.filter((t) => now - t < MINUTE_MS);
  if (lastMin.length >= ratePerMin) throw AiRateLimitError.until(lastMin[0], MINUTE_MS, now);
  if (hits.length >= ratePerHour) throw AiRateLimitError.until(hits[0], HOUR_MS, now);
  hits.push(now);
  userCalls.set(userId, hits);
  if (userCalls.size > MAX_TRACKED_USERS)
    for (const [k, v] of userCalls) if (!v.some((t) => now - t < HOUR_MS)) userCalls.delete(k);
}

/** 'gemini' when a Gemini key is set (unless AI_PROVIDER says otherwise), else 'anthropic' when that key is set, else null. */
export function aiProvider() {
  const want = config.aiProvider;
  const order = Object.hasOwn(AI_PROVIDERS, want) ? [want] : PROVIDER_PREFERENCE;
  return order.find((name) => AI_PROVIDERS[name].hasKey()) ?? null;
}
export const aiEnabled = () => aiProvider() !== null;

/** Returns the first balanced {...} object in `text` (string-aware), parsed. Throws when there is none. */
export function extractJson(text) {
  const s = String(text ?? '');
  for (let start = s.indexOf('{'); start !== -1; start = s.indexOf('{', start + 1)) {
    let depth = 0,
      inStr = false,
      esc = false;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try {
          return JSON.parse(s.slice(start, i + 1));
        } catch {
          break;
        }
      }
    }
  }
  throw new Error('no JSON object in model output');
}

const SYSTEM_SUFFIX = '\n\nReply with a single JSON object and nothing else.';
const ANTHROPIC_API_VERSION = '2023-06-01';
// thinking models spend output tokens on reasoning, so Gemini gets generous room for the answer itself
const GEMINI_MIN_OUTPUT_TOKENS = 1024;
const GEMINI_OUTPUT_FACTOR = 4;
const GEMINI_TEMPERATURE = 0.2;

// ---- request/response shapes per provider ----
function anthropicRequest({ system, content, messages, maxTokens, model, stream = false }) {
  return {
    url: `${config.anthropicBaseUrl}/v1/messages`,
    headers: {
      'content-type': 'application/json',
      'x-api-key': config.anthropicKey,
      'anthropic-version': ANTHROPIC_API_VERSION,
    },
    // a streamed answer is plain text, so the "reply with JSON only" suffix is for the structured calls only
    body: {
      model,
      max_tokens: maxTokens,
      system: stream ? system : system + SYSTEM_SUFFIX,
      messages: messages ?? [{ role: 'user', content }],
      ...(stream ? { stream: true } : {}),
    },
    read: (data) =>
      (data.content ?? [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join(''),
  };
}

const geminiPart = (p) =>
  typeof p === 'string'
    ? { text: p }
    : p.type === 'text'
      ? { text: p.text }
      : { inlineData: { mimeType: p.source.media_type, data: p.source.data } };

function geminiRequest({ system, content, messages, maxTokens, model, stream = false }) {
  const turns = messages ?? [{ role: 'user', content }];
  return {
    url: `${config.geminiBaseUrl}/v1beta/models/${encodeURIComponent(model)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
    headers: { 'content-type': 'application/json', 'x-goog-api-key': config.geminiKey },
    body: {
      systemInstruction: { parts: [{ text: stream ? system : system + SYSTEM_SUFFIX }] },
      contents: turns.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: (Array.isArray(m.content) ? m.content : [m.content]).map(geminiPart),
      })),
      generationConfig: {
        ...(stream ? {} : { responseMimeType: 'application/json' }),
        maxOutputTokens: Math.max(GEMINI_MIN_OUTPUT_TOKENS, maxTokens * GEMINI_OUTPUT_FACTOR),
        temperature: GEMINI_TEMPERATURE,
      },
    },
    read: (data) => {
      if (data.promptFeedback?.blockReason) throw new Error(`blocked: ${data.promptFeedback.blockReason}`);
      return geminiTexts(data)
        .map((p) => p.text)
        .join('');
    },
  };
}

/** The answer parts of a Gemini response or stream event (thinking parts left out). */
const geminiTexts = (data) =>
  (data.candidates?.[0]?.content?.parts ?? []).filter((p) => typeof p.text === 'string' && !p.thought);

// ---- the text pieces in one stream event, per provider ----
function* geminiEventText(ev) {
  if (ev.promptFeedback?.blockReason) {
    const e = new Error(`blocked: ${ev.promptFeedback.blockReason}`);
    e.badOutput = true;
    throw e;
  }
  for (const p of geminiTexts(ev)) if (p.text) yield p.text;
}
function* anthropicEventText(ev) {
  if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) yield ev.delta.text;
  else if (ev.type === 'error') {
    const e = new Error(`stream error: ${ev.error?.type ?? 'unknown'}`);
    e.status = ev.error?.type === 'overloaded_error' ? HTTP.SERVICE_UNAVAILABLE : HTTP.BAD_GATEWAY;
    throw e;
  }
}

/**
 * The two providers behind the same interface: whether a key is set, which models to try for a kind of call
 * ('text' | 'vision'), how to build a request, and how to read text out of one stream event.
 */
export const AI_PROVIDERS = {
  gemini: {
    hasKey: () => !!config.geminiKey,
    models: () => config.geminiModels,
    request: geminiRequest,
    eventText: geminiEventText,
  },
  anthropic: {
    hasKey: () => !!config.anthropicKey,
    models: (kind) => (kind === 'vision' ? config.anthropicVisionModels : config.anthropicModels),
    request: anthropicRequest,
    eventText: anthropicEventText,
  },
};
/** Without AI_PROVIDER, the first of these with a key is used. */
const PROVIDER_PREFERENCE = ['gemini', 'anthropic'];

// A model that just said "over quota" (429) or "busy" (503) rests for a while, so the next requests go straight to one that can answer.
const cooldown = new Map();
const rest = (model, ms) => cooldown.set(model, Date.now() + ms);
export const resetModelCooldowns = () => cooldown.clear();

// At most MAX_PARALLEL model requests (or streams) at a time, so a burst of users cannot exhaust the provider quota at once.
let running = 0;
const waiting = [];
const MAX_PARALLEL = 3;
async function acquire() {
  if (running >= MAX_PARALLEL) await new Promise((r) => waiting.push(r));
  running++;
}
function release() {
  running--;
  waiting.shift()?.();
}
async function slot(fn) {
  await acquire();
  try {
    return await fn();
  } finally {
    release();
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const timeoutError = () => new DOMException('timed out', 'TimeoutError');
const isTimeout = (e) => e?.name === 'TimeoutError';
/** Worth asking again after a pause: over quota (429), a provider-side error (5xx) or the network dropping. A bad key or bad request is not. */
const retryable = (e) => e?.status === 429 || e?.status >= 500 || e?.network === true;

/** What went wrong, as the AiError kind callers see. */
const failureKind = (e) => (isTimeout(e) ? 'timeout' : e?.badOutput ? 'bad_output' : 'unavailable');

/** The one error type callers see. `kind` says what happened: timeout | bad_output | unavailable. The message never contains provider text. */
function toAiError(e) {
  if (e instanceof AiError) return e;
  return new AiError(HTTP.BAD_GATEWAY, UNAVAILABLE, failureKind(e));
}

/** How long a model that failed this way should rest before it is tried first again (0: no rest). */
function restFor(e) {
  if (e.status === HTTP.TOO_MANY_REQUESTS) return REST_OVER_QUOTA_MS;
  if (e.status === HTTP.SERVICE_UNAVAILABLE || isTimeout(e)) return REST_BUSY_MS;
  return 0;
}
/** A bad key: no other model of the same provider will do better. */
const isAuthFailure = (e) => e.status === HTTP.UNAUTHORIZED || e.status === HTTP.FORBIDDEN;

/** Pause before the next pass: exponential backoff (or the provider's Retry-After), capped, plus jitter. */
function backoffMs(pass, hintMs) {
  const base = config.ai.retryBaseMs;
  return (
    Math.min(MAX_BACKOFF_MS, Math.max(hintMs, base * 2 ** pass)) + Math.floor(Math.random() * base * BACKOFF_JITTER)
  );
}

/** POST the request. A non-2xx answer becomes an Error with .status (and .retryAfterMs); a dropped connection gets .network = true. */
async function send(req, signal) {
  let res;
  try {
    res = await fetch(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal });
  } catch (e) {
    if (!isTimeout(e) && e?.name !== 'AbortError') e.network = true;
    throw e;
  }
  if (!res.ok) {
    const err = new Error(
      `HTTP ${res.status} ${(await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, LOG_SNIPPET)}`,
    );
    err.status = res.status;
    const wait = Number(res.headers?.get?.('retry-after'));
    if (Number.isFinite(wait) && wait >= 0) err.retryAfterMs = wait * SECOND_MS;
    throw err;
  }
  return res;
}

/**
 * Try the models in order; when one is busy (429/5xx), slow or gives garbage the next one gets the same request. If the whole
 * list failed on 429/5xx/network, wait (exponential backoff, or the provider's Retry-After, at most 5 s) and go through the
 * models that failed that way again, up to config.ai.maxRetries more passes, all inside one 90 s wall-clock deadline.
 * `attempt(request, timeoutMs)` makes one try and returns its result or throws.
 */
async function withFallback({ kind, timeoutMs, signal, args, attempt }) {
  const provider = aiProvider();
  if (!provider) throw new AiOffError();
  const { models: modelsFor, request } = AI_PROVIDERS[provider];
  const deadline = Date.now() + DEADLINE_MS;
  let candidates = modelsFor(kind);
  let lastErr;
  for (let pass = 0; pass <= config.ai.maxRetries; pass++) {
    const ready = candidates.filter((m) => (cooldown.get(m) ?? 0) <= Date.now());
    const models = ready.length ? ready : candidates; // if every model is resting, try them anyway
    const perTry = models.length > 1 ? Math.min(timeoutMs, PER_TRY_MAX_MS) : timeoutMs;
    const again = [];
    let hint = 0;
    for (const model of models) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError');
      if (Date.now() > deadline) break;
      try {
        return await attempt(
          request({ ...args, model }),
          Math.min(perTry, Math.max(MIN_TRY_MS, deadline - Date.now())),
        );
      } catch (e) {
        if (signal?.aborted) throw e;
        lastErr = e;
        console.error(
          '[llm]',
          provider,
          model,
          isTimeout(e) ? 'timeout' : String(e?.message ?? e).slice(0, LOG_SNIPPET),
        );
        // busy, slow, over quota or a garbled answer: the next model may do better. A bad key will not.
        const restMs = restFor(e);
        if (restMs) rest(model, restMs);
        if (isAuthFailure(e)) throw toAiError(e);
        if (retryable(e)) {
          again.push(model);
          hint = Math.max(hint, e.retryAfterMs ?? 0);
        }
      }
    }
    if (!again.length || pass === config.ai.maxRetries || Date.now() > deadline) break;
    candidates = again;
    await sleep(backoffMs(pass, hint));
  }
  throw toAiError(lastErr);
}

function call(args) {
  return slot(() => callOnce(args));
}

async function callOnce({ system, content, messages, maxTokens, timeoutMs, kind, validate, userId }) {
  if (!aiProvider()) throw new AiOffError();
  takeAiToken(userId);
  return withFallback({
    kind,
    timeoutMs,
    args: { system, content, messages, maxTokens },
    attempt: async (req, ms) => {
      const res = await send(req, AbortSignal.timeout(ms));
      const data = await res.json();
      try {
        const obj = extractJson(req.read(data));
        if (validate) validate(obj);
        return obj;
      } catch (e) {
        e.badOutput = true;
        throw e;
      }
    },
  });
}

// ---- streaming ----

/** The `data:` payloads of a Server-Sent-Events body, one string each. */
export async function* sseData(body) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  buf += dec.decode();
  if (buf.startsWith('data:')) yield buf.slice(5).trim();
}

/** Text pieces out of a provider's stream events. */
async function* textPieces(provider, events) {
  for await (const raw of events) {
    if (!raw || raw === '[DONE]') continue;
    let ev;
    try {
      ev = JSON.parse(raw);
    } catch {
      continue;
    }
    yield* AI_PROVIDERS[provider].eventText(ev);
  }
}

/**
 * Stream a plain-text answer as it is written (an async iterator of strings).
 * Fallback and retry work as for askJson, but only until the FIRST piece arrives: once text has started, the answer
 * belongs to that model, and a failure after that is thrown as an AiError so the caller can show the partial text and offer a retry.
 * The model list is tried per config; `signal` (the client leaving) aborts the upstream request. A stream that sends
 * nothing for config.ai.streamIdleMs is cut with a 'timeout' error.
 */
export async function* streamText({
  system,
  messages,
  maxTokens = 600,
  timeoutMs = DEFAULT_TIMEOUT,
  userId,
  signal,
} = {}) {
  if (!aiProvider()) throw new AiOffError();
  takeAiToken(userId);
  await acquire();
  let open = null;
  try {
    open = await withFallback({
      kind: 'text',
      timeoutMs,
      signal,
      args: { system, messages, maxTokens, stream: true },
      attempt: async (req, ms) => {
        const ctl = new AbortController();
        const onAbort = () => ctl.abort(signal.reason);
        signal?.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => ctl.abort(timeoutError()), ms);
        const off = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        };
        try {
          const res = await send(req, ctl.signal);
          const pieces = textPieces(aiProvider(), sseData(res.body));
          const first = await pieces.next(); // the first text must arrive within the timeout
          if (first.done) {
            const e = new Error('empty stream');
            e.badOutput = true;
            throw e;
          }
          clearTimeout(timer);
          return { ctl, pieces, first: first.value, off };
        } catch (e) {
          off();
          ctl.abort();
          throw e;
        }
      },
    });
    yield open.first;
    for (;;) {
      const idle = setTimeout(() => open.ctl.abort(timeoutError()), config.ai.streamIdleMs);
      let n;
      try {
        n = await open.pieces.next();
      } catch (e) {
        if (signal?.aborted) return;
        throw toAiError(e);
      } finally {
        clearTimeout(idle);
      }
      if (n.done) return;
      yield n.value;
    }
  } finally {
    open?.off();
    open?.ctl.abort();
    release();
  }
}

/** Text-only structured call. `validate(obj)` must throw on a bad shape. `messages` is [{role:'user'|'assistant', content}]. */
export async function askJson({
  system,
  user,
  messages,
  maxTokens = 800,
  timeoutMs = DEFAULT_TIMEOUT,
  validate,
  userId,
} = {}) {
  return call({ system, content: String(user ?? ''), messages, maxTokens, timeoutMs, kind: 'text', validate, userId });
}

/** Same, with an image or PDF: file = { mediaType, base64 }. Used by the timetable reader. */
export async function askVision({
  system,
  user,
  file,
  maxTokens = 1500,
  timeoutMs = DEFAULT_TIMEOUT,
  validate,
  userId,
} = {}) {
  const block =
    file?.mediaType === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: file.base64 } }
      : { type: 'image', source: { type: 'base64', media_type: file?.mediaType, data: file?.base64 } };
  return call({
    system,
    content: [block, { type: 'text', text: String(user ?? '') }],
    maxTokens,
    timeoutMs,
    kind: 'vision',
    validate,
    userId,
  });
}
