import { useEffect, useState } from 'react';
import { api } from '../api';
import { t } from '../i18n';
import { MINUTE_MS } from '../constants';

// One shared request for every badge on a screen (cached for a minute, refreshed when an admin saves).
const CACHE_MS = MINUTE_MS;
let cache = null;
let at = 0;
let inflight = null;
const listeners = new Set();
function load(force = false) {
  if (!force && cache && Date.now() - at < CACHE_MS) return Promise.resolve(cache);
  inflight ??= api
    .get('/api/accessibility')
    .then((d) => {
      cache = d;
      at = Date.now();
      listeners.forEach((f) => f());
      return d;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
/** Admin screens call this after saving so every badge shows the new values. */
export const refreshAccessibility = () => load(true).catch(() => {});

export function useAccessibility() {
  const [, bump] = useState(0);
  const [error, setError] = useState(null);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    listeners.add(f);
    load().catch((e) => setError(e));
    return () => listeners.delete(f);
  }, []);
  return { data: cache, error: cache ? null : error };
}

// yes / no / not recorded text for each flag. "Not recorded" is never shown as "no".
const LABELS = {
  ramp: { true: 'Ramp available', false: 'No ramp', null: 'Ramp: not recorded' },
  priority_seats: {
    true: 'Priority seats available',
    false: 'No priority seats',
    null: 'Priority seats: not recorded',
  },
  step_free: { true: 'Step-free access', false: 'Not step-free', null: 'Step-free access: not recorded' },
};
export const FLAG_KEYS = Object.keys(LABELS);

const idOf = (v) => (v && typeof v === 'object' ? (v.id ?? v.bus_id ?? v.stop_id) : v);

/**
 * Accessibility facts for one bus or one collection point:  <AccessibilityBadges bus={bus.id} />  or  <AccessibilityBadges stop={stop.id} />
 * (an object with an id works too). Anything nobody has recorded says "not recorded".
 */
export default function AccessibilityBadges({ bus, stop }) {
  const { data, error } = useAccessibility();
  const id = idOf(bus ?? stop);
  if (id == null) return null;
  if (error)
    return (
      <p className="small muted" role="status">
        {t('Accessibility information is unavailable right now.')}
      </p>
    );
  if (!data)
    return (
      <p className="small muted" role="status">
        {t('Loading accessibility information…')}
      </p>
    );
  const item = (bus != null ? data.buses.find((b) => b.bus_id === id) : data.stops.find((s) => s.stop_id === id)) ?? {};
  return (
    <div className="acc">
      <ul className="acc-list" aria-label={t('Accessibility')}>
        {FLAG_KEYS.map((k) => {
          const v = item[k] ?? null;
          return (
            <li key={k} className={`badge ${v === true ? 'sky' : ''} ${v === null ? 'acc-unknown' : ''}`}>
              {t(LABELS[k][String(v)])}
            </li>
          );
        })}
      </ul>
      {item.note && <p className="small">{item.note}</p>}
    </div>
  );
}
