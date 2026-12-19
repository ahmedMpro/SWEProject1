import { useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, useToast, useConfirm } from '../../components/ui';
import { fmtDateTime, minutesSince } from '../../format';
import { t, tn } from '../../i18n';
import { POLL } from '../../constants';

const ST = { new: 'New', acknowledged: 'Acknowledged', resolved: 'Resolved' };
const FILTERS = ['active', 'new', 'acknowledged', 'resolved', 'all'];

const mapLink = (p) => `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lng}#map=17/${p.lat}/${p.lng}`;

export default function Sos() {
  useDocumentTitle('SOS alerts');
  const toast = useToast();
  const [ask, dialog] = useConfirm();
  const [filter, setFilter] = useState('active');
  const [busy, setBusy] = useState(null);
  const list = usePoll(() => api.get('/api/sos'), POLL.LIVE);

  const act = async (a, status) => {
    setBusy(a.id);
    try {
      await api.patch(`/api/sos/${a.id}`, { status });
      toast(status === 'acknowledged' ? t('Alert acknowledged') : t('Alert resolved'));
      list.reload();
    } catch (e) {
      toast(e.message, 'error');
      list.reload();
    } finally {
      setBusy(null);
    }
  };
  const shown = (d) =>
    d.alerts.filter((a) =>
      filter === 'all' ? true : filter === 'active' ? a.status !== 'resolved' : a.status === filter,
    );

  return (
    <>
      <PageHead title={t('SOS alerts')}>
        {t(
          'Emergency alerts sent by students on a running bus. The position is the last GPS fix the bus reported, with its age. When the bus had no fix it says so.',
        )}
      </PageHead>
      <div className="seg" role="group" aria-label={t('Filter')}>
        {FILTERS.map((f) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === 'all' ? t('All') : f === 'active' ? t('Active') : t(ST[f])}
          </button>
        ))}
      </div>
      <div className="sr-only" aria-live="assertive" role="status">
        {list.data?.counts.new > 0 ? tn(list.data.counts.new, '{n} new SOS alert', '{n} new SOS alerts') : ''}
      </div>
      <Async state={list} empty={(d) => shown(d).length === 0}>
        {(d) => (
          <div className="stack">
            {shown(d).map((a) => (
              <article className={`card sos-card ${a.status}`} key={a.id} aria-label={t('SOS alert')}>
                <div className="row between">
                  <div className="row">
                    <span
                      className={`badge ${a.status === 'new' ? 'crit' : a.status === 'acknowledged' ? 'warn' : ''}`}
                    >
                      {t(ST[a.status])}
                    </span>
                    {a.bus_number && <span className="bus-chip">{a.bus_number}</span>}
                    {a.route_code && <span className="badge">{a.route_code}</span>}
                  </div>
                  <div className="row">
                    {a.status === 'new' && (
                      <button className="btn sm" disabled={busy === a.id} onClick={() => act(a, 'acknowledged')}>
                        {t('Acknowledge')}
                      </button>
                    )}
                    {a.status !== 'resolved' && (
                      <button
                        className="btn sm secondary"
                        disabled={busy === a.id}
                        onClick={() =>
                          ask({
                            title: 'Resolve this alert?',
                            body: t(
                              'Mark the alert from {x} as resolved. Only do this once the situation is dealt with.',
                              { x: a.user_name },
                            ),
                            confirmLabel: 'Resolve',
                            onConfirm: () => act(a, 'resolved'),
                          })
                        }
                      >
                        {t('Resolve')}
                      </button>
                    )}
                  </div>
                </div>
                <p style={{ margin: '10px 0 4px' }}>
                  <b>{a.user_name}</b>
                  {a.user_email ? ` · ${a.user_email}` : ''}
                </p>
                <p className="small">
                  {a.position ? (
                    <>
                      {t('Last known position')}
                      {': '}
                      <bdi dir="ltr">
                        {a.position.lat.toFixed(5)}, {a.position.lng.toFixed(5)}
                      </bdi>
                      {' · '}
                      {t('GPS fix {n} min old when the alert was sent', {
                        n: minutesSince(a.position.ts, a.created_at),
                      })}
                      {' · '}
                      <a href={mapLink(a.position)} target="_blank" rel="noopener noreferrer">
                        {t('Open in a map')}
                      </a>
                    </>
                  ) : (
                    <b>{t('Last position unknown: the bus had no GPS fix.')}</b>
                  )}
                </p>
                <div className="small muted">
                  {fmtDateTime(a.created_at)}
                  {a.acknowledged_at &&
                    ` · ${t('Acknowledged by {x}', { x: a.acknowledged_by_name ?? '—' })} ${fmtDateTime(a.acknowledged_at)}`}
                  {a.resolved_at && ` · ${t('Resolved')} ${fmtDateTime(a.resolved_at)}`}
                </div>
              </article>
            ))}
          </div>
        )}
      </Async>
      {list.data && shown(list.data).length === 0 && (
        <Empty title={t('No alerts')}>{t('There are no SOS alerts in this view.')}</Empty>
      )}
      {dialog}
    </>
  );
}
