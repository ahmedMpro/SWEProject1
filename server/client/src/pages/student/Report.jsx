import { useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Field, Empty, useToast } from '../../components/ui';
import { fmtDateTime } from '../../format';
import IssueThread from '../../components/IssueThread';
import { t } from '../../i18n';
import { POLL } from '../../constants';

const CATS = {
  bus: 'A bus',
  collection_point: 'A collection point',
  route: 'A route',
  service: 'The transport service',
  other: 'Something else',
};
const ST = { open: 'Open', in_review: 'Being reviewed', resolved: 'Resolved', dismissed: 'Closed' };

/** Badge text and colour. "Resolved" only appears once BOTH the transport team and the student have flagged the report. */
function stateOf(i) {
  if (i.status === 'resolved') return ['Resolved', 'sky'];
  if (i.status === 'dismissed') return ['Closed', ''];
  if (i.admin_resolved) return ['Waiting for your confirmation', 'warn'];
  if (i.student_resolved) return ['Waiting for the transport team to confirm', ''];
  return [ST[i.status], i.status === 'open' ? 'warn' : ''];
}

/** The reply box and the "it is fixed" button of one report; the report locks when both sides have flagged it. */
function Reply({ issue, onChanged }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (issue.status === 'resolved')
    return (
      <p className="small muted">
        {t(
          'You and the transport team both marked this as resolved, so the conversation is closed. Send a new report if the problem comes back.',
        )}
      </p>
    );
  if (issue.status === 'dismissed')
    return (
      <p className="small muted">
        {t('The transport team closed this report. Send a new report if the problem comes back.')}
      </p>
    );
  const act = async (fn, done) => {
    setErr('');
    setBusy(true);
    try {
      await fn();
      toast(done);
      onChanged();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const send = (e) => {
    e.preventDefault();
    if (!text.trim()) {
      setErr(t('Write a reply first.'));
      return;
    }
    act(async () => {
      await api.post(`/api/student/issues/${issue.id}/messages`, { body: text });
      setText('');
    }, t('Reply sent'));
  };
  const resolve = () =>
    act(
      () => api.post(`/api/student/issues/${issue.id}/resolve`),
      issue.admin_resolved ? t('Report resolved') : t('Marked as resolved'),
    );
  return (
    <div className="stack-sm">
      {issue.admin_resolved && (
        <div className="alert warn small" role="status">
          {t('The transport team marked this as resolved. Confirm if it is fixed, or reply if it is not.')}
        </div>
      )}
      {issue.student_resolved && !issue.admin_resolved && (
        <p className="small muted">
          {t('You marked this as resolved. It closes when the transport team confirms too. Replying reopens it.')}
        </p>
      )}
      <form className="stack-sm" onSubmit={send} noValidate>
        <Field label={t('Reply to the transport team')} id={`reply-${issue.id}`} error={err}>
          <textarea
            id={`reply-${issue.id}`}
            className="input"
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={500}
          />
        </Field>
        <div className="row">
          <button className="btn sm" disabled={busy}>
            {busy ? t('Sending…') : t('Send reply')}
          </button>
          {!issue.student_resolved && (
            <button type="button" className="btn sm secondary" disabled={busy} onClick={resolve}>
              {issue.admin_resolved ? t('Yes, it is fixed') : t('Mark as resolved')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

export default function Report() {
  useDocumentTitle('Report an issue');
  const toast = useToast();
  const cat = usePoll(() => api.get('/api/student/catalog'), POLL.ONCE);
  const live = usePoll(() => api.get('/api/student/live'), POLL.ONCE);
  const mine = usePoll(() => api.get('/api/student/issues'), POLL.OVERVIEW); // refreshed quietly, so the team's replies show up
  const [f, setF] = useState({ category: 'bus', bus_id: '', stop_id: '', route_id: '', description: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (f.description.trim().length < 10) {
      setErr(t('Please describe the problem in at least 10 characters.'));
      return;
    }
    setBusy(true);
    try {
      const { issue } = await api.post('/api/student/issues', {
        category: f.category,
        description: f.description,
        bus_id: f.bus_id ? Number(f.bus_id) : undefined,
        stop_id: f.stop_id ? Number(f.stop_id) : undefined,
        route_id: f.route_id ? Number(f.route_id) : undefined,
      });
      toast(t('Report sent to the transport team'));
      setF({ ...f, description: '' });
      // show the new report straight away, then confirm with the server quietly
      mine.mutate((d) => ({
        ...d,
        issues: [{ messages: [], ...issue }, ...d.issues.filter((x) => x.id !== issue.id)],
      }));
      mine.refresh();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  const buses = [...new Map((live.data?.trips ?? []).map((t) => [t.bus.id, t.bus])).values()];
  const stops = (cat.data?.routes ?? []).flatMap((r) =>
    r.stops.map((s) => ({ ...s, key: `${r.id}-${s.id}`, route: r.code })),
  );
  return (
    <>
      <PageHead title={t('Report an issue')}>
        {t(
          'Tell the transport team about a problem with a bus, collection point, route or the service. Administrators review every report.',
        )}
      </PageHead>
      <div className="split">
        <form className="card stack" onSubmit={submit} noValidate>
          <Field label={t('What is it about?')} id="cat">
            <select id="cat" className="input" value={f.category} onChange={set('category')}>
              {Object.entries(CATS).map(([k, v]) => (
                <option key={k} value={k}>
                  {t(v)}
                </option>
              ))}
            </select>
          </Field>
          {f.category === 'bus' && (
            <Field label={t('Which bus?')} id="bus">
              <select id="bus" className="input" value={f.bus_id} onChange={set('bus_id')}>
                <option value="">{t('Not sure / not listed')}</option>
                {buses.map((b) => (
                  <option key={b.id} value={b.id}>
                    {t('Bus {n}', { n: b.number })}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {f.category === 'collection_point' && (
            <Field label={t('Which collection point?')} id="stp">
              <select id="stp" className="input" value={f.stop_id} onChange={set('stop_id')}>
                <option value="">{t('Not sure')}</option>
                {stops.map((s) => (
                  <option key={s.key} value={s.id}>
                    {s.name} ({s.route})
                  </option>
                ))}
              </select>
            </Field>
          )}
          {f.category === 'route' && (
            <Field label={t('Which route?')} id="rt">
              <select id="rt" className="input" value={f.route_id} onChange={set('route_id')}>
                <option value="">{t('Not sure')}</option>
                {(cat.data?.routes ?? []).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} · {r.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field
            label={t('What happened?')}
            id="desc"
            error={err}
            hint={t('Include what you saw, where and roughly when.')}
          >
            <textarea
              id="desc"
              className="input"
              value={f.description}
              onChange={set('description')}
              maxLength={1000}
            />
          </Field>
          <button className="btn" disabled={busy}>
            {busy ? t('Sending…') : t('Send report')}
          </button>
        </form>
        <div className="stack">
          <h2>{t('My reports')}</h2>
          <Async state={mine} empty={(d) => d.issues.length === 0}>
            {(d) =>
              d.issues.map((i) => {
                const [label, cls] = stateOf(i);
                return (
                  <article className="card" key={i.id}>
                    <div className="row between">
                      <b>{t(CATS[i.category])}</b>
                      <span className={`badge ${cls}`}>{t(label)}</span>
                    </div>
                    <p style={{ margin: '8px 0' }}>{i.description}</p>
                    <div className="small muted">{fmtDateTime(i.created_at)}</div>
                    <IssueThread messages={i.messages} viewer="student" />
                    <Reply issue={i} onChanged={mine.refresh} />
                  </article>
                );
              })
            }
          </Async>
          {mine.data?.issues.length === 0 && <Empty title={t('No reports yet')} />}
        </div>
      </div>
    </>
  );
}
