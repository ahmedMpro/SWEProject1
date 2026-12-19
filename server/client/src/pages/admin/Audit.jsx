import { useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, Field, useDebounced } from '../../components/ui';
import Pager from '../../components/Pager';
import { t, td, dateLocale } from '../../i18n';
import { POLL } from '../../constants';

const PAGE = 25;
const EMPTY = { q: '', actor: '', entity: '', action: '', from: '', to: '', sort: '' };
const fmtTs = (iso) =>
  new Date(iso).toLocaleString(dateLocale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
/** "bus.update" -> "Bus · update" */
const nice = (a) => {
  const [e, ...rest] = String(a).split('.');
  return `${t(`audit.${e}`) === `audit.${e}` ? `${e.charAt(0).toUpperCase()}${e.slice(1)}` : t(`audit.${e}`)} · ${rest.length ? (t(`audit.${rest.join('.')}`) === `audit.${rest.join('.')}` ? rest.join('.') : t(`audit.${rest.join('.')}`)) : ''}`;
};
/** record type, e.g. "service_update" -> localized label */
const entityLabel = (x) => (t(`audit.${x}`) === `audit.${x}` ? String(x).replaceAll('_', ' ') : t(`audit.${x}`));

export default function Audit() {
  useDocumentTitle('Audit log');
  const [f, setF] = useState(EMPTY);
  const [offset, setOffset] = useState(0);
  const q = useDebounced(f.q.trim(), 300);
  const rangeBad = f.from && f.to && f.from > f.to;
  const qs = new URLSearchParams({ limit: PAGE, offset });
  for (const [k, v] of Object.entries({
    q,
    actor: f.actor,
    entity: f.entity,
    action: f.action,
    from: f.from,
    to: f.to,
    sort: f.sort,
  }))
    if (v) qs.set(k, v);
  const list = usePoll(
    (signal) => (rangeBad ? Promise.resolve(null) : api.get(`/api/admin/audit?${qs}`, signal)),
    POLL.ONCE,
    [qs.toString(), rangeBad],
  );
  const change = (patch) => {
    setF((x) => ({ ...x, ...patch }));
    setOffset(0);
  };
  const dirty = Object.values(f).some(Boolean);
  const d = list.data;
  const total = d?.total ?? 0;
  const actions = d?.actions ?? [];

  return (
    <>
      <PageHead
        title={t('Audit log')}
        actions={
          <button className="btn secondary" onClick={list.reload} disabled={list.loading}>
            {t('Refresh')}
          </button>
        }
      >
        {t(
          'A read-only record of every administrative change: who did what, to which record, and when. Entries cannot be edited or deleted.',
        )}
      </PageHead>
      <div className="card stack" role="search" aria-label={t('Audit log filters')}>
        <div className="form-grid">
          <Field label={t('Search')} id="au-q">
            <input
              id="au-q"
              type="search"
              className="input"
              value={f.q}
              maxLength={80}
              placeholder={t('Admin, action or details')}
              onChange={(e) => change({ q: e.target.value })}
            />
          </Field>
          <Field label={t('Administrator')} id="au-who">
            <select id="au-who" className="input" value={f.actor} onChange={(e) => change({ actor: e.target.value })}>
              <option value="">{t('All administrators')}</option>
              {(d?.actors ?? (f.actor ? [f.actor] : [])).map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('Record type')} id="au-e">
            <select id="au-e" className="input" value={f.entity} onChange={(e) => change({ entity: e.target.value })}>
              <option value="">{t('All records')}</option>
              {(d?.entities ?? (f.entity ? [f.entity] : [])).map((x) => (
                <option key={x} value={x}>
                  {entityLabel(x)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('Action')} id="au-a">
            <select id="au-a" className="input" value={f.action} onChange={(e) => change({ action: e.target.value })}>
              <option value="">{t('All actions')}</option>
              {(f.action && !actions.includes(f.action) ? [...actions, f.action] : actions).map((x) => (
                <option key={x} value={x}>
                  {nice(x)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('From')} id="au-f">
            <input
              id="au-f"
              type="date"
              className="input"
              value={f.from}
              onChange={(e) => change({ from: e.target.value })}
            />
          </Field>
          <Field
            label={t('To')}
            id="au-t"
            error={rangeBad ? t('The start date must be on or before the end date') : ''}
          >
            <input
              id="au-t"
              type="date"
              className="input"
              value={f.to}
              min={f.from || undefined}
              onChange={(e) => change({ to: e.target.value })}
              aria-invalid={rangeBad || undefined}
              aria-describedby={rangeBad ? 'au-t-err' : undefined}
            />
          </Field>
          <Field label={t('Sort')} id="au-s">
            <select id="au-s" className="input" value={f.sort} onChange={(e) => change({ sort: e.target.value })}>
              <option value="">{t('Newest first')}</option>
              <option value="oldest">{t('Oldest first')}</option>
            </select>
          </Field>
        </div>
        {dirty && (
          <div>
            <button
              className="btn sm ghost"
              onClick={() => {
                setF(EMPTY);
                setOffset(0);
              }}
            >
              {t('Clear filters')}
            </button>
          </div>
        )}
      </div>

      {!rangeBad && (
        <Async state={list} empty={(r) => r.total === 0 || r.entries.length === 0}>
          {(r) => (
            <div className="stack-sm">
              <div className="table-wrap">
                <table className="t">
                  <thead>
                    <tr>
                      <th>{t('When')}</th>
                      <th>{t('Administrator')}</th>
                      <th>{t('Action')}</th>
                      <th>{t('Record')}</th>
                      <th>{t('Details')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.entries.map((e) => (
                      <tr key={e.id}>
                        <td className="small" style={{ whiteSpace: 'nowrap' }}>
                          <time dateTime={e.ts}>{fmtTs(e.ts)}</time>
                        </td>
                        <td>{e.actor_name ?? <span className="muted">{t('system')}</span>}</td>
                        <td>
                          <span className="badge navy">{nice(e.action)}</span>
                        </td>
                        <td className="small">
                          {entityLabel(e.entity)}
                          {e.entity_id != null && <span className="mono muted"> #{e.entity_id}</span>}
                        </td>
                        <td className="small" style={{ overflowWrap: 'anywhere', minWidth: 160 }}>
                          {e.detail ?? <span className="muted">—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager
                total={r.total}
                limit={r.limit}
                offset={r.offset}
                onChange={setOffset}
                label={t('Audit log pages')}
              />
            </div>
          )}
        </Async>
      )}
      {d && total === 0 && !rangeBad && (
        <Empty title={dirty ? t('No entries match these filters') : t('No activity recorded yet')}>
          {dirty
            ? t('Try widening the dates or clearing a filter.')
            : t('Changes made in the administrator area appear here.')}
        </Empty>
      )}
      {d && total > 0 && d.entries.length === 0 && (
        <Empty title={t('No more entries')}>
          <button className="btn sm secondary" onClick={() => setOffset(0)}>
            {t('Back to the newest')}
          </button>
        </Empty>
      )}
    </>
  );
}
