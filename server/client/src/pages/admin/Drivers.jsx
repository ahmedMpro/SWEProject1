import { useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, useToast, useConfirm } from '../../components/ui';
import FormModal from '../../components/FormModal';
import Pager from '../../components/Pager';
import DriverLogins from '../../components/DriverLogins';
import { useServerList, SearchSort } from '../../components/ListTools';
import { t } from '../../i18n';
import { POLL } from '../../constants';

export default function Drivers() {
  useDocumentTitle('Drivers');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [active, setActive] = useState('');
  const list = useServerList('/api/admin/drivers', { filters: { active }, defaultSort: 'name' });
  const drivers = list.state;
  const buses = usePoll(() => api.get('/api/admin/buses'), POLL.ONCE);
  const routes = usePoll(() => api.get('/api/admin/routes'), POLL.ONCE);
  const [edit, setEdit] = useState(null);
  const [assign, setAssign] = useState(null);

  const fields = [
    { key: 'name', label: t('Full name'), required: true, minLength: 2, max: 80 },
    {
      key: 'phone',
      label: t('Phone'),
      type: 'tel',
      digitsOnly: true,
      max: 11,
      pattern: /^[0-9]{11}$/,
      patternMsg: t('Phone must be exactly 11 digits'),
      hint: t('11 digits, e.g. 01001234567'),
    },
    { key: 'license_no', label: t('License number'), max: 30 },
  ];
  // Older records may hold "+20 100 123 4567"; the form shows the same number in its 11-digit local form.
  const localPhone = (p) => {
    const d = (p ?? '').replace(/\D/g, '');
    return /^20\d{10}$/.test(d) ? `0${d.slice(2)}` : d;
  };
  const save = (d) => async (v) => {
    if (d.id) await api.put(`/api/admin/drivers/${d.id}`, v);
    else await api.post('/api/admin/drivers', v);
    toast(d.id ? t('Driver updated') : t('Driver added'));
    drivers.reload();
  };
  // One-click active / inactive: the same PUT the Edit form uses, so the server's rules apply (e.g. not while on a trip).
  const setActiveFlag = async (d, on) => {
    try {
      await api.put(`/api/admin/drivers/${d.id}`, { active: on });
      toast(on ? t('Driver activated') : t('Driver deactivated'));
      drivers.reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const toggle = (d) =>
    d.active
      ? confirm({
          title: t('Deactivate {name}?', { name: d.name }),
          body: d.buses
            ? t(
                'They stay assigned to bus {buses} until you assign someone else. Inactive drivers cannot be assigned to buses.',
                { buses: d.buses },
              )
            : t('Inactive drivers cannot be assigned to buses. You can activate them again at any time.'),
          confirmLabel: t('Deactivate'),
          danger: true,
          onConfirm: () => setActiveFlag(d, false),
        })
      : setActiveFlag(d, true);
  return (
    <>
      <PageHead
        title={t('Drivers')}
        actions={
          <button className="btn" onClick={() => setEdit({ active: true })}>
            {t('Add driver')}
          </button>
        }
      >
        {t('Driver details and assignments. A trip’s responsible driver is shown to students and admins.')}
      </PageHead>
      {dialog}
      <SearchSort
        id="drv"
        list={list}
        placeholder={t('Name, phone or license')}
        sorts={[
          ['name', 'Name'],
          ['newest', 'Newest first'],
        ]}
      >
        <div className="seg" role="group" aria-label={t('Filter by status')}>
          {[
            ['', 'All'],
            ['1', 'Active'],
            ['0', 'Inactive'],
          ].map(([v, l]) => (
            <button key={l} aria-pressed={active === v} onClick={() => setActive(v)}>
              {t(l)}
            </button>
          ))}
        </div>
      </SearchSort>
      <Async state={drivers} empty={(d) => d.drivers.length === 0}>
        {(d) => (
          <>
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>{t('Name')}</th>
                    <th>{t('Phone')}</th>
                    <th>{t('License')}</th>
                    <th>{t('Assigned bus')}</th>
                    <th>{t('Route')}</th>
                    <th>{t('Status')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.drivers.map((x) => (
                    <tr key={x.id}>
                      <td>
                        <b>{x.name}</b>
                      </td>
                      <td className="mono" dir="ltr">
                        {x.phone ?? '—'}
                      </td>
                      <td className="mono">{x.license_no ?? '—'}</td>
                      <td>{x.buses ?? <span className="muted">{t('Unassigned')}</span>}</td>
                      <td>{x.routes ?? '—'}</td>
                      <td>{x.active ? t('Active') : <span className="badge">{t('Inactive')}</span>}</td>
                      <td className="actions">
                        <button className="btn sm" disabled={!x.active} onClick={() => setAssign(x)}>
                          {t('Assign')}
                        </button>
                        <button
                          className="btn sm secondary"
                          onClick={() => setEdit({ ...x, phone: localPhone(x.phone) })}
                        >
                          {t('Edit')}
                        </button>
                        <button
                          className="btn sm secondary"
                          onClick={() => toggle(x)}
                          aria-label={`${x.active ? t('Deactivate') : t('Activate')} · ${x.name}`}
                        >
                          {x.active ? t('Deactivate') : t('Activate')}
                        </button>
                        <button
                          className="btn sm danger outline"
                          onClick={() =>
                            confirm({
                              title: t('Delete {name}?', { name: x.name }),
                              body: t('Drivers with trip history cannot be deleted. Deactivate them instead.'),
                              confirmLabel: t('Delete'),
                              danger: true,
                              onConfirm: async () => {
                                try {
                                  await api.del(`/api/admin/drivers/${x.id}`);
                                  toast(t('Driver deleted'));
                                  drivers.reload();
                                } catch (e) {
                                  toast(e.message, 'error');
                                }
                              },
                            })
                          }
                        >
                          {t('Delete')}
                        </button>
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
      <DriverLogins />
      {drivers.data?.drivers.length === 0 &&
        (list.filtered || active ? (
          <Empty title={t('No drivers match')}>{t('Change the search or the filter.')}</Empty>
        ) : (
          <Empty title={t('No drivers yet')} />
        ))}
      {edit && (
        <FormModal
          title={edit.id ? t('Edit driver') : t('Add driver')}
          fields={fields}
          initial={edit}
          onSubmit={save(edit)}
          onClose={() => setEdit(null)}
        />
      )}
      {assign && (
        <FormModal
          title={t('Assign {name}', { name: assign.name })}
          submitLabel={t('Assign')}
          note={t(
            'This sets the driver on the bus and on its upcoming trips. A bus that is on a trip cannot change driver until it finishes.',
          )}
          fields={[
            {
              key: 'bus_id',
              label: t('Bus'),
              type: 'select-number',
              required: true,
              blank: t('Choose a bus…'),
              options: (buses.data?.buses ?? []).map((b) => ({
                value: b.id,
                label: `${t('Bus {n}', { n: b.number })}${b.driver_name ? ` ${t('(now {name})', { name: b.driver_name })}` : ''}`,
              })),
            },
            {
              key: 'route_id',
              label: t('Route (optional)'),
              type: 'select-number',
              blank: t('Keep the bus’s route'),
              options: (routes.data?.routes ?? [])
                .filter((r) => r.active)
                .map((r) => ({ value: r.id, label: `${r.code} · ${r.name}` })),
            },
          ]}
          onSubmit={async (v) => {
            const out = await api.post(`/api/admin/drivers/${assign.id}/assign`, v);
            toast(t('Driver assigned'));
            for (const b of out.left_without_driver ?? []) {
              toast(
                b.upcoming_trips
                  ? t('Bus {n} now has no driver and {k} upcoming trip(s). Assign a driver to it.', {
                      n: b.number,
                      k: b.upcoming_trips,
                    })
                  : t('Bus {n} now has no driver.', { n: b.number }),
                'error',
              );
            }
            drivers.reload();
            buses.reload();
          }}
          onClose={() => setAssign(null)}
        />
      )}
    </>
  );
}
