import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import {
  Async,
  PageHead,
  Empty,
  SeatBar,
  TripStatusBadge,
  Modal,
  useToast,
  useConfirm,
  useDebounced,
} from '../../components/ui';
import Pager from '../../components/Pager';
import FormModal from '../../components/FormModal';
import { fmtTime, todayStr } from '../../format';
import { t, tn } from '../../i18n';
import { POLL } from '../../constants';

const DIR_EN = { to_campus: 'To university', from_campus: 'From university' };
const DIR = new Proxy(DIR_EN, { get: (o, k) => t(o[k]) });
const BOOKABLE = ['scheduled', 'preparing'];

function ResBadge({ r }) {
  if (r.status === 'confirmed') return <span className="badge live">{t('Confirmed')}</span>;
  if (r.status === 'cancelled') return <span className="badge crit">{t('Cancelled')}</span>;
  if (r.status === 'no_show') return <span className="badge warn">{t('No-show')}</span>;
  return <span className="badge">{t('Completed')}</span>;
}

export default function Reservations() {
  useDocumentTitle('Reservations & capacity');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [date, setDate] = useState(todayStr());
  const [tripId, setTripId] = useState(null);
  const [dir, setDir] = useState('all');
  const [routeCode, setRouteCode] = useState('all');
  const [q, setQ] = useState('');
  const [showCancelled, setShowCancelled] = useState(false);
  const [add, setAdd] = useState(false);
  const [policy, setPolicy] = useState(null);

  const cap = usePoll(() => api.get(`/api/admin/capacity?date=${date}`), POLL.SEATS, [date]);
  // the reservation list is searched, filtered and paged on the server
  const dq = useDebounced(q.trim(), 300);
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    setOffset(0);
  }, [tripId, date, dq, showCancelled]);
  const lq = new URLSearchParams({
    ...(tripId ? { trip_id: tripId } : { date }),
    limit: 50,
    offset,
    ...(dq && { q: dq }),
    ...(!showCancelled && { hide_cancelled: 1 }),
  }).toString();
  const list = usePoll((signal) => api.get(`/api/admin/reservations?${lq}`, signal), POLL.LISTS, [lq]);

  const trips = cap.data?.trips ?? [];
  const routeCodes = useMemo(() => [...new Set(trips.map((t) => t.route.code))].sort(), [trips]);
  const shownTrips = trips.filter(
    (t) => (dir === 'all' || t.direction === dir) && (routeCode === 'all' || t.route.code === routeCode),
  );
  const trip = trips.find((t) => t.id === tripId) ?? null;

  const rows = list.data?.reservations ?? [];

  const totals = trips.reduce(
    (a, t) => ({ cap: a.cap + t.seats.capacity, res: a.res + t.seats.reserved, out: a.out + t.seats.outside_reserved }),
    { cap: 0, res: 0, out: 0 },
  );
  const reload = () => {
    list.reload();
    cap.refresh();
  };

  const cancel = (r) =>
    confirm({
      title: t('Cancel this reservation?'),
      body: t('{name}’s seat on bus {n} ({time}) will be released and the student notified.', {
        name: r.student_name,
        n: r.bus_number,
        time: fmtTime(r.scheduled_departure),
      }),
      confirmLabel: t('Cancel reservation'),
      danger: true,
      onConfirm: async () => {
        try {
          await api.del(`/api/admin/reservations/${r.id}`);
          toast(t('Reservation cancelled'));
          reload();
        } catch (e) {
          toast(e.message, 'error');
        }
      },
    });

  const changeDate = (v) => {
    if (v) {
      setDate(v);
      setTripId(null);
    }
  };

  return (
    <>
      <PageHead
        title={t('Reservations & capacity')}
        actions={
          <button
            className="btn"
            onClick={() => setAdd(true)}
            disabled={!trips.some((x) => BOOKABLE.includes(x.status))}
          >
            {t('Reserve for a student')}
          </button>
        }
      >
        {t(
          'Pick a trip to see exactly which students have a seat on it. Control how many seats students from other routes may take.',
        )}
      </PageHead>
      {dialog}

      <div className="card tint stack">
        <div className="res-bar">
          <div className="field">
            <label htmlFor="d">{t('Date')}</label>
            <input id="d" type="date" className="input" value={date} onChange={(e) => changeDate(e.target.value)} />
          </div>
          <div className="field">
            <label>{t('Direction')}</label>
            <div className="seg" role="group" aria-label={t('Direction')}>
              {[
                ['all', 'All'],
                ['to_campus', 'To university'],
                ['from_campus', 'From university'],
              ].map(([k, l]) => (
                <button key={k} aria-pressed={dir === k} onClick={() => setDir(k)}>
                  {t(l)}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <label>{t('Route')}</label>
            <div className="seg" role="group" aria-label={t('Route')}>
              <button aria-pressed={routeCode === 'all'} onClick={() => setRouteCode('all')}>
                {t('All')}
              </button>
              {routeCodes.map((c) => (
                <button key={c} aria-pressed={routeCode === c} onClick={() => setRouteCode(c)}>
                  {c}
                </button>
              ))}
            </div>
          </div>
          <div className="field res-search">
            <label htmlFor="rq">{t('Find a student')}</label>
            <input
              id="rq"
              type="search"
              className="input"
              placeholder={t('Name, student number or email…')}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
        </div>
        <dl className="res-stats">
          <div>
            <dt>{t('Trips')}</dt>
            <dd>{trips.length}</dd>
          </div>
          <div>
            <dt>{t('Seats reserved')}</dt>
            <dd>
              {totals.res}
              <span className="muted"> / {totals.cap}</span>
            </dd>
          </div>
          <div>
            <dt>{t('From other routes')}</dt>
            <dd>{totals.out}</dd>
          </div>
        </dl>
      </div>

      <Async state={cap}>
        {() =>
          trips.length === 0 ? (
            <Empty title={t('No trips on this date')}>
              {t('Generate trips from the weekly schedules on the Schedules page.')}
            </Empty>
          ) : (
            <div className="res-split">
              <section className="card res-trips" aria-label={t('Trips')}>
                <div className="card-head">
                  <h2>{t('Trips')}</h2>
                  <span className="small muted">{t('{n} shown', { n: shownTrips.length })}</span>
                </div>
                {shownTrips.length === 0 && <p className="small muted">{t('No trips match these filters.')}</p>}
                <ul className="trip-pick">
                  {shownTrips.map((tr) => {
                    const pct = tr.seats.capacity ? Math.min(100, (tr.seats.reserved / tr.seats.capacity) * 100) : 0;
                    return (
                      <li key={tr.id}>
                        <button
                          type="button"
                          aria-pressed={tr.id === tripId}
                          className={`tp ${tr.seats.available === 0 ? 'full' : ''}`}
                          onClick={() => setTripId(tr.id === tripId ? null : tr.id)}
                        >
                          <span className="mono tp-time">{fmtTime(tr.scheduled_departure)}</span>
                          <span className="tp-main">
                            <span>
                              <span className="bus-chip">{tr.bus.number}</span> <b>{tr.route.code}</b>{' '}
                              <span className="small muted">{tr.direction ? DIR[tr.direction] : tr.route.name}</span>
                            </span>
                            <span className="tp-bar" aria-hidden="true">
                              <i style={{ width: `${pct}%` }} />
                            </span>
                          </span>
                          <span className="tp-count mono">
                            {tr.seats.reserved}/{tr.seats.capacity}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>

              <section className="card stack res-detail" aria-label={t('Students')}>
                {trip ? (
                  <>
                    <div className="card-head">
                      <div>
                        <h2>
                          {fmtTime(trip.scheduled_departure)} · {t('Bus {n}', { n: trip.bus.number })}
                          {' · '}
                          {trip.route.code} {trip.route.name}
                        </h2>
                        <span className="small muted">{trip.direction ? DIR[trip.direction] : t('Round trip')}</span>
                      </div>
                      <TripStatusBadge trip={{ ...trip, expected_departure: trip.scheduled_departure }} />
                    </div>
                    <SeatBar seats={trip.seats} />
                    <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <span className="small">
                        {t('Other routes:')}{' '}
                        <b>
                          {trip.allow_outside
                            ? t('up to {n} seats ({u} used)', { n: trip.outside_limit, u: trip.seats.outside_reserved })
                            : t('closed')}
                        </b>
                      </span>
                      <div className="row">
                        {BOOKABLE.includes(trip.status) && (
                          <>
                            <button className="btn sm" onClick={() => setAdd(true)}>
                              {t('Reserve for a student')}
                            </button>
                            <button className="btn sm secondary" onClick={() => setPolicy(trip)}>
                              {t('Outside-route rules')}
                            </button>
                          </>
                        )}
                        <button className="btn sm ghost" onClick={() => setTripId(null)}>
                          {t('Show whole day')}
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="card-head">
                    <div>
                      <h2>{t('All reservations on {date}', { date })}</h2>
                      <span className="small muted">{t('Select a trip on the left to see only its students.')}</span>
                    </div>
                  </div>
                )}

                <label className="check small">
                  <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} />
                  {t('Show cancelled reservations')}
                </label>

                <Async state={list}>
                  {() =>
                    rows.length === 0 ? (
                      <Empty
                        title={
                          q
                            ? t('No student matches')
                            : trip
                              ? t('No students on this trip yet')
                              : t('No reservations on this date')
                        }
                      >
                        {q
                          ? t('Try a different name or student number.')
                          : trip
                            ? t('Reserved seats will list the student here.')
                            : t('Students’ reservations will appear here.')}
                      </Empty>
                    ) : (
                      <div className="table-wrap">
                        <table className="t res-table t-cards">
                          <thead>
                            <tr>
                              <th>{t('Student')}</th>
                              {!trip && <th>{t('Trip')}</th>}
                              <th>{t('Boarding at')}</th>
                              <th>{t('Type')}</th>
                              <th>{t('Status')}</th>
                              <th />
                            </tr>
                          </thead>
                          <tbody>
                            {rows.map((r) => (
                              <tr key={r.id} className={r.status === 'cancelled' ? 'dim' : ''}>
                                <td data-label={t('Student')}>
                                  <b>{r.student_name}</b>
                                  <div className="small muted">
                                    {r.student_no ? `#${r.student_no} · ` : ''}
                                    {r.student_email}
                                  </div>
                                </td>
                                {!trip && (
                                  <td data-label={t('Trip')}>
                                    <span className="mono">{fmtTime(r.scheduled_departure)}</span>
                                    {' · '}
                                    {t('Bus {n}', { n: r.bus_number })}
                                    <div className="small muted">
                                      {r.route_code}
                                      {r.direction ? ` · ${DIR[r.direction]}` : ''}
                                    </div>
                                  </td>
                                )}
                                <td data-label={t('Boarding at')}>{r.stop_name ?? '—'}</td>
                                <td data-label={t('Type')}>
                                  {r.outside_route ? (
                                    <span className="badge sky">
                                      {t('Other route')}
                                      {r.student_route_code ? ` (${r.student_route_code})` : ''}
                                    </span>
                                  ) : (
                                    t('Own route')
                                  )}
                                  {r.made_by === 'admin' && (
                                    <span className="badge navy" style={{ marginInlineStart: 6 }}>
                                      {t('By admin')}
                                    </span>
                                  )}
                                  {r.note && <div className="small muted">{r.note}</div>}
                                </td>
                                <td data-label={t('Status')}>
                                  <ResBadge r={r} />
                                </td>
                                <td className="actions">
                                  {r.status === 'confirmed' && (
                                    <button className="btn sm danger outline" onClick={() => cancel(r)}>
                                      {t('Cancel')}
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )
                  }
                </Async>
                {list.data?.total > list.data?.limit ? (
                  <Pager
                    total={list.data.total}
                    limit={list.data.limit}
                    offset={list.data.offset}
                    onChange={setOffset}
                  />
                ) : (
                  <p className="small muted">
                    {t('{n} shown.', { n: tn(rows.length, '{n} reservation', '{n} reservations') })}
                  </p>
                )}
              </section>
            </div>
          )
        }
      </Async>

      {add && (
        <ReserveModal
          trips={trips.filter((t) => BOOKABLE.includes(t.status))}
          initialTripId={tripId}
          onClose={() => setAdd(false)}
          onDone={() => {
            toast(t('Seat reserved'));
            reload();
          }}
        />
      )}
      {policy && (
        <FormModal
          title={t('Outside-route seats, bus {n}', { n: policy.bus.number })}
          fields={[
            { key: 'allow_outside', label: t('Allow students from other routes'), type: 'checkbox' },
            {
              key: 'outside_limit',
              label: t('Maximum seats for other routes'),
              type: 'number',
              int: true,
              min: 0,
              max: Math.min(120, policy.seats.capacity),
              hint: t('0 to {n} (bus capacity)', { n: policy.seats.capacity }),
            },
          ]}
          initial={{ allow_outside: policy.allow_outside, outside_limit: policy.outside_limit }}
          onSubmit={async (v) => {
            await api.patch(`/api/admin/trips/${policy.id}`, v);
            toast(t('Rules saved'));
            cap.refresh();
          }}
          onClose={() => setPolicy(null)}
        />
      )}
    </>
  );
}

/** Reserve a seat for a student: choose the trip, then search for the student instead of scrolling a long list. */
function ReserveModal({ trips, initialTripId, onClose, onDone }) {
  const toast = useToast();
  const [tripId, setTripId] = useState(trips.find((t) => t.id === initialTripId)?.id ?? trips[0]?.id ?? '');
  const [q, setQ] = useState('');
  const [pick, setPick] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // students are searched on the server (first 8 matches), not loaded in full
  const sq = useDebounced(q.trim(), 250);
  const found = usePoll(
    (signal) => api.get(`/api/admin/students?limit=8${sq ? `&q=${encodeURIComponent(sq)}` : ''}`, signal),
    POLL.ONCE,
    [sq],
  );
  const matches = found.data?.students ?? [];
  const loading = found.loading && !found.data;

  const submit = async () => {
    setBusy(true);
    try {
      await api.post('/api/admin/reservations', {
        trip_id: Number(tripId),
        user_id: pick.id,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      onDone();
      onClose();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t('Reserve a seat for a student')}
      onClose={onClose}
      footer={
        <>
          <button className="btn secondary" onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </button>
          <button className="btn" onClick={submit} disabled={busy || !pick || !tripId}>
            {busy ? t('Reserving…') : pick ? t('Reserve for {name}', { name: pick.name }) : t('Reserve')}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="small muted">
          {t(
            'Administrator reservations can use seats held for the trip’s own route, but never exceed the bus capacity.',
          )}
        </p>
        <div className="field">
          <label htmlFor="rt">{t('Trip')}</label>
          <select id="rt" className="input" value={tripId} onChange={(e) => setTripId(Number(e.target.value))}>
            {trips.map((tr) => (
              <option key={tr.id} value={tr.id}>
                {fmtTime(tr.scheduled_departure)} · {t('Bus {n}', { n: tr.bus.number })} · {tr.route.code}
                {tr.direction ? ` · ${DIR[tr.direction]}` : ''} ({t('{n} free', { n: tr.seats.available })})
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="rs">{t('Student')}</label>
          <input
            id="rs"
            type="search"
            className="input"
            autoComplete="off"
            placeholder={t('Search by name, student number or email…')}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPick(null);
            }}
          />
        </div>
        {found.error && !found.data ? (
          <p className="small" role="alert">
            {found.error.message}{' '}
            <button type="button" className="btn sm ghost" onClick={found.reload}>
              {t('Retry')}
            </button>
          </p>
        ) : loading ? (
          <p className="small muted">{t('Loading students…')}</p>
        ) : matches.length === 0 ? (
          <p className="small muted">{t('No student matches “{q}”.', { q })}</p>
        ) : (
          <ul className="stu-list" aria-label={t('Students')}>
            {matches.map((s) => (
              <li key={s.id}>
                <button type="button" aria-pressed={pick?.id === s.id} onClick={() => setPick(s)}>
                  <b>{s.name}</b>
                  <span className="small muted">
                    {s.student_no ? `#${s.student_no} · ` : ''}
                    {s.email}
                    {s.route_code ? ` · ${s.route_code}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="field">
          <label htmlFor="rn">{t('Note (optional)')}</label>
          <input id="rn" className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}
