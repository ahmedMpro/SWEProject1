import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, TripStatusBadge, useToast, useConfirm } from '../../components/ui';
import FormModal from '../../components/FormModal';
import { fmtTime, fmtLate, todayStr, tripVerb, fmt12, DAY_KEYS, DAY_SHORT } from '../../format';
import { t, isAr } from '../../i18n';
import RouteTimetable from './ScheduleTimetable';
import { POLL } from '../../constants';

// Compact "⋯" menu so a table row keeps one clear primary action. Fixed-positioned so the table's scroll area cannot clip it.
function RowMenu({ label, items }) {
  const [pos, setPos] = useState(null);
  const btn = useRef(null);
  useEffect(() => {
    if (!pos) return undefined;
    const close = () => setPos(null);
    const key = (e) => {
      if (e.key === 'Escape') {
        close();
        btn.current?.focus();
      }
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', key);
    };
  }, [pos]);
  const open = () => {
    const r = btn.current.getBoundingClientRect();
    const up = window.innerHeight - r.bottom < items.length * 42 + 20;
    setPos({
      ...(isAr() ? { left: Math.max(8, r.left) } : { right: window.innerWidth - r.right }),
      ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
    });
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="btn sm secondary more-btn"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!pos}
        onClick={() => (pos ? setPos(null) : open())}
      >
        ⋯
      </button>
      {pos && (
        <>
          <div className="menu-scrim" onClick={() => setPos(null)} />
          <div className="row-menu" role="menu" style={pos}>
            {items.map((it) => (
              <button
                key={it.label}
                type="button"
                role="menuitem"
                className={it.danger ? 'danger' : ''}
                autoFocus={it === items[0]}
                onClick={() => {
                  setPos(null);
                  it.onClick();
                }}
              >
                {it.label}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}

export const DIR_LABEL = { to_campus: 'To university', from_campus: 'From university' };

export default function Schedules() {
  useDocumentTitle('Schedules & trips');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [tab, setTab] = useState('trips');
  const [date, setDate] = useState(todayStr());
  const sched = usePoll(() => api.get('/api/admin/schedules'), POLL.ONCE);
  const trips = usePoll(() => api.get(`/api/admin/trips?date=${date}`), POLL.LIVE, [date]);
  const buses = usePoll(() => api.get('/api/admin/buses'), POLL.ONCE);
  const routes = usePoll(() => api.get('/api/admin/routes'), POLL.ONCE);
  const drivers = usePoll(() => api.get('/api/admin/drivers'), POLL.ONCE);
  const [editSched, setEditSched] = useState(null);
  const [newTrip, setNewTrip] = useState(false);
  const [delay, setDelay] = useState(null);
  const [policy, setPolicy] = useState(null);

  const bOpts = (buses.data?.buses ?? []).map((b) => ({ value: b.id, label: t('Bus {n}', { n: b.number }) }));
  const rOpts = (routes.data?.routes ?? [])
    .filter((r) => r.active)
    .map((r) => ({ value: r.id, label: `${r.code} · ${r.name}` }));
  const dOpts = (drivers.data?.drivers ?? []).filter((d) => d.active).map((d) => ({ value: d.id, label: d.name }));

  const status = async (t, s) => {
    try {
      await api.patch(`/api/admin/trips/${t.id}/status`, { status: s });
      toast(tripVerb(s));
      trips.refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const loadStandard = async () => {
    try {
      const r = await api.post('/api/admin/schedules/standard', {});
      toast(t('Standard timetable loaded ({n} departures)', { n: r.created }));
      sched.reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const generate = async () => {
    try {
      const r = await api.post('/api/admin/trips/generate', { date });
      toast(
        r.created ? t('{n} trip(s) created from schedules', { n: r.created }) : t('Trips for this date already exist'),
      );
      trips.reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  return (
    <>
      <PageHead
        title={t('Trips & timetable')}
        actions={
          tab === 'trips' ? (
            <>
              <button className="btn secondary" onClick={generate}>
                {t('Create trips from the timetable')}
              </button>
              <button className="btn" onClick={() => setNewTrip(true)}>
                {t('Add an extra trip')}
              </button>
            </>
          ) : (
            <>
              <button
                className="btn secondary"
                onClick={() =>
                  confirm({
                    title: t('Load the standard timetable?'),
                    body: t(
                      'This replaces every weekly schedule with the standard times: to university 7:15, 8:30, 10:00 AM and from university 1:30, 3:05, 4:45, 6:15 PM, for every route, with all of that route’s buses assigned, Sunday to Thursday. Trips that already exist are kept.',
                    ),
                    confirmLabel: t('Replace schedules'),
                    onConfirm: loadStandard,
                  })
                }
              >
                {t('Load standard timetable')}
              </button>
              <button className="btn" onClick={() => setEditSched({ active: true })}>
                {t('Add schedule')}
              </button>
            </>
          )
        }
      >
        {t(
          'The weekly timetable shows when buses come to and leave the university each day; trips are the individual runs. Compare the planned departure with what actually happened.',
        )}
      </PageHead>
      {dialog}
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'trips'} onClick={() => setTab('trips')}>
          {t('Trips')}
        </button>
        <button role="tab" aria-selected={tab === 'schedules'} onClick={() => setTab('schedules')}>
          {t('Weekly timetable')}
        </button>
      </div>

      {tab === 'trips' ? (
        <>
          <div className="field" style={{ maxWidth: 220 }}>
            <label htmlFor="d">{t('Date')}</label>
            <input
              id="d"
              type="date"
              className="input"
              value={date}
              onChange={(e) => e.target.value && setDate(e.target.value)}
            />
          </div>
          <Async state={trips}>
            {(d) =>
              d.trips.length ? (
                <div className="table-wrap">
                  <table className="t t-cards">
                    <thead>
                      <tr>
                        <th>{t('Planned')}</th>
                        <th>{t('Bus')}</th>
                        <th>{t('Route')}</th>
                        <th>{t('Driver')}</th>
                        <th>{t('Actual')}</th>
                        <th>{t('Left vs plan')}</th>
                        <th>{t('Status')}</th>
                        <th>{t('Seats')}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {d.trips.map((tr) => (
                        <tr key={tr.id}>
                          <td data-label={t('Planned')} className="mono">
                            {fmtTime(tr.scheduled_departure)}
                            {tr.source === 'demo' && <div className="small muted">{t('demo')}</div>}
                          </td>
                          <td data-label={t('Bus')}>
                            <span className="bus-chip">{tr.bus.number}</span>
                            {tr.lent_from && (
                              <div>
                                <span className="badge">{t('Lent from {code}', { code: tr.lent_from })}</span>
                              </div>
                            )}
                          </td>
                          <td data-label={t('Route')}>
                            {tr.route.code} · {tr.route.name}
                            {tr.direction && <div className="small muted">{t(DIR_LABEL[tr.direction])}</div>}
                          </td>
                          <td data-label={t('Driver')}>{tr.driver?.name ?? '—'}</td>
                          <td data-label={t('Actual')} className="mono">
                            {tr.actual_departure ? fmtTime(tr.actual_departure) : '—'}
                          </td>
                          <td data-label={t('Left vs plan')}>
                            {tr.departure_variance_min == null ? (
                              tr.overdue_minutes > 0 ? (
                                <span className="badge warn">{t('{d} late', { d: fmtLate(tr.overdue_minutes) })}</span>
                              ) : (
                                '—'
                              )
                            ) : (
                              <span
                                className={`badge ${Math.abs(tr.departure_variance_min) > 5 ? 'warn' : ''}`}
                                dir="ltr"
                              >
                                {tr.departure_variance_min > 0 ? '+' : ''}
                                {t('{n} min', { n: tr.departure_variance_min })}
                              </span>
                            )}
                          </td>
                          <td data-label={t('Status')}>
                            <TripStatusBadge trip={tr} />
                          </td>
                          <td data-label={t('Seats')}>
                            {tr.seats.reserved}/{tr.seats.capacity}
                          </td>
                          <td className="actions">
                            <div className="row-actions">
                              {['scheduled', 'preparing'].includes(tr.status) && (
                                <button className="btn sm" onClick={() => status(tr, 'departed')}>
                                  {t('Depart')}
                                </button>
                              )}
                              {tr.status === 'departed' && (
                                <button className="btn sm" onClick={() => status(tr, 'completed')}>
                                  {t('Complete')}
                                </button>
                              )}
                              {!['completed', 'cancelled'].includes(tr.status) && (
                                <RowMenu
                                  label={t('More actions for {time} trip, bus {n}', {
                                    time: fmtTime(tr.scheduled_departure),
                                    n: tr.bus.number,
                                  })}
                                  items={[
                                    ...(tr.status === 'scheduled'
                                      ? [{ label: t('Mark as preparing'), onClick: () => status(tr, 'preparing') }]
                                      : []),
                                    { label: t('Set delay…'), onClick: () => setDelay(tr) },
                                    { label: t('Edit trip…'), onClick: () => setPolicy(tr) },
                                    {
                                      label: t('Cancel trip…'),
                                      danger: true,
                                      onClick: () =>
                                        confirm({
                                          title: t('Cancel this trip?'),
                                          body: t(
                                            '{time} · Bus {n}. Reservations are released and students notified.',
                                            { time: fmtTime(tr.scheduled_departure), n: tr.bus.number },
                                          ),
                                          confirmLabel: t('Cancel trip'),
                                          danger: true,
                                          onConfirm: () => status(tr, 'cancelled'),
                                        }),
                                    },
                                  ]}
                                />
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty title={t('No trips on this date')}>
                  {t('Generate them from the weekly schedules or add a one-off trip.')}
                </Empty>
              )
            }
          </Async>
        </>
      ) : (
        <Async state={sched}>
          {(d) => (
            <>
              {d.schedules.length === 0 && (
                <div className="alert info">
                  {t(
                    'No weekly schedule yet. Use “Load standard timetable” to give every route the standard times, or open a departure below and assign buses.',
                  )}
                </div>
              )}
              <RouteTimetable
                schedules={d.schedules}
                routes={routes.data?.routes ?? []}
                buses={buses.data?.buses ?? []}
                reload={sched.reload}
                onAddTime={(route_id, direction) => setEditSched({ active: true, route_id, direction })}
              />
            </>
          )}
        </Async>
      )}

      {editSched && (
        <ScheduleForm
          s={editSched}
          rOpts={rOpts}
          bOpts={bOpts}
          dOpts={dOpts}
          onClose={() => setEditSched(null)}
          onDelete={(x) => {
            setEditSched(null);
            confirm({
              title: t('Delete this schedule?'),
              body: t('{time} · {code} · Bus {n}. Existing trips are kept; no new trips will be generated.', {
                time: fmt12(x.depart_time),
                code: x.route_code,
                n: x.bus_number ?? '—',
              }),
              confirmLabel: t('Delete'),
              danger: true,
              onConfirm: async () => {
                try {
                  await api.del(`/api/admin/schedules/${x.id}`);
                  toast(t('Schedule deleted'));
                  sched.reload();
                } catch (e) {
                  toast(e.message, 'error');
                }
              },
            });
          }}
          onSaved={() => {
            toast(t('Schedule saved'));
            sched.reload();
          }}
        />
      )}
      {newTrip && (
        <FormModal
          title={t('Add an extra trip')}
          fields={[
            {
              key: 'bus_id',
              label: t('Bus'),
              type: 'select-number',
              required: true,
              blank: t('Choose…'),
              options: bOpts,
            },
            {
              key: 'route_id',
              label: t('Route'),
              type: 'select-number',
              required: true,
              blank: t('Choose…'),
              options: rOpts,
            },
            {
              key: 'direction',
              label: t('Direction'),
              type: 'select',
              noBlank: true,
              options: [
                { value: 'to_campus', label: t('To university') },
                { value: 'from_campus', label: t('From university') },
              ],
            },
            { key: 'driver_id', label: t('Driver'), type: 'select-number', blank: t('Bus’s driver'), options: dOpts },
            {
              key: 'date',
              label: t('Date'),
              type: 'date',
              required: true,
              validate: (val) => (val < todayStr() ? t('The date cannot be in the past') : ''),
            },
            { key: 'time', label: t('Departure time'), type: 'time', required: true },
            {
              key: 'outside_limit',
              label: t('Seats open to other routes'),
              type: 'number',
              int: true,
              min: 0,
              max: 120,
              hint: t('Cannot exceed the bus capacity.'),
            },
            { key: 'allow_outside', label: t('Allow other routes'), type: 'checkbox' },
          ]}
          validate={(v) => {
            const out = {};
            const cap = (buses.data?.buses ?? []).find((b) => b.id === Number(v.bus_id))?.capacity;
            if (cap != null && v.outside_limit !== '' && Number(v.outside_limit) > cap)
              out.outside_limit = t('Cannot exceed the bus capacity ({n})', { n: cap });
            return out;
          }}
          initial={{ date, outside_limit: 10, allow_outside: true, direction: 'to_campus' }}
          onSubmit={async (v) => {
            await api.post('/api/admin/trips', v);
            toast(t('Trip added'));
            trips.reload();
          }}
          onClose={() => setNewTrip(false)}
        />
      )}
      {delay && (
        <FormModal
          title={t('Delay for {time} · Bus {n}', { time: fmtTime(delay.scheduled_departure), n: delay.bus.number })}
          submitLabel={t('Apply and notify')}
          note={t('Students on this route are notified. Set 0 to clear the delay.')}
          fields={[
            {
              key: 'minutes',
              label: t('Delay (minutes)'),
              type: 'number',
              int: true,
              min: 0,
              max: 240,
              required: true,
              hint: t('0 to 240'),
            },
          ]}
          initial={{ minutes: delay.delay_minutes }}
          onSubmit={async (v) => {
            await api.patch(`/api/admin/trips/${delay.id}/delay`, v);
            toast(t('Delay saved'));
            trips.refresh();
          }}
          onClose={() => setDelay(null)}
        />
      )}
      {policy && (
        <FormModal
          title={t('Edit trip {time} · Bus {n}', { time: fmtTime(policy.scheduled_departure), n: policy.bus.number })}
          fields={[
            { key: 'time', label: t('Departure time'), type: 'time', hint: t('Leave unchanged to keep it.') },
            {
              key: 'driver_id',
              label: t('Responsible driver'),
              type: 'select-number',
              blank: t('— none —'),
              options: dOpts,
            },
            { key: 'allow_outside', label: t('Allow students from other routes'), type: 'checkbox' },
            {
              key: 'outside_limit',
              label: t('Seats open to other routes'),
              type: 'number',
              int: true,
              min: 0,
              max: Math.min(120, policy.seats.capacity),
              hint: t('0 to {n} (bus capacity)', { n: policy.seats.capacity }),
            },
          ]}
          initial={{
            driver_id: policy.driver?.id ?? '',
            allow_outside: policy.allow_outside,
            outside_limit: policy.outside_limit,
            time: '',
          }}
          onSubmit={async (v) => {
            const body = { ...v };
            if (!body.time) delete body.time;
            await api.patch(`/api/admin/trips/${policy.id}`, body);
            toast(t('Trip updated'));
            trips.refresh();
          }}
          onClose={() => setPolicy(null)}
        />
      )}
    </>
  );
}

function ScheduleForm({ s, rOpts, bOpts, dOpts, onClose, onSaved, onDelete }) {
  const [days, setDays] = useState(s.days ?? ['sun', 'mon', 'tue', 'wed', 'thu']);
  const toggle = (d) => setDays((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d]));
  const noDays = days.length === 0;
  return (
    <FormModal
      title={s.id ? t('Edit schedule') : t('Add schedule')}
      onClose={onClose}
      fields={[
        {
          key: 'route_id',
          label: t('Route'),
          type: 'select-number',
          required: true,
          blank: t('Choose…'),
          options: rOpts,
        },
        { key: 'bus_id', label: t('Bus'), type: 'select-number', required: true, blank: t('Choose…'), options: bOpts },
        {
          key: 'direction',
          label: t('Direction'),
          type: 'select',
          noBlank: true,
          options: [
            { value: 'to_campus', label: t('Going to university') },
            { value: 'from_campus', label: t('Leaving university') },
          ],
        },
        {
          key: 'driver_id',
          label: t('Driver'),
          type: 'select-number',
          blank: t('Use the bus’s driver'),
          options: dOpts,
        },
        { key: 'depart_time', label: t('Departure time'), type: 'time', required: true },
        { key: 'active', label: t('Schedule is active'), type: 'checkbox' },
      ]}
      initial={{ direction: 'to_campus', ...s }}
      onSubmit={async (v) => {
        if (noDays) throw new Error(t('Choose at least one day the schedule runs on'));
        const body = { ...v, days };
        if (s.id) await api.put(`/api/admin/schedules/${s.id}`, body);
        else await api.post('/api/admin/schedules', body);
        onSaved();
      }}
    >
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="label">{t('Runs on')}</legend>
        <div className="seg" role="group" aria-label={t('Days of the week')}>
          {DAY_KEYS.map((k) => (
            <button type="button" key={k} aria-pressed={days.includes(k)} onClick={() => toggle(k)}>
              {t(DAY_SHORT[k])}
            </button>
          ))}
        </div>
        {noDays && (
          <span className="field-error" role="alert">
            {t('Choose at least one day')}
          </span>
        )}
      </fieldset>
      {s.id && (
        <button
          type="button"
          className="btn sm danger outline"
          style={{ justifySelf: 'start' }}
          onClick={() => onDelete(s)}
        >
          {t('Delete this schedule')}
        </button>
      )}
    </FormModal>
  );
}
