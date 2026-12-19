import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { api, addUnauthorizedHandler } from './api';
import { Loading } from './components/ui';
import { t } from './i18n';

/**
 * Separate auth contexts, one per role (student, admin, supervisor). A student session never grants admin access (and vice versa):
 * each role has its own cookie, endpoints and login page. The server re-checks the role on every request.
 */
function makeAuth(role) {
  const Ctx = createContext(null);
  function Provider({ children }) {
    const [state, setState] = useState({ user: null, loading: true, unreachable: false });
    // QA-UI042: only a real "not signed in" answer (401) clears the session. When the server cannot be reached (status 0)
    // the session cookie is still valid, so we say so and offer a retry instead of silently showing the sign-in page.
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
      let on = true;
      // A2-N24: /auth/session answers 200 { user: null } when nobody is signed in, so a signed-out visitor's browser console
      // shows no red 401 for this expected check. /auth/me (401 when signed out) is still used everywhere else.
      api
        .get(`/api/${role}/auth/session`)
        .then((d) => on && setState({ user: d.user, loading: false, unreachable: false }))
        .catch((e) => {
          if (!on) return;
          // Only a real 401 means "signed out". Anything else (no connection, 429 too many requests, a 5xx) says
          // nothing about the session, so keep it and offer a retry instead of sending the user to the sign-in page.
          if (e?.status === 401) setState({ user: null, loading: false, unreachable: false });
          else setState({ user: null, loading: false, unreachable: e?.status === 0 ? 'offline' : 'busy' });
        });
      return () => {
        on = false;
      };
    }, [attempt]);
    const retry = useCallback(() => {
      setState((s) => ({ ...s, loading: true }));
      setAttempt((n) => n + 1);
    }, []);
    const login = useCallback(async (email, password) => {
      const d = await api.post(`/api/${role}/auth/login`, { email, password });
      setState({ user: d.user, loading: false, unreachable: false });
    }, []);
    const register = useCallback(async (body) => {
      const d = await api.post(`/api/${role}/auth/register`, body);
      setState({ user: d.user, loading: false, unreachable: false });
    }, []);
    const logout = useCallback(async () => {
      try {
        await api.post(`/api/${role}/auth/logout`);
      } finally {
        try {
          sessionStorage.removeItem('chat-history');
        } catch {
          /* ignore */
        }
        setState({ user: null, loading: false, unreachable: false });
      }
    }, []);
    const setUser = useCallback((user) => setState((s) => ({ ...s, user })), []);
    const value = useMemo(
      () => ({ ...state, login, register, logout, setUser, retry }),
      [state, login, register, logout, setUser, retry],
    );
    useEffect(
      () =>
        addUnauthorizedHandler((url) => {
          if (url.startsWith(`/api/${role}/`) && !url.includes('/auth/'))
            setState({ user: null, loading: false, unreachable: false });
        }),
      [],
    );
    return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
  }
  const useAuth = () => useContext(Ctx);
  function Protected({ children }) {
    const { user, loading, unreachable, retry } = useAuth();
    const loc = useLocation();
    if (loading) return <Loading label={t('Checking your session…')} />;
    if (unreachable) {
      return (
        <div className="auth">
          <div className="card auth-card" role="alert">
            {unreachable === 'busy' ? (
              <>
                <h1 style={{ fontSize: '1.4rem' }}>{t('The server is busy')}</h1>
                <p className="muted">
                  {t('You are still signed in. The server could not answer just now. Wait a moment and try again.')}
                </p>
              </>
            ) : (
              <>
                <h1 style={{ fontSize: '1.4rem' }}>{t('Cannot reach the server')}</h1>
                <p className="muted">
                  {t(
                    'You are still signed in. We could not reach the server, so nothing could be loaded. Check your connection and try again.',
                  )}
                </p>
              </>
            )}
            <button className="btn" type="button" onClick={retry}>
              {t('Try again')}
            </button>
          </div>
        </div>
      );
    }
    if (!user) return <Navigate to={`/${role}/login`} state={{ from: loc.pathname }} replace />;
    return children;
  }
  return { Provider, useAuth, Protected };
}

export const Student = makeAuth('student');
export const Admin = makeAuth('admin');
export const Supervisor = makeAuth('supervisor'); // bus supervisor (docs/BUS_SUPERVISOR_PLAN.md); no self-registration
