import { useEffect, useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, BusStatusBadge, Empty, useToast, useConfirm, useDebounced } from '../../components/ui';
import Pager from '../../components/Pager';
import { SearchSort } from '../../components/ListTools';
import FormModal from '../../components/FormModal';
import { BUS_STATUS } from '../../format';
import { t } from '../../i18n';
import { POLL } from '../../constants';

export default function Buses() {
  useDocumentTitle('Buses');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [edit, setEdit] = useState(null);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('number');
  const [offset, setOffset] = useState(0);
  const q = useDebounced(search.trim(), 300);
  useEffect(() => {
    setOffset(0);
  }, [filter, q, sort]);
  // paged, filtered and sorted on the server
  const params = new URLSearchParams({
    limit: 25,
    offset,
    sort,
    ...(filter !== 'all' && { status: filter }),
    ...(q && { q }),
  }).toString();
  const buses = usePoll((signal) => api.get(`/api/admin/buses?${params}`, signal), POLL.STATUS, [params]);
  const drivers = usePoll(() => api.get('/api/admin/drivers'), POLL.ONCE);
  const routes = usePoll(() => api.get('/api/admin/routes'), POLL.ONCE);

  const fields = [
    {
      key: 'number',
      label: t('Bus number'),
      required: true,
      max: 20,
      pattern: /^[A-Za-z0-9][A-Za-z0-9 -]*$/,
      patternMsg: t('Bus number may contain letters, digits, spaces and dashes only'),
      validate: (val) =>
        (buses.data?.buses ?? []).some(
          (b) => b.id !== edit?.id && b.number.toLowerCase() === String(val).trim().toLowerCase(),
        )
          ? t('Bus {n} already exists', { n: String(val).trim() })
          : '',
    },
    { key: 'plate', label: t('Plate'), required: true, max: 20 },
    {
      key: 'capacity',
      label: t('Capacity (seats)'),
      type: 'number',
      int: true,
      min: 1,
      max: 120,
      required: true,
      hint: t('1 to 120'),
    },
    // "On a trip" / "Delayed" / "Waiting" follow the bus's trips automatically; the admin only chooses in or out of service.
    {
      key: 'status',
      label: t('Status'),
      type: 'select',
      noBlank: true,
      hint: t('Waiting, on a trip and delayed are shown automatically from the bus’s trips.'),
      options: [
        { value: 'waiting', label: t('In service') },
        { value: 'out_of_service', label: t('Out of service') },
      ],
    },
    {
      key: 'route_id',
      label: t('Assigned route'),
      type: 'select-number',
      options: (routes.data?.routes ?? []).map((r) => ({ value: r.id, label: `${r.code} · ${r.name}` })),
    },
    {
      key: 'driver_id',
      label: t('Assigned driver'),
      type: 'select-number',
      options: (drivers.data?.drivers ?? []).filter((d) => d.active).map((d) => ({ value: d.id, label: d.name })),
    },
    {
      key: 'status_note',
      label: t('Status note'),
      wide: true,
      max: 200,
      hint: t('Shown to students, e.g. the reason a bus is out of service.'),
    },
  ];
  const save = (b) => async (v) => {
    if (b?.id) await api.put(`/api/admin/buses/${b.id}`, v);
    else await api.post('/api/admin/buses', v);
    toast(b?.id ? t('Bus {n} updated', { n: v.number }) : t('Bus {n} added', { n: v.number }));
    buses.reload();
  };
  const rows = buses.data?.buses ?? [];

  return (
    <>
      <PageHead
        title={t('Buses')}
        actions={
          <button className="btn" onClick={() => setEdit({})}>
            {t('Add bus')}
          </button>
        }
      >
        {t('Each bus, its driver and route, and whether it is running.')}
      </PageHead>
      {dialog}
      <SearchSort
        id="bus"
        list={{ search, setSearch, sort, setSort }}
        placeholder={t('Bus number, plate or driver')}
        sorts={[
          ['number', 'Bus number'],
          ['status', 'Status'],
          ['capacity', 'Largest first'],
        ]}
      >
        <div className="seg" role="group" aria-label={t('Filter by status')}>
          <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
            {t('All')}
          </button>
          {Object.entries(BUS_STATUS).map(([k, v]) => (
            <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {t(v)}
            </button>
          ))}
        </div>
      </SearchSort>
      <Async state={buses}>
        {() =>
          rows.length ? (
            <div className="table-wrap">
              <table className="t t-cards">
                <thead>
                  <tr>
                    <th>{t('Bus')}</th>
                    <th>{t('Plate')}</th>
                    <th>{t('Capacity')}</th>
                    <th>{t('Route')}</th>
                    <th>{t('Driver')}</th>
                    <th>{t('Supervisor')}</th>
                    <th>{t('Status')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((b) => (
                    <tr key={b.id}>
                      <td data-label={t('Bus')}>
                        <span className="bus-chip">{b.number}</span>
                      </td>
                      <td data-label={t('Plate')} className="mono">
                        {b.plate ?? '—'}
                      </td>
                      <td data-label={t('Capacity')}>{b.capacity}</td>
                      <td data-label={t('Route')}>{b.route_code ? `${b.route_code} · ${b.route_name}` : '—'}</td>
                      <td data-label={t('Driver')}>
                        {b.driver_name ?? <span className="muted">{t('Unassigned')}</span>}
                      </td>
                      <td data-label={t('Supervisor')}>
                        {b.supervisor ? (
                          <span>
                            {b.supervisor.name}
                            {b.supervisor.phone && (
                              <>
                                <br />
                                <span className="small muted" dir="ltr">
                                  {b.supervisor.phone}
                                </span>
                              </>
                            )}
                          </span>
                        ) : (
                          <span className="muted">{t('None')}</span>
                        )}
                      </td>
                      <td data-label={t('Status')}>
                        <BusStatusBadge status={b.status} />
                        {b.status_note && <div className="small muted">{b.status_note}</div>}
                      </td>
                      <td className="actions">
                        <button className="btn sm secondary" onClick={() => setEdit(b)}>
                          {t('Edit')}
                        </button>
                        <button
                          className="btn sm danger outline"
                          onClick={() =>
                            confirm({
                              title: t('Delete bus {n}?', { n: b.number }),
                              body: t(
                                'Only buses without any trip history can be deleted. Otherwise mark the bus out of service.',
                              ),
                              confirmLabel: t('Delete'),
                              danger: true,
                              onConfirm: async () => {
                                try {
                                  await api.del(`/api/admin/buses/${b.id}`);
                                  toast(t('Bus {n} deleted', { n: b.number }));
                                  buses.reload();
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
          ) : (
            <Empty title={t('No buses match')}>{t('Add a bus or change the filter.')}</Empty>
          )
        }
      </Async>
      {buses.data && (
        <Pager total={buses.data.total} limit={buses.data.limit} offset={buses.data.offset} onChange={setOffset} />
      )}
      {edit && (
        <FormModal
          title={edit.id ? t('Edit bus {n}', { n: edit.number }) : t('Add bus')}
          fields={fields}
          initial={{ ...edit, status: edit.status === 'out_of_service' ? 'out_of_service' : 'waiting' }}
          onSubmit={save(edit)}
          onClose={() => setEdit(null)}
        />
      )}
    </>
  );
}
