import { useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Field, RouteOptions, useToast } from '../../components/ui';
import { todayStr, daysAgo, toCsv, downloadCsv } from '../../format';
import EtaAccuracy from '../../components/EtaAccuracy';
import { t } from '../../i18n';
import { starsText } from '../../components/RateTrip';
import { POLL } from '../../constants';

/** The default report covers the last two weeks, today included (the server's default range too). */
const DEFAULT_FROM_DAYS_AGO = 13;
const KIND = {
  delay: 'Delays',
  route_change: 'Route changes',
  cancellation: 'Cancellations',
  breakdown: 'Breakdowns',
  temporary: 'Temporary changes',
};
const QUICK = [
  ['Today', 0],
  ['7 days', 6],
  ['14 days', 13],
  ['30 days', 29],
];

function Bars({ rows, label, value, max }) {
  const m = max ?? Math.max(1, ...rows.map(value));
  return (
    <div className="chart">
      {rows.map((r) => (
        <div className="hbar" key={label(r)}>
          <span>{label(r)}</span>
          <div className="bar" aria-hidden="true">
            <i style={{ width: `${(value(r) / m) * 100}%` }} />
          </div>
          <b>{value(r)}</b>
        </div>
      ))}
    </div>
  );
}

/** Everything on screen, as one CSV: filters, summary, daily, routes and buses. */
function reportCsv(r, labels) {
  const s = r.summary;
  return toCsv([
    [t('Campus in Motion transportation report')],
    [t('From'), r.range.from],
    [t('To'), r.range.to],
    [t('Route'), labels.route],
    [t('Bus'), labels.bus],
    [],
    [t('Summary')],
    [t('Trips'), s.trips],
    [t('Completed'), s.completed],
    [t('Cancelled'), s.cancelled],
    [t('Delayed trips'), s.delayed_trips],
    [t('Average delay (min)'), s.avg_delay_min ?? ''],
    [t('Active reservations'), s.reservations_active],
    [t('Cancelled reservations'), s.reservations_cancelled],
    [t('Student reports'), s.issues],
    [],
    [t('Daily')],
    [t('Date'), t('Trips'), t('Cancelled'), t('Delayed'), t('Reservations')],
    ...r.daily.map((d) => [d.date, d.trips, d.cancelled ?? 0, d.delayed ?? 0, d.reservations]),
    [],
    [t('Routes')],
    [
      t('Code'),
      t('Name'),
      t('Trips'),
      t('Completed'),
      t('Cancelled'),
      t('Delayed trips'),
      t('Average delay (min)'),
      t('Reservations'),
    ],
    ...r.routes.map((x) => [
      x.code,
      x.name,
      x.trips,
      x.completed ?? 0,
      x.cancelled ?? 0,
      x.delayed_trips ?? 0,
      x.avg_delay_min ?? '',
      x.reservations,
    ]),
    [],
    [t('Buses')],
    [
      t('Bus'),
      t('Capacity'),
      t('Trips'),
      t('Completed'),
      t('Cancelled'),
      t('Delayed trips'),
      t('Seats reserved'),
      t('Utilisation %'),
    ],
    ...r.buses.map((b) => [
      b.number,
      b.capacity,
      b.trips,
      b.completed ?? 0,
      b.cancelled ?? 0,
      b.delayed_trips ?? 0,
      b.seats_reserved,
      b.utilisation_pct ?? '',
    ]),
    ...ratingCsv(r.ratings),
  ]);
}

/** Trip ratings rows for the CSV (empty when the server has no ratings block). Small samples are marked in their own column. */
function ratingCsv(g) {
  if (!g) return [];
  const note = (x) => (x.small_sample ? t('Small sample (fewer than {n} ratings)', { n: g.min_sample }) : '');
  return [
    [],
    [t('Trip ratings')],
    [t('Ratings'), g.overall.count],
    [t('Average stars (1-5)'), g.overall.avg_stars ?? ''],
    [t('Note'), note(g.overall)],
    [],
    [t('Ratings by route')],
    [t('Code'), t('Name'), t('Ratings'), t('Average stars (1-5)'), t('Note')],
    ...g.routes.map((x) => [x.code, x.name, x.count, x.avg_stars, note(x)]),
    [],
    [t('Ratings by driver')],
    [t('Driver'), t('Ratings'), t('Average stars (1-5)'), t('Note')],
    ...g.drivers.map((x) => [x.name, x.count, x.avg_stars, note(x)]),
  ];
}

