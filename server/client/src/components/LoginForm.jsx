import { useState } from 'react';
import { Link, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import Icon from './Icons';
import { Field } from './ui';
import { useDocumentTitle, useAppSkin } from '../hooks';
import LangSwitch from './LangSwitch';
import ThemeSwitch from './ThemeSwitch';
import { t } from '../i18n';
import { api } from '../api';

// Per-role wording of the sign-in card (untranslated keys; t() runs at render time). Student and admin read exactly as before.
const ROLE_TEXT = {
  student: {
    doc: 'Student sign in',
    title: 'Student sign in',
    tag: 'Student',
    info: null,
    cross: [['/admin/login', 'Staff? Go to staff sign in']],
  },
  admin: {
    doc: 'Admin sign in',
    title: 'Staff sign in',
    tag: 'Administrator',
    info: 'Staff area. Student accounts cannot sign in here.',
    cross: [
      ['/student/login', 'Student? Go to student sign in'],
      ['/supervisor/login', 'Bus supervisor? Go to supervisor sign in'],
    ],
  },
  supervisor: {
    doc: 'Supervisor sign in',
    title: 'Bus supervisor sign in',
    tag: 'Bus supervisor',
    info: 'Bus supervisor area. Your account is created by the transport office.',
    cross: [
      ['/admin/login', 'Staff? Go to staff sign in'],
      ['/student/login', 'Student? Go to student sign in'],
    ],
  },
};

/** The app's name and logo at the top of every sign-in card, linking home. */
export function AuthBrand() {
  return (
    <Link to="/" className="brand" style={{ color: 'var(--ink)' }}>
      <span className="brand-mark">
        <Icon name="bus" />
      </span>
      {t('Campus in Motion')}
    </Link>
  );
}

/** The card's heading: resetting, a staff role's own title, or the student's sign-in / sign-up. */
const SUBMIT_LABEL = {
  forgot: () => t('Send reset link'),
  login: () => t('Sign in'),
  register: () => t('Create account'),
};

function formTitle(mode, role, text) {
  if (mode === 'forgot') return t('Reset your password');
  if (role !== 'student') return t(text.title);
  return mode === 'login' ? t('Student sign in') : t('Create student account');
}

export default function LoginForm({ role, auth }) {
  const text = ROLE_TEXT[role] ?? ROLE_TEXT.student;
  const { login, register, user } = auth.useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [mode, setMode] = useState('login');
  const [f, setF] = useState({ name: '', email: '', password: '', student_no: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false); // forgot-password request accepted (QA-A047)
  useDocumentTitle(text.doc);
  useAppSkin();
  const home = `/${role}`;
  if (user) {
    setTimeout(() => nav(loc.state?.from || home, { replace: true }), 0);
  }
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      if (mode === 'forgot') {
        await api.post(`/api/${role}/auth/forgot-password`, { email: f.email });
        setSent(true);
        return;
      }
      if (mode === 'login') await login(f.email, f.password);
      else
        await register({ name: f.name, email: f.email, password: f.password, student_no: f.student_no || undefined });
      nav(loc.state?.from || home, { replace: true });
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
        <div className="row between">
          <h1 style={{ fontSize: '1.5rem' }}>{formTitle(mode, role, text)}</h1>
          <span className="role-tag" style={{ background: 'var(--ink)', color: '#fff' }}>
            {t(text.tag)}
          </span>
        </div>
        {text.info && (
          <div className="alert info">
            <Icon name="shield" size={18} />
            {t(text.info)}
          </div>
        )}
        {mode === 'forgot' && sent && (
          <div className="alert info" role="status">
            {t('If an account exists for this email, a reset link is on its way. It works for 30 minutes.')}
          </div>
        )}
        {mode === 'forgot' && !sent && (
          <p className="muted small">
            {t('Enter the email you sign in with. We will email you a link to choose a new password.')}
          </p>
        )}
        {!(mode === 'forgot' && sent) && (
          <form onSubmit={submit} className="stack" noValidate>
            {mode === 'register' && (
              <Field label={t('Full name')} id="name">
                <input id="name" className="input" value={f.name} onChange={set('name')} autoComplete="name" required />
              </Field>
            )}
            <Field label={t('Email')} id="email">
              <input
                id="email"
                type="email"
                className="input"
                value={f.email}
                onChange={set('email')}
                autoComplete="username"
                required
              />
            </Field>
            {mode === 'register' && (
              <Field label={t('Student number (optional)')} id="sno">
                <input id="sno" className="input" value={f.student_no} onChange={set('student_no')} />
              </Field>
            )}
            {mode !== 'forgot' && (
              <Field
                label={t('Password')}
                id="pw"
                hint={mode === 'register' ? t('At least 8 characters with letters and numbers.') : undefined}
              >
                <input
                  id="pw"
                  type="password"
                  className="input"
                  value={f.password}
                  onChange={set('password')}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  required
                />
              </Field>
            )}
            {mode === 'login' && (
              <button
                type="button"
                className="link-btn small"
                onClick={() => {
                  setMode('forgot');
                  setErr('');
                  setSent(false);
                }}
              >
                {t('Forgot your password?')}
              </button>
            )}
            {err && (
              <div className="alert error" role="alert">
                {err}
              </div>
            )}
            <button className="btn" disabled={busy}>
              {busy ? t('Please wait…') : (SUBMIT_LABEL[mode] ?? SUBMIT_LABEL.register)()}
            </button>
          </form>
        )}
        {mode === 'forgot' && (
          <button
            className="btn ghost"
            type="button"
            onClick={() => {
              setMode('login');
              setErr('');
              setSent(false);
            }}
          >
            {t('Back to sign in')}
          </button>
        )}
        {role === 'student' && mode !== 'forgot' && (
          <button
            className="btn ghost"
            type="button"
            onClick={() => {
              setMode(mode === 'login' ? 'register' : 'login');
              setErr('');
            }}
          >
            {mode === 'login' ? t('New here? Create a student account') : t('Have an account? Sign in')}
          </button>
        )}
        <div className="small muted stack-sm">
          {text.cross.map(([to, label]) => (
            <Link key={to} to={to}>
              {t(label)}
            </Link>
          ))}
        </div>
        <div className="row">
          <LangSwitch />
          <ThemeSwitch />
        </div>
      </div>
    </div>
  );
}

export function ResetPasswordForm() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  useDocumentTitle('Reset password');

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (password !== confirm) {
      setErr(t('New passwords do not match'));
      return;
    }
    setBusy(true);
    try {
      await api.post('/api/public/reset-password', { token: params.get('token'), password });
      setDone(true);
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <div className="card auth-card">
        <AuthBrand />
        <h1 style={{ fontSize: '1.5rem' }}>{t('Reset password')}</h1>
        {done ? (
          <div className="stack">
            <div className="alert info">{t('Password updated successfully')}</div>
            <button className="btn" type="button" onClick={() => nav('/student/login')}>
              {t('Sign in')}
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="stack" noValidate>
            <Field label={t('New password')} id="reset_pw" hint={t('At least 8 characters with letters and numbers.')}>
              <input
                id="reset_pw"
                type="password"
                className="input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </Field>
            <Field label={t('Confirm new password')} id="reset_confirm">
              <input
                id="reset_confirm"
                type="password"
                className="input"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
                required
              />
            </Field>
            {err && (
              <div className="alert error" role="alert">
                {err}
              </div>
            )}
            <button className="btn" disabled={busy || !params.get('token')}>
              {busy ? t('Please wait…') : t('Update password')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
