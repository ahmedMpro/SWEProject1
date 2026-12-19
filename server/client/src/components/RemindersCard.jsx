import { useEffect, useState } from 'react';
import { api } from '../api';
import { usePoll } from '../hooks';
import { Student } from '../auth';
import { Loading, useToast } from './ui';
import { t, getLang } from '../i18n';
import { DAY_KEYS, DAY_NAME } from '../format';
import { POLL } from '../constants';

/** Email reminders with the recommended bus: settings, a live preview of the next email, and a test button. */
const DEFAULT_LEAD_MIN = 45; // matches the server default for email_lead_minutes

function ReminderPreview({ preview }) {
  const p = preview.data;
  if (preview.loading && !p) return <Loading />;
  if (preview.error)
    return (
      <div className="alert error" role="alert">
        {preview.error.message}
      </div>
    );
  if (p?.empty === 'no_timetable') return <p className="small muted">{t('Add your timetable first.')}</p>;
  if (p?.empty === 'no_more_classes') return <p className="small muted">{t('You have no more classes today.')}</p>;
  if (!p) return null;
  return (
    <>
      <b>{p.subject}</b>
      <p style={{ whiteSpace: 'pre-line' }}>{p.text}</p>
      {p.ai && (
        <p>
          <span className="badge navy">{t('AI-written')}</span>{' '}
          {t('The first line is written by AI. Times and the bus come from live data.')}
        </p>
      )}
      <p className="small muted">{t('This is only a preview. Bus times are estimates and can change.')}</p>
    </>
  );
}

export default function RemindersCard({ user }) {
  const toast = useToast();
  const { setUser } = Student.useAuth();
  const me = usePoll(() => api.get('/api/student/auth/me'), POLL.ONCE);
  const outbox = me.data?.mail?.provider === 'outbox';
  const [f, setF] = useState({
    on: !!user.email_reminders,
    lead: user.email_lead_minutes ?? DEFAULT_LEAD_MIN,
    days: user.email_days ?? ['sun', 'mon', 'tue', 'wed', 'thu'],
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [testing, setTesting] = useState(false);
  const preview = usePoll(() => api.post('/api/student/reminders/preview', {}), POLL.ONCE);

  useEffect(() => {
    setF({
      on: !!user.email_reminders,
      lead: user.email_lead_minutes ?? DEFAULT_LEAD_MIN,
      days: user.email_days ?? [],
    });
  }, [user]);
  const toggleDay = (d) =>
    setF((x) => ({ ...x, days: x.days.includes(d) ? x.days.filter((y) => y !== d) : [...x.days, d] }));

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const d = await api.put('/api/student/profile', {
        email_reminders: f.on,
        email_lead_minutes: f.lead,
        email_days: f.days,
        lang: getLang(),
      });
      setUser(d.user);
      toast(t('Reminder settings saved'));
      preview.reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const test = async () => {
    setTesting(true);
    try {
      await api.post('/api/student/reminders/test', {});
      toast(t('Test email sent'));
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="card stack" aria-label={t('Reminders')}>
      <h2 style={{ fontSize: '1.15rem' }}>{t('Reminders')}</h2>
      <label className="check">
        <input type="checkbox" checked={f.on} onChange={(e) => setF({ ...f, on: e.target.checked })} />
        {t('Email me before each class, with the bus to take')}
      </label>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="stack-sm">
        <legend className="label">{t('How long before class')}</legend>
        <div className="seg" role="group">
          {[30, 45, 60, 90].map((m) => (
            <button type="button" key={m} aria-pressed={f.lead === m} onClick={() => setF({ ...f, lead: m })}>
              {t('{n} min', { n: m })}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="stack-sm">
        <legend className="label">{t('On these days')}</legend>
        <div className="row">
          {DAY_KEYS.map((d) => (
            <label key={d} className="check">
              <input type="checkbox" checked={f.days.includes(d)} onChange={() => toggleDay(d)} />
              {t(DAY_NAME[d])}
            </label>
          ))}
        </div>
      </fieldset>
      {outbox && (
        <div className="alert warn" role="status">
          {t('Email sending is not set up on this server yet, so reminders are recorded but not delivered.')}
        </div>
      )}
      {err && (
        <div className="alert error" role="alert">
          {err}
        </div>
      )}
      <div className="row">
        <button className="btn" onClick={save} disabled={busy}>
          {busy ? t('Saving…') : t('Save reminders')}
        </button>
        <button className="btn secondary" onClick={test} disabled={testing}>
          {t('Send me a test email')}
        </button>
      </div>
      {outbox && (
        <p className="small muted">{t('Not delivered: email is not configured; it will appear in the outbox.')}</p>
      )}

      <div className="card flat stack-sm" aria-live="polite">
        <h3>{t('Preview of your next reminder')}</h3>
        <ReminderPreview preview={preview} />
      </div>
    </section>
  );
}
