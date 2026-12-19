import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, useToast, useConfirm } from '../../components/ui';
import FormModal from '../../components/FormModal';
import Pager from '../../components/Pager';
import { useServerList, SearchSort } from '../../components/ListTools';
import { fmtDateTime, UPDATE_KIND, updateKindLabel } from '../../format';
import { t } from '../../i18n';
import { POLL } from '../../constants';

export default function Updates() {
  useDocumentTitle('Service updates');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [active, setActive] = useState('');
  const [kind, setKind] = useState('');
  const list = useServerList('/api/admin/updates', {
    filters: { active, kind },
    defaultSort: 'active',
    ms: POLL.STATUS,
  });
  const ups = list.state;
  const routes = usePoll(() => api.get('/api/admin/routes'), POLL.ONCE);
  const buses = usePoll(() => api.get('/api/admin/buses'), POLL.ONCE);
  const draft = useLocation().state?.draft ?? null;
  const [add, setAdd] = useState(Boolean(draft));
  return (
    <>
      <PageHead
        title={t('Delays & service updates')}
        actions={
          <button className="btn" onClick={() => setAdd(true)}>
            {t('New update')}
          </button>
        }
      >
        {t(
          'Tell students about delays, route changes, cancellations, breakdowns or temporary changes. Updates are sent to the affected route (or everyone) and show on their dashboard until resolved.',
        )}
      </PageHead>
      <div className="alert info small">
        <div>
          {t('Posting an update informs students. To actually delay or cancel a specific trip, use')}{' '}
          <b>{t('Schedules & trips')}</b>
          {t(', which also notifies students and frees reserved seats.')}
        </div>
      </div>
      {dialog}
      {draft?.ai && (
        <div className="alert info small" role="note">
          <div>
            {t(
              'The wording of this draft was written by AI from what the monitoring system found. Check it before you send it.',
            )}
          </div>
        </div>
      )}
      <SearchSort
        id="up"
        list={list}
        placeholder={t('Headline or message')}
        sorts={[
          ['active', 'Active first'],
          ['newest', 'Newest first'],
          ['oldest', 'Oldest first'],
        ]}
      >
        <div className="seg" role="group" aria-label={t('Filter by status')}>
          {[
            ['', 'All'],
            ['1', 'Active'],
            ['0', 'Resolved'],
          ].map(([v, l]) => (
            <button key={l} aria-pressed={active === v} onClick={() => setActive(v)}>
              {t(l)}
            </button>
          ))}
        </div>
        <label className="tb-filter">
          {t('Type')}
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">{t('All')}</option>
            {Object.entries(UPDATE_KIND).map(([v, l]) => (
              <option key={v} value={v}>
                {t(l)}
              </option>
            ))}
          </select>
        </label>
      </SearchSort>
      <Async state={ups} empty={(d) => d.updates.length === 0}>
        {(d) => (
          <div className="stack">
            {d.updates.map((u) => (
              <article key={u.id} className="card" style={!u.active ? { opacity: 0.7 } : undefined}>
                <div className="row between">
                  <div className="row">
                    <span className={`badge ${u.active ? 'warn' : ''}`}>{updateKindLabel(u.kind)}</span>
                    <h3>{u.title}</h3>
                  </div>
                  {u.active ? (
                    <button
                      className="btn sm secondary"
                      onClick={() =>
                        confirm({
                          title: t('Mark as resolved?'),
                          body: t('Students are notified that this issue is resolved and the banner is removed.'),
                          confirmLabel: t('Resolve'),
                          onConfirm: async () => {
                            try {
                              await api.patch(`/api/admin/updates/${u.id}/resolve`);
                              toast(t('Update resolved'));
                              ups.reload();
                            } catch (e) {
                              toast(e.message, 'error');
                            }
                          },
                        })
                      }
                    >
                      {t('Resolve')}
                    </button>
                  ) : (
                    <span className="badge">{t('Resolved')}</span>
                  )}
                </div>
                <p style={{ margin: '8px 0' }}>{u.message}</p>
                <div className="small muted">
                  {u.route_code ? t('Route {code}', { code: u.route_code }) : t('All routes')}
                  {u.bus_number ? ` · ${t('Bus {n}', { n: u.bus_number })}` : ''}
                  {u.delay_minutes != null ? ` · ${t('{n} min', { n: u.delay_minutes })}` : ''}
                  {' · '}
                  {fmtDateTime(u.created_at)} · {u.author ?? t('system')}
                </div>
              </article>
            ))}
            <Pager total={d.total} limit={d.limit} offset={d.offset} onChange={list.setOffset} />
          </div>
        )}
      </Async>
      {ups.data?.updates.length === 0 &&
        (list.filtered || active || kind ? (
          <Empty title={t('No updates match')}>{t('Change the search or the filter.')}</Empty>
        ) : (
          <Empty title={t('No service updates yet')} />
        ))}
      {add && (
        <FormModal
          title={t('New service update')}
          submitLabel={t('Send to students')}
          fields={[
            {
              key: 'kind',
              label: t('Type'),
              type: 'select',
              noBlank: true,
              options: Object.entries(UPDATE_KIND).map(([value, label]) => ({ value, label: t(label) })),
            },
            {
              key: 'route_id',
              label: t('Affects route'),
              type: 'select-number',
              blank: t('All routes'),
              options: (routes.data?.routes ?? []).map((r) => ({ value: r.id, label: `${r.code} · ${r.name}` })),
            },
            {
              key: 'bus_id',
              label: t('Bus (optional)'),
              type: 'select-number',
              options: (buses.data?.buses ?? []).map((b) => ({ value: b.id, label: t('Bus {n}', { n: b.number }) })),
            },
            {
              key: 'delay_minutes',
              label: t('Delay in minutes (optional)'),
              type: 'number',
              int: true,
              min: 0,
              max: 240,
              hint: t('0 to 240'),
            },
            { key: 'title', label: t('Headline'), required: true, minLength: 3, max: 100, wide: true },
            {
              key: 'message',
              label: t('Message to students'),
              type: 'textarea',
              required: true,
              minLength: 5,
              max: 500,
              hint: t('Up to 500 characters'),
            },
          ]}
          initial={
            draft
              ? { kind: draft.kind, route_id: draft.route_id ?? '', title: draft.title, message: draft.body }
              : { kind: 'delay' }
          }
          onSubmit={async (v) => {
            const r = await api.post('/api/admin/updates', v);
            toast(t('Update sent to {n} student(s)', { n: r.notified }));
            ups.reload();
          }}
          onClose={() => setAdd(false)}
        />
      )}
    </>
  );
}