function RatingAvg({ x, min }) {
  if (x.avg_stars == null) return '—';
  return (
    <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
      <span aria-label={t('{n} out of 5', { n: x.avg_stars })}>
        <span aria-hidden="true">{starsText(Math.round(x.avg_stars))}</span> {x.avg_stars}
      </span>
      {x.small_sample && (
        <span className="badge warn" title={t('Fewer than {n} ratings: not reliable yet', { n: min })}>
          {t('Small sample')}
        </span>
      )}
    </span>
  );
}

/** Ratings block: averages per route and driver, then the latest comments in the same period. */
function RatingsSection({ g, q }) {
  const comments = usePoll((signal) => api.get(`/api/admin/ratings?${q}&with_comment=1&limit=10`, signal), POLL.ONCE, [
    q,
  ]);
  return (
    <section className="stack-sm" aria-labelledby="rate-h">
      <h2 id="rate-h">{t('Trip ratings')}</h2>
      {g.overall.count === 0 ? (
        <p className="muted">{t('No ratings in this period.')}</p>
      ) : (
        <>
          <p className="small">
            {t('{n} ratings, average', { n: g.overall.count })} <RatingAvg x={g.overall} min={g.min_sample} />
          </p>
          <div className="grid g2">
            {[
              ['Route', g.routes.map((x) => ({ ...x, label: `${x.code} ${x.name}` }))],
              ['Driver', g.drivers.map((x) => ({ ...x, label: x.name }))],
            ].map(([head, rows]) => (
              <div className="table-wrap" key={head}>
                <table className="t">
                  <caption className="small muted" style={{ textAlign: 'start' }}>
                    {t(head === 'Route' ? 'Ratings by route' : 'Ratings by driver')}
                  </caption>
                  <thead>
                    <tr>
                      <th>{t(head)}</th>
                      <th>{t('Ratings')}</th>
                      <th>{t('Average')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.length ? (
                      rows.map((x) => (
                        <tr key={x.id}>
                          <td>{x.label}</td>
                          <td>{x.count}</td>
                          <td>
                            <RatingAvg x={x} min={g.min_sample} />
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={3} className="muted">
                          {t('No ratings in this period.')}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
          <p className="small muted">
            {t(
              'Averages from fewer than {n} ratings are marked as a small sample. Only students who rode a finished trip can rate it.',
              { n: g.min_sample },
            )}
          </p>
        </>
      )}
      <Async state={comments}>
        {(d) =>
          d.ratings.length > 0 && (
            <div className="stack-sm">
              <h3>{t('Latest comments')}</h3>
              <ul className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {d.ratings.map((x) => (
                  <li className="card" key={x.id}>
                    <div className="row between">
                      <span aria-label={t('{n} out of 5', { n: x.stars })}>
                        <span aria-hidden="true">{starsText(x.stars)}</span>
                      </span>
                      <span className="small muted">
                        {x.service_date} · {x.route_code} · {t('Bus {n}', { n: x.bus_number })}
                        {x.driver_name ? ` · ${x.driver_name}` : ''}
                      </span>
                    </div>
                    <p style={{ margin: '6px 0 0' }}>{x.comment}</p>
                  </li>
                ))}
              </ul>
              {d.total > d.ratings.length && (
                <p className="small muted">{t('Showing {a}–{b} of {c}', { a: 1, b: d.ratings.length, c: d.total })}</p>
              )}
            </div>
          )
        }
      </Async>
    </section>
  );
}

export default function Reports() {
  useDocumentTitle('Reports');
  const toast = useToast();
  const [range, setRange] = useState({ from: daysAgo(DEFAULT_FROM_DAYS_AGO), to: todayStr() });
  const [routeId, setRouteId] = useState('');
  const [busId, setBusId] = useState('');
  const routes = usePoll(() => api.get('/api/admin/routes'), POLL.ONCE);
  const buses = usePoll(() => api.get('/api/admin/buses'), POLL.ONCE);
  const rangeBad = range.from > range.to;
  const q = `from=${range.from}&to=${range.to}${routeId ? `&route_id=${routeId}` : ''}${busId ? `&bus_id=${busId}` : ''}`;
  // an invalid range never reaches the server; the field shows the error instead
  const rep = usePoll(
    (signal) => (rangeBad ? Promise.resolve(null) : api.get(`/api/admin/reports?${q}`, signal)),
    POLL.ONCE,
    [q],
  );
  const filtered = routeId || busId || range.from !== daysAgo(DEFAULT_FROM_DAYS_AGO) || range.to !== todayStr();

  const exportCsv = () => {
    const route = routes.data?.routes.find((y) => String(y.id) === routeId);
    const bus = buses.data?.buses.find((y) => String(y.id) === busId);
    const labels = {
      route: route ? `${route.code} ${route.name}` : t('All routes'),
      bus: bus ? t('Bus {n}', { n: bus.number }) : t('All buses'),
    };
    downloadCsv(`transport-report-${rep.data.range.from}_${rep.data.range.to}.csv`, reportCsv(rep.data, labels));
    toast(t('Report downloaded'));
  };

  return (
    <>
      <PageHead title={t('Transportation reports')}>
        {t(
          'Usage, capacity, trips, delays and route performance for the chosen period. Figures come from recorded trips and reservations.',
        )}
      </PageHead>
      <div className="card stack" role="search" aria-label={t('Report filters')}>
        <div className="form-grid">
          <Field label={t('From')} id="rf">
            <input
              id="rf"
              type="date"
              className="input"
              value={range.from}
              max={todayStr()}
              onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })}
            />
          </Field>
          <Field label={t('To')} id="rt" error={rangeBad ? t('The start date must be on or before the end date') : ''}>
            <input
              id="rt"
              type="date"
              className="input"
              value={range.to}
              min={range.from}
              onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })}
              aria-invalid={rangeBad || undefined}
              aria-describedby={rangeBad ? 'rt-err' : undefined}
            />
          </Field>
          <Field label={t('Route')} id="rr">
            <select id="rr" className="input" value={routeId} onChange={(e) => setRouteId(e.target.value)}>
              <RouteOptions routes={routes.data?.routes} />
            </select>
          </Field>
          <Field label={t('Bus')} id="rb">
            <select id="rb" className="input" value={busId} onChange={(e) => setBusId(e.target.value)}>
              <option value="">{t('All buses')}</option>
              {(buses.data?.buses ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {t('Bus {n}', { n: b.number })}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="row">
          <div className="seg" role="group" aria-label={t('Quick ranges')}>
            {QUICK.map(([l, n]) => (
              <button
                key={l}
                onClick={() => setRange({ from: daysAgo(n), to: todayStr() })}
                aria-pressed={range.from === daysAgo(n) && range.to === todayStr()}
              >
                {t(l)}
              </button>
            ))}
          </div>
          {filtered && (
            <button
              className="btn sm ghost"
              onClick={() => {
                setRange({ from: daysAgo(DEFAULT_FROM_DAYS_AGO), to: todayStr() });
                setRouteId('');
                setBusId('');
              }}
            >
              {t('Reset filters')}
            </button>
          )}
          <button
            className="btn secondary"
            style={{ marginInlineStart: 'auto' }}
            disabled={!rep.data || rep.loading || rangeBad}
            onClick={exportCsv}
          >
            {t('Export CSV')}
          </button>
        </div>
        {busId && (
          <p className="small muted">
            {t(
              'Service updates and student reports are not tied to a single bus, so they are left out while a bus filter is on.',
            )}
          </p>
        )}
      </div>
      {!rangeBad && (
        <Async state={rep}>
          {(r) => {
            const s = r.summary;
            const occupied = r.daily.length ? Math.max(1, ...r.daily.map((d) => d.trips)) : 1;
            return (
              <>
                <div className="grid g4">
                  {[
                    ['Trips', s.trips],
                    ['Completed', s.completed],
                    ['Cancelled', s.cancelled],
                    ['Delayed trips', s.delayed_trips],
                    ['Avg delay', s.avg_delay_min != null ? t('{n} min', { n: s.avg_delay_min }) : '—'],
                    ['Reservations', s.reservations_active],
                    ['Cancelled reservations', s.reservations_cancelled],
                    ['Student reports', s.issues],
                  ].map(([l, v]) => (
                    <div className="card stat" key={l}>
                      <b>{v}</b>
                      <span>{t(l)}</span>
                    </div>
                  ))}
                </div>
                {s.trips === 0 && (
                  <div className="alert info" role="status">
                    {t('No trips match these filters in this period.')}
                  </div>
                )}
                <div className="grid g2">
                  <section className="card">
                    <div className="card-head">
                      <h2>{t('Trips per day')}</h2>
                    </div>
                    {r.daily.length ? (
                      <div className="cols" role="img" aria-label={t('Trips and reservations per day')}>
                        {r.daily.map((d) => (
                          <div
                            key={d.date}
                            title={t('{date}: {trips} trips, {res} reservations', {
                              date: d.date,
                              trips: d.trips,
                              res: d.reservations,
                            })}
                          >
                            <i style={{ height: `${(d.trips / occupied) * 100}%` }} />
                            <span>{d.date.slice(5)}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="muted">{t('No trips in this period.')}</p>
                    )}
                  </section>
                  <section className="card">
                    <div className="card-head">
                      <h2>{t('Reservations per route')}</h2>
                    </div>
                    <Bars rows={r.routes} label={(x) => `${x.code} ${x.name}`} value={(x) => x.reservations} />
                  </section>
                </div>
                <section className="stack-sm">
                  <h2>{t('Routes')}</h2>
                  <div className="table-wrap">
                    <table className="t">
                      <thead>
                        <tr>
                          <th>{t('Route')}</th>
                          <th>{t('Trips')}</th>
                          <th>{t('Completed')}</th>
                          <th>{t('Cancelled')}</th>
                          <th>{t('Delayed')}</th>
                          <th>{t('Avg delay')}</th>
                          <th>{t('Reservations')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.routes.map((x) => (
                          <tr key={x.id}>
                            <td>
                              <b>{x.code}</b> {x.name}
                            </td>
                            <td>{x.trips}</td>
                            <td>{x.completed ?? 0}</td>
                            <td>{x.cancelled ?? 0}</td>
                            <td>{x.delayed_trips ?? 0}</td>
                            <td>{x.avg_delay_min != null ? t('{n} min', { n: x.avg_delay_min }) : '—'}</td>
                            <td>{x.reservations}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
                <section className="stack-sm">
                  <h2>{t('Buses & capacity')}</h2>
                  <div className="table-wrap">
                    <table className="t">
                      <thead>
                        <tr>
                          <th>{t('Bus')}</th>
                          <th>{t('Capacity')}</th>
                          <th>{t('Trips')}</th>
                          <th>{t('Completed')}</th>
                          <th>{t('Cancelled')}</th>
                          <th>{t('Delayed')}</th>
                          <th>{t('Seats reserved')}</th>
                          <th>{t('Utilisation')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.buses.map((b) => (
                          <tr key={b.id}>
                            <td className="mono">
                              <b>{b.number}</b>
                            </td>
                            <td>{b.capacity}</td>
                            <td>{b.trips}</td>
                            <td>{b.completed ?? 0}</td>
                            <td>{b.cancelled ?? 0}</td>
                            <td>{b.delayed_trips ?? 0}</td>
                            <td>{b.seats_reserved}</td>
                            <td>
                              {b.utilisation_pct == null ? (
                                '—'
                              ) : (
                                <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                                  <div
                                    className="bar"
                                    role="progressbar"
                                    aria-valuenow={Math.min(100, b.utilisation_pct)}
                                    aria-valuemin="0"
                                    aria-valuemax="100"
                                    aria-label={t('Utilisation of bus {n}', { n: b.number ?? '' }).trim()}
                                    style={{ width: 90 }}
                                  >
                                    <i style={{ width: `${Math.min(100, b.utilisation_pct)}%` }} />
                                  </div>
                                  {b.utilisation_pct}%
                                </div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="small muted">
                    {t(
                      'Utilisation = reserved seats ÷ seats offered on non-cancelled trips. It reflects reservations only; walk-on riders are not counted.',
                    )}
                  </p>
                </section>
                {r.ratings && <RatingsSection g={r.ratings} q={q} />}
                {r.updates.length > 0 && (
                  <section className="card">
                    <h2 style={{ marginBottom: 10 }}>{t('Service updates posted')}</h2>
                    <Bars rows={r.updates} label={(x) => t(KIND[x.kind])} value={(x) => x.count} />
                  </section>
                )}
              </>
            );
          }}
        </Async>
      )}
      <EtaAccuracy />
    </>
  );
}
