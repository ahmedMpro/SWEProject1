import { useState } from 'react';
import RateTrip from '../../components/RateTrip';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty } from '../../components/ui';
import { fmtDateTime, fmtTime, tripStatusLabel } from '../../format';
import { t } from '../../i18n';
import { POLL } from '../../constants';

const RES = {
  confirmed: { label: 'Reserved', cls: 'sky' },
  cancelled: { label: 'Cancelled', cls: 'crit' },
  completed: { label: 'Completed', cls: 'live' },
  no_show: { label: 'No show', cls: 'warn' },
};

export default function History() {
  useDocumentTitle('Trip history');
  const h = usePoll(() => api.get('/api/student/history'), POLL.ONCE);
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const matches = (...fields) =>
    !needle ||
    fields.some((f) =>
      String(f ?? '')
        .toLowerCase()
        .includes(needle),
    );

  return (
    <>
      <PageHead title={t('Trip history')}>
        {t('Your reservations and recent service record on your university route.')}
      </PageHead>
      <Async state={h}>
        {(d) => {
          const totalRes = d.reservations.length;
          const activeRes = d.reservations.filter((r) => r.status === 'confirmed').length;
          const totalService = d.route_service.length;
          const reservations = d.reservations.filter((r) =>
            matches(
              r.bus_number,
              r.route_code,
              r.route_name,
              r.stop_name,
              t(RES[r.status]?.label ?? r.status),
              r.trip_status,
              fmtDateTime(r.scheduled_departure),
            ),
          );
          const service = d.route_service.filter((x) =>
            matches(x.bus_number, x.route_name, x.status, fmtDateTime(x.scheduled_departure)),
          );

          return (
            <div className="stack" style={{ gap: 24 }}>
              <div className="grid g3">
                <div className="card stat">
                  <span>{t('Total bookings')}</span>
                  <b>{totalRes}</b>
                </div>
                <div className="card stat">
                  <span>{t('Active reservations')}</span>
                  <b>{activeRes}</b>
                </div>
                <div className="card stat">
                  <span>{t('Recent trips logged')}</span>
                  <b>{totalService}</b>
                </div>
              </div>

              <input
                className="input"
                type="search"
                autoComplete="off"
                style={{ maxWidth: 480 }}
                placeholder={t('Search by bus, route, stop, date or status…')}
                aria-label={t('Search trip history')}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />

              <section className="stack-sm">
                <div className="row between">
                  <h2>{t('My reservations')}</h2>
                  {totalRes > 0 && (
                    <span className="small muted">
                      {needle
                        ? t('{n} of {m}', { n: reservations.length, m: totalRes })
                        : t('{n} total', { n: totalRes })}
                    </span>
                  )}
                </div>
                {reservations.length ? (
                  <div className="table-wrap">
                    <table className="t t-cards" role="table">
                      <caption className="sr-only">{t('My reservations')}</caption>
                      <thead>
                        <tr role="row">
                          <th scope="col">{t('Date & departure')}</th>
                          <th scope="col">{t('Bus')}</th>
                          <th scope="col">{t('Route')}</th>
                          <th scope="col">{t('Boarding point')}</th>
                          <th scope="col">{t('Reservation status')}</th>
                          <th scope="col">{t('Trip progress')}</th>
                          <th scope="col">{t('Your rating')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {reservations.map((r) => {
                          const badgeInfo = RES[r.status] || { label: r.status, cls: '' };
                          return (
                            <tr key={r.id} role="row">
                              <td data-label={t('Date & departure')}>
                                <div style={{ fontWeight: 600 }}>{fmtDateTime(r.scheduled_departure)}</div>
                              </td>
                              <td data-label={t('Bus')}>
                                <span className="bus-chip" style={{ height: 28, fontSize: '0.8rem' }}>
                                  {r.bus_number}
                                </span>
                              </td>
                              <td data-label={t('Route')}>
                                <div style={{ fontWeight: 700 }}>
                                  {r.route_code} · {r.route_name}
                                </div>
                                {r.outside_route ? (
                                  <span className="small muted" style={{ display: 'block' }}>
                                    {t('Outside my usual route')}
                                  </span>
                                ) : null}
                              </td>
                              <td data-label={t('Boarding point')}>
                                {r.stop_name ?? <span className="muted">—</span>}
                              </td>
                              <td data-label={t('Reservation status')}>
                                <span className={`badge ${badgeInfo.cls}`}>{t(badgeInfo.label)}</span>
                              </td>
                              <td data-label={t('Trip progress')}>
                                <span
                                  className={`badge ${r.trip_status === 'completed' ? 'live' : r.trip_status === 'cancelled' ? 'crit' : 'navy'}`}
                                >
                                  {tripStatusLabel(r.trip_status)}
                                </span>
                              </td>
                              <td data-label={t('Your rating')}>
                                <RateTrip reservationId={r.id} status={r.status} tripStatus={r.trip_status} />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : needle ? (
                  <Empty title={t('No matching reservations')} />
                ) : (
                  <Empty title={t('No reservations yet')}>{t('Seats you reserve will be listed here.')}</Empty>
                )}
              </section>

              <section className="stack-sm">
                <h2>{t('Recent service on my route')}</h2>
                <p className="small muted">
                  {t('Authoritative record of university service performance on your assigned route.')}
                </p>
                {service.length ? (
                  <div className="table-wrap">
                    <table className="t t-cards" role="table">
                      <caption className="sr-only">{t('Recent service on my route')}</caption>
                      <thead>
                        <tr role="row">
                          <th scope="col">{t('Scheduled')}</th>
                          <th scope="col">{t('Bus')}</th>
                          <th scope="col">{t('Route')}</th>
                          <th scope="col">{t('Actual departure')}</th>
                          <th scope="col">{t('Completed')}</th>
                          <th scope="col">{t('Performance outcome')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {service.map((x) => (
                          <tr key={x.id} role="row">
                            <td data-label={t('Scheduled')}>{fmtDateTime(x.scheduled_departure)}</td>
                            <td data-label={t('Bus')}>
                              <span className="bus-chip" style={{ height: 28, fontSize: '0.8rem' }}>
                                {x.bus_number}
                              </span>
                            </td>
                            <td data-label={t('Route')}>{x.route_name}</td>
                            <td data-label={t('Actual departure')}>{fmtTime(x.actual_departure)}</td>
                            <td data-label={t('Completed')}>{fmtTime(x.completed_at)}</td>
                            <td data-label={t('Performance outcome')}>
                              <span className={`badge ${x.status === 'cancelled' ? 'crit' : 'live'}`}>
                                {tripStatusLabel(x.status)}
                              </span>
                              {x.delay_minutes > 0 && (
                                <span className="badge warn" style={{ marginInlineStart: 6 }}>
                                  {t('+{n} min delay', { n: x.delay_minutes })}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : needle ? (
                  <Empty title={t('No matching trips')} />
                ) : (
                  <Empty title={t('No completed trips yet')} />
                )}
              </section>
            </div>
          );
        }}
      </Async>
    </>
  );
}
