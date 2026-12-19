import { useState } from 'react';
import { api, ApiError } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, Modal, useToast, useConfirm } from '../../components/ui';
import FormModal from '../../components/FormModal';
import Pager from '../../components/Pager';
import { useServerList, SearchSort } from '../../components/ListTools';
import { t, tn } from '../../i18n';
import { POLL } from '../../constants';
import {
  nameField,
  emailField,
  firstPasswordFields,
  mailNote,
  StatusFilter,
  AccountStatus,
  AccountActions,
  listAction,
} from '../../components/OfficeAccounts';

// Bus supervisors (docs/BUS_SUPERVISOR_PLAN.md §3.3): the office creates the accounts and gives each supervisor buses.
// One active supervisor per bus; a supervisor may hold several. Nothing is deleted: deactivating keeps the history.
const PHONE = /^\+?[0-9][0-9 -]{6,18}[0-9]$/;

/** Pick the buses of one supervisor. Buses held by someone else are marked; saving them needs a second, explicit "move". */
function BusPicker({ sup, onClose, onSaved }) {
  const toast = useToast();
  const buses = usePoll(() => api.get('/api/admin/buses'), POLL.ONCE);
  const [picked, setPicked] = useState(() => new Set(sup.buses.map((b) => b.id)));
  const [taken, setTaken] = useState(null); // the 409 bus_taken answer, waiting for "move anyway"
  const [busy, setBusy] = useState(false);
  const toggle = (id) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const save = async (force = false) => {
    setBusy(true);
    try {
      const out = await api.put(`/api/admin/supervisors/${sup.id}/buses`, { bus_ids: [...picked], force });
      toast(t('Buses saved: {a} added, {r} removed', { a: out.added, r: out.removed }));
      onSaved();
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'bus_taken') setTaken(e);
      else toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('Buses of {name}', { name: sup.name })}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button className="btn secondary" onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </button>
          {taken ? (
            <button className="btn danger" onClick={() => save(true)} disabled={busy}>
              {t('Move the bus to {name}', { name: sup.name })}
            </button>
          ) : (
            <button className="btn" onClick={() => save(false)} disabled={busy}>
              {busy ? t('Saving…') : t('Save')}
            </button>
          )}
        </>
      }
    >
      {taken && (
        <div className="alert warn" role="alert">
          {taken.message}. {t('Saving again moves it away from the other supervisor.')}
        </div>
      )}
      <Async state={buses}>
        {(d) => (
          <div className="stack-sm">
            {d.buses.map((b) => {
              const other = b.supervisor && b.supervisor.id !== sup.id ? b.supervisor : null;
              return (
                <label key={b.id} className="check">
                  <input
                    type="checkbox"
                    checked={picked.has(b.id)}
                    onChange={() => {
                      toggle(b.id);
                      setTaken(null);
                    }}
                  />
                  <span>
                    <b>{t('Bus {n}', { n: b.number })}</b> {b.route_code ? `· ${b.route_code}` : ''}
                    {other && (
                      <span className="small muted"> · {t('currently held by {name}', { name: other.name })}</span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </Async>
    </Modal>
  );
}

export default function Supervisors() {
  useDocumentTitle('Bus supervisors');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [status, setStatus] = useState('active');
  const list = useServerList('/api/admin/supervisors', { filters: { status }, defaultSort: 'name' });
  const sups = list.state;
  const [edit, setEdit] = useState(null);
  const [pick, setPick] = useState(null);

  const fields = (isNew) => [
    nameField(),
    emailField(),
    {
      key: 'phone',
      label: t('Phone'),
      type: 'tel',
      max: 30,
      pattern: PHONE,
      patternMsg: t('Phone must be a phone number, for example +20 100 123 4567'),
    },
    ...firstPasswordFields(
      isNew,
      t('Leave empty and the supervisor is emailed a link to choose their own password (valid for 72 hours).'),
    ),
  ];
  const save = (cur) => async (v) => {
    if (cur.id) {
      await api.put(`/api/admin/supervisors/${cur.id}`, { ...v, phone: v.phone || null });
      toast(t('Supervisor updated'));
    } else {
      const out = await api.post('/api/admin/supervisors', {
        ...v,
        phone: v.phone || undefined,
        password: v.password || undefined,
      });
      toast(t('Supervisor added'));
      if (out.invite_sent) toast(...mailNote(out.mail_provider, out.supervisor.email));
    }
    sups.reload();
  };
  const act = listAction(sups, toast);
  const deactivate = (x) =>
    confirm({
      title: t('Deactivate {name}?', { name: x.name }),
      confirmLabel: t('Deactivate'),
      danger: true,
      body: t(
        'They are signed out at once and cannot sign in. Their buses are released so you can give them to someone else. Their incident reports are kept and you can reactivate them later.',
      ),
      onConfirm: act(async () => {
        const out = await api.del(`/api/admin/supervisors/${x.id}`);
        toast(
          out.released_buses
            ? t('Supervisor deactivated. {buses} released.', { buses: tn(out.released_buses, '{n} bus', '{n} buses') })
            : t('Supervisor deactivated'),
        );
      }),
    });
  const sendLink = (x) =>
    confirm({
      title: t('Send {name} a password link?', { name: x.name }),
      confirmLabel: t('Send link'),
      body: t('The supervisor gets an email with a link to choose a new password. It works once, for 30 minutes.'),
      onConfirm: act(async () => {
        const out = await api.post(`/api/admin/supervisors/${x.id}/password-link`);
        toast(...mailNote(out.mail_provider, x.email));
      }),
    });

  return (
    <>
      <PageHead
        title={t('Bus supervisors')}
        actions={
          <button className="btn" onClick={() => setEdit({})}>
            {t('Add supervisor')}
          </button>
        }
      >
        {t(
          'Supervisors ride with or watch over buses. They take attendance, count passengers, report the bus status and log incidents, only for the buses you give them.',
        )}
      </PageHead>
      {dialog}
      <SearchSort
        id="sup"
        list={list}
        placeholder={t('Name, email or phone')}
        sorts={[
          ['name', 'Name'],
          ['newest', 'Newest first'],
        ]}
      >
        <StatusFilter status={status} setStatus={setStatus} />
      </SearchSort>
      <Async state={sups} empty={(d) => d.supervisors.length === 0}>
        {(d) => (
          <>
            <div className="table-wrap">
              <table className="t t-cards">
                <thead>
                  <tr>
                    <th>{t('Name')}</th>
                    <th>{t('Phone')}</th>
                    <th>{t('Buses')}</th>
                    <th>{t('Open incidents')}</th>
                    <th>{t('Status')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.supervisors.map((x) => (
                    <tr key={x.id}>
                      <td data-label={t('Name')}>
                        <span>
                          <b>{x.name}</b>
                          <br />
                          <span className="small muted" dir="ltr">
                            {x.email}
                          </span>
                        </span>
                      </td>
                      <td data-label={t('Phone')} dir="ltr">
                        {x.phone ?? '—'}
                      </td>
                      <td data-label={t('Buses')}>
                        {x.buses.length ? (
                          x.buses.map((b) => (
                            <span key={b.id} className="badge" style={{ marginInlineEnd: 4 }}>
                              {b.number}
                              {b.route_code ? ` · ${b.route_code}` : ''}
                            </span>
                          ))
                        ) : (
                          <span className="muted">{t('No buses yet')}</span>
                        )}
                      </td>
                      <td data-label={t('Open incidents')}>
                        {x.open_incidents > 0 ? <span className="badge warn">{x.open_incidents}</span> : '0'}
                      </td>
                      <td data-label={t('Status')}>
                        <AccountStatus x={x} />
                      </td>
                      <td className="actions">
                        <AccountActions
                          x={x}
                          path="/api/admin/supervisors"
                          act={act}
                          toast={toast}
                          onEdit={setEdit}
                          onSendLink={sendLink}
                          onDeactivate={deactivate}
                          before={
                            <button className="btn sm" onClick={() => setPick(x)}>
                              {t('Buses')}
                            </button>
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager total={d.total} limit={d.limit} offset={d.offset} onChange={list.setOffset} />
          </>
        )}
      </Async>
      {sups.data?.supervisors.length === 0 &&
        (list.filtered || status !== 'active' ? (
          <Empty title={t('No supervisors match')}>{t('Change the search or the filter.')}</Empty>
        ) : (
          <Empty title={t('No supervisors yet')}>{t('Add a supervisor, then give them one or more buses.')}</Empty>
        ))}
      {edit && (
        <FormModal
          title={edit.id ? t('Edit {name}', { name: edit.name }) : t('Add supervisor')}
          fields={fields(!edit.id)}
          initial={edit}
          onSubmit={save(edit)}
          onClose={() => setEdit(null)}
        />
      )}
      {pick && <BusPicker sup={pick} onClose={() => setPick(null)} onSaved={() => sups.reload()} />}
    </>
  );
}
