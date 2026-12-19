import { useState } from 'react';
import { api } from '../../api';
import { useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, useToast } from '../../components/ui';
import FormModal from '../../components/FormModal';
import Pager from '../../components/Pager';
import IssueThread from '../../components/IssueThread';
import { useServerList, SearchSort } from '../../components/ListTools';
import { fmtDateTime } from '../../format';
import { t } from '../../i18n';
import { POLL } from '../../constants';

const CAT = { bus: 'Bus', collection_point: 'Collection point', route: 'Route', service: 'Service', other: 'Other' };
const ST = { open: 'Open', in_review: 'In review', resolved: 'Resolved', dismissed: 'Dismissed' };

/** Who the report is waiting on, from the server's derived `waiting_for` (null when nobody in particular). */
function waitLabel(i) {
  if (i.waiting_for === 'student') return 'Waiting for the student to confirm';
  if (i.waiting_for !== 'admin') return null;
  return i.student_resolved ? 'Student says it is fixed' : 'Student replied';
}

export default function Issues() {
  useDocumentTitle('Student issues');
  const toast = useToast();
  const [status, setStatus] = useState('open');
  const [category, setCategory] = useState('');
  const paged = useServerList('/api/admin/issues', {
    filters: { status: status === 'all' ? '' : status, category },
    defaultSort: 'priority',
    ms: POLL.STATUS,
  });
  const list = paged.state;
  const [edit, setEdit] = useState(null);
  return (
    <>
      <PageHead title={t('Student issue reports')}>
        {t(
          'Problems reported by students about buses, collection points, routes and the service. Your reply is sent back to the student.',
        )}
      </PageHead>
      <SearchSort
        id="iss"
        list={paged}
        placeholder={t('Description, student name or email')}
        sorts={[
          ['priority', 'Open first'],
          ['newest', 'Newest first'],
          ['oldest', 'Oldest first'],
        ]}
      >
        <div className="seg" role="group" aria-label={t('Filter')}>
          {['open', 'in_review', 'resolved', 'dismissed', 'all'].map((s) => (
            <button key={s} aria-pressed={status === s} onClick={() => setStatus(s)}>
              {s === 'all' ? t('All') : t(ST[s])}
            </button>
          ))}
        </div>
        <label className="tb-filter">
          {t('Category')}
          <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">{t('All')}</option>
            {Object.entries(CAT).map(([v, l]) => (
              <option key={v} value={v}>
                {t(l)}
              </option>
            ))}
          </select>
        </label>
      </SearchSort>
      <Async state={list} empty={(d) => d.issues.length === 0}>
        {(d) => (
          <div className="stack">
            {d.issues.map((i) => (
              <article className="card" key={i.id}>
                <div className="row between">
                  <div className="row">
                    <span className="badge navy">{t(CAT[i.category])}</span>
                    <span className={`badge ${i.status === 'open' ? 'warn' : ''}`}>{t(ST[i.status])}</span>
                    {waitLabel(i) && <span className="badge warn">{t(waitLabel(i))}</span>}
                    {i.bus_number && <span className="bus-chip">{i.bus_number}</span>}
                    {i.stop_name && <span className="badge">{i.stop_name}</span>}
                    {i.route_code && <span className="badge">{i.route_code}</span>}
                  </div>
                  <button className="btn sm" onClick={() => setEdit(i)}>
                    {t('Review')}
                  </button>
                </div>
                <p style={{ margin: '10px 0' }}>{i.description}</p>
                <div className="small muted">
                  {i.student_name} · {i.student_email} · {fmtDateTime(i.created_at)}
                </div>
                <IssueThread messages={i.messages} viewer="admin" studentName={i.student_name} />
              </article>
            ))}
            <Pager total={d.total} limit={d.limit} offset={d.offset} onChange={paged.setOffset} />
          </div>
        )}
      </Async>
      {list.data?.issues.length === 0 && <Empty title={t('Nothing here')}>{t('No reports match this filter.')}</Empty>}
      {edit && (
        <FormModal
          title={t('Review report')}
          fields={[
            {
              key: 'status',
              label: t('Status'),
              type: 'select',
              noBlank: true,
              hint: t(
                'Resolved closes the report only after the student confirms it too. Until then the student can keep replying.',
              ),
              options: Object.entries(ST).map(([value, label]) => ({ value, label: t(label) })),
            },
            {
              key: 'admin_note',
              label: t('Reply to the student'),
              type: 'textarea',
              max: 500,
              hint: t('Optional, up to 500 characters. Added to the conversation and sent to the student.'),
            },
          ]}
          initial={{ status: edit.admin_resolved ? 'resolved' : edit.status, admin_note: '' }}
          onSubmit={async (v) => {
            await api.patch(`/api/admin/issues/${edit.id}`, v);
            toast(t('Report updated, student notified'));
            list.reload();
          }}
          onClose={() => setEdit(null)}
        />
      )}
    </>
  );
}
