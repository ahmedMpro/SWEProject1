import { useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../../components/Icons';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import {
  Async,
  PageHead,
  BusStatusBadge,
  TripStatusBadge,
  GpsNote,
  SimBanner,
  useToast,
  useConfirm,
} from '../../components/ui';
import TransitMap from '../../components/TransitMap';
import AnomalyPanel from '../../components/AnomalyPanel';
import GpsDevices from '../../components/GpsDevices';
import { fmtTime, updateKindLabel, tripVerb } from '../../format';
import { t, tn } from '../../i18n';
import { POLL } from '../../constants';

export default function Monitor() {
  useDocumentTitle('Live monitor');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const mon = usePoll(() => api.get('/api/admin/monitor'), POLL.TRACKING);
  const ov = usePoll(() => api.get('/api/admin/overview'), POLL.STATUS);
  const pub = usePoll(() => api.get('/api/public/overview'), POLL.BACKGROUND);
  const cat = usePoll(() => api.get('/api/public/catalog'), POLL.ONCE);
  const [sel, setSel] = useState(null);
  const [onlyProblems, setOnlyProblems] = useState(false);

  const act = async (tripId, status) => {
    try {
      await api.patch(`/api/admin/trips/${tripId}/status`, { status });
      toast(tripVerb(status));
      mon.refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const trips = (mon.data?.buses ?? []).map((b) => b.trip).filter(Boolean);
  const countOf = (s) => ov.data?.buses.find((b) => b.status === s)?.count ?? 0;

  const delayed = countOf('delayed');
  const oos = countOf('out_of_service');
  const issues = ov.data?.open_issues ?? 0;
  const KPIS = [
    { v: ov.data?.live, l: t('Buses on the road') },
    { v: ov.data ? countOf('waiting') + countOf('active') : null, l: t('Waiting / active') },
    { v: ov.data ? delayed : null, l: t('Delayed'), hot: delayed > 0, to: '/admin/schedules' },
    { v: ov.data ? oos : null, l: t('Out of service'), hot: oos > 0, bad: oos > 0, to: '/admin/buses' },
    { v: ov.data?.open_issues, l: t('Open student reports'), hot: issues > 0, to: '/admin/issues' },
    { v: ov.data?.active_updates, l: t('Active service updates'), to: '/admin/updates' },
    { v: ov.data?.reservations_today, l: t('Seats reserved today'), to: '/admin/reservations' },
    { v: ov.data?.trips_today, l: t('Trips today'), to: '/admin/schedules' },
  ];

  return (
    <>
      <PageHead title={t('Live monitor')}>
        {t('Every bus, live. Problems are listed first; pick a bus to act on its trip.')}
      </PageHead>
      {dialog}
      <SimBanner mode={pub.data?.data_mode} />
      <div className="kpis" role="list" aria-label={t('Today at a glance')}>
        {KPIS.map((k) => {
          const body = (
            <>
              <b>{k.v ?? '–'}</b>
              <span>{k.l}</span>
            </>
          );
          const cls = `kpi${k.hot ? ' hot' : ''}${k.bad ? ' bad' : ''}`;
          return k.to ? (
            <Link key={k.l} role="listitem" className={cls} to={k.to}>
              {body}
            </Link>
          ) : (
            <div key={k.l} role="listitem" className={cls}>
              {body}
            </div>
          );
        })}
      </div>
      <Async state={mon}>
        {(d) => {
          const flagged = d.buses.filter((b) => b.problems.length);
          const kinds = {};
          flagged.forEach((b) =>
            b.problems.forEach((p) => {
              kinds[p] = (kinds[p] || 0) + 1;
            }),
          );
          const showOnly = onlyProblems && flagged.length > 0;
          // buses with a problem first, then buses on a trip, then the rest
          const rank = (b) => (b.problems.length ? 0 : b.trip ? 1 : 2);
          const rows = showOnly ? flagged : [...d.buses].sort((a, b) => rank(a) - rank(b));
          const row = d.buses.find((b) => b.trip?.id === sel);
          const tr = row?.trip;
          return (
            <>
              {d.updates.length > 0 && (
                <div className="alert warn" role="status">
                  <div>
                    <b>{tn(d.updates.length, '{n} active service update', '{n} active service updates')}:</b>{' '}
                    {d.updates.map((u) => `${updateKindLabel(u.kind)} – ${u.title}`).join(' · ')}
                  </div>
                </div>
              )}
              {flagged.length ? (
                <section className="alert warn" role="status" aria-label={t('Buses that need attention')}>
                  <div style={{ flex: 1 }}>
                    <b>
                      {flagged.length === 1
                        ? t('{a} of {c} buses needs attention', { a: flagged.length, c: d.buses.length })
                        : t('{a} of {c} buses need attention', { a: flagged.length, c: d.buses.length })}
                    </b>
                    <div className="row" style={{ gap: 6, marginTop: 6 }}>
                      {Object.entries(kinds).map(([p, n]) => (
                        <span key={p} className="badge warn">
                          {p} · {n}
                        </span>
                      ))}
                    </div>
                  </div>
                  <button
                    className="btn sm secondary"
                    aria-pressed={onlyProblems}
                    onClick={() => setOnlyProblems(!onlyProblems)}
                  >
                    {onlyProblems ? t('Show all buses') : t('Show only these')}
                  </button>
                </section>
              ) : (
                <div className="alert info" role="status">
                  <div>{t('No problems flagged. Every bus is reporting as expected.')}</div>
                </div>
              )}
              <AnomalyPanel />
              <div className="mon-grid">
                <div className="stack">
                  {cat.data && (
                    <TransitMap
                      campus={cat.data.campus}
                      routes={cat.data.routes}
                      trips={trips}
                      selectedTripId={sel}
                      onSelectTrip={(x) => setSel(x.id)}
                    />
                  )}
                  <GpsDevices />
                </div>
                <div className="mon-side">
                  <section className="card trip-panel" aria-label={t('Selected trip controls')} aria-live="polite">
                    {!tr ? (
                      <div className="panel-empty">
                        <h2>{t('No bus selected')}</h2>
                        <p className="small">
                          {t('Pick a bus on the map or in the fleet list to see its trip and change its status.')}
                        </p>
                      </div>
                    ) : (
                      <div className="stack">
                        <div className="row between">
                          <div className="row" style={{ gap: 10 }}>
                            <span className="bus-chip">{row.bus.number}</span>
                            <h2>{tr.route.name}</h2>
                          </div>
                          <TripStatusBadge trip={tr} />
                        </div>
                        <dl className="meta">
                          <div>
                            <dt>{t('Driver')}</dt>
                            <dd>{tr.driver?.name ?? '—'}</dd>
                          </div>
                          {row.bus.supervisor && (
                            <div>
                              <dt>{t('Supervisor')}</dt>
                              <dd>
                                {row.bus.supervisor.name}
                                {row.bus.supervisor.phone && (
                                  <>
                                    {' · '}
                                    <span dir="ltr">{row.bus.supervisor.phone}</span>
                                  </>
                                )}
                              </dd>
                            </div>
                          )}
                          <div>
                            <dt>{t('Scheduled')}</dt>
                            <dd className="mono">{fmtTime(tr.scheduled_departure)}</dd>
                          </div>
                          <div>
                            <dt>{t('Actual departure')}</dt>
                            <dd>
                              {tr.actual_departure ? (
                                <span className="mono">{fmtTime(tr.actual_departure)}</span>
                              ) : (
                                t('Not departed')
                              )}
                            </dd>
                          </div>
                          <div>
                            <dt>{t('Seats')}</dt>
                            <dd>{t('{r}/{c} reserved', { r: tr.seats.reserved, c: tr.seats.capacity })}</dd>
                          </div>
                          <div>
                            <dt>{t('Progress')}</dt>
                            <dd>{Math.round(tr.progress * 100)}%</dd>
                          </div>
                        </dl>
                        {row.problems.length > 0 && (
                          <div className="stack-sm">
                            {row.problems.map((p) => (
                              <span key={p} className="flag">
                                <Icon name="alert" size={16} />
                                {p}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="row" style={{ gap: 8 }}>
                          {tr.status === 'scheduled' && (
                            <button className="btn sm secondary" onClick={() => act(tr.id, 'preparing')}>
                              {t('Mark preparing to leave')}
                            </button>
                          )}
                          {['scheduled', 'preparing'].includes(tr.status) && (
                            <button className="btn sm" onClick={() => act(tr.id, 'departed')}>
                              {t('Mark departed')}
                            </button>
                          )}
                          {tr.status === 'preparing' && (
                            <button className="btn sm secondary" onClick={() => act(tr.id, 'scheduled')}>
                              {t('Not leaving yet (undo preparing)')}
                            </button>
                          )}
                          {tr.status === 'departed' && (
                            <button className="btn sm" onClick={() => act(tr.id, 'completed')}>
                              {t('Mark completed')}
                            </button>
                          )}
                          {!['completed', 'cancelled'].includes(tr.status) && (
                            <button
                              className="btn sm danger outline"
                              onClick={() =>
                                confirm({
                                  title: t('Cancel this trip?'),
                                  body: t(
                                    'Bus {n} ({time}) will be cancelled, every reservation released and students on the route notified.',
                                    { n: row.bus.number, time: fmtTime(tr.scheduled_departure) },
                                  ),
                                  confirmLabel: t('Cancel trip'),
                                  cancelLabel: 'Keep the trip',
                                  danger: true,
                                  onConfirm: () => act(tr.id, 'cancelled'),
                                })
                              }
                            >
                              {t('Cancel trip')}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </section>
                  <section className="card" style={{ padding: 0 }} aria-label={t('Fleet')}>
                    <div className="card-head" style={{ padding: '16px 18px 0' }}>
                      <h2>{t('Fleet')}</h2>
                      {showOnly && <span className="badge warn">{t('Needs attention only')}</span>}
                    </div>
                    <div className="table-wrap fleet-list" style={{ border: 0, borderRadius: 0 }}>
                      <table className="t">
                        <thead>
                          <tr>
                            <th>{t('Bus')}</th>
                            <th>{t('Where')}</th>
                            <th>{t('Status')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map(({ bus, trip, where, problems }) => (
                            <tr
                              key={bus.id}
                              className={trip && trip.id === sel ? 'sel' : ''}
                              onClick={() => trip && setSel(trip.id)}
                              style={{ cursor: trip ? 'pointer' : 'default' }}
                            >
                              <td>
                                {trip ? (
                                  <button
                                    type="button"
                                    className="bus-chip"
                                    style={{ border: 0, cursor: 'pointer' }}
                                    aria-pressed={trip.id === sel}
                                    aria-label={t('Select bus {n}', { n: bus.number })}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSel(trip.id);
                                    }}
                                  >
                                    {bus.number}
                                  </button>
                                ) : (
                                  <span className="bus-chip">{bus.number}</span>
                                )}
                                <div className="small muted">
                                  {bus.route_code ?? t('no route')} · {bus.driver_name ?? t('no driver')}
                                  {bus.supervisor ? ` · ${t('Supervisor: {name}', { name: bus.supervisor.name })}` : ''}
                                </div>
                              </td>
                              <td>
                                {where}
                                {trip && (
                                  <div className="small muted">
                                    <span className="mono">{fmtTime(trip.expected_departure)}</span> · {trip.route.name}
                                  </div>
                                )}
                                {trip && (
                                  <div>
                                    <GpsNote trip={trip} />
                                  </div>
                                )}
                              </td>
                              <td>
                                <BusStatusBadge status={bus.status} />
                                {trip && (
                                  <div style={{ marginTop: 4 }}>
                                    <TripStatusBadge trip={trip} />
                                  </div>
                                )}
                                {problems.map((p) => (
                                  <div key={p} className="flag" style={{ marginTop: 4 }}>
                                    <Icon name="alert" size={14} />
                                    {p}
                                  </div>
                                ))}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </div>
              </div>
            </>
          );
        }}
      </Async>
    </>
  );
}
