import { useState } from 'react';
import { api } from '../../api';
import { useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, useToast } from '../../components/ui';
import FormModal from '../../components/FormModal';
import Pager from '../../components/Pager';
import { useServerList, SearchSort } from '../../components/ListTools';
import { fmtDateTime, fmtTime } from '../../format';
import { t } from '../../i18n';
import { INCIDENT_KIND, INCIDENT_SEVERITY, INCIDENT_STATUS, severityClass } from '../supervisor/Incidents';
import { POLL } from '../../constants';
import { StatusFilter } from '../../components/OfficeAccounts';

const INCIDENT_FILTERS = [
  ['unresolved', 'Not resolved'],
  ['open', 'Open'],
  ['acknowledged', 'Acknowledged'],
  ['resolved', 'Resolved'],
  ['all', 'All'],
];

/** Field incidents logged by bus supervisors: open → acknowledged → resolved. The supervisor is told at each step. */
export default function SupervisorIncidents() {
  useDocumentTitle('Field incidents');
  const toast = useToast();
  const [status, setStatus] = useState('unresolved');
  const [severity, setSeverity] = useState('');
  const list = useServerList('/api/admin/incidents', {
    filters: { status: status === 'all' ? '' : status, severity },
    defaultSort: 'priority',
    ms: POLL.OVERVIEW,
  });
  const [review, setReview] = useState(null);

  const set = (x, next) => async () => {
    try {
      await api.patch(`/api/admin/incidents/${x.id}`, { status: next });
      toast(next === 'resolved' ? t('Incident resolved') : t('Incident acknowledged'));
      list.state.reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const fields = [
    {
      key: 'status',
      label: t('Status'),
      type: 'select',
      blank: t('Keep the current status'),
      options: [
        { value: 'acknowledged', label: t('Acknowledged') },
        { value: 'resolved', label: t('Resolved') },
      ],
    },
    { key: 'admin_note', label: t('Reply to the supervisor'), type: 'textarea', max: 500 },
  ];
  const saveReview = async (v) => {
    await api.patch(`/api/admin/incidents/${review.id}`, {
      ...(v.status ? { status: v.status } : {}),
      admin_note: v.admin_note || null,
    });
    toast(t('Incident updated'));
    list.state.reload();
  };

  return (
    <>
      <PageHead title={t('Field incidents')}>
        {t('Problems reported by bus supervisors. High and critical ones also alert every administrator.')}
      </PageHead>
      <SearchSort
        id="inc"
        list={list}
        placeholder={t('Description, supervisor or bus')}
        sorts={[
          ['priority', 'Priority'],
          ['newest', 'Newest first'],
          ['oldest', 'Oldest first'],
        ]}
      >
        <StatusFilter status={status} setStatus={setStatus} options={INCIDENT_FILTERS} />
        <label className="tb-filter">
          {t('Severity')}
          <select className="input" value={severity} onChange={(e) => setSeverity(e.target.value)}>
            <option value="">{t('All')}</option>
            {Object.entries(INCIDENT_SEVERITY).map(([v, l]) => (
              <option key={v} value={v}>
                {t(l)}
              </option>
            ))}
          </select>
        </label>
      </SearchSort>
      <Async state={list.state}>
        {(d) =>
          d.incidents.length === 0 ? (
            <Empty title={t('No incidents')}>{t('Nothing matches this filter.')}</Empty>
          ) : (
            <>
              <div className="table-wrap">
                <table className="t t-cards">
                  <thead>
                    <tr>
                      <th>{t('Reported')}</th>
                      <th>{t('Bus')}</th>
                      <th>{t('Type')}</th>
                      <th>{t('Severity')}</th>
                      <th>{t('Description')}</th>
                      <th>{t('Status')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {d.incidents.map((x) => (
                      <tr key={x.id}>
                        <td data-label={t('Reported')}>
                          <span>
                            {fmtDateTime(x.created_at)}
                            <br />
                            <span className="small muted">{x.supervisor_name}</span>
                          </span>
                        </td>
                        <td data-label={t('Bus')}>
                          {x.bus_number ?? '—'}
                          {x.trip_departure ? (
                            <span className="small muted"> · {fmtTime(x.trip_departure)}</span>
                          ) : null}
                        </td>
                        <td data-label={t('Type')}>{t(INCIDENT_KIND[x.kind] ?? x.kind)}</td>
                        <td data-label={t('Severity')}>
                          <span className={`badge ${severityClass(x.severity)}`}>
                            {t(INCIDENT_SEVERITY[x.severity])}
                          </span>
                        </td>
                        <td data-label={t('Description')}>
                          <span>
                            {x.description}
                            {x.admin_note && (
                              <>
                                <br />
                                <span className="small muted">
                                  {t('Reply')}: {x.admin_note}
                                </span>
                              </>
                            )}
                          </span>
                        </td>
                        <td data-label={t('Status')}>{t(INCIDENT_STATUS[x.status])}</td>
                        <td className="actions">
                          {x.status === 'open' && (
                            <button className="btn sm secondary" onClick={set(x, 'acknowledged')}>
                              {t('Acknowledge')}
                            </button>
                          )}
                          {x.status !== 'resolved' && (
                            <button className="btn sm" onClick={set(x, 'resolved')}>
                              {t('Resolve')}
                            </button>
                          )}
                          <button className="btn sm secondary" onClick={() => setReview(x)}>
                            {t('Reply')}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager total={d.total} limit={d.limit} offset={d.offset} onChange={list.setOffset} />
            </>
          )
        }
      </Async>
      {review && (
        <FormModal
          title={t('Incident #{n}', { n: review.id })}
          fields={review.status === 'resolved' ? fields.slice(1) : fields}
          initial={{ admin_note: review.admin_note ?? '' }}
          onSubmit={saveReview}
          onClose={() => setReview(null)}
          note={review.description}
        />
      )}
    </>
  );
}
