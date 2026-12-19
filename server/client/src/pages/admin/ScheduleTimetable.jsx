import { useMemo, useState } from 'react';
import { api } from '../../api';
import { Modal, Empty, useToast } from '../../components/ui';
import { t, tn } from '../../i18n';
import { DAY_KEYS, DAY_SHORT } from '../../format';

const TODAY_KEY = DAY_KEYS[new Date().getDay()];
const DEFAULT_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu'];

// The fixed timetable every route follows.
export const STANDARD_TIMES = {
  to_campus: ['07:15', '08:30', '10:00'],
  from_campus: ['13:30', '15:05', '16:45', '18:15'],
};
const DIRECTIONS = [
  { key: 'to_campus', title: 'Going to university', sub: 'Morning arrivals' },
  { key: 'from_campus', title: 'Leaving university', sub: 'Afternoon and evening departures' },
];

/**
 * Route-first weekly timetable. Cells show how many buses run a slot on a day, so the grid stays the same size
 * with 3 buses or 30; the buses themselves are managed per slot in a dialog.
 */
export default function RouteTimetable({ schedules, routes, buses, reload, onAddTime }) {
  const [routeId, setRouteId] = useState(null);
  const [slot, setSlot] = useState(null); // { direction, time }
  const route = routes.find((r) => r.id === routeId) ?? routes.find((r) => r.active) ?? routes[0];
  const mine = useMemo(() => schedules.filter((s) => s.route_id === route?.id), [schedules, route?.id]);
  const routeBuses = useMemo(() => buses.filter((b) => b.route_id === route?.id), [buses, route?.id]);

  if (!route) return <Empty title={t('No routes yet')}>{t('Create a route first, then build its timetable.')}</Empty>;
  const countFor = (s) => schedules.filter((x) => x.route_id === s.id).length;

  return (
    <div className="stack">
      <div className="card tint stack">
        <div className="row between" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ marginBottom: 2 }}>
              {route.code} · {route.name}
            </h2>
            <span className="small muted">
              {route.active ? t('Active route') : t('Not running')}
              {' · '}
              {t('{n} assigned', { n: tn(routeBuses.length, '{n} bus', '{n} buses') })}
              {' · '}
              {t('{n} departures a week', { n: countFor(route) })}
            </span>
          </div>
          <label className="small" style={{ display: 'grid', gap: 4, fontWeight: 700 }}>
            {t('Route')}
            <select className="input" value={route.id} onChange={(e) => setRouteId(Number(e.target.value))}>
              {routes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code} · {r.name}
                  {r.active ? '' : ` ${t('(not running)')}`}
                </option>
              ))}
            </select>
          </label>
        </div>
        {routes.length <= 8 && (
          <div className="seg" role="group" aria-label={t('Choose a route')}>
            {routes.map((r) => (
              <button key={r.id} aria-pressed={r.id === route.id} onClick={() => setRouteId(r.id)}>
                {r.code}
              </button>
            ))}
          </div>
        )}
      </div>

      {DIRECTIONS.map((dir) => {
        const rows = mine.filter((s) => s.direction === dir.key);
        const times = [...new Set([...STANDARD_TIMES[dir.key], ...rows.map((s) => s.depart_time)])].sort();
        return (
          <section className="card wk" key={dir.key} aria-label={t(dir.title)}>
            <div className="card-head">
              <div>
                <h3>{t(dir.title)}</h3>
                <span className="small muted">
                  {t(dir.sub)} · {t('{n} departures a day', { n: times.length })}
                </span>
              </div>
              <button type="button" className="btn sm secondary" onClick={() => onAddTime(route.id, dir.key)}>
                {t('Add another time')}
              </button>
            </div>
            <div className="table-wrap">
              <table className="wk-grid">
                <thead>
                  <tr>
                    <th scope="col">{t('Departs')}</th>
                    {DAY_KEYS.map((k) => (
                      <th scope="col" key={k} className={k === TODAY_KEY ? 'today' : ''}>
                        {t(DAY_SHORT[k])}
                        {k === TODAY_KEY && <span className="wk-today">{t('Today')}</span>}
                      </th>
                    ))}
                    <th scope="col">{t('Buses')}</th>
                  </tr>
                </thead>
                <tbody>
                  {times.map((tm) => {
                    const atSlot = rows.filter((s) => s.depart_time === tm);
                    const live = atSlot.filter((s) => s.active);
                    return (
                      <tr key={tm}>
                        <th scope="row" className="mono" dir="ltr">
                          {fmt12(tm)}
                        </th>
                        {DAY_KEYS.map((k) => {
                          const n = live.filter((s) => s.days.split(',').includes(k)).length;
                          return (
                            <td key={k} className={k === TODAY_KEY ? 'today' : ''}>
                              <button
                                type="button"
                                className={`wk-count ${n ? '' : 'none'}`}
                                onClick={() => setSlot({ direction: dir.key, time: tm })}
                                aria-label={t('{route}, {time}, {day}: {n}. Manage buses', {
                                  route: route.code,
                                  time: fmt12(tm),
                                  day: t(DAY_SHORT[k]),
                                  n: tn(n, '{n} bus', '{n} buses'),
                                })}
                              >
                                {n || '—'}
                              </button>
                            </td>
                          );
                        })}
                        <td>
                          <button
                            type="button"
                            className="btn sm secondary"
                            onClick={() => setSlot({ direction: dir.key, time: tm })}
                          >
                            {atSlot.length
                              ? t('{n} · Manage', { n: tn(atSlot.length, '{n} bus', '{n} buses') })
                              : t('Assign buses')}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
      <p className="small muted">
        {t(
          'Numbers show how many buses run that departure on that day. Select a number to see and change which buses run it.',
        )}
      </p>

      {slot && (
        <SlotManager
          route={route}
          slot={slot}
          schedules={mine.filter((s) => s.direction === slot.direction && s.depart_time === slot.time)}
          routeBuses={routeBuses}
          allBuses={buses}
          reload={reload}
          onClose={() => setSlot(null)}
        />
      )}
    </div>
  );
}

function SlotManager({ route, slot, schedules, routeBuses, allBuses, reload, onClose }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const [extra, setExtra] = useState('');
  const [removing, setRemoving] = useState(null); // schedule id waiting for the inline "remove?" confirmation
  const dirTitle = t(DIRECTIONS.find((d) => d.key === slot.direction).title);
  const taken = new Set(schedules.map((s) => s.bus_id));
  const free = routeBuses.filter((b) => !taken.has(b.id) && b.status !== 'out_of_service');
  const shown = schedules.filter(
    (s) =>
      (s.bus_number ?? '').toLowerCase().includes(q.trim().toLowerCase()) ||
      (s.driver_name ?? '').toLowerCase().includes(q.trim().toLowerCase()),
  );
  const otherRoute = allBuses.filter(
    (b) => b.route_id !== route.id && !taken.has(b.id) && b.status !== 'out_of_service',
  );

  const run = async (fn, ok) => {
    setBusy(true);
    try {
      await fn();
      if (ok) toast(ok);
      await reload();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const addBus = (b) =>
    api.post('/api/admin/schedules', {
      route_id: route.id,
      bus_id: b.id,
      driver_id: b.driver_id ?? null,
      depart_time: slot.time,
      direction: slot.direction,
      days: DEFAULT_DAYS,
    });
  const toggleDay = (s, d) => {
    const list = s.days.split(',');
    const next = list.includes(d) ? list.filter((x) => x !== d) : [...list, d];
    if (!next.length) {
      toast(t('A bus needs at least one day. Remove it instead.'), 'error');
      return;
    }
    run(() => api.put(`/api/admin/schedules/${s.id}`, { days: DAY_KEYS.filter((k) => next.includes(k)) }));
  };

  return (
    <Modal
      title={`${route.code} · ${fmt12(slot.time)} · ${dirTitle}`}
      onClose={onClose}
      footer={
        <button className="btn" onClick={onClose}>
          {t('Done')}
        </button>
      }
    >
      <div className="stack" style={{ minWidth: 0 }}>
        <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <span className="small muted">
            {t('{n} on this departure', { n: tn(schedules.length, '{n} bus', '{n} buses') })}
          </span>
          {free.length > 0 && (
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() =>
                run(
                  async () => {
                    for (const b of free) await addBus(b);
                  },
                  t('{n} added', { n: tn(free.length, '{n} bus', '{n} buses') }),
                )
              }
            >
              {t('Add all {code} buses ({n})', { code: route.code, n: free.length })}
            </button>
          )}
        </div>

        {schedules.length > 6 && (
          <input
            className="input"
            type="search"
            placeholder={t('Find a bus or driver…')}
            aria-label={t('Find a bus or driver')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        )}

        {schedules.length === 0 && (
          <Empty title={t('No buses on this departure')}>
            {t('Add the buses that run {code} at {time}.', { code: route.code, time: fmt12(slot.time) })}
          </Empty>
        )}
        <ul className="slot-list">
          {shown.map((s) => (
            <li key={s.id} className={s.active ? '' : 'paused'}>
              <div className="slot-who">
                <span className="bus-chip">{s.bus_number ?? '—'}</span>
                {s.lent_from && <span className="badge">{t('Lent from {code}', { code: s.lent_from })}</span>}
                <span className="small muted">
                  {s.driver_name ?? t('Bus driver')}
                  {s.active ? '' : ` · ${t('paused')}`}
                </span>
              </div>
              <div className="slot-days" role="group" aria-label={t('Days for bus {n}', { n: s.bus_number })}>
                {DAY_KEYS.map((k) => {
                  const l = DAY_SHORT[k];
                  return (
                    <button
                      type="button"
                      key={k}
                      disabled={busy}
                      aria-pressed={s.days.split(',').includes(k)}
                      onClick={() => toggleDay(s, k)}
                      title={t(l)}
                    >
                      {t(`${l}.short`) === `${l}.short` ? l.slice(0, 2) : t(`${l}.short`)}
                    </button>
                  );
                })}
              </div>
              <div className="slot-act">
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={busy}
                  onClick={() => run(() => api.put(`/api/admin/schedules/${s.id}`, { active: !s.active }))}
                >
                  {s.active ? t('Pause') : t('Resume')}
                </button>
                {removing === s.id ? (
                  <span
                    className="row"
                    style={{ gap: 6 }}
                    role="group"
                    aria-label={t('Remove bus {n} from this departure?', { n: s.bus_number ?? '—' })}
                  >
                    <span className="small">
                      {t('Remove bus {n} from this departure?', { n: s.bus_number ?? '—' })}
                    </span>
                    <button
                      type="button"
                      className="btn sm danger"
                      disabled={busy}
                      autoFocus
                      onClick={() => {
                        setRemoving(null);
                        run(() => api.del(`/api/admin/schedules/${s.id}`), t('Bus {n} removed', { n: s.bus_number }));
                      }}
                    >
                      {t('Yes, remove')}
                    </button>
                    <button
                      type="button"
                      className="btn sm secondary"
                      disabled={busy}
                      onClick={() => setRemoving(null)}
                    >
                      {t('Keep it')}
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn sm danger outline"
                    disabled={busy}
                    onClick={() => setRemoving(s.id)}
                  >
                    {t('Remove')}
                  </button>
                )}
              </div>
            </li>
          ))}
          {schedules.length > 0 && !shown.length && (
            <li className="small muted">{t('No bus or driver matches “{q}”.', { q })}</li>
          )}
        </ul>

        <div className="field">
          <label htmlFor="slot-add">{t('Add a bus')}</label>
          <select
            id="slot-add"
            className="input"
            value={extra}
            disabled={busy}
            onChange={(e) => {
              const b = allBuses.find((x) => x.id === Number(e.target.value));
              setExtra('');
              if (b) run(() => addBus(b), t('Bus {n} added', { n: b.number }));
            }}
          >
            <option value="">{t('Choose a bus…')}</option>
            {free.length > 0 && (
              <optgroup label={t('{code} buses', { code: route.code })}>
                {free.map((b) => (
                  <option key={b.id} value={b.id}>
                    {t('Bus {n}', { n: b.number })}
                  </option>
                ))}
              </optgroup>
            )}
            {otherRoute.length > 0 && (
              <optgroup label={t('Buses from other routes')}>
                {otherRoute.map((b) => (
                  <option key={b.id} value={b.id}>
                    {t('Bus {n}', { n: b.number })} ({b.route_code ?? t('no route')})
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>
        <p className="small muted">
          {t(
            'New buses run Sunday to Thursday; change the days above. Trips are created from these schedules each day.',
          )}
        </p>
      </div>
    </Modal>
  );
}
