import { useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, RouteOptions, useToast, useConfirm } from '../../components/ui';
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

// A2-GAP1: the transport office manages student accounts. Students still register and edit their own settings; the office can
// add a student, correct a wrong route or collection point, help someone who cannot sign in, and deactivate someone who left.
// Nothing is deleted: a deactivated account keeps its history and can be reactivated.

export default function Students() {
  useDocumentTitle('Students');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [status, setStatus] = useState('active');
  const [route, setRoute] = useState('');
  const list = useServerList('/api/admin/students', {
    filters: { status, ...(route === 'none' ? { no_route: '1' } : { route_id: route }) },
    defaultSort: 'name',
  });
  const students = list.state;
  const routes = usePoll(() => api.get('/api/admin/routes'), POLL.ONCE);
  const [edit, setEdit] = useState(null);
  const allRoutes = routes.data?.routes ?? [];

  // A route the student is already on stays choosable after it was switched off (same rule as their own Settings page).
  const routeOptions = (cur) =>
    allRoutes
      .filter((r) => r.active || r.id === cur)
      .map((r) => ({ value: r.id, label: `${r.code} · ${r.name}${r.active ? '' : ` (${t('switched off')})`}` }));
  const stopOptions = (vals) =>
    (allRoutes.find((r) => r.id === Number(vals.route_id))?.stops ?? []).map((s) => ({
      value: s.id,
      label: `${s.seq}. ${s.name}`,
    }));

  const fields = (isNew, cur) => [
    nameField(),
    emailField(),
    { key: 'student_no', label: t('Student number'), max: 30 },
    {
      key: 'route_id',
      label: t('Route'),
      type: 'select-number',
      blank: t('No route yet'),
      options: routeOptions(cur?.route_id),
      clears: ['stop_id'],
    },
    {
      key: 'stop_id',
      label: t('Collection point'),
      type: 'select-number',
      blank: t('Not chosen yet'),
      options: stopOptions,
      validate: (v, all) => (v !== '' && v != null && !all.route_id ? t('Choose a route first') : ''),
    },
    ...firstPasswordFields(
      isNew,
      t('Leave empty and the student is emailed a link to choose their own password (valid for 72 hours).'),
    ),
  ];

  const save = (cur) => async (v) => {
    if (cur.id) {
      await api.put(`/api/admin/students/${cur.id}`, v);
      toast(t('Student updated'));
    } else {
      const out = await api.post('/api/admin/students', { ...v, password: v.password || undefined });
      toast(t('Student added'));
      if (out.invite_sent) toast(...mailNote(out.mail_provider, out.student.email));
    }
    students.reload();
  };
  const act = listAction(students, toast);

  const sendLink = (x) =>
    confirm({
      title: t('Send {name} a password link?', { name: x.name }),
      confirmLabel: t('Send link'),
      body: t(
        'The student gets an email with a link to choose a new password. It works once, for 30 minutes. Their current password keeps working until they use it.',
      ),
      onConfirm: act(async () => {
        const out = await api.post(`/api/admin/students/${x.id}/password-link`);
        toast(...mailNote(out.mail_provider, x.email));
      }),
    });
  const deactivate = (x) =>
    confirm({
      title: t('Deactivate {name}?', { name: x.name }),
      confirmLabel: t('Deactivate'),
      danger: true,
      body: t(
        'For a student who has left. They are signed out at once and cannot sign in. Seats they reserved on trips that have not left are released. Their history is kept and you can reactivate them later.',
      ),
      onConfirm: act(async () => {
        const out = await api.del(`/api/admin/students/${x.id}`);
        toast(
          out.released_seats
            ? t('Student deactivated. {seats} released.', { seats: tn(out.released_seats, '{n} seat', '{n} seats') })
            : t('Student deactivated'),
        );
      }),
    });

  return (
    <>
      <PageHead
        title={t('Students')}
        actions={
          <button className="btn" onClick={() => setEdit({})}>
            {t('Add student')}
          </button>
        }
      >
        {t(
          'Students usually create their own account. Here the transport office can add a student, correct their route or collection point, help someone who cannot sign in, and deactivate someone who has left.',
        )}
      </PageHead>
      {dialog}
      <SearchSort
        id="stu"
        list={list}
        placeholder={t('Name, email or student number')}
        sorts={[
          ['name', 'Name'],
          ['route', 'Route'],
          ['newest', 'Newest first'],
        ]}
      >
        <StatusFilter status={status} setStatus={setStatus} />
        <label className="tb-filter">
          {t('Route')}
          <select className="input" value={route} onChange={(e) => setRoute(e.target.value)}>
            <RouteOptions routes={allRoutes} extra={<option value="none">{t('No route chosen')}</option>} />
          </select>
        </label>
      </SearchSort>
      <Async state={students} empty={(d) => d.students.length === 0}>
        {(d) => (
          <>
            <div className="table-wrap">
              <table className="t t-cards">
                <thead>
                  <tr>
                    <th>{t('Name')}</th>
                    <th>{t('Student number')}</th>
                    <th>{t('Route')}</th>
                    <th>{t('Collection point')}</th>
                    <th>{t('Status')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.students.map((x) => (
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
                      <td data-label={t('Student number')} className="mono">
                        {x.student_no ?? '—'}
                      </td>
                      <td data-label={t('Route')}>
                        {x.route_code ? (
                          `${x.route_code} · ${x.route_name}`
                        ) : (
                          <span className="muted">{t('No route yet')}</span>
                        )}
                      </td>
                      <td data-label={t('Collection point')}>
                        {x.stop_name ?? <span className="muted">{t('Not chosen yet')}</span>}
                      </td>
                      <td data-label={t('Status')}>
                        <AccountStatus x={x} />
                      </td>
                      <td className="actions">
                        <AccountActions
                          x={x}
                          path="/api/admin/students"
                          act={act}
                          toast={toast}
                          onEdit={setEdit}
                          onSendLink={sendLink}
                          onDeactivate={deactivate}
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
      {students.data?.students.length === 0 &&
        (list.filtered || status !== 'active' || route ? (
          <Empty title={t('No students match')}>{t('Change the search or the filter.')}</Empty>
        ) : (
          <Empty title={t('No students yet')}>
            {t('Students appear here when they create an account, or when you add one.')}
          </Empty>
        ))}
      {edit && (
        <FormModal
          title={edit.id ? t('Edit {name}', { name: edit.name }) : t('Add student')}
          fields={fields(!edit.id, edit)}
          initial={edit}
          note={
            edit.id
              ? t(
                  'If you change the route or collection point, the student is told in the app and their Home page shows the new bus straight away.',
                )
              : null
          }
          onSubmit={save(edit)}
          onClose={() => setEdit(null)}
        />
      )}
    </>
  );
}
