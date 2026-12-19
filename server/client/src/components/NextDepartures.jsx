// M5: next PLANNED departures on the landing page, from the public weekly timetable (works offline too).
// Labelled as planned: these are schedule times, not live positions.
import { Link } from 'react-router-dom';
import { api } from '../api';
import { usePoll } from '../hooks';
import { Loading, ErrorBox } from './ui';
import { t, tn } from '../i18n';
import { DAY_KEYS, fmt12, hhmmOf } from '../format';
import { POLL } from '../constants';

const DIR = { to_campus: 'To university', from_campus: 'From university' };

/** The next `n` departures after `now` today, across all routes. */
export function nextPlanned(tt, now = new Date(), n = 4) {
  const day = DAY_KEYS[now.getDay()];
  const hm = hhmmOf(now);
  return tt.departures
    .filter((d) => d.days.includes(day) && d.time > hm)
    .sort((a, b) => a.time.localeCompare(b.time) || a.route_id - b.route_id)
    .slice(0, n)
    .map((d) => ({ ...d, buses: d.buses_by_day[day], route: tt.routes.find((r) => r.id === d.route_id) }));
}

export default function NextDepartures({ colorOf = {} }) {
  const tt = usePoll(() => api.get('/api/public/timetable'), POLL.TIMETABLE);
  const list = tt.data ? nextPlanned(tt.data) : [];
  return (
    <section className="card stack-sm next-deps" aria-labelledby="nd-h">
      <div className="row between">
        <h3 id="nd-h">{t('Next planned departures today')}</h3>
        <Link className="btn sm secondary" to="/timetable">
          {t('Weekly timetable')}
        </Link>
      </div>
      <p className="small muted">
        {t('From the weekly schedule, not live positions. A bus can leave late or be cancelled.')}
      </p>
      {tt.loading && !tt.data ? (
        <Loading />
      ) : tt.error && !tt.data ? (
        <ErrorBox error={tt.error} onRetry={tt.reload} />
      ) : list.length === 0 ? (
        <p className="muted">{t('No more planned departures today.')}</p>
      ) : (
        <ul className="tt-times">
          {list.map((d) => (
            <li key={`${d.route_id}-${d.direction}-${d.time}`}>
              <b className="mono">{fmt12(d.time)}</b>
              <span className="ov-rt" style={{ '--c': colorOf[d.route_id] }}>
                <i />
                {d.route?.code}
              </span>
              <span>{t(DIR[d.direction])}</span>
              <span className="small muted">{tn(d.buses, '{n} bus', '{n} buses')}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
