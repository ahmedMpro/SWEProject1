import { useState } from 'react';
import { api } from '../api';
import { usePoll } from '../hooks';
import { Async, Field, Modal, useConfirm, useToast } from './ui';
import { fmtDateTime } from '../format';
import { t } from '../i18n';
import { POLL } from '../constants';

// Admin: who can sign in to the driver screen (/driver). M3 puts <DriverLogins /> on the Drivers page (see docs/WIRING.md).
export default function DriverLogins() {
  const list = usePoll(() => api.get('/api/driver/admin/drivers'), POLL.ONCE);
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [edit, setEdit] = useState(null);

  return (
    <section className="card stack" aria-labelledby="drvlogin-h">
      {dialog}
      <div className="card-head">
        <h2 id="drvlogin-h">{t('Driver sign-in')}</h2>
      </div>
      <p className="small muted">
        {t('Drivers sign in at /driver with their own username and password. They cannot open any other page.')}
      </p>
      <Async state={list} empty={(d) => d.drivers.length === 0}>
        {(d) => (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>{t('Driver')}</th>
                  <th>{t('Username')}</th>
                  <th>{t('Last sign-in')}</th>
                  <th>
                    <span className="sr-only">{t('Actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {d.drivers.map((x) => (
                  <tr key={x.id}>
                    <td>
                      {x.name}
                      {!x.active && <span className="badge"> {t('Inactive')}</span>}
                    </td>
                    <td className="mono" dir="ltr">
                      {x.has_login ? x.username : <span className="muted">{t('No sign-in')}</span>}
                    </td>
                    <td>{x.last_login_at ? fmtDateTime(x.last_login_at) : '—'}</td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        <button
                          className="btn sm secondary"
                          onClick={() => setEdit(x)}
                          aria-label={`${x.has_login ? t('Change sign-in') : t('Create sign-in')} · ${x.name}`}
                        >
                          {x.has_login ? t('Change sign-in') : t('Create sign-in')}
                        </button>
                        {x.has_login && (
                          <button
                            className="btn sm danger outline"
                            aria-label={`${t('Remove sign-in')} · ${x.name}`}
                            onClick={() =>
                              confirm({
                                title: 'Remove this sign-in?',
                                body: t('{name} will be signed out and will not be able to use the driver screen.', {
                                  name: x.name,
                                }),
                                confirmLabel: 'Remove sign-in',
                                danger: true,
                                onConfirm: async () => {
                                  try {
                                    await api.del(`/api/driver/admin/drivers/${x.id}/login`);
                                    toast(t('Sign-in removed.'));
                                    list.refresh();
                                  } catch (e) {
                                    toast(e.message, 'error');
                                  }
                                },
                              })
                            }
                          >
                            {t('Remove sign-in')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Async>
      {edit && (
        <EditDialog
          driver={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            list.refresh();
          }}
        />
      )}
    </section>
  );
}

function EditDialog({ driver, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ username: driver.username ?? '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await api.put(`/api/driver/admin/drivers/${driver.id}/login`, f);
      toast(t('Sign-in saved.'));
      onSaved();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('Sign-in for {name}', { name: driver.name })}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button className="btn secondary" onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </button>
          <button className="btn" form="drvlogin-form" disabled={busy}>
            {busy ? t('Working…') : t('Save')}
          </button>
        </>
      }
    >
      <form id="drvlogin-form" className="stack" onSubmit={save} noValidate>
        <Field label={t('Username')} id="dl-user" hint={t('Letters, numbers, dots, dashes and underscores.')}>
          <input
            id="dl-user"
            className="input"
            dir="ltr"
            value={f.username}
            onChange={(e) => setF({ ...f, username: e.target.value })}
            autoCapitalize="none"
            autoComplete="off"
            required
          />
        </Field>
        <Field label={t('New password')} id="dl-pw" hint={t('At least 8 characters with letters and numbers.')}>
          <input
            id="dl-pw"
            type="password"
            className="input"
            value={f.password}
            onChange={(e) => setF({ ...f, password: e.target.value })}
            autoComplete="new-password"
            required
          />
        </Field>
        {err && (
          <div className="alert error" role="alert">
            {err}
          </div>
        )}
      </form>
    </Modal>
  );
}
