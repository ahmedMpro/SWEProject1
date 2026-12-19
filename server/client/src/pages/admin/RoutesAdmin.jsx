import { useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, useToast, useConfirm } from '../../components/ui';
import FormModal from '../../components/FormModal';
import TransitMap from '../../components/TransitMap';
import { t, tn } from '../../i18n';
import { POLL } from '../../constants';

export default function RoutesAdmin() {
  useDocumentTitle('Routes & stops');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const data = usePoll(() => api.get('/api/admin/routes'), POLL.ONCE);
  const [editRoute, setEditRoute] = useState(null);
  const [editStop, setEditStop] = useState(null);
  const [order, setOrder] = useState(null); // {route, ids}
  const [tab, setTab] = useState('routes');
  const campus = data.data?.stops.find((s) => s.is_campus);

  const saveRoute = (r) => async (v) => {
    if (!r.id) {
      await api.post('/api/admin/routes', v);
      toast(t('Route created'));
      data.reload();
      return;
    }
    try {
      await api.put(`/api/admin/routes/${r.id}`, v);
      toast(t('Route updated'));
      data.reload();
    } catch (e) {
      if (e.code !== 'route_has_students') throw e;
      // QA-BR006: the server refused because students ride this route. Ask, then tell them.
      const n = e.details?.students ?? 0;
      confirm({
        title: 'Switch this route off?',
        body: tn(
          n,
          '{n} student uses this route. They will get a notification that it is no longer running and will be asked to choose another route.',
          '{n} students use this route. They will get a notification that it is no longer running and will be asked to choose another route.',
        ),
        confirmLabel: 'Switch off and notify',
        danger: true,
        onConfirm: async () => {
          try {
            const out = await api.put(`/api/admin/routes/${r.id}`, { ...v, confirm: true });
            toast(
              tn(
                out.notified,
                'Route switched off. {n} student notified.',
                'Route switched off. {n} students notified.',
              ),
            );
            data.reload();
          } catch (e2) {
            toast(e2.message, 'error');
          }
        },
      });
    }
  };
  const saveStop = (s) => async (v) => {
    if (s.id) await api.put(`/api/admin/stops/${s.id}`, v);
    else await api.post('/api/admin/stops', v);
    toast(s.id ? t('Collection point updated') : t('Collection point added'));
    data.reload();
  };
  const saveOrder = async () => {
    try {
      await api.put(`/api/admin/routes/${order.route.id}/stops`, { stop_ids: order.ids });
      toast(t('Stop order saved'));
      setOrder(null);
      data.reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const move = (i, d) =>
    setOrder((o) => {
      const ids = [...o.ids];
      const j = i + d;
      if (j < 0 || j >= ids.length) return o;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      return { ...o, ids };
    });

  const routeFields = [
    {
      key: 'code',
      label: t('Code'),
      required: true,
      max: 12,
      hint: t('e.g. R5'),
      pattern: /^[A-Za-z0-9-]+$/,
      patternMsg: t('Code may contain letters, digits and dashes only'),
      validate: (val) =>
        (data.data?.routes ?? []).some(
          (r) => r.id !== editRoute?.id && r.code.toLowerCase() === String(val).trim().toLowerCase(),
        )
          ? t('Route {code} already exists', { code: String(val).trim().toUpperCase() })
          : '',
    },
    { key: 'name', label: t('Name'), required: true, max: 60 },
    { key: 'area', label: t('Area'), max: 60, hint: t('e.g. New Cairo, Heliopolis') },
    {
      key: 'avg_speed_kmh',
      label: t('Average speed (km/h)'),
      type: 'number',
      min: 5,
      max: 90,
      required: true,
      hint: t('5 to 90. Used for scheduled ETA estimates.'),
    },
    { key: 'active', label: t('Route is running'), type: 'checkbox' },
  ];
  const stopFields = [
    { key: 'name', label: t('Name'), required: true, max: 80 },
    { key: 'area', label: t('Area'), max: 60 },
    {
      key: 'lat',
      label: t('Latitude'),
      type: 'number',
      step: 'any',
      min: -90,
      max: 90,
      required: true,
      hint: t('Decimal degrees, e.g. 30.0444'),
    },
    {
      key: 'lng',
      label: t('Longitude'),
      type: 'number',
      step: 'any',
      min: -180,
      max: 180,
      required: true,
      hint: t('e.g. 31.2357'),
    },
    { key: 'active', label: t('Active'), type: 'checkbox' },
  ];
  const stopById = (id) => data.data.stops.find((s) => s.id === id);

  return (
    <>
      <PageHead
        title={t('Routes & collection points')}
        actions={
          <>
            <button className="btn secondary" onClick={() => setEditStop({ active: true })}>
              {t('Add collection point')}
            </button>
            <button className="btn" onClick={() => setEditRoute({ active: true, avg_speed_kmh: 28 })}>
              {t('Add route')}
            </button>
          </>
        }
      >
        {t(
          'Define each route and the order of its collection points. Every trip starts and ends at the campus automatically.',
        )}
      </PageHead>
      {dialog}
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'routes'} onClick={() => setTab('routes')}>
          {t('Routes')}
        </button>
        <button role="tab" aria-selected={tab === 'stops'} onClick={() => setTab('stops')}>
          {t('All collection points')}
        </button>
      </div>
      <Async state={data}>
        {(d) =>
          tab === 'routes' ? (
            <div className="split">
              <div className="stack">
                {d.routes.map((r) => (
                  <section className="card" key={r.id}>
                    <div className="card-head">
                      <div>
                        <h3>
                          {r.code} · {r.name}
                        </h3>
                        <span className="small muted">
                          {r.area ?? '—'} · {t('{n} km/h avg', { n: r.avg_speed_kmh })}
                        </span>
                      </div>
                      <div className="row">
                        <span className={`badge ${r.active ? 'sky' : 'crit'}`}>
                          {r.active ? t('Running') : t('Inactive')}
                        </span>
                        <button className="btn sm secondary" onClick={() => setEditRoute(r)}>
                          {t('Edit')}
                        </button>
                        <button
                          className="btn sm secondary"
                          onClick={() => setOrder({ route: r, ids: r.stops.map((s) => s.id) })}
                        >
                          {t('Stops & order')}
                        </button>
                        <button
                          className="btn sm danger outline"
                          onClick={() =>
                            confirm({
                              title: t('Delete route {code}?', { code: r.code }),
                              body: t(
                                'Routes used by buses, schedules or trips cannot be deleted. Deactivate them instead.',
                              ),
                              confirmLabel: t('Delete'),
                              danger: true,
                              onConfirm: async () => {
                                try {
                                  await api.del(`/api/admin/routes/${r.id}`);
                                  toast(t('Route deleted'));
                                  data.reload();
                                } catch (e) {
                                  toast(e.message, 'error');
                                }
                              },
                            })
                          }
                        >
                          {t('Delete')}
                        </button>
                      </div>
                    </div>
                    {r.stops.length ? (
                      <ol className="journey">
                        <li>
                          <span className="pip" style={{ borderColor: 'var(--ink)' }} />
                          <span className="muted">{t('{name} (start)', { name: campus?.name })}</span>
                          <span />
                        </li>
                        {r.stops.map((s) => (
                          <li key={s.id}>
                            <span className="pip" />
                            <b>{s.name}</b>
                            <span className="small mono muted" dir="ltr">
                              {s.lat.toFixed(4)}, {s.lng.toFixed(4)}
                            </span>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <Empty title={t('No collection points yet')}>{t('Use “Stops & order” to add some.')}</Empty>
                    )}
                  </section>
                ))}
              </div>
              <TransitMap campus={campus} routes={d.routes} trips={[]} />
            </div>
          ) : (
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>{t('Name')}</th>
                    <th>{t('Area')}</th>
                    <th>{t('Coordinates')}</th>
                    <th>{t('Used by')}</th>
                    <th>{t('Status')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.stops.map((s) => (
                    <tr key={s.id}>
                      <td>
                        <b>{s.name}</b>
                        {s.is_campus ? (
                          <span className="badge navy" style={{ marginLeft: 8 }}>
                            {t('Campus')}
                          </span>
                        ) : null}
                      </td>
                      <td>{s.area ?? '—'}</td>
                      <td className="mono small" dir="ltr">
                        {s.lat.toFixed(5)}, {s.lng.toFixed(5)}
                      </td>
                      <td>{s.is_campus ? t('All routes') : t('{n} route(s)', { n: s.route_count })}</td>
                      <td>{s.active ? t('Active') : t('Inactive')}</td>
                      <td className="actions">
                        <button className="btn sm secondary" onClick={() => setEditStop(s)}>
                          {t('Edit')}
                        </button>
                        {!s.is_campus && (
                          <button
                            className="btn sm danger outline"
                            onClick={() =>
                              confirm({
                                title: t('Delete {name}?', { name: s.name }),
                                body: t('Collection points still on a route cannot be deleted.'),
                                confirmLabel: t('Delete'),
                                danger: true,
                                onConfirm: async () => {
                                  try {
                                    await api.del(`/api/admin/stops/${s.id}`);
                                    toast(t('Collection point deleted'));
                                    data.reload();
                                  } catch (e) {
                                    toast(e.message, 'error');
                                  }
                                },
                              })
                            }
                          >
                            {t('Delete')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Async>
      {editRoute && (
        <FormModal
          title={editRoute.id ? t('Edit route {code}', { code: editRoute.code }) : t('Add route')}
          fields={routeFields}
          initial={editRoute}
          onSubmit={saveRoute(editRoute)}
          onClose={() => setEditRoute(null)}
        />
      )}
      {editStop && (
        <FormModal
          title={editStop.id ? t('Edit collection point') : t('Add collection point')}
          fields={stopFields}
          validate={(v) =>
            v.lat !== '' && v.lng !== '' && Number(v.lat) === 0 && Number(v.lng) === 0
              ? { lat: t('Latitude and longitude cannot both be 0') }
              : {}
          }
          initial={editStop}
          onSubmit={saveStop(editStop)}
          onClose={() => setEditStop(null)}
        />
      )}
      {order && data.data && (
        <div className="modal-back">
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="ord">
            <h2 id="ord">{t('Stops for {code} · {name}', { code: order.route.code, name: order.route.name })}</h2>
            <p className="small muted">
              {t(
                'Order is the pickup order after leaving the campus. The bus returns to the campus after the last stop.',
              )}
            </p>
            <ol className="stack-sm" style={{ paddingLeft: 20 }}>
              {order.ids.map((id, i) => (
                <li key={id}>
                  <div className="row between">
                    <b>{stopById(id)?.name}</b>
                    <span className="row" style={{ gap: 4 }}>
                      <button
                        className="btn sm secondary"
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                        aria-label={t('Move {name} up', { name: stopById(id)?.name })}
                      >
                        ↑
                      </button>
                      <button
                        className="btn sm secondary"
                        disabled={i === order.ids.length - 1}
                        onClick={() => move(i, 1)}
                        aria-label={t('Move {name} down', { name: stopById(id)?.name })}
                      >
                        ↓
                      </button>
                      <button
                        className="btn sm danger outline"
                        onClick={() => setOrder({ ...order, ids: order.ids.filter((x) => x !== id) })}
                      >
                        {t('Remove')}
                      </button>
                    </span>
                  </div>
                </li>
              ))}
            </ol>
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="addstop">{t('Add a collection point')}</label>
              <select
                id="addstop"
                className="input"
                value=""
                onChange={(e) => e.target.value && setOrder({ ...order, ids: [...order.ids, Number(e.target.value)] })}
              >
                <option value="">{t('Choose…')}</option>
                {data.data.stops
                  .filter((s) => !s.is_campus && s.active && !order.ids.includes(s.id))
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="foot">
              <button className="btn secondary" onClick={() => setOrder(null)}>
                {t('Cancel')}
              </button>
              <button className="btn" onClick={saveOrder}>
                {t('Save order')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
