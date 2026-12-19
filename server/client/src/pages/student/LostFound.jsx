// M3 LF (student): report an item lost or found on a bus, and follow your own reports.
import { useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, Field, useToast, useConfirm } from '../../components/ui';
import { fmtDateTime } from '../../format';
import { t } from '../../i18n';
import { POLL, MAX_UPLOAD_BYTES } from '../../constants';
import { readFileAsBase64 } from '../../files';

const MAX_ATTACHMENT = MAX_UPLOAD_BYTES;
const ATTACHMENT_TYPES = ['image/png', 'image/jpeg', 'application/pdf'];

const STATUS = {
  open: { label: 'Waiting for the office', cls: 'warn' },
  matched: { label: 'Possible match: visit the transport office', cls: 'sky' },
  closed: { label: 'Closed', cls: '' },
};
const EMPTY = { type: 'lost', description: '', bus_id: '', trip_id: '' };

export default function LostFound() {
  useDocumentTitle('Lost and found');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const opts = usePoll((signal) => api.get('/api/student/lost-found/options', signal), POLL.ONCE);
  const mine = usePoll((signal) => api.get('/api/student/lost-found', signal), POLL.BACKGROUND);
  const [f, setF] = useState(EMPTY);
  const [attachment, setAttachment] = useState(null);
  const [err, setErr] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    const d = f.description.trim();
    const errs =
      d.length < 5
        ? { description: t('Describe the item in at least 5 characters') }
        : d.length > 500
          ? { description: t('{label} must be at most {n} characters', { label: t('Description'), n: 500 }) }
          : {};
    setErr(errs);
    if (errs.description) {
      document.getElementById('lf-desc')?.focus();
      return;
    }
    setBusy(true);
    try {
      await api.post('/api/student/lost-found', {
        type: f.type,
        description: d,
        bus_id: f.bus_id ? Number(f.bus_id) : null,
        trip_id: f.trip_id ? Number(f.trip_id) : null,
        ...(attachment
          ? { attachment_media_type: attachment.type, attachment_base64: await readFileAsBase64(attachment) }
          : {}),
      });
      setF(EMPTY);
      setAttachment(null);
      toast(t('Report sent to the transport office'));
      mine.reload();
    } catch (e2) {
      setErr({ form: e2.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title={t('Lost and found')}>
        {t(
          'Lost something on a bus, or found something? Tell the transport office here. You will see their reply on this page.',
        )}
      </PageHead>
      <form className="card stack" onSubmit={submit} noValidate aria-labelledby="lf-new">
        <h2 id="lf-new">{t('New report')}</h2>
        <fieldset className="seg" style={{ border: 0 }}>
          <legend className="sr-only">{t('Type')}</legend>
          {[
            ['lost', 'I lost something'],
            ['found', 'I found something'],
          ].map(([v, l]) => (
            <label key={v} className="check" style={{ paddingInline: 14, minBlockSize: 42 }}>
              <input type="radio" name="lf-type" value={v} checked={f.type === v} onChange={set('type')} /> {t(l)}
            </label>
          ))}
        </fieldset>
        <Field
          label={`${t('Description')} *`}
          id="lf-desc"
          error={err.description}
          hint={t('What it is, colour, where you sat. Do not include passwords or card numbers.')}
        >
          <textarea
            id="lf-desc"
            className="input"
            value={f.description}
            onChange={set('description')}
            maxLength={500}
            aria-required="true"
            aria-invalid={err.description ? true : undefined}
            aria-describedby={err.description ? 'lf-desc-err' : undefined}
          />
        </Field>
        <Field
          label={t('Photo or PDF (optional)')}
          id="lf-attachment"
          error={err.attachment}
          hint={t('Attach a PNG, JPEG or PDF, up to 5 MB.')}
        >
          <input
            id="lf-attachment"
            className="input"
            type="file"
            accept="image/png,image/jpeg,application/pdf"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              e.target.value = '';
              if (!file) return;
              if (!ATTACHMENT_TYPES.includes(file.type)) {
                setAttachment(null);
                setErr({ attachment: t('Choose a PNG, JPEG or PDF file.') });
                return;
              }
              if (file.size > MAX_ATTACHMENT) {
                setAttachment(null);
                setErr({ attachment: t('The file is larger than 5 MB.') });
                return;
              }
              setErr({});
              setAttachment(file);
            }}
            aria-invalid={err.attachment ? true : undefined}
          />
          {attachment && (
            <div className="row">
              <span className="small">{attachment.name}</span>
              <button type="button" className="btn sm ghost" onClick={() => setAttachment(null)}>
                {t('Remove attachment')}
              </button>
            </div>
          )}
        </Field>
        <Async state={opts}>
          {(o) => (
            <div className="form-grid">
              <Field
                label={t('Trip (optional)')}
                id="lf-trip"
                hint={
                  o.trips.length ? t('Your trips from the last 14 days.') : t('No trips of yours in the last 14 days.')
                }
              >
                <select
                  id="lf-trip"
                  className="input"
                  value={f.trip_id}
                  onChange={(e) => {
                    const tr = o.trips.find((x) => String(x.id) === e.target.value);
                    setF({ ...f, trip_id: e.target.value, bus_id: tr ? String(tr.bus_id) : f.bus_id });
                  }}
                >
                  <option value="">{t('— none —')}</option>
                  {o.trips.map((x) => (
                    <option key={x.id} value={x.id}>
                      {fmtDateTime(x.scheduled_departure)} · {x.route_code} · {t('Bus {n}', { n: x.bus_number })}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t('Bus (optional)')} id="lf-bus">
                <select id="lf-bus" className="input" value={f.bus_id} disabled={!!f.trip_id} onChange={set('bus_id')}>
                  <option value="">{t('I do not know')}</option>
                  {o.buses.map((b) => (
                    <option key={b.id} value={b.id}>
                      {t('Bus {n}', { n: b.number })}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
        </Async>
        {err.form && (
          <div className="alert error" role="alert">
            {err.form}
          </div>
        )}
        <div>
          <button className="btn" disabled={busy}>
            {busy ? t('Sending…') : t('Send report')}
          </button>
        </div>
      </form>

      <section className="stack-sm" aria-labelledby="lf-mine">
        <h2 id="lf-mine">{t('My reports')}</h2>
        <Async state={mine} empty={(d) => d.items.length === 0}>
          {(d) => (
            <div className="stack">
              {d.items.map((i) => {
                const st = STATUS[i.status];
                return (
                  <article className="card" key={i.id}>
                    <div className="row between">
                      <div className="row">
                        <span className={`badge ${i.type === 'lost' ? 'navy' : 'live'}`}>
                          {t(i.type === 'lost' ? 'Lost' : 'Found')}
                        </span>
                        <span className={`badge ${st.cls}`}>{t(st.label)}</span>
                        {i.bus_number && <span className="bus-chip">{i.bus_number}</span>}
                      </div>
                      {i.status !== 'closed' && (
                        <button
                          className="btn sm ghost"
                          onClick={() =>
                            confirm({
                              title: 'Close this report?',
                              body: t('Close it if you got the item back or no longer need help.'),
                              confirmLabel: 'Close report',
                              onConfirm: async () => {
                                await api.patch(`/api/student/lost-found/${i.id}/close`);
                                toast(t('Report closed'));
                                mine.reload();
                              },
                            })
                          }
                        >
                          {t('Close report')}
                        </button>
                      )}
                    </div>
                    <p style={{ margin: '10px 0' }}>{i.description}</p>
                    {i.has_attachment && (
                      <p>
                        <a href={`/api/student/lost-found/${i.id}/attachment`} download>
                          {t('Download attachment')}
                        </a>
                      </p>
                    )}
                    {i.admin_note && (
                      <div className="alert info small">
                        <div>
                          <b>{t('Transport office')}</b>
                          <br />
                          {i.admin_note}
                        </div>
                      </div>
                    )}
                    <div className="small muted">{fmtDateTime(i.created_at)}</div>
                  </article>
                );
              })}
            </div>
          )}
        </Async>
        {mine.data?.items.length === 0 && (
          <Empty title={t('No reports yet')}>{t('Reports you send will be listed here with the office reply.')}</Empty>
        )}
      </section>
      {dialog}
    </>
  );
}
