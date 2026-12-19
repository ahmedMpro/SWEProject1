import { api } from '../api';
import { usePoll } from '../hooks';
import { Async } from './ui';
import { t } from '../i18n';
import { POLL } from '../constants';

/** Does the learned ETA beat plain GPS? Mean absolute error in minutes over the last 14 days. Never shows zeros for missing data. */
export default function EtaAccuracy() {
  const acc = usePoll(() => api.get('/api/admin/eta-accuracy'), POLL.ONCE);
  return (
    <section className="stack-sm">
      <h2>{t('ETA accuracy')}</h2>
      <Async state={acc}>
        {(d) =>
          d.routes.length === 0 ? (
            <div className="empty">{t('Not enough completed trips yet')}</div>
          ) : (
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>{t('Route')}</th>
                    <th>{t('Samples')}</th>
                    <th>{t('GPS-only error (min)')}</th>
                    <th>{t('Predicted error (min)')}</th>
                    <th>{t('Improvement')}</th>
                  </tr>
                </thead>
                <tbody>
                  {d.routes.map((r) => (
                    <tr key={r.route_id}>
                      <td>
                        <b>{r.code}</b> {r.name}
                      </td>
                      <td>{r.samples}</td>
                      <td>{r.gps_only_error_min ?? '—'}</td>
                      <td>{r.predicted_error_min ?? '—'}</td>
                      <td>{r.improvement_pct == null ? '—' : `${r.improvement_pct}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Async>
      <p className="small muted">
        {t(
          'Only samples that have both a GPS-only and a predicted ETA are compared. Simulated history is labelled where it is used.',
        )}
      </p>
    </section>
  );
}
