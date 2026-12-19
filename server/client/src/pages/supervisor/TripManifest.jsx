import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, TripStatusBadge, useToast, useConfirm } from '../../components/ui';
import { fmtTime, fmtDateTime } from '../../format';
import { t } from '../../i18n';
import { POLL } from '../../constants';

const STATUS_LABEL = { completed: 'Boarded', no_show: 'No-show', confirmed: 'Waiting' };

/**
 * Phone-first boarding list. Each tap changes the row at once (optimistic) and rolls back if the server refuses,
 * e.g. the reservation was cancelled by the office a moment earlier.
 */
export default function TripManifest() {
  const { id } = useParams();
  useDocumentTitle('Trip manifest');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const state = usePoll(() => api.get(`/api/supervisor/trips/${id}/manifest`), POLL.OVERVIEW, [id]);
  const [busy, setBusy] = useState({});
  const [count, setCount] = useState('');
  const saved = state.data?.trip?.observed_headcount;
  useEffect(() => {
    if (saved != null) setCount(String(saved));
  }, [saved]);

  const mark = async (row, status) => {
    const before = row.status;
    state.mutate((d) => ({ ...d, reservations: d.reservations.map((r) => (r.id === row.id ? { ...r, status } : r)) }));
    setBusy((b) => ({ ...b, [row.id]: true }));
    try {
      await api.patch(`/api/supervisor/trips/${id}/reservations/${row.id}`, { status });
      state.refresh();
    } catch (e) {
      state.mutate((d) => ({
        ...d,
        reservations: d.reservations.map((r) => (r.id === row.id ? { ...r, status: before } : r)),
      }));
      toast(e.message, 'error');
      state.refresh();
    } finally {
      setBusy((b) => ({ ...b, [row.id]: false }));
    }
  };
  const noShow = (row) =>
    confirm({
      title: t('Mark {name} as no-show?', { name: row.student_name }),
      confirmLabel: t('No-show'),
      body: t('Use this when the student did not board. You can undo it until the end of today.'),
      onConfirm: () => mark(row, 'no_show'),
    });
  const saveCount = async () => {
    const n = Number(count);
    if (!Number.isInteger(n) || n < 0) {
      toast(t('Enter a whole number of people'), 'error');
      return;
    }
    try {
      await api.put(`/api/supervisor/trips/${id}/headcount`, { count: n });
      toast(t('Headcount saved'));
      state.refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const step = (d) => setCount((c) => String(Math.max(0, (Number(c) || 0) + d)));

  return (
    <Async state={state}>
      {(d) => {
        const tr = d.trip;
        const s = {
          expected: d.reservations.length,
          boarded: d.reservations.filter((r) => r.status === 'completed').length,
          no_show: d.reservations.filter((r) => r.status === 'no_show').length,
        };
        return (
          <>
            {dialog}
            <PageHead
              title={t('Bus {n} · {time}', { n: tr.bus?.number, time: fmtTime(tr.scheduled_departure) })}
              actions={
                <Link className="btn secondary" to={`/supervisor/incidents?bus=${tr.bus?.id}&trip=${tr.id}`}>
                  {t('Log incident for this trip')}
                </Link>
              }
            >
              {tr.route ? `${tr.route.code} · ${tr.route.name}` : ''}
            </PageHead>
            <div className="row" style={{ gap: 8 }}>
              <TripStatusBadge trip={tr} />
            </div>
            <div className="sup-summary" style={{ margin: '12px 0' }} role="status">
              <span className="badge">{t('Expected {n}', { n: s.expected })}</span>
              <span className="badge live">{t('Boarded {n}', { n: s.boarded })}</span>
              <span className="badge crit">{t('No-show {n}', { n: s.no_show })}</span>
              <span className="badge">{t('Waiting {n}', { n: s.expected - s.boarded - s.no_show })}</span>
            </div>

            <section className="card stack-sm" aria-label={t('Headcount')}>
              <b>{t('People on board (your count, walk-ons included)')}</b>
              <div className="row" style={{ gap: 10 }}>
                <div className="sup-stepper">
                  <button type="button" className="btn secondary" onClick={() => step(-1)} aria-label={t('One less')}>
                    −
                  </button>
                  <label className="sr-only" htmlFor="hc">
                    {t('Headcount')}
                  </label>
                  <input
                    id="hc"
                    className="input"
                    inputMode="numeric"
                    value={count}
                    onChange={(e) => setCount(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  />
                  <button type="button" className="btn secondary" onClick={() => step(1)} aria-label={t('One more')}>
                    +
                  </button>
                </div>
                <button type="button" className="btn" onClick={saveCount}>
                  {t('Save headcount')}
                </button>
                {tr.headcount_at && (
                  <span className="small muted">{t('Last saved {time}', { time: fmtDateTime(tr.headcount_at) })}</span>
                )}
              </div>
            </section>

            {!d.can_mark && (
              <div className="alert info" role="status" style={{ marginTop: 12 }}>
                {t('Boarding opens when the driver starts preparing this trip, on the day of the trip.')}
              </div>
            )}
            <h2 style={{ marginTop: 16 }}>{t('Passengers')}</h2>
            {d.reservations.length === 0 ? (
              <Empty title={t('No reservations')}>{t('Nobody has reserved a seat on this trip.')}</Empty>
            ) : (
              <ul className="sup-manifest">
                {d.reservations.map((r) => (
                  <li key={r.id} className={`sup-row ${r.status}`}>
                    <div className="who">
                      <b>{r.student_name}</b>
                      <span className="small muted">
                        {r.student_no ? <span className="mono">{r.student_no}</span> : null}
                        {r.student_no && r.stop_name ? ' · ' : ''}
                        {r.stop_name ?? ''}
                        {r.outside_route ? ` · ${t('Other route')}` : ''}
                      </span>
                    </div>
                    <span
                      className={`badge ${r.status === 'completed' ? 'live' : r.status === 'no_show' ? 'crit' : ''}`}
                    >
                      {t(STATUS_LABEL[r.status] ?? r.status)}
                    </span>
                    {d.can_mark && (
                      <div className="acts">
                        {r.status === 'confirmed' ? (
                          <>
                            <button
                              type="button"
                              className="btn"
                              disabled={busy[r.id]}
                              onClick={() => mark(r, 'completed')}
                            >
                              {t('Boarded')}
                            </button>
                            <button
                              type="button"
                              className="btn danger outline"
                              disabled={busy[r.id]}
                              onClick={() => noShow(r)}
                            >
                              {t('No-show')}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn secondary"
                            disabled={busy[r.id]}
                            onClick={() => mark(r, 'confirmed')}
                          >
                            {t('Undo')}
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        );
      }}
    </Async>
  );
}
