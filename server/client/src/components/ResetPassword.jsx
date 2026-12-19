// QA-A047: the page the emailed reset link opens (/student/reset-password?token=… or /admin/reset-password?token=…).
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Field } from './ui';
import { useDocumentTitle } from '../hooks';
import LangSwitch from './LangSwitch';
import ThemeSwitch from './ThemeSwitch';
import { api } from '../api';
import { t } from '../i18n';
import { AuthBrand } from './LoginForm';

export default function ResetPassword({ role }) {
  useDocumentTitle('Choose a new password');
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (pw !== again) {
      setErr(t('The two passwords do not match.'));
      return;
    }
    setBusy(true);
    try {
      await api.post(`/api/${role}/auth/reset-password`, { token, new_password: pw });
      setDone(true);
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`auth ${role}`}>
      <div className="card auth-card">
        <AuthBrand />
        <h1 style={{ fontSize: '1.5rem' }}>{t('Choose a new password')}</h1>
        {!token && (
          <div className="alert error" role="alert">
            {t('This reset link is invalid or has expired. Ask for a new one.')}
          </div>
        )}
        {done ? (
          <div className="alert info" role="status">
            {t('Password changed. You can sign in now.')}
          </div>
        ) : (
          token && (
            <form onSubmit={submit} className="stack" noValidate>
              <Field label={t('New password')} id="npw" hint={t('At least 8 characters with letters and numbers.')}>
                <input
                  id="npw"
                  type="password"
                  className="input"
                  value={pw}
                  onChange={(e) => setPw(e.target.value)}
                  autoComplete="new-password"
                  required
                />
              </Field>
              <Field label={t('Type it again')} id="npw2">
                <input
                  id="npw2"
                  type="password"
                  className="input"
                  value={again}
                  onChange={(e) => setAgain(e.target.value)}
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
          )
        )}
        <Link className="btn ghost" to={`/${role}/login`}>
          {t('Back to sign in')}
        </Link>
        <div className="row">
          <LangSwitch />
          <ThemeSwitch />
        </div>
      </div>
    </div>
  );
}
