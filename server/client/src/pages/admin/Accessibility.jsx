import { useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, Field, useToast, useConfirm } from '../../components/ui';
import { FLAG_KEYS, refreshAccessibility } from '../../components/AccessibilityBadges';
import { t } from '../../i18n';
import { POLL } from '../../constants';

const FLAG_LABEL = { ramp: 'Ramp', priority_seats: 'Priority seats', step_free: 'Step-free access' };
const toSel = (v) => (v === true ? 'yes' : v === false ? 'no' : 'unknown');
const fromSel = (s) => (s === 'yes' ? true : s === 'no' ? false : null);

function Row({ item, kind, onSaved }) {
  const toast = useToast();
  const [ask, dialog] = useConfirm();
  const idKey = kind === 'buses' ? 'bus_id' : 'stop_id';
  const id = item[idKey];
  const base = { ...Object.fromEntries(FLAG_KEYS.map((k) => [k, toSel(item[k])])), note: item.note ?? '' };
  const [v, setV] = useState(base);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(v) !== JSON.stringify(base);
  const uid = `${kind}-${id}`;
  const save = async () => {
    setBusy(true);
    try {
      await api.put(`/api/accessibility/${kind}/${id}`, {
        ...Object.fromEntries(FLAG_KEYS.map((k) => [k, fromSel(v[k])])),
        note: v.note.trim() || null,
      });
      toast(t('Accessibility information saved'));
      refreshAccessibility();
      onSaved();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const clear = () =>
    ask({
      title: 'Reset to not recorded?',
      body: t('All yes/no answers and the note for this item will be removed. Students will see "not recorded".'),
      confirmLabel: 'Reset',
      danger: true,
      onConfirm: async () => {
        try {
          await api.del(`/api/accessibility/${kind}/${id}`);
          toast(t('Reset to not recorded'));
          refreshAccessibility();
          onSaved();
        } catch (e) {
          toast(e.message, 'error');
        }
      },
    });
  return (
    <article className="card acc-row">
      <div className="row between">
        <h2>{kind === 'buses' ? `${t('Bus')} ${item.number}` : item.name}</h2>
        {!item.recorded && <span className="badge acc-unknown">{t('Not recorded')}</span>}
      </div>
      <div className="form-grid">
        {FLAG_KEYS.map((k) => (
          <Field key={k} label={t(FLAG_LABEL[k])} id={`${uid}-${k}`}>
            <select
              id={`${uid}-${k}`}
              className="input"
              value={v[k]}
              onChange={(e) => setV({ ...v, [k]: e.target.value })}
            >
              <option value="unknown">{t('Not recorded')}</option>
              <option value="yes">{t('Yes')}</option>
              <option value="no">{t('No')}</option>
            </select>
          </Field>
        ))}
        <Field label={t('Note')} id={`${uid}-note`} hint={t('Optional, up to 300 characters.')}>
          <input
            id={`${uid}-note`}
            className="input"
            maxLength={300}
            value={v.note}
            onChange={(e) => setV({ ...v, note: e.target.value })}
          />
        </Field>
      </div>
      <div className="row">
        <button className="btn sm" disabled={busy || !dirty} onClick={save}>
          {busy ? t('Working…') : t('Save')}
        </button>
        {item.recorded && (
          <button className="btn sm secondary" disabled={busy} onClick={clear}>
            {t('Reset to not recorded')}
          </button>
        )}
      </div>
      {dialog}
    </article>
  );
}

export default function Accessibility() {
  useDocumentTitle('Accessibility');
  const [tab, setTab] = useState('buses');
  const [q, setQ] = useState('');
  const list = usePoll(() => api.get('/api/accessibility'), POLL.ONCE);
  const rows = (d) =>
    d[tab].filter(
      (x) => !q.trim() || `${x.number ?? ''} ${x.name ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()),
    );
  return (
    <>
      <PageHead title={t('Accessibility information')}>
        {t(
          'What each bus and collection point offers. Students see this on the routes and tracking screens. Leave an answer as "Not recorded" until you have checked it: it is never shown as "No".',
        )}
      </PageHead>
      <div className="row">
        <div className="seg" role="group" aria-label={t('Show')}>
          <button aria-pressed={tab === 'buses'} onClick={() => setTab('buses')}>
            {t('Buses')}
          </button>
          <button aria-pressed={tab === 'stops'} onClick={() => setTab('stops')}>
            {t('Collection points')}
          </button>
        </div>
        <div className="field" style={{ margin: 0 }}>
          <label htmlFor="acc-q" className="sr-only">
            {t('Search')}
          </label>
          <input
            id="acc-q"
            className="input"
            type="search"
            placeholder={t('Search')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
      </div>
      <Async state={list} empty={(d) => rows(d).length === 0}>
        {(d) => (
          <div className="stack">
            {rows(d).map((x) => (
              <Row key={`${tab}-${x.bus_id ?? x.stop_id}-${x.updated_at}`} item={x} kind={tab} onSaved={list.refresh} />
            ))}
          </div>
        )}
      </Async>
      {list.data && rows(list.data).length === 0 && <Empty title={t('Nothing here')}>{t('No items match.')}</Empty>}
    </>
  );
}
