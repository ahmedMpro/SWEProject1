// Streaming assistant chat (Server-Sent Events): POST /api/student/chat/stream.
// The old POST /api/student/chat (one JSON answer, with a labelled basic fallback) stays until the client has switched.
//
// Events, each `event: <name>` + `data: <json>`:
//   token  { text }                       a piece of the answer, in order
//   done   { reply, actions, ai: true }   the final checked answer and its one-tap shortcuts
//   error  { code, kind, error, retry_after? }   the answer stopped; text already sent stays on screen and the client offers a retry
// Failures BEFORE the first token (AI off, rate limited, every model down) are an ordinary JSON error with the matching
// HTTP status instead, so nothing is half-open. There is no canned reply: if the AI cannot answer, the client says so.
import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { cleanMessages, chatStream } from '../services/chat.js';
import { aiEnabled, AiOffError, AiError } from '../services/llm.js';

const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

/** `context` builds the facts handed to the model; it is injectable so tests can run the route without the live board. */
export function chatRoutes(db, { context } = {}) {
  const r = Router();
  r.use(requireRole(db, 'student'));

  r.post('/', async (req, res) => {
    const messages = cleanMessages(req.body?.messages);
    if (!aiEnabled()) throw new AiOffError();
    const lang = req.body?.lang === 'ar' ? 'ar' : 'en';

    // The client leaving (closing the tab, pressing Stop) cancels the upstream model request.
    const ctl = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ctl.abort();
    });

    const events = chatStream(db, req.user, messages, lang, { signal: ctl.signal, context });
    let first;
    try {
      first = await events.next();
    } catch (e) {
      if (ctl.signal.aborted) return;
      throw e;
    }

    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // do not let a reverse proxy buffer the stream
    });
    res.flushHeaders();
    try {
      for (let ev = first; !ev.done; ev = await events.next())
        send(res, ev.value.type, ev.value.type === 'token' ? { text: ev.value.text } : ev.value);
    } catch (e) {
      if (!ctl.signal.aborted) {
        const ai = e instanceof AiError ? e : null;
        if (!ai) console.error('[chat/stream]', e?.message ?? e);
        send(res, 'error', {
          code: ai?.code ?? 'ai_unavailable',
          kind: ai?.kind ?? 'unavailable',
          error: ai?.message ?? 'The assistant is unavailable right now. Please try again.',
          ...(ai?.retryAfter ? { retry_after: ai.retryAfter } : {}),
        });
      }
    }
    res.end();
  });
  return r;
}
