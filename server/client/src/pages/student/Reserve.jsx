import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import CrowdBadge from '../../components/CrowdBadge';
import { useOnline } from '../../components/OfflineBanner';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Student } from '../../auth';
import { Async, PageHead, Empty, SeatBar, TripStatusBadge, useToast, useConfirm, Field } from '../../components/ui';
import { fmtTime, fmtDateTime, fmtDate } from '../../format';
import { t } from '../../i18n';
import { POLL } from '../../constants';

function reserveLabel({ full, outsideBlocked, reserving }) {
  if (full) return t('Bus is full');
  if (outsideBlocked) return t('Not available for your route');
  return reserving ? t('Reserving…') : t('Reserve a seat');
}

export default function Reserve() {
  useDocumentTitle('Reserve a seat');
  const { user } = Student.useAuth();
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const bookable = usePoll(() => api.get('/api/student/bookable'), POLL.SEATS);
  const mine = usePoll(() => api.get('/api/student/reservations'), POLL.ONCE);
  const [pick, setPick] = useState({});
  const [params] = useSearchParams();
  const [hl, setHl] = useState(Number(params.get('trip')) || null);
  const focusTrip = (id) => {
    setHl(id);
    setTimeout(() => document.getElementById(`trip-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 0);
  };
  useEffect(() => {
    if (hl && bookable.data) focusTrip(hl);
  }, [bookable.data?.trips?.length]); // eslint-disable-line
  const [busy, setBusy] = useState(null);
  const [dir, setDir] = useState('all');
  const [q, setQ] = useState('');
  const online = useOnline();

  // A reservation can be cancelled until the bus leaves, so reserving needs no extra "are you sure" step.
  const reserve = async (tr) => {
    const stopId = pick[tr.id] || (tr.route.id === user.route_id ? user.stop_id : null) || undefined;
    const stop = tr.stops.find((x) => x.id === stopId);
    confirm({
      title: t('Reserve a seat on bus {n}?', { n: tr.bus.number }),
      body: stop
        ? t(
            'This reserves one of the {a} available seats, boarding at {stop}. You can cancel it before the bus leaves.',
            { a: tr.seats.available, stop: stop.name.replace(/\.+$/, '') },
          ) // "…South 90th St." + the sentence's own full stop would read "St.."
        : t('This reserves one of the {a} available seats. You can cancel it before the bus leaves.', {
            a: tr.seats.available,
          }),
      confirmLabel: t('Reserve seat'),
      onConfirm: async () => {
        setBusy(tr.id);
        try {
          await api.post('/api/student/reservations', { trip_id: tr.id, stop_id: stopId });
          toast(t('Seat reserved on bus {n}', { n: tr.bus.number }));
          bookable.refresh();
          mine.reload();
        } catch (e) {
          toast(e.message, 'error');
          bookable.refresh();
        } finally {
          setBusy(null);
        }
      },
    });
  };
  const cancel = (r) =>
    confirm({
      title: t('Cancel this reservation?'),
      body: t('Your seat on bus {n} ({time}) will be released for other students.', {
        n: r.bus_number,
        time: fmtTime(r.scheduled_departure),
      }),
      confirmLabel: t('Cancel reservation'),
      cancelLabel: 'Keep my seat',
      danger: true,
      onConfirm: async () => {
        try {
          await api.del(`/api/student/reservations/${r.id}`);
          toast(t('Reservation cancelled'));
          mine.reload();
          bookable.refresh();
        } catch (e) {
          toast(e.message, 'error');
        }
      },
    });
  const active = (mine.data?.reservations ?? []).filter((r) => r.status === 'confirmed');

  return (
    <>
      <PageHead title={t('Reserve a seat')}>
        {t('Pick a trip and where you get on, and the seat is yours. You can cancel any time before the bus leaves.')}
      </PageHead>
      {dialog}
      {!online && (
        <div className="alert warn" role="status">
          {t('Reservations need the internet.')}
        </div>
      )}
      {active.length > 0 && (
        <section className="card tint" aria-label={t('My reservations')}>
          <div className="card-head">
            <h2>{t('My active reservations')}</h2>
          </div>
          <div className="stack-sm">
            {active.map((r) => (
              <div className="row between res-row" key={r.id}>
                <div>
                  <b>{t('Bus {n}', { n: r.bus_number })}</b> · {r.route_name} · {fmtDateTime(r.scheduled_departure)}
                  {r.stop_name ? ` · ${t('from {name}', { name: r.stop_name })}` : ''}
                  {r.outside_route ? (
                    <span className="badge sky" style={{ marginInlineStart: 8 }}>
                      {t('Outside my route')}
                    </span>
                  ) : null}
                </div>
                {['scheduled', 'preparing'].includes(r.trip_status) ? (
                  <button className="btn sm danger outline" disabled={!online} onClick={() => cancel(r)}>
                    {t('Cancel')}
                  </button>
                ) : (
                  <span className="badge">{t('Bus has left')}</span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <div className="seg" role="group" aria-label={t('Direction')}>
          {[
            ['all', 'All trips'],
            ['to_campus', 'To university'],
            ['from_campus', 'From university'],
          ].map(([k, label]) => (
            <button key={k} type="button" aria-pressed={dir === k} onClick={() => setDir(k)}>
              {t(label)}
            </button>
          ))}
        </div>
        <input
          className="input"
          type="search"
          autoComplete="off"
          style={{ flex: 1, minWidth: 220 }}
          placeholder={t('Search by bus, route or collection point…')}
          aria-label={t('Search trips')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <Async state={bookable} empty={(d) => d.trips.length === 0}>
        {(d0) => {
          const needle = q.trim().toLowerCase();
          const d = {
            ...d0,
            trips: d0.trips.filter(
              (tr) =>
                (dir === 'all' || (tr.direction ?? 'from_campus') === dir) &&
                (!needle ||
                  [tr.bus.number, tr.route.code, tr.route.name, ...tr.stops.map((s) => s.name)].some((x) =>
                    String(x ?? '')
                      .toLowerCase()
                      .includes(needle),
                  )),
            ),
          };
          return (
            <>
              {d.trips.length === 0 && d0.trips.length > 0 && (
                <Empty title={t('No trips match')}>{t('Try another direction or a different search.')}</Empty>
              )}
              <div className="grid g2">
                {d.trips.map((tr) => {
                  const toCampus = tr.direction === 'to_campus';
                  const full = tr.seats.available === 0;
                  const outsideBlocked =
                    tr.outside_route && (!tr.allow_outside || tr.seats.outside_reserved >= tr.outside_limit);
                  return (
                    <article
                      key={tr.id}
                      id={`trip-${tr.id}`}
                      className="card stack"
                      style={hl === tr.id ? { outline: '3px solid var(--focus)' } : undefined}
                      aria-label={t('Bus {n}', { n: tr.bus.number })}
                    >
                      <div className="row between">
                        <div className="row">
                          <span className="bus-chip">{tr.bus.number}</span>
                          <div>
                            <h3>{tr.route.name}</h3>
                            <span className="small muted">
                              <span className={`badge ${toCampus ? 'sky' : ''}`}>
                                {toCampus ? t('To university') : t('From university')}
                              </span>{' '}
                              {t('Departs {time}', {
                                time: `${new Date(tr.expected_departure).toDateString() === new Date().toDateString() ? '' : `${fmtDate(tr.expected_departure)} · `}${fmtTime(tr.expected_departure)}`,
                              })}
                              {tr.delay_minutes ? ` ${t('(delayed {n} min)', { n: tr.delay_minutes })}` : ''}
                            </span>
                          </div>
                        </div>
                        <TripStatusBadge trip={tr} />
                      </div>
                      <SeatBar seats={tr.seats} />
                      <CrowdBadge crowd={tr.crowd} seats={tr.seats} showEmpty tripId={tr.id} />
                      {tr.crowd?.quieter_alternative && (
                        <div>
                          <button
                            type="button"
                            className="btn sm secondary"
                            onClick={() => focusTrip(tr.crowd.quieter_alternative.trip_id)}
                          >
                            {t('Quieter option: {time}', { time: tr.crowd.quieter_alternative.time })}
                          </button>
                        </div>
                      )}
                      {tr.outside_route && (
                        <div className="alert info small">
                          {t('Outside your assigned route.')}{' '}
                          {tr.allow_outside
                            ? t('{n} seats are open to other routes.', {
                                n: Math.max(0, tr.outside_limit - tr.seats.outside_reserved),
                              })
                            : t('The admin has closed this trip to other routes.')}
                        </div>
                      )}
                      <Field
                        label={toCampus ? t('Boarding collection point') : t('Drop-off collection point')}
                        id={`s${tr.id}`}
                      >
                        <select
                          id={`s${tr.id}`}
                          className="input"
                          value={pick[tr.id] ?? (tr.route.id === user.route_id ? (user.stop_id ?? '') : '')}
                          onChange={(e) => setPick({ ...pick, [tr.id]: Number(e.target.value) || null })}
                        >
                          <option value="">{t('Not specified')}</option>
                          {tr.stops.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                      {tr.reserved_by_me ? (
                        (() => {
                          const res = active.find((r) => r.trip_id === tr.id);
                          return (
                            <div className="row between res-mine">
                              <span className="badge live">
                                <span className="dot" />
                                {t('You have a seat')}
                              </span>
                              {res && (
                                <button
                                  type="button"
                                  className="btn sm danger outline"
                                  disabled={!online}
                                  onClick={() => cancel(res)}
                                >
                                  {t('Cancel reservation')}
                                </button>
                              )}
                            </div>
                          );
                        })()
                      ) : (
                        <button
                          className="btn"
                          disabled={!online || full || outsideBlocked || busy === tr.id}
                          onClick={() => reserve(tr)}
                        >
                          {reserveLabel({ full, outsideBlocked, reserving: busy === tr.id })}
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
            </>
          );
        }}
      </Async>
      {bookable.data?.trips.length === 0 && (
        <Empty title={t('No bookable trips right now')}>
          {t('Trips open for reservation appear here until the bus leaves.')}
        </Empty>
      )}
    </>
  );
}
