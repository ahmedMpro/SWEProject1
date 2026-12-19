// M5 OFFL: "Offline: saved on <date>" banner, shown on every page while the browser has no network.
// The date is the moment the service worker saved the timetable (never "now", never invented).
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { t, dateLocale } from '../i18n';

/** true/false from the browser's network state, updated live. Other pages can use it to hide live-only actions. */
export function useOnline() {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

/** When the offline timetable was saved on this device (ISO string), or null when there is no saved copy. */
export async function savedTimetableAt() {
  try {
    if (!('caches' in window)) return null;
    for (const key of (await caches.keys()).filter((k) => k.startsWith('cim-data-'))) {
      const res = await (await caches.open(key)).match('/api/public/timetable');
      const at = res?.headers.get('x-cim-saved-at');
      if (at) return at;
    }
  } catch {
    /* caches unavailable (private mode): no saved copy */
  }
  return null;
}

export const fmtSaved = (iso) =>
  new Date(iso).toLocaleString(dateLocale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

export default function OfflineBanner() {
  const online = useOnline();
  const [saved, setSaved] = useState(undefined); // undefined = still checking
  useEffect(() => {
    if (!online) savedTimetableAt().then(setSaved);
  }, [online]);
  if (online) return null;
  return (
    <div className="alert warn offline-banner" role="status" aria-live="polite">
      <div>
        <b>
          {saved
            ? t('Offline: saved on {date}', { date: fmtSaved(saved) })
            : saved === null
              ? t('Offline: no timetable is saved on this device yet')
              : t('Offline')}
        </b>{' '}
        {t('Live bus times, ETAs and seat reservations need the internet, so they are off until you are back online.')}
      </div>
      {saved && (
        <Link className="btn sm secondary" to="/timetable">
          {t('Open the saved timetable')}
        </Link>
      )}
    </div>
  );
}
