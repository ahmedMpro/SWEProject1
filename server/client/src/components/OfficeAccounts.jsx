// What the admin Students and Bus supervisors pages share: the transport office manages both kinds of account the same way
// (add, edit, unlock, send a password link, deactivate, reactivate). Mirrors server/src/routes/admin/accounts.js.
import { api } from '../api';
import { t } from '../i18n';

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** The server's password rule (empty = not set): at least 8 characters, with letters and numbers. */
export const isStrongPassword = (v) => !v || (v.length >= 8 && /[A-Za-z]/.test(v) && /\d/.test(v));

export const nameField = () => ({ key: 'name', label: t('Full name'), required: true, minLength: 2, max: 80 });
export const emailField = () => ({
  key: 'email',
  label: t('Email'),
  type: 'email',
  required: true,
  max: 120,
  pattern: EMAIL,
  patternMsg: t('Enter a valid email address'),
});
/** Only when adding an account: an optional first password (`hint` says what happens without one). */
export const firstPasswordFields = (isNew, hint) =>
  isNew
    ? [
        {
          key: 'password',
          label: t('First password (optional)'),
          type: 'password',
          wide: true,
          max: 100,
          hint,
          validate: (v) =>
            isStrongPassword(v) ? '' : t('Password must be at least 8 characters, with letters and numbers'),
        },
      ]
    : [];

/** The toast after a password link or invitation: delivered, or waiting in the outbox because no provider is set. */
export const mailNote = (provider, email) =>
  provider === 'outbox'
    ? [t('No email provider is configured, so the link was not delivered. It is in the Email outbox.'), 'error']
    : [t('A link to choose a password was emailed to {email}.', { email })];

const STATUS_FILTERS = [
  ['active', 'Active'],
  ['inactive', 'Deactivated'],
  ['all', 'All'],
];
/** The "filter by status" button group; `options` is [[value, English label], ...] (default: active / deactivated / all). */
export function StatusFilter({ status, setStatus, options = STATUS_FILTERS }) {
  return (
    <div className="seg" role="group" aria-label={t('Filter by status')}>
      {options.map(([v, l]) => (
        <button key={v} aria-pressed={status === v} onClick={() => setStatus(v)}>
          {t(l)}
        </button>
      ))}
    </div>
  );
}

export function AccountStatus({ x }) {
  if (!x.active) return <span className="badge">{t('Deactivated')}</span>;
  if (x.locked) return <span className="badge warn">{t('Locked out')}</span>;
  return t('Active');
}

/** Run an action, then reload the list; a failure becomes an error toast. */
export const listAction = (list, toast) => (fn) => async () => {
  try {
    await fn();
    list.reload();
  } catch (e) {
    toast(e.message, 'error');
  }
};

/**
 * The row's buttons. An active account: `before` (page-specific buttons), Edit, Unlock when locked out, Password link and
 * Deactivate. A deactivated one: Reactivate. `path` is the API collection, e.g. '/api/admin/students'.
 */
export function AccountActions({ x, path, act, toast, onEdit, onSendLink, onDeactivate, before = null }) {
  if (!x.active)
    return (
      <button
        className="btn sm"
        onClick={act(async () => {
          await api.post(`${path}/${x.id}/reactivate`);
          toast(t('{name} is active again', { name: x.name }));
        })}
      >
        {t('Reactivate')}
      </button>
    );
  return (
    <>
      {before}
      <button className="btn sm secondary" onClick={() => onEdit(x)}>
        {t('Edit')}
      </button>
      {x.locked && (
        <button
          className="btn sm secondary"
          onClick={act(async () => {
            await api.post(`${path}/${x.id}/unlock`);
            toast(t('{name} can sign in again', { name: x.name }));
          })}
        >
          {t('Unlock')}
        </button>
      )}
      <button className="btn sm secondary" onClick={() => onSendLink(x)}>
        {t('Password link')}
      </button>
      <button className="btn sm danger outline" onClick={() => onDeactivate(x)}>
        {t('Deactivate')}
      </button>
    </>
  );
}
