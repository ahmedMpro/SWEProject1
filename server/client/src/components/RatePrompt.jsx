// "How was your trip?" on the student dashboard: after a ride the student reserved has finished (last 3 days, not rated yet),
// ask for a rating once, in place. It reuses RateTrip (the same dialog as Trip history). "Not now" hides it for that ride
// on this device; the ride can still be rated from Trip history.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { usePoll } from '../hooks';
import { fmtDateTime } from '../format';
import RateTrip from './RateTrip';
import { t } from '../i18n';
import { POLL } from '../constants';

const dismissKey = (id) => `rate-prompt-dismissed:${id}`;
const isDismissed = (id) => {
  try {
    return localStorage.getItem(dismissKey(id)) === '1';
  } catch {
    return false;
  }
};

export default function RatePrompt() {
  const prompt = usePoll(() => api.get('/api/student/ratings/prompt'), POLL.ONCE);
  const [hidden, setHidden] = useState(null); // reservation id hidden in this visit
  const trip = prompt.data?.trip;
  if (!trip || hidden === trip.reservation_id || isDismissed(trip.reservation_id)) return null;
  const later = () => {
    try {
      localStorage.setItem(dismissKey(trip.reservation_id), '1');
    } catch {
      /* private mode: hide for this visit only */
    }
    setHidden(trip.reservation_id);
  };
  return (
    <section className="card stack" aria-labelledby="rate-prompt-h">
      <h2 id="rate-prompt-h">{t('How was your trip?')}</h2>
      <p className="small">
        {t('Bus {n} · {route} · {when}', {
          n: trip.bus_number,
          route: `${trip.route_code} ${trip.route_name}`,
          when: fmtDateTime(trip.completed_at ?? trip.scheduled_departure),
        })}
      </p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <RateTrip reservationId={trip.reservation_id} status="completed" tripStatus="completed" />
        <button type="button" className="btn sm ghost" onClick={later}>
          {t('Not now')}
        </button>
      </div>
      <p className="small muted">
        {t('Optional. You can also rate it later from')} <Link to="/student/history">{t('Trip history')}</Link>.
      </p>
    </section>
  );
}
