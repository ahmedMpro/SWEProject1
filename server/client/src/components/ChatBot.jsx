import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import MicButton from './MicButton';
import ChatActions from './ChatActions';
import { AiNotice } from './AiSentence';
import { streamChat } from '../chatStream';
import { useAiStatus } from '../hooks';
import { t, getLang, useLang } from '../i18n';

const SUGGESTIONS = [
  'When is my next bus?',
  'Are there any delays?',
  'Are seats available?',
  'Can I go to the bank and be back for my 1 pm class?',
];
export const CHAT_KEY = 'chat-history';
const MAX_KEPT = 20;

const load = () => {
  try {
    const v = JSON.parse(sessionStorage.getItem(CHAT_KEY) ?? '[]');
    // anything that was still being written, or an older error bubble, is not history
    return Array.isArray(v) ? v.filter((m) => !m.streaming && !m.error).slice(-MAX_KEPT) : [];
  } catch {
    return [];
  }
};
const store = (m) => {
  try {
    sessionStorage.setItem(CHAT_KEY, JSON.stringify(m.slice(-MAX_KEPT)));
  } catch {
    /* ignore */
  }
};
/** What the model gets: real turns only, never an error or an empty bubble. */
const forModel = (m) => m.filter((x) => x.content && !x.fail).map(({ role, content }) => ({ role, content }));

export default function ChatBot() {
  useLang();
  const nav = useNavigate();
  const ai = useAiStatus();
  const off = ai === false;
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState(load);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  const ctl = useRef(null);

  useEffect(() => {
    if (!busy) store(msgs);
  }, [msgs, busy]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [msgs, open]);
  useEffect(() => () => ctl.current?.abort(), []);
  useEffect(() => {
    if (!open) return;
    const k = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [open]);

  /** `history` ends with the student's message. The answer streams into a new last bubble. */
  async function run(history) {
    const c = new AbortController();
    ctl.current = c;
    setBusy(true);
    setMsgs([...history, { role: 'assistant', content: '', streaming: true }]);
    const last = (fn) => setMsgs((m) => m.map((x, i) => (i === m.length - 1 ? fn(x) : x)));
    try {
      const d = await streamChat({
        messages: forModel(history),
        lang: getLang(),
        signal: c.signal,
        onToken: (tok) => last((x) => ({ ...x, content: x.content + tok })),
      });
      last(() => ({ role: 'assistant', content: d.reply, actions: d.actions }));
    } catch (e) {
      if (e.name === 'AbortError')
        setMsgs((m) =>
          m.at(-1)?.content
            ? m.map((x, i) => (i === m.length - 1 ? { ...x, streaming: false, stopped: true } : x))
            : m.slice(0, -1),
        );
      else
        last((x) => ({ ...x, streaming: false, fail: { code: e.code ?? 'ai_unavailable', retryAfter: e.retryAfter } }));
    } finally {
      ctl.current = null;
      setBusy(false);
    }
  }
  function send(raw) {
    const content = raw.trim();
    if (!content || busy || off) return;
    setText('');
    run([...msgs, { role: 'user', content }]);
  }
  const stop = () => ctl.current?.abort();
  const retry = () => {
    const base = msgs.at(-1)?.role === 'assistant' ? msgs.slice(0, -1) : msgs;
    if (base.at(-1)?.role === 'user') run(base);
  };
  const go = (a) => {
    setOpen(false);
    nav(a.to);
  };
  const canRetry = !busy && !off && msgs.length > 1 && (msgs.at(-1)?.fail || msgs.at(-1)?.stopped);

  return (
    <div className="chat">
      {open && (
        <section className="chat-panel" role="dialog" aria-label={t('Transit assistant')}>
          <header className="chat-head">
            <b>{t('Transit assistant')}</b>
            <span className="row" style={{ gap: 6 }}>
              {msgs.length > 0 && (
                <button
                  type="button"
                  className="btn sm secondary"
                  onClick={() => {
                    stop();
                    setMsgs([]);
                  }}
                >
                  {t('New chat')}
                </button>
              )}
              <button type="button" className="chat-x" onClick={() => setOpen(false)} aria-label={t('Close')}>
                ×
              </button>
            </span>
          </header>
          <div className="chat-log" role="log" aria-live="polite" aria-busy={busy}>
            {off && (
              <div className="chat-off" role="status">
                <p>
                  <span className="badge" style={{ marginInlineEnd: 8 }}>
                    {t('AI is off')}
                  </span>
                  {t(
                    'The assistant needs the AI, which is off on this server, so it cannot answer questions right now. These pages still work:',
                  )}
                </p>
                <div className="chat-actions">
                  <Link className="btn sm secondary" to="/student/track" onClick={() => setOpen(false)}>
                    {t('Track my bus')}
                  </Link>
                  <Link className="btn sm secondary" to="/student/reserve" onClick={() => setOpen(false)}>
                    {t('Reserve a seat')}
                  </Link>
                  <Link className="btn sm secondary" to="/student/routes" onClick={() => setOpen(false)}>
                    {t('Routes & stops')}
                  </Link>
                </div>
              </div>
            )}
            {!off && msgs.length === 0 && (
              <div className="chat-hello">
                <p>{t('Hi! Ask me about your bus, delays, seats or routes.')}</p>
                <div className="chat-sugg">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} type="button" className="btn sm secondary" onClick={() => send(t(s))}>
                      {t(s)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={`chat-msg ${m.role}`}>
                {m.content}
                {m.streaming && !m.content && <span className="muted">{t('Thinking…')}</span>}
                {m.streaming && m.content && <span className="chat-caret" aria-hidden="true" />}
                {m.stopped && <div className="small muted">{t('Stopped')}</div>}
                {m.fail && <AiNotice code={m.fail.code} retryAfter={m.fail.retryAfter} className="chat-fail" />}
                {m.actions?.length > 0 && <ChatActions actions={m.actions} onOpen={go} />}
              </div>
            ))}
            {canRetry && (
              <div>
                <button type="button" className="btn sm secondary" onClick={retry}>
                  {t('Try again')}
                </button>
              </div>
            )}
            <div ref={end} />
          </div>
          <form
            className="chat-form"
            onSubmit={(e) => {
              e.preventDefault();
              send(text);
            }}
          >
            <MicButton onResult={(s) => setText((x) => (x ? `${x} ${s}` : s).slice(0, 500))} disabled={busy || off} />
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={500}
              disabled={off}
              placeholder={off ? t('The assistant is off') : t('Type your question…')}
              aria-label={t('Type your question…')}
            />
            {busy ? (
              <button type="button" className="btn secondary sm" onClick={stop}>
                {t('Stop')}
              </button>
            ) : (
              <button className="btn primary sm" disabled={off || !text.trim()}>
                {t('Send')}
              </button>
            )}
          </form>
        </section>
      )}
      <button
        type="button"
        className="chat-fab"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={t('Transit assistant')}
        title={t('Transit assistant')}
      >
        <svg
          width="26"
          height="26"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z" />
        </svg>
      </button>
    </div>
  );
}
