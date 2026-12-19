import { useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty } from '../../components/ui';
import { fmtDateTime } from '../../format';
import { t } from '../../i18n';
import { POLL } from '../../constants';

const ST = {
  queued: ['Queued', ''],
  sent: ['Sent', 'live'],
  failed: ['Failed', 'crit'],
  skipped: ['Recorded only', 'warn'],
};

export default function Outbox() {
  useDocumentTitle('Email outbox');
  const [page, setPage] = useState(1);
  const list = usePoll(() => api.get(`/api/admin/outbox?page=${page}&limit=25`), POLL.ROUTINE, [page]);
  return (
    <>
      <PageHead title={t('Email outbox')}>{t('Emails the system sent or recorded for students.')}</PageHead>
      {list.data?.provider === 'outbox' && (
        <div className="alert warn" role="status">
          {t('EMAIL OUTBOX — no email provider (Brevo or SMTP) configured, nothing is actually sent')}
        </div>
      )}
      <Async state={list} empty={(d) => d.emails.length === 0}>
        {(d) => (
          <div className="stack">
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>{t('To')}</th>
                    <th>{t('Subject')}</th>
                    <th>{t('Status')}</th>
                    <th>{t('When')}</th>
                  </tr>
                </thead>
                <tbody>
                  {d.emails.map((m) => (
                    <tr key={m.id}>
                      <td>{m.to_email}</td>
                      <td>{m.subject}</td>
                      <td>
                        <span className={`badge ${ST[m.status][1]}`}>{t(ST[m.status][0])}</span>
                        {/* known reasons (e.g. "not sent: email provider not configured") are translated; provider errors show as-is */}
                        {m.error && <div className="small muted">{t(m.error)}</div>}
                      </td>
                      <td>{fmtDateTime(m.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row between">
              <button className="btn secondary sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                {t('Previous')}
              </button>
              <span className="small muted">
                {t('Page {n}', { n: page })} · {d.total}
              </span>
              <button
                className="btn secondary sm"
                disabled={page * d.limit >= d.total}
                onClick={() => setPage(page + 1)}
              >
                {t('Next')}
              </button>
            </div>
          </div>
        )}
      </Async>
      {list.data?.emails.length === 0 && (
        <Empty title={t('Nothing here')}>{t('No emails have been sent or recorded yet.')}</Empty>
      )}
    </>
  );
}
