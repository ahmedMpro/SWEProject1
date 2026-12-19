import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import {
  TRIP_STATUS,
  busStatusLabel,
  fmtMins,
  fmtLate,
  fmtTime,
  ago,
  updateKindLabel,
  etaKindLabel,
  secondsSince,
} from '../format';
import Icon from './Icons';
import { t, td, getLang } from '../i18n';
import { api } from '../api';
import { useAiSentence } from '../hooks';
import AiSentence from './AiSentence';

// ---------- toasts (shown only AFTER the server confirms) ----------
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);
/** How long a toast stays on screen. */
const TOAST_MS = 4500;

export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((message, kind = 'ok') => {
    const id = Math.random().toString(36).slice(2);
    setItems((x) => [...x, { id, message, kind }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), TOAST_MS);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>
            {t.message}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------- modal / confirm ----------
export function Modal({ title, onClose, children, footer, wide }) {
  const ref = useRef(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const prev = document.activeElement;
    ref.current?.focus();
    const key = (e) => {
      if (e.key === 'Escape') {
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab' || !ref.current) return;
      const f = [
        ...ref.current.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ];
      if (!f.length) {
        e.preventDefault();
        ref.current.focus();
        return;
      }
      const first = f[0],
        last = f[f.length - 1],
        a = document.activeElement;
      if (e.shiftKey && (a === first || a === ref.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && a === last) {
        e.preventDefault();
        first.focus();
      } else if (!ref.current.contains(a)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      prev?.focus?.();
    };
  }, []);
  return (
    <div
      className="modal-back"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`modal${wide ? ' wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={ref}
      >
        <h2 id={titleId}>{title}</h2>
        {children}
        {footer && <div className="foot">{footer}</div>}
      </div>
    </div>
  );
}

export function useConfirm() {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const ask = useCallback((opts) => setState(opts), []);
  const dialog = state && (
    <Modal
      title={t(state.title)}
      onClose={() => !busy && setState(null)}
      footer={
        <>
          <button className="btn secondary" disabled={busy} onClick={() => setState(null)}>
            {t(state.cancelLabel || (state.danger ? 'Keep it' : 'Not now'))}
          </button>
          <button
            className={`btn ${state.danger ? 'danger' : ''}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await state.onConfirm();
                setState(null);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? t('Working…') : t(state.confirmLabel || 'Confirm')}
          </button>
        </>
      }
    >
      <p>{state.body}</p>
    </Modal>
  );
  return [ask, dialog];
}

// ---------- basics ----------
export const Loading = ({ label }) => (
  <div className="loading" role="status">
    <span className="spinner" />
    {label ?? t('Loading…')}
  </div>
);
export const ErrorBox = ({ error, onRetry }) =>
  error ? (
    <div className="alert error" role="alert">
      <div style={{ flex: 1 }}>{error.message}</div>
      {onRetry && (
        <button className="btn sm secondary" onClick={onRetry}>
          {t('Retry')}
        </button>
      )}
    </div>
  ) : null;
export const Empty = ({ title, children }) => (
  <div className="empty">
    <b>{title}</b>
    {children}
  </div>
);
export function PageHead({ title, children, actions }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

/** The options of a "filter by route" select: All routes, then `extra` (more fixed options), then each route. */
export function RouteOptions({ routes, extra = null }) {
  return (
    <>
      <option value="">{t('All routes')}</option>
      {extra}
      {(routes ?? []).map((r) => (
        <option key={r.id} value={r.id}>
          {r.code} · {r.name}
        </option>
      ))}
    </>
  );
}

export function Field({ label, hint, error, children, id }) {
  return (
    <div className={`field ${error ? 'invalid' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && !error && <span className="hint">{hint}</span>}
      {error && (
        <span className="field-error" id={id ? `${id}-err` : undefined} role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** Data view with loading / error / empty handled consistently. */
export function Async({ state, empty, children }) {
  if (state.loading && !state.data) return <Loading />;
  if (state.error && !state.data) return <ErrorBox error={state.error} onRetry={state.reload} />;
  if (!state.data) return null;
  return (
    <>
      {state.error && <ErrorBox error={state.error} onRetry={state.refresh} />}
      {empty && empty(state.data) ? null : children(state.data)}
    </>
  );
}

// ---------- domain widgets ----------
export function BusStatusBadge({ status }) {
  const cls = { delayed: 'warn', out_of_service: 'crit', on_trip: 'live', active: 'sky' }[status] || '';
  return <span className={`badge ${cls}`}>{busStatusLabel(status)}</span>;
}
export function TripStatusBadge({ trip }) {
  const { status } = trip;
  if (status === 'cancelled') return <span className="badge crit">{t('Cancelled')}</span>;
  if (status === 'departed')
    return (
      <span className="badge live">
        <span className="dot" />
        {trip.delay_minutes > 0 ? t('On the road · +{n} min', { n: trip.delay_minutes }) : t('On the road')}
      </span>
    );
  if (status === 'preparing') return <span className="badge sky">{t('Preparing to leave')}</span>;
  if (status === 'completed') return <span className="badge">{t('Completed')}</span>;
  if (trip.delay_minutes > 0)
    return <span className="badge warn">{t('Delayed {n} min', { n: trip.delay_minutes })}</span>;
  if (trip.overdue_minutes > 0)
    return (
      <span className="badge warn">{t('{d} past schedule · not reported', { d: fmtLate(trip.overdue_minutes) })}</span>
    );
  return <span className="badge">{t('Scheduled {time}', { time: fmtTime(trip.scheduled_departure) })}</span>;
}

/** ETA with an honest label of how it was derived. */
/** Badge style per kind of ETA: a live one pulses, a paused or overdue one warns. */
const ETA_BADGE = { live: 'live', stale: 'warn', overdue: 'warn' };
/** The big figure: the predicted time when there is one, else the ETA itself, else "Passed" or a dash. */
function etaText(eta, pred) {
  if (pred) return fmtMins(pred.seconds);
  if (eta.seconds != null) return fmtMins(eta.seconds);
  return eta.kind === 'passed' ? t('Passed') : '—';
}

export function EtaView({ eta, big = true, tripId = null, stopId = null }) {
  const [why, setWhy] = useState(false);
  const ai = useAiSentence(
    () => api.get(`/api/student/eta/explain?trip_id=${tripId}&stop_id=${stopId}&lang=${getLang()}`),
    why && Boolean(tripId && stopId),
  );
  if (!eta) return null;
  const pred = eta.kind === 'live' ? eta.predicted : null;
  const label = etaKindLabel(eta.kind);
  const text = etaText(eta, pred);
  const pct = pred ? Math.round(Math.abs(pred.factor - 1) * 100) : 0;
  return (
    <div className="eta" aria-live="polite">
      <div className="row" style={{ gap: 8 }}>
        <span className={`badge ${ETA_BADGE[eta.kind] ?? ''}`}>
          {eta.kind === 'live' && <span className="dot" />}
          {label}
        </span>
        {pred && <span className="badge sky">{t('Predicted')}</span>}
        {(pred?.arrival || eta.arrival) && (
          <span className="small muted mono" dir="ltr">
            ≈ {fmtTime(pred?.arrival ?? eta.arrival)}
          </span>
        )}
      </div>
      <div className={big ? 'big' : ''} style={big ? undefined : { fontWeight: 800, color: 'var(--ink)' }}>
        {text}
      </div>
      {pred && (
        <div className="small">
          {t('GPS only: {x}', { x: fmtMins(eta.seconds) })}{' '}
          <button type="button" className="btn sm ghost" aria-haspopup="dialog" onClick={() => setWhy(true)}>
            {t('Why?')}
          </button>
        </div>
      )}
      <div className="basis">{pred ? td(eta.predicted_basis) : td(eta.basis)}</div>
      {why && (
        <Modal
          title={t('Why this time?')}
          onClose={() => setWhy(false)}
          footer={
            <button className="btn" onClick={() => setWhy(false)}>
              {t('Close')}
            </button>
          }
        >
          <p>
            {pct < 3
              ? t('Based on {n} earlier trips at this time, this stop is usually about as fast as the GPS suggests.', {
                  n: pred.samples,
                })
              : pred.factor > 1
                ? t('Based on {n} earlier trips at this time, this stop is usually {p}% slower than GPS suggests.', {
                    n: pred.samples,
                    p: pct,
                  })
                : t('Based on {n} earlier trips at this time, this stop is usually {p}% faster than GPS suggests.', {
                    n: pred.samples,
                    p: pct,
                  })}
          </p>
          <AiSentence state={ai} />
          <p className="small muted">
            {td(eta.predicted_basis)}. {t('The GPS-only figure is always shown next to it.')}
          </p>
        </Modal>
      )}
    </div>
  );
}

export function SeatBar({ seats }) {
  const pct = seats.capacity ? Math.min(100, (seats.reserved / seats.capacity) * 100) : 0;
  return (
    <div>
      <div className="row between small">
        <b>{t('{a} of {c} seats free', { a: seats.available, c: seats.capacity })}</b>
        <span className="muted">{t('{n} reserved', { n: seats.reserved })}</span>
      </div>
      <div
        className={`seatbar ${seats.available === 0 ? 'full' : ''}`}
        role="img"
        aria-label={t('{r} of {c} seats reserved', { r: seats.reserved, c: seats.capacity })}
      >
        <i style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function GpsNote({ trip }) {
  if (!trip.position)
    return trip.status === 'departed' ? <span className="small muted">{t('No GPS received yet')}</span> : null;
  const p = trip.position;
  return (
    <span className="small muted">
      {p.fresh ? t('GPS') : t('GPS silent')} · {t('updated {when}', { when: ago(p.age_sec) })}
      {' · '}
      {p.source === 'demo' ? t('simulated') : t('device')}
    </span>
  );
}

export function SimBanner({ mode }) {
  if (mode !== 'demo') return null;
  return (
    <details className="sim-banner" role="note">
      <summary>
        <span className="badge">{t('DEMO DATA')}</span> {t('Simulated buses')}
      </summary>
      {t(
        'Some buses on the map are being driven by the Campus Simulator for a demonstration, not by real vehicles. Their positions and times are labelled simulated. Collection-point lines are straight links, not road geometry.',
      )}
    </details>
  );
}

const SVC = {
  delay: ['warn', 'clock'],
  route_change: ['warn', 'route'],
  cancellation: ['crit', 'alert'],
  breakdown: ['crit', 'wrench'],
  temporary: ['info', 'bell'],
};
/** A service update (delay, cancellation, ...) as a clear alert: severity colour, icon, what happened, who it affects, and how long ago. */
export function ServiceAlert({ u }) {
  const [tone, ic] = SVC[u.kind] ?? ['info', 'bell'];
  const posted = u.created_at ? secondsSince(u.created_at) : null;
  return (
    <article className={`svc-alert ${tone}`} role={tone === 'crit' ? 'alert' : 'status'}>
      <span className="svc-ico" aria-hidden="true">
        <Icon name={ic} size={20} />
      </span>
      <div className="svc-body">
        <div className="svc-top">
          <span className="svc-kind">{updateKindLabel(u.kind)}</span>
          {u.route_code ? (
            <span className="badge navy">
              {u.route_code} {td(u.route_name ?? '')}
            </span>
          ) : (
            <span className="badge">{t('All routes')}</span>
          )}
          {u.bus_number ? <span className="badge">{t('Bus {n}', { n: u.bus_number })}</span> : null}
          {u.delay_minutes ? <span className="badge warn">+{t('{n} min', { n: u.delay_minutes })}</span> : null}
          {posted != null && <span className="small muted svc-time">{ago(posted)}</span>}
        </div>
        <b className="svc-title">{td(u.title)}</b>
        <p className="svc-msg">{td(u.message)}</p>
      </div>
    </article>
  );
}

export function useDebounced(v, ms = 250) {
  const [x, setX] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setX(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return x;
}
export { TRIP_STATUS };
