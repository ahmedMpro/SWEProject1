import { Link } from 'react-router-dom';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, BusStatusBadge, TripStatusBadge, ServiceAlert } from '../../components/ui';
import { fmtTime, ago } from '../../format';
import { Supervisor } from '../../auth';
import { t } from '../../i18n';
import { POLL } from '../../constants';

/** The supervisor's home: one card per assigned bus, then today's trips of those buses. Polls every 15 s. */
export default function Today() {
  useDocumentTitle('My buses');
  const { user } = Supervisor.useAuth();
  const buses = usePoll(() => api.get('/api/supervisor/buses'), POLL.ROUTINE);
  const trips = usePoll(() => api.get('/api/supervisor/trips'), POLL.ROUTINE);
  const updates = usePoll(() => api.get('/api/supervisor/updates'), POLL.SLOW);
  return (
    <>
      <PageHead title={t('Good day, {name}', { name: user?.name?.split(' ')[0] ?? '' })}>
        {t('Your buses today: where they are, who is driving, and who should be on board.')}
      </PageHead>
      {updates.data?.updates?.length > 0 && (
        <div className="stack-sm">
          {updates.data.updates.map((u) => (
            <ServiceAlert key={u.id} u={u} />
          ))}
        </div>
      )}
      <Async state={buses}>
        {(d) =>
          d.buses.length === 0 ? (
            <Empty title={t('No buses assigned yet')}>
              {t('No buses assigned yet — contact the transport office.')}
            </Empty>
          ) : (
            <div className="sup-cards">
              {d.buses.map((b) => (
                <section key={b.id} className="card sup-card" aria-label={t('Bus {n}', { n: b.number })}>
                  <div className="row between">
                    <div className="row" style={{ gap: 10 }}>
                      <span className="bus-chip">{b.number}</span>
                      <b>{b.route ? `${b.route.code} · ${b.route.name}` : t('No route')}</b>
                    </div>
                    <BusStatusBadge status={b.status} />
                  </div>
                  {b.status_note && <p className="small muted">{b.status_note}</p>}
                  <dl>
                    <dt>{t('Driver')}</dt>
                    <dd>
                      {b.driver ? (
                        <>
                          {b.driver.name}
                          {b.driver.phone && (
                            <>
                              {' · '}
                              <a href={`tel:${b.driver.phone.replace(/\s/g, '')}`} dir="ltr">
                                {b.driver.phone}
                              </a>
                            </>
                          )}
                        </>
                      ) : (
                        t('No driver assigned')
                      )}
                    </dd>
                    <dt>{t('GPS')}</dt>
                    <dd>
                      {b.position
                        ? b.position.fresh
                          ? t('Live · {ago}', { ago: ago(b.position.age_sec) })
                          : t('Last seen {ago}', { ago: ago(b.position.age_sec) })
                        : t('No GPS yet')}
                    </dd>
                    <dt>{t('Trip')}</dt>
                    <dd>
                      {b.trip ? (
                        <>
                          <TripStatusBadge trip={b.trip} />{' '}
                          <span className="mono">{fmtTime(b.trip.scheduled_departure)}</span>
                        </>
                      ) : (
                        t('No trip left today')
                      )}
                    </dd>
                    {b.trip && (
                      <>
                        <dt>{t('Seats')}</dt>
                        <dd>{t('{r}/{c} reserved', { r: b.trip.seats.reserved, c: b.trip.seats.capacity })}</dd>
                      </>
                    )}
                    {b.open_incidents > 0 && (
                      <>
                        <dt>{t('Incidents')}</dt>
                        <dd>
                          <span className="badge warn">{t('{n} open', { n: b.open_incidents })}</span>
                        </dd>
                      </>
                    )}
                  </dl>
                  <div className="row" style={{ gap: 8 }}>
                    {b.trip && (
                      <Link className="btn sm" to={`/supervisor/trips/${b.trip.id}`}>
                        {t('Open manifest')}
                      </Link>
                    )}
                    <Link className="btn sm secondary" to={`/supervisor/buses/${b.id}`}>
                      {t('Bus details')}
                    </Link>
                  </div>
                </section>
              ))}
            </div>
          )
        }
      </Async>

      <h2 style={{ marginTop: 24 }}>{t("Today's trips")}</h2>
      <Async state={trips}>
        {(d) =>
          d.trips.length === 0 ? (
            <Empty title={t('No trips today')}>{t('Your buses have no trips planned for today.')}</Empty>
          ) : (
            <div className="table-wrap">
              <table className="t t-cards">
                <thead>
                  <tr>
                    <th>{t('Time')}</th>
                    <th>{t('Bus')}</th>
                    <th>{t('Route')}</th>
                    <th>{t('Status')}</th>
                    <th>{t('Seats')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.trips.map((x) => (
                    <tr key={x.id}>
                      <td data-label={t('Time')} className="mono">
                        {fmtTime(x.scheduled_departure)}
                      </td>
                      <td data-label={t('Bus')}>{x.bus?.number}</td>
                      <td data-label={t('Route')}>{x.route ? `${x.route.code} · ${x.route.name}` : '—'}</td>
                      <td data-label={t('Status')}>
                        <TripStatusBadge trip={x} />
                      </td>
                      <td data-label={t('Seats')}>
                        {t('{r}/{c} reserved', { r: x.seats.reserved, c: x.seats.capacity })}
                      </td>
                      <td className="actions">
                        <Link className="btn sm secondary" to={`/supervisor/trips/${x.id}`}>
                          {t('Manifest')}
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Async>
    </>
  );
}
