// M3 LF (admin): match lost reports with found ones, close and reopen them. Every action is audited on the server.
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, Field, Modal, useToast, useConfirm, useDebounced } from '../../components/ui';
import FormModal from '../../components/FormModal';
import Pager from '../../components/Pager';
import { fmtDateTime } from '../../format';
import { t } from '../../i18n';
import { POLL } from '../../constants';

export const LF_TYPE = { lost: 'Lost', found: 'Found' };
export const LF_STATUS = { open: 'Open', matched: 'Matched', closed: 'Closed' };
const STATUS_CLS = { open: 'warn', matched: 'sky', closed: '' };
const LIMIT = 20;

function MatchModal({ item, onDone, onClose }) {
  const other = item.type === 'lost' ? 'found' : 'lost';
  const cands = usePoll(
    (signal) => api.get(`/api/admin/lost-found?type=${other}&status=open&limit=100`, signal),
    POLL.ONCE,
  );
  const [withId, setWithId] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (!withId) {
      setErr(t('Choose the report to match with'));
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await api.post(`/api/admin/lost-found/${item.id}/match`, {
        with_id: Number(withId),
        admin_note: note.trim() || null,
      });
      onDone();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={t('Match report #{n}', { n: item.id })} onClose={() => !busy && onClose()}>
      <form className="stack" onSubmit={submit} noValidate>
        <p className="small muted">{item.description}</p>
        <Async state={cands} empty={(d) => d.items.length === 0}>
          {(d) => (
            <Field label={t(other === 'found' ? 'Found report' : 'Lost report')} id="lf-with">
              <select
                id="lf-with"
                className="input"
                value={withId}
                onChange={(e) => setWithId(e.target.value)}
                aria-required="true"
              >
                <option value="">{t('Choose…')}</option>
                {d.items.map((x) => (
                  <option key={x.id} value={x.id}>
                    #{x.id} · {x.description.slice(0, 60)}
                    {x.bus_number ? ` · ${t('Bus {n}', { n: x.bus_number })}` : ''}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </Async>
        {cands.data?.items.length === 0 && (
          <Empty title={t(other === 'found' ? 'No open found reports' : 'No open lost reports')}>
            {t('There is nothing open to match this report with yet.')}
          </Empty>
        )}
        <Field
          label={t('Note to the student')}
          id="lf-note"
          hint={t('Optional, up to 500 characters. The student who lost the item sees it.')}
        >
          <textarea
            id="lf-note"
            className="input"
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        {err && (
          <div className="alert error" role="alert">
            {err}
          </div>
        )}
        <div className="foot">
          <button type="button" className="btn secondary" onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </button>
          <button className="btn" disabled={busy || !cands.data?.items.length}>
            {busy ? t('Saving…') : t('Match')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default function LostFoundAdmin() {
  useDocumentTitle('Lost and found');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [type, setType] = useState('');
  const [status, setStatus] = useState('open');
  const [sort, setSort] = useState('newest');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 300);
  const [offset, setOffset] = useState(0);
  const [match, setMatch] = useState(null);
  const [closing, setClosing] = useState(null);
  const [noting, setNoting] = useState(null);
  useEffect(() => {
    setOffset(0);
  }, [type, status, sort, q]);
  const params = new URLSearchParams({
    limit: LIMIT,
    offset,
    sort,
    ...(type && { type }),
    ...(status && { status }),
    ...(q && { q }),
  });
  const list = usePoll((signal) => api.get(`/api/admin/lost-found?${params}`, signal), POLL.OVERVIEW, [
    params.toString(),
  ]);
  const done = (msg) => {
    toast(msg);
    list.reload();
  };
  const filtered = type || status !== 'open' || q || sort !== 'newest';

  return (
    <>
      <PageHead title={t('Lost and found')}>
        {t(
          'Items students reported as lost or found on the buses. Match a lost report with a found one, then close it once the item is returned.',
        )}
      </PageHead>
      <div className="card stack" role="search" aria-label={t('Filter')}>
        <div className="row">
          <div className="seg" role="group" aria-label={t('Type')}>
            {[
              ['', 'All'],
              ['lost', 'Lost'],
              ['found', 'Found'],
            ].map(([v, l]) => (
              <button key={l} aria-pressed={type === v} onClick={() => setType(v)}>
                {t(l)}
              </button>
            ))}
          </div>
          <div className="seg" role="group" aria-label={t('Status')}>
            {[
              ['open', 'Open'],
              ['matched', 'Matched'],
              ['closed', 'Closed'],
              ['', 'All'],
            ].map(([v, l]) => (
              <button key={l} aria-pressed={status === v} onClick={() => setStatus(v)}>
                {t(l)}
              </button>
            ))}
          </div>
        </div>
        <div className="form-grid">
          <Field label={t('Search')} id="lf-q">
            <input
              id="lf-q"
              className="input"
              type="search"
              value={search}
              maxLength={80}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('Description, student name or email')}
            />
          </Field>
          <Field label={t('Sort')} id="lf-sort">
            <select id="lf-sort" className="input" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="newest">{t('Newest first')}</option>
              <option value="oldest">{t('Oldest first')}</option>
              <option value="updated">{t('Recently updated')}</option>
            </select>
          </Field>
        </div>
        {filtered && (
          <div>
            <button
              className="btn sm ghost"
              onClick={() => {
                setType('');
                setStatus('open');
                setSort('newest');
                setSearch('');
              }}
            >
              {t('Reset filters')}
            </button>
          </div>
        )}
      </div>
      <Async state={list} empty={(d) => d.items.length === 0}>
        {(d) => (
          <div className="stack">
            {d.items.map((i) => (
              <article className="card" key={i.id} aria-labelledby={`lf-${i.id}`}>
                <div className="row between">
                  <div className="row" id={`lf-${i.id}`}>
                    <b>#{i.id}</b>
                    <span className={`badge ${i.type === 'lost' ? 'navy' : 'live'}`}>{t(LF_TYPE[i.type])}</span>
                    <span className={`badge ${STATUS_CLS[i.status]}`}>{t(LF_STATUS[i.status])}</span>
                    {i.bus_number && <span className="bus-chip">{i.bus_number}</span>}
                    {i.matched_with && <span className="small">{t('Matched with #{n}', { n: i.matched_with })}</span>}
                  </div>
                  <div className="row" style={{ gap: 8 }}>
                    {i.status === 'open' && (
                      <button className="btn sm" onClick={() => setMatch(i)}>
                        {t('Match')}
                      </button>
                    )}
                    {i.status !== 'closed' && (
                      <button className="btn sm secondary" onClick={() => setClosing(i)}>
                        {t('Close')}
                      </button>
                    )}
                    {i.status === 'matched' && (
                      <button
                        className="btn sm ghost"
                        onClick={() =>
                          confirm({
                            title: 'Undo this match?',
                            body: t('Both reports go back to open.'),
                            confirmLabel: 'Undo match',
                            danger: true,
                            onConfirm: async () => {
                              await api.patch(`/api/admin/lost-found/${i.id}`, { status: 'open' });
                              done(t('Match undone'));
                            },
                          })
                        }
                      >
                        {t('Undo match')}
                      </button>
                    )}
                    {i.status === 'closed' && (
                      <button
                        className="btn sm ghost"
                        onClick={() =>
                          confirm({
                            title: 'Reopen this report?',
                            body: t('It goes back to the open list.'),
                            confirmLabel: 'Reopen',
                            onConfirm: async () => {
                              await api.patch(`/api/admin/lost-found/${i.id}`, { status: 'open' });
                              done(t('Report reopened'));
                            },
                          })
                        }
                      >
                        {t('Reopen')}
                      </button>
                    )}
                    <button className="btn sm ghost" onClick={() => setNoting(i)}>
                      {t('Edit note')}
                    </button>
                  </div>
                </div>
                <p style={{ margin: '10px 0' }}>{i.description}</p>
                {i.has_attachment && (
                  <p>
                    <a href={`/api/admin/lost-found/${i.id}/attachment`} download>
                      {t('Download attachment')}
                    </a>
                  </p>
                )}
                {i.admin_note && (
                  <div className="alert info small">
                    <div>
                      <b>{t('Office note')}</b>
                      <br />
                      {i.admin_note}
                    </div>
                  </div>
                )}
                <div className="small muted">
                  {i.reporter_name} · {i.reporter_email} · {fmtDateTime(i.created_at)}
                  {i.trip_departure ? ` · ${t('Trip at {time}', { time: fmtDateTime(i.trip_departure) })}` : ''}
                </div>
              </article>
            ))}
            <Pager total={d.total} limit={d.limit} offset={d.offset} onChange={setOffset} />
          </div>
        )}
      </Async>
      {list.data?.items.length === 0 && <Empty title={t('Nothing here')}>{t('No reports match this filter.')}</Empty>}
      {match && (
        <MatchModal
          item={match}
          onClose={() => setMatch(null)}
          onDone={() => {
            setMatch(null);
            done(t('Reports matched, the student was told'));
          }}
        />
      )}
      {closing && (
        <FormModal
          title={t('Close report #{n}?', { n: closing.id })}
          submitLabel={t('Close report')}
          note={t('Close it when the item was returned or the case is over. You can reopen it later.')}
          fields={[
            {
              key: 'admin_note',
              label: t('Note to the student'),
              type: 'textarea',
              max: 500,
              hint: t('Optional, up to 500 characters.'),
            },
          ]}
          initial={{ admin_note: closing.admin_note ?? '' }}
          onSubmit={async (v) => {
            await api.patch(`/api/admin/lost-found/${closing.id}`, {
              status: 'closed',
              admin_note: v.admin_note || null,
            });
            done(t('Report closed'));
          }}
          onClose={() => setClosing(null)}
        />
      )}
      {noting && (
        <FormModal
          title={t('Edit note')}
          fields={[
            {
              key: 'admin_note',
              label: t('Note to the student'),
              type: 'textarea',
              max: 500,
              hint: t('Optional, up to 500 characters.'),
            },
          ]}
          initial={{ admin_note: noting.admin_note ?? '' }}
          onSubmit={async (v) => {
            await api.patch(`/api/admin/lost-found/${noting.id}`, { admin_note: v.admin_note || null });
            done(t('Note saved'));
          }}
          onClose={() => setNoting(null)}
        />
      )}
      {dialog}
    </>
  );
}
