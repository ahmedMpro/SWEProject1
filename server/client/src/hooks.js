import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from './i18n';
import { api } from './api';

/** Load data now and re-poll every `ms` while the tab is visible. Aborts stale requests. */
export function usePoll(fn, ms = 0, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const ctl = useRef(null);
  const run = useCallback(async (silent = false) => {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    if (!silent) setState((s) => ({ ...s, loading: true }));
    try {
      const data = await fnRef.current(c.signal);
      if (!c.signal.aborted) setState({ data, error: null, loading: false });
    } catch (e) {
      if (e.name !== 'AbortError' && !c.signal.aborted) setState((s) => ({ data: s.data, error: e, loading: false }));
    }
  }, []);
  useEffect(() => {
    run(false);
    let id;
    if (ms > 0)
      id = setInterval(() => {
        if (!document.hidden) run(true);
      }, ms);
    const vis = () => {
      if (!document.hidden && ms > 0) run(true);
    };
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', vis);
      ctl.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, run, ...deps]);
  // `mutate` edits the loaded data in place (e.g. to show a just-created item at once); a quiet refresh then confirms it with the server
  const mutate = useCallback((edit) => {
    ctl.current?.abort(); // a slower in-flight poll must not overwrite the edit with older data
    setState((s) => (s.data ? { ...s, data: edit(s.data), loading: false } : s));
  }, []);
  return { ...state, reload: () => run(false), refresh: () => run(true), mutate };
}

/** Signed-in look (app.css is scoped to html.app): on while a student/admin page or sign-in form is mounted. */
export function useAppSkin() {
  useEffect(() => {
    document.documentElement.classList.add('app');
    return () => document.documentElement.classList.remove('app');
  }, []);
}

export function useDocumentTitle(title) {
  useEffect(() => {
    document.title = `${t(title)} · ${t('Campus in Motion')}`;
  }, [title]);
}

/** Loads an AI-written sentence once `enabled` becomes true. `sentence` stays null when AI is off, slow or its text was rejected: callers then show their own text. */
export function useAiSentence(load, enabled) {
  const [s, setS] = useState({ loading: false, sentence: null });
  useEffect(() => {
    if (!enabled) return undefined;
    let on = true;
    setS({ loading: true, sentence: null });
    // `error` = { code, retryAfter } when the AI failed (rate limited, timeout, bad output, unavailable); AiSentence shows it. AI simply being off stays silent.
    load()
      .then(
        (r) =>
          on &&
          setS({ loading: false, sentence: r?.ai ? r.sentence : null, error: r?.error ? { code: r.error } : null }),
      )
      .catch(
        (e) =>
          on &&
          setS({
            loading: false,
            sentence: null,
            error:
              e?.status === 429
                ? { code: 'ai_rate_limited', retryAfter: Number(/\d+/.exec(e.message ?? '')?.[0]) || null }
                : e?.code?.startsWith?.('ai_') && e.code !== 'ai_disabled'
                  ? { code: e.code }
                  : null,
          }),
      );
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  return s;
}

let aiStatus = null;
/** Whether the server has AI enabled (fetched once per session). `null` while unknown; screens use their manual path unless it is true. */
export function useAiStatus() {
  const [ai, setAi] = useState(aiStatus);
  useEffect(() => {
    if (aiStatus !== null) return;
    let live = true;
    api
      .get('/api/student/ai/status')
      .then((r) => {
        aiStatus = Boolean(r.ai);
        if (live) setAi(aiStatus);
      })
      .catch(() => {
        if (live) setAi(false);
      });
    return () => {
      live = false;
    };
  }, []);
  return ai;
}
