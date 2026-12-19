/** A failed AI call, with the server's machine-readable `code` (ai_disabled | ai_rate_limited | ai_timeout | ai_bad_output | ai_unavailable | network | unauthorized). */
export class AiFailure extends Error {
  constructor(code, message, retryAfter = null, status = 0) {
    super(message || code);
    this.code = code;
    this.retryAfter = retryAfter;
    this.status = status;
  }
}

/**
 * Ask the assistant and receive the answer as it is written (Server-Sent Events over a POST, so it cannot use EventSource).
 * onToken(text) is called for each piece, in order. Resolves with { reply, actions } from the server's final `done` event.
 * Rejects with AiFailure (or AbortError when `signal` aborts); the text received before a failure was already given to onToken.
 */
export async function streamChat({ messages, lang, signal, onToken }) {
  let res;
  try {
    res = await fetch('/api/student/chat/stream', {
      method: 'POST',
      signal,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
      body: JSON.stringify({ messages, lang }),
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new AiFailure('network');
  }
  if (!res.ok) {
    let d = null;
    try {
      d = await res.json();
    } catch {
      /* no body */
    }
    if (res.status === 401) throw new AiFailure('unauthorized', null, null, 401);
    throw new AiFailure(
      d?.code ?? (res.status >= 500 ? 'ai_unavailable' : 'request_failed'),
      d?.error,
      d?.retry_after ?? null,
      res.status,
    );
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let done = null;
  const handle = (block) => {
    let event = 'message';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (!data) return;
    let d;
    try {
      d = JSON.parse(data);
    } catch {
      return;
    }
    if (event === 'token') onToken?.(d.text);
    else if (event === 'done') done = d;
    else if (event === 'error') throw new AiFailure(d.code ?? 'ai_unavailable', d.error, d.retry_after ?? null);
  };
  try {
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        handle(block);
      }
    }
    if (buf.trim()) handle(buf);
  } catch (e) {
    if (e.name === 'AbortError' || e instanceof AiFailure) throw e;
    throw new AiFailure('network'); // the connection dropped mid-answer
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  if (!done) throw new AiFailure('ai_unavailable'); // the stream ended without a final answer
  return { reply: done.reply, actions: done.actions ?? [] };
}
