import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { usePoll } from '../hooks';
import { useToast } from './ui';
import { fmtTime, ago, secondsSince } from '../format';
import { t, td } from '../i18n';
import { POLL } from '../constants';

const SEV = { critical: ['Critical', 'crit'], warning: ['Warning', 'warn'], info: ['Info', ''] };

/** "Needs attention": buses behaving unusually. The system suggests; the admin dismisses or drafts a service update. */
export default function AnomalyPanel() {
  const toast = useToast();
  const nav = useNavigate();
  const list = usePoll(() => api.get('/api/admin/anomalies'), POLL.TRACKING);
  const items = list.data?.anomalies ?? [];

  const dismiss = async (a) => {
    try {
      await api.patch(`/api/admin/anomalies/${a.id}`, { action: 'dismiss' });
      toast(t('Dismissed'));
      list.refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const draft = async (a) => {
    try {
      const r = await api.patch(`/api/admin/anomalies/${a.id}`, { action: 'publish' });
      nav('/admin/updates', { state: { draft: r.draft } });
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  if (list.error && !list.data) return null;
  return (
    <section className="card stack-sm" aria-label={t('Needs attention')} aria-live="polite">
      <div className="card-head">
        <h2>{t('Needs attention')}</h2>
        <span className="small muted">{t('Suggestions from the system. You decide what students are told.')}</span>
      </div>
      {items.length === 0 ? (
        <p className="small muted">{t('Nothing unusual detected right now.')}</p>
      ) : (
        <ul className="stack-sm" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {items.map((a) => (
            <li key={a.id} className="row between" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
              <div>
                <div className="row" style={{ gap: 8 }}>
                  <span className={`badge ${SEV[a.severity][1]}`}>{t(SEV[a.severity][0])}</span>
                  {a.bus_number && <span className="bus-chip">{a.bus_number}</span>}
                  {a.route_code && <span className="badge">{a.route_code}</span>}
                  {a.simulated === 1 && <span className="badge warn">{t('Simulated bus')}</span>}
                </div>
                <div>{td(a.evidence)}</div>
                {a.simulated === 1 && (
                  <div className="small muted">
                    {t(
                      'Found on a bus driven by the Campus Simulator. A service update drafted from it would still reach real students.',
                    )}
                  </div>
                )}
                <div className="small muted">
                  {t('Detected {when}', {
                    when: ago(secondsSince(a.detected_at)),
                  })}
                  {' · '}
                  {fmtTime(a.detected_at)}
                </div>
              </div>
              <div className="row">
                <button className="btn sm secondary" onClick={() => dismiss(a)}>
                  {t('Dismiss')}
                </button>
                <button className="btn sm" onClick={() => draft(a)}>
                  {t('Draft service update')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
