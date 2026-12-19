import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, useToast } from '../../components/ui';
import FormModal from '../../components/FormModal';
import Pager from '../../components/Pager';
import { fmtTime, fmtDateTime } from '../../format';
import { t } from '../../i18n';
import { POLL } from '../../constants';

export const INCIDENT_KIND = {
  breakdown: 'Breakdown',
  accident: 'Accident',
  delay: 'Delay',
  overcrowding: 'Overcrowding',
  behaviour: 'Behaviour',
  safety: 'Safety',
  cleanliness: 'Cleanliness',
  other: 'Other',
};
export const INCIDENT_SEVERITY = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };
export const INCIDENT_STATUS = { open: 'Open', acknowledged: 'Acknowledged', resolved: 'Resolved' };
export const severityClass = (s) => ({ critical: 'crit', high: 'crit', medium: 'warn' })[s] ?? '';
const LIMIT = 20;

/** The supervisor's own incident reports, newest first, and the "New incident" form (pre-filled from ?bus=&trip=). */
export default function Incidents() {
  useDocumentTitle('Incidents');
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState('');
  const [offset, setOffset] = useState(0);
  const list = usePoll(
    () => api.get(`/api/supervisor/incidents?limit=${LIMIT}&offset=${offset}${status ? `&status=${status}` : ''}`),
    POLL.BACKGROUND,
    [offset, status],
  );
  const buses = usePoll(() => api.get('/api/supervisor/buses'), POLL.ONCE);
  const trips = usePoll(() => api.get('/api/supervisor/trips'), POLL.ONCE);
  const preBus = params.get('bus');
  const [form, setForm] = useState(
    preBus ? { bus_id: Number(preBus), trip_id: params.get('trip') ? Number(params.get('trip')) : '' } : null,
  );
  const close = () => {
    setForm(null);
    if (preBus) setParams({}, { replace: true });
  };

  const busOptions = (buses.data?.buses ?? []).map((b) => ({
    value: b.id,
    label: `${t('Bus {n}', { n: b.number })}${b.route ? ` · ${b.route.code}` : ''}`,
  }));
  const tripOptions = (v) =>
    (trips.data?.trips ?? [])
      .filter((x) => x.bus?.id === Number(v.bus_id))
      .map((x) => ({ value: x.id, label: `${fmtTime(x.scheduled_departure)} · ${x.route?.code ?? ''}` }));
  const fields = [
    { key: 'bus_id', label: t('Bus'), type: 'select-number', required: true, options: busOptions, clears: ['trip_id'] },
    {
      key: 'trip_id',
      label: t('Trip (optional)'),
      type: 'select-number',
      blank: t('Not about one trip'),
      options: tripOptions,
    },
    {
      key: 'kind',
      label: t('Type'),
      type: 'select',
      required: true,
      options: Object.entries(INCIDENT_KIND).map(([value, l]) => ({ value, label: t(l) })),
    },
    {
      key: 'severity',
      label: t('Severity'),
      type: 'select',
      required: true,
      noBlank: true,
      options: Object.entries(INCIDENT_SEVERITY).map(([value, l]) => ({ value, label: t(l) })),
      hint: t('High and critical alert the transport office at once.'),
    },
    { key: 'description', label: t('What happened?'), type: 'textarea', required: true, minLength: 3, max: 1000 },
  ];
  const save = async (v) => {
    const out = await api.post('/api/supervisor/incidents', { ...v, trip_id: v.trip_id || undefined });
    toast(out.notified ? t('Incident sent. The transport office was alerted.') : t('Incident saved'));
    setOffset(0);
    list.reload();
  };

  return (
    <>
      <PageHead
        title={t('Incidents')}
        actions={
          <button className="btn" onClick={() => setForm({})} disabled={!busOptions.length}>
            {t('New incident')}
          </button>
        }
      >
        {t('Report anything that went wrong on your buses. The transport office reviews every report.')}
      </PageHead>
      <div className="toolbar">
        <div className="seg" role="group" aria-label={t('Filter by status')}>
          {[
            ['', 'All'],
            ['open', 'Open'],
            ['acknowledged', 'Acknowledged'],
            ['resolved', 'Resolved'],
          ].map(([v, l]) => (
            <button
              key={v || 'all'}
              aria-pressed={status === v}
              onClick={() => {
                setStatus(v);
                setOffset(0);
              }}
            >
              {t(l)}
            </button>
          ))}
        </div>
      </div>
      <Async state={list}>
        {(d) =>
          d.incidents.length === 0 ? (
            <Empty title={t('No incidents')}>
              {t('Nothing reported yet. Use "New incident" when something happens.')}
            </Empty>
          ) : (
            <>
              <ul className="sup-manifest">
                {d.incidents.map((x) => (
                  <li key={x.id} className="sup-row">
                    <div className="who">
                      <b>
                        {t(INCIDENT_KIND[x.kind] ?? x.kind)} · {t('Bus {n}', { n: x.bus_number ?? '—' })}
                      </b>
                      <span className="small muted">
                        {fmtDateTime(x.created_at)}
                        {x.trip_departure ? ` · ${t('trip at {time}', { time: fmtTime(x.trip_departure) })}` : ''}
                      </span>
                      <p style={{ margin: '6px 0 0' }}>{x.description}</p>
                      {x.admin_note && (
                        <p className="small" style={{ margin: '6px 0 0' }}>
                          <b>{t('Transport office')}:</b> {x.admin_note}
                        </p>
                      )}
                    </div>
                    <span className={`badge ${severityClass(x.severity)}`}>{t(INCIDENT_SEVERITY[x.severity])}</span>
                    <span
                      className={`badge ${x.status === 'resolved' ? '' : x.status === 'acknowledged' ? 'sky' : 'warn'}`}
                    >
                      {t(INCIDENT_STATUS[x.status])}
                    </span>
                  </li>
                ))}
              </ul>
              <Pager total={d.total} limit={d.limit} offset={d.offset} onChange={setOffset} />
            </>
          )
        }
      </Async>
      {form && buses.data && (
        <FormModal
          title={t('New incident')}
          fields={fields}
          initial={{ severity: 'low', ...form }}
          submitLabel={t('Send report')}
          onSubmit={save}
          onClose={close}
        />
      )}
    </>
  );
}
