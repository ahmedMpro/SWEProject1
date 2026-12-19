// M5 OFFL: public weekly timetable. Works offline from the copy the service worker saved; never shows live data.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { usePoll, useDocumentTitle } from '../hooks';
import { Async, Empty } from '../components/ui';
import LangSwitch from '../components/LangSwitch';
import { useOnline, fmtSaved } from '../components/OfflineBanner';
import { t, tn } from '../i18n';
import { DAY_KEYS, DAY_NAME, fmt12 } from '../format';
import { POLL } from '../constants';

const DIRS = [
  ['to_campus', 'To university'],
  ['from_campus', 'From university'],
];

export default function Timetable() {
  useDocumentTitle('Weekly timetable');
  return (
    <main className="tt-page stack" id="main">
      <div className="row between">
        <Link to="/" className="btn sm ghost">
          {t('← Home')}
        </Link>
        <LangSwitch />
      </div>
      <header className="stack-sm">
        <h1>{t('Weekly timetable')}</h1>
        <p className="muted">
          {t(
            'Planned departures from the weekly schedule. These are not live times: a bus can leave late or be cancelled. Live bus times are in the student app when you are online.',
          )}
        </p>
      </header>
      <TimetableView />
    </main>
  );
}

/** The timetable itself (route + day pickers and departures). Used by the page above and by the pop-up in the student app. */
export function TimetableView() {
  const online = useOnline();
  const tt = usePoll(() => api.get('/api/public/timetable'), POLL.ONCE);
  const [routeId, setRouteId] = useState(null);
  const [day, setDay] = useState(DAY_KEYS[new Date().getDay()]);

  return (
    <div className="stack">
      <Async state={tt} empty={(d) => d.routes.length === 0}>
        {(d) => {
          const route = d.routes.find((r) => r.id === routeId) ?? d.routes[0];
          const deps = d.departures.filter((x) => x.route_id === route.id && x.days.includes(day));
          const dayLabel = t(DAY_NAME[day]);
          return (
            <>
              <p className="small muted">
                {t('Timetable as of {date}', { date: fmtSaved(d.generated_at) })}
                {online ? '' : ` · ${t('saved copy, you are offline')}`}
              </p>
              <div className="seg" role="group" aria-label={t('Route')}>
                {d.routes.map((r) => (
                  <button key={r.id} aria-pressed={r.id === route.id} onClick={() => setRouteId(r.id)}>
                    {r.code}
                  </button>
                ))}
              </div>
              <div className="seg" role="group" aria-label={t('Day')}>
                {DAY_KEYS.map((k) => (
                  <button key={k} aria-pressed={k === day} onClick={() => setDay(k)}>
                    {t(DAY_NAME[k])}
                  </button>
                ))}
              </div>
              <section className="card stack-sm" aria-labelledby="tt-route">
                <h2 id="tt-route">
                  {route.code} · {route.name}
                </h2>
                {route.stops.length > 0 && (
                  <p className="small muted">
                    {t('Stops: {list}', { list: route.stops.map((s) => s.name).join(' → ') })}
                  </p>
                )}
                {deps.length === 0 ? (
                  <Empty title={t('No departures on {day}', { day: dayLabel })}>
                    {t('This route has no planned departures on that day.')}
                  </Empty>
                ) : (
                  <div className="grid g2">
                    {DIRS.map(([dir, label]) => {
                      const list = deps.filter((x) => x.direction === dir);
                      return (
                        <div key={dir} className="stack-sm">
                          <h3>{t(label)}</h3>
                          {list.length === 0 ? (
                            <p className="small muted">{t('None on this day.')}</p>
                          ) : (
                            <ul className="tt-times">
                              {list.map((x) => (
                                <li key={x.time}>
                                  <b className="mono">{fmt12(x.time)}</b>{' '}
                                  <span className="small muted">{tn(x.buses_by_day[day], '{n} bus', '{n} buses')}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          );
        }}
      </Async>
      {tt.data?.routes.length === 0 && (
        <Empty title={t('No active routes yet')}>
          {t('The timetable appears here once the transport office publishes routes.')}
        </Empty>
      )}
      {tt.error && !tt.data && !online && (
        <p className="small">
          {t(
            'This device has no saved copy yet. Open this page once while online and it will be kept for offline use.',
          )}
        </p>
      )}
    </div>
  );
}
