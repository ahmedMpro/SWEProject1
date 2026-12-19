import { useEffect, useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Student } from '../../auth';
import { Async, PageHead, Field, useToast } from '../../components/ui';
import FavoritesList from '../../components/FavoritesList';
import { t, getLang } from '../../i18n';
import { POLL } from '../../constants';

const TABS = [
  ['travel', 'Travel'],
  ['alerts', 'Notifications'],
  ['account', 'Account'],
];

export default function Settings() {
  useDocumentTitle('My settings');
  const { user, setUser } = Student.useAuth();
  const toast = useToast();
  const cat = usePoll(() => api.get('/api/student/catalog'), POLL.ONCE);
  const [f, setF] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setF({
      name: user.name,
      route_id: user.route_id ?? '',
      stop_id: user.stop_id ?? '',
      walk_minutes: user.walk_minutes,
      notif_eta: user.notif_eta,
      notif_departure: user.notif_departure,
      notif_updates: user.notif_updates,
      suggestions: user.suggestions !== false,
    });
  }, [user]);
  const me = usePoll(() => api.get('/api/student/auth/me'), POLL.ONCE);
  const [em, setEm] = useState(null);
  const [emErr, setEmErr] = useState('');
  const [emBusy, setEmBusy] = useState(false);
  useEffect(() => {
    setEm({ on: !!user.email_reminders, lead: user.email_lead_minutes ?? 45 });
  }, [user]);
  const [pw, setPw] = useState({ current_password: '', new_password: '', confirm_password: '' });
  const [pwErr, setPwErr] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [tab, setTab] = useState('travel');
  if (!f) return null;
  const route = cat.data?.routes.find((r) => r.id === Number(f.route_id));
  const save = async (e) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const d = await api.put('/api/student/profile', {
        name: f.name,
        route_id: f.route_id ? Number(f.route_id) : null,
        stop_id: f.stop_id ? Number(f.stop_id) : null,
        walk_minutes: Number(f.walk_minutes),
        notif_eta: f.notif_eta,
        notif_departure: f.notif_departure,
        notif_updates: f.notif_updates,
        suggestions: f.suggestions,
        lang: getLang(),
      });
      setUser(d.user);
      toast(t('Settings saved'));
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  const saveEmail = async (e) => {
    e.preventDefault();
    setEmErr('');
    setEmBusy(true);
    try {
      const d = await api.put('/api/student/profile', { email_reminders: em.on, email_lead_minutes: em.lead });
      setUser(d.user);
      toast(t('Settings saved'));
    } catch (e2) {
      setEmErr(e2.message);
    } finally {
      setEmBusy(false);
    }
  };

  // Change password (restored: it was removed from this page by accident in commit e4fca33; the API never changed)
  const changePw = async (e) => {
    e.preventDefault();
    setPwErr('');
    if (!pw.current_password) {
      setPwErr(t('Please enter your current password'));
      return;
    }
    if (!pw.new_password) {
      setPwErr(t('Please enter a new password'));
      return;
    }
    if (pw.new_password.length < 8) {
      setPwErr(t('New password must be at least 8 characters'));
      return;
    }
    if (pw.new_password !== pw.confirm_password) {
      setPwErr(t('New passwords do not match'));
      return;
    }

    setPwBusy(true);
    try {
      await api.post('/api/student/auth/change-password', {
        current_password: pw.current_password,
        new_password: pw.new_password,
      });
      toast(t('Password updated successfully'));
      setPw({ current_password: '', new_password: '', confirm_password: '' });
    } catch (err2) {
      setPwErr(err2.message);
    } finally {
      setPwBusy(false);
    }
  };

  const switchTab = (k) => {
    setTab(k);
    setErr('');
    setEmErr('');
    setPwErr('');
  };
  const saveRow = (
    <>
      {err && (
        <div className="alert error" role="alert">
          {err}
        </div>
      )}
      <div className="row">
        <button className="btn" disabled={busy}>
          {busy ? t('Saving…') : t('Save settings')}
        </button>
      </div>
    </>
  );

  return (
    <>
      <PageHead title={t('My settings')}>
        {t('Your route and collection point decide whose ETA you see and when alerts are sent.')}
      </PageHead>
      <Async state={cat}>
        {(d) => (
          <div className="stack">
            <div className="seg set-tabs" role="tablist" aria-label={t('Settings sections')}>
              {TABS.map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={tab === k}
                  aria-pressed={tab === k}
                  onClick={() => switchTab(k)}
                >
                  {t(label)}
                </button>
              ))}
            </div>
            <div className="set-grid">
              {tab === 'travel' && (
                <>
                  <form className="card stack" onSubmit={save} noValidate>
                    <div>
                      <h2 className="set-h">{t('My route')}</h2>
                      <p className="small muted set-sub">{t('Decides whose ETA you see and when alerts are sent.')}</p>
                    </div>
                    <div className="form-grid">
                      <Field label={t('My route')} id="r">
                        <select
                          id="r"
                          className="input"
                          value={f.route_id}
                          onChange={(e) => setF({ ...f, route_id: e.target.value, stop_id: '' })}
                        >
                          <option value="">{t('No route chosen')}</option>
                          {d.routes
                            .filter((r) => r.active)
                            .map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.code} · {r.name}
                              </option>
                            ))}
                        </select>
                      </Field>
                      <Field label={t('My collection point')} id="s">
                        <select
                          id="s"
                          className="input"
                          value={f.stop_id}
                          onChange={(e) => setF({ ...f, stop_id: e.target.value })}
                          disabled={!route}
                        >
                          <option value="">{route ? t('Choose…') : t('Choose a route first')}</option>
                          {route?.stops.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                    </div>
                    <Field
                      label={t('Minutes it takes me to walk to the collection point')}
                      id="w"
                      hint={t('Used to tell you when to leave.')}
                    >
                      <input
                        id="w"
                        type="number"
                        min="0"
                        max="120"
                        className="input"
                        value={f.walk_minutes}
                        onChange={(e) => setF({ ...f, walk_minutes: e.target.value })}
                      />
                    </Field>
                    {saveRow}
                  </form>
                  <FavoritesList />
                </>
              )}

              {tab === 'alerts' && (
                <>
                  <form className="card stack" onSubmit={save} noValidate>
                    <div>
                      <h2 className="set-h">{t('In-app alerts')}</h2>
                      <p className="small muted set-sub">{t('Choose what we tell you about.')}</p>
                    </div>
                    <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="stack-sm">
                      <legend className="label">{t('Notify me about')}</legend>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={f.notif_eta}
                          onChange={(e) => setF({ ...f, notif_eta: e.target.checked })}
                        />
                        {t('Arrival: “time to leave” and “5 minutes away”')}
                      </label>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={f.notif_departure}
                          onChange={(e) => setF({ ...f, notif_departure: e.target.checked })}
                        />
                        {t('Departure: bus preparing to leave / has left')}
                      </label>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={f.notif_updates}
                          onChange={(e) => setF({ ...f, notif_updates: e.target.checked })}
                        />
                        {t('Delays, route changes and cancellations')}
                      </label>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={f.suggestions}
                          onChange={(e) => setF({ ...f, suggestions: e.target.checked })}
                        />
                        {t('Show suggestions based on my trips')}
                      </label>
                    </fieldset>
                    {saveRow}
                  </form>

                  {em && (
                    <form className="card stack" onSubmit={saveEmail} noValidate>
                      <div>
                        <h2 className="set-h">{t('Email reminders')}</h2>
                        <p className="small muted set-sub">
                          {t('A reminder before your bus, sent to your university email.')}
                        </p>
                      </div>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={em.on}
                          onChange={(e) => setEm({ ...em, on: e.target.checked })}
                        />
                        {t('Send me email reminders')}
                      </label>
                      <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="stack-sm">
                        <legend className="label">{t('Send the reminder this long before')}</legend>
                        <div className="seg" role="group" aria-label={t('Send the reminder this long before')}>
                          {[30, 45, 60, 90].map((m) => (
                            <button
                              type="button"
                              key={m}
                              aria-pressed={em.lead === m}
                              onClick={() => setEm({ ...em, lead: m })}
                            >
                              {t('{n} min', { n: m })}
                            </button>
                          ))}
                        </div>
                      </fieldset>
                      <Field label={t('Send to')} id="em_to">
                        <input
                          id="em_to"
                          className="input"
                          type="email"
                          autoComplete="email"
                          value={user.email}
                          readOnly
                        />
                      </Field>
                      {me.data?.mail?.provider === 'outbox' && (
                        <div className="alert warn" role="status">
                          {t(
                            'Email sending is not set up on this server yet, so reminders are recorded but not delivered.',
                          )}
                        </div>
                      )}
                      {emErr && (
                        <div className="alert error" role="alert">
                          {emErr}
                        </div>
                      )}
                      <div className="row">
                        <button className="btn" disabled={emBusy}>
                          {emBusy ? t('Saving…') : t('Save settings')}
                        </button>
                      </div>
                    </form>
                  )}
                </>
              )}

              {tab === 'account' && (
                <>
                  <form className="card stack" onSubmit={save} noValidate>
                    <div>
                      <h2 className="set-h">{t('Profile')}</h2>
                      <p className="small muted set-sub" dir="ltr">
                        {user.email}
                      </p>
                    </div>
                    <Field label={t('Name')} id="n">
                      <input
                        id="n"
                        className="input"
                        autoComplete="name"
                        value={f.name}
                        onChange={(e) => setF({ ...f, name: e.target.value })}
                      />
                    </Field>
                    {saveRow}
                  </form>

                  <form className="card stack" onSubmit={changePw} noValidate>
                    <div>
                      <h2 className="set-h">{t('Security & password')}</h2>
                      <p className="small muted set-sub">{t('At least 8 characters with letters and numbers')}</p>
                    </div>
                    <Field label={t('Current password')} id="cur_pw">
                      <input
                        id="cur_pw"
                        type="password"
                        className="input"
                        autoComplete="current-password"
                        value={pw.current_password}
                        onChange={(e) => setPw({ ...pw, current_password: e.target.value })}
                      />
                    </Field>
                    <div className="form-grid">
                      <Field label={t('New password')} id="new_pw">
                        <input
                          id="new_pw"
                          type="password"
                          className="input"
                          autoComplete="new-password"
                          value={pw.new_password}
                          onChange={(e) => setPw({ ...pw, new_password: e.target.value })}
                        />
                      </Field>
                      <Field label={t('Confirm new password')} id="conf_pw">
                        <input
                          id="conf_pw"
                          type="password"
                          className="input"
                          autoComplete="new-password"
                          value={pw.confirm_password}
                          onChange={(e) => setPw({ ...pw, confirm_password: e.target.value })}
                        />
                      </Field>
                    </div>
                    {pwErr && (
                      <div className="alert error" role="alert">
                        {pwErr}
                      </div>
                    )}
                    <div className="row">
                      <button className="btn secondary" disabled={pwBusy}>
                        {pwBusy ? t('Updating…') : t('Change password')}
                      </button>
                    </div>
                  </form>
                </>
              )}
            </div>
          </div>
        )}
      </Async>
    </>
  );
}
