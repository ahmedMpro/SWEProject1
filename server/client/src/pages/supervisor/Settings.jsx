import { useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Field, Empty, useToast } from '../../components/ui';
import { Supervisor } from '../../auth';
import { fmtDateTime } from '../../format';
import { t, td } from '../../i18n';
import { POLL } from '../../constants';

const strong = (v) => v.length >= 8 && /[A-Za-z]/.test(v) && /\d/.test(v);

/** Account details, password change and the supervisor's own notifications (SOS on their buses, incident replies). */
export default function Settings() {
  useDocumentTitle('Settings');
  const toast = useToast();
  const { user } = Supervisor.useAuth();
  const notes = usePoll(() => api.get('/api/supervisor/notifications?limit=20'), POLL.BACKGROUND);
  const [f, setF] = useState({ current: '', next: '', again: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (!strong(f.next)) {
      setErr(t('Password must be at least 8 characters, with letters and numbers'));
      return;
    }
    if (f.next !== f.again) {
      setErr(t('The two passwords do not match.'));
      return;
    }
    setBusy(true);
    try {
      await api.put('/api/supervisor/auth/password', { current_password: f.current, new_password: f.next });
      setF({ current: '', next: '', again: '' });
      toast(t('Password updated successfully'));
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  const readAll = async () => {
    try {
      await api.post('/api/supervisor/notifications/read', {});
      notes.refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  return (
    <>
      <PageHead title={t('Settings')} />
      <section className="card stack-sm">
        <h2>{t('Your account')}</h2>
        <p>
          <b>{user?.name}</b>
          <br />
          <span dir="ltr">{user?.email}</span>
          {user?.phone && (
            <>
              <br />
              <span dir="ltr">{user.phone}</span>
            </>
          )}
        </p>
        <p className="small muted">
          {t('To change your name, email or phone, or your buses, contact the transport office.')}
        </p>
      </section>

      <section className="card stack" style={{ marginTop: 16 }}>
        <h2>{t('Change password')}</h2>
        <form onSubmit={submit} className="stack" noValidate>
          <Field label={t('Current password')} id="cpw">
            <input
              id="cpw"
              type="password"
              className="input"
              value={f.current}
              onChange={set('current')}
              autoComplete="current-password"
              required
            />
          </Field>
          <Field label={t('New password')} id="npw" hint={t('At least 8 characters with letters and numbers.')}>
            <input
              id="npw"
              type="password"
              className="input"
              value={f.next}
              onChange={set('next')}
              autoComplete="new-password"
              required
            />
          </Field>
          <Field label={t('Type it again')} id="npw2">
            <input
              id="npw2"
              type="password"
              className="input"
              value={f.again}
              onChange={set('again')}
              autoComplete="new-password"
              required
            />
          </Field>
          {err && (
            <div className="alert error" role="alert">
              {err}
            </div>
          )}
          <button className="btn" disabled={busy}>
            {busy ? t('Please wait…') : t('Save new password')}
          </button>
        </form>
      </section>

      <section className="card stack-sm" style={{ marginTop: 16 }}>
        <div className="row between">
          <h2>{t('Notifications')}</h2>
          {notes.data?.unread > 0 && (
            <button className="btn sm secondary" onClick={readAll}>
              {t('Mark all as read')}
            </button>
          )}
        </div>
        <Async state={notes}>
          {(d) =>
            d.notifications.length === 0 ? (
              <Empty title={t('No notifications')}>
                {t('Emergency alerts on your buses and replies to your incident reports appear here.')}
              </Empty>
            ) : (
              <ul className="sup-manifest">
                {d.notifications.map((n) => (
                  <li
                    key={n.id}
                    className="sup-row"
                    style={n.read ? undefined : { borderInlineStart: '5px solid var(--brand)' }}
                  >
                    <div className="who">
                      <b>{td(n.title)}</b>
                      <span className="small muted">{fmtDateTime(n.created_at)}</span>
                      <p style={{ margin: '4px 0 0' }}>{td(n.body)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )
          }
        </Async>
      </section>
    </>
  );
}
