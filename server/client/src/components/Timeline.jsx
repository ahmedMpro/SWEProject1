import { Fragment, useState } from 'react';
import Icon from './Icons';
import { fmtTime } from '../format';
import { t, getLang } from '../i18n';
const pn = (p) => (getLang() === 'ar' && p.name_ar ? p.name_ar : p.name_en);

const MODE = { walk: 'Walk', bus: 'Bus', taxi: 'Taxi', transit: 'Public transport', car: 'Car' };
const modeLabel = (m) => t(MODE[m] ?? 'Unknown');
const fmtRange = (r) => (!r?.[0] ? '—' : r[1] ? `${fmtTime(r[0])} – ${fmtTime(r[1])}` : `${fmtTime(r[0])} –`);
const mins = (a, b) => (a === b ? t('{n} min', { n: a }) : t('{a}–{b} min', { a, b }));
const money = (c) =>
  c[1] === 0 ? t('Free') : c[0] === c[1] ? t('{a} EGP', { a: c[0] }) : t('{a}–{b} EGP', { a: c[0], b: c[1] });

/** A horizontal range bar: where this step falls inside the whole plan. Decorative; the text beside it says the same. */
function RangeBar({ from, to, total }) {
  if (!total || !from || !to) return null;
  const left = Math.max(0, ((new Date(from[0]) - total[0]) / (total[1] - total[0])) * 100);
  const right = Math.min(100, ((new Date(to[1] ?? to[0]) - total[0]) / (total[1] - total[0])) * 100);
  return (
    <span className="tl-bar" aria-hidden="true">
      <i style={{ insetInlineStart: `${left}%`, width: `${Math.max(2, right - left)}%` }} />
    </span>
  );
}

function Backups({ stop, onSwap }) {
  const [open, setOpen] = useState(false);
  const b = stop.backups;
  if (!b || (!b.modes?.length && !b.places?.length && !b.buses?.length)) return null;
  return (
    <div className="tl-backups">
      <button type="button" className="btn sm ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('Backup options')}
      </button>
      {open && (
        <div className="stack-sm">
          {b.modes?.length > 1 && (
            <div>
              <b>{t('Other ways to get there')}</b>
              <ul>
                {b.modes.map((m) => (
                  <li key={m.mode}>
                    {modeLabel(m.mode)}: {mins(m.minutes_min, m.minutes_max)}{' '}
                    <span className="small muted">({t(m.basis)})</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {b.places?.length > 0 && (
            <div>
              <b>{t('Other places that are open')}</b>
              <ul>
                {b.places.map((p) => (
                  <li key={p.place.id}>
                    {pn(p.place)}
                    {p.rough_minutes != null && (
                      <span className="small muted"> · {t('about {n} min away', { n: p.rough_minutes })}</span>
                    )}{' '}
                    <button type="button" className="btn sm secondary" onClick={() => onSwap(stop.index, p.place)}>
                      {t('Use this instead')}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {b.buses?.length > 0 && (
            <div>
              <b>{t('Next buses')}</b>
              <ul>
                {b.buses.map((x) => (
                  <li key={x.trip_id}>
                    {t('Bus {n}', { n: x.bus_number })} · {fmtTime(x.board_at)}{' '}
                    <span className="small muted">({t(x.label)})</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Vertical timeline of legs, stops and locked classes. Every time is a range with its basis.
 * props: plan, modes (chosen per leg), onMode(i, mode), onSwap(stopIndex, place)
 */
export default function Timeline({ plan, onMode, onSwap }) {
  const all = [
    new Date(plan.start_at).getTime(),
    new Date(plan.finish_range?.[1] ?? plan.finish_range?.[0] ?? plan.start_at).getTime(),
  ];
  const total = all[1] > all[0] ? all : null;
  const nextClass = plan.fixed_blocks.find((b) => new Date(b.start_iso) > new Date(plan.start_at));
  const items = [];
  plan.legs.forEach((leg, i) => {
    const stop = plan.stops[i];
    items.push({
      at: new Date(leg.start_range?.[0] ?? plan.start_at).getTime(),
      key: `l${i}`,
      node: (
        <li className="tl-leg">
          <span className="tl-ico">
            <Icon name={leg.mode === 'walk' ? 'walk' : (leg.mode ?? 'alert')} size={18} />
          </span>
          <div className="tl-body">
            {leg.estimable === false ? (
              <b>{t('Cannot estimate the way to {name}', { name: pn(leg.to) })}</b>
            ) : (
              <>
                <div className="tl-leg-head">
                  <b>{modeLabel(leg.mode)}</b>
                  <span className="tl-dur">{mins(leg.minutes_min, leg.minutes_max)}</span>
                  {leg.cost && (
                    <span className={`badge ${leg.cost[1] === 0 ? 'live' : 'navy'}`}>{money(leg.cost)}</span>
                  )}
                </div>
                <div className="small muted">
                  {t('Leave {a}, arrive {b}', { a: fmtRange(leg.start_range), b: fmtRange(leg.end_range) })}
                  {' · '}
                  {t(leg.basis)}
                </div>
                <RangeBar from={leg.start_range} to={leg.end_range} total={total} />
                {leg.options.length > 1 && (
                  <div
                    className="seg tl-modes"
                    role="group"
                    aria-label={t('Way to get to {name}', { name: pn(leg.to) })}
                  >
                    {leg.options.map((o) => (
                      <button
                        key={o.mode}
                        type="button"
                        aria-pressed={o.mode === leg.mode}
                        onClick={() => onMode(i, o.mode)}
                      >
                        <Icon name={o.mode === 'walk' ? 'walk' : o.mode} size={14} /> {modeLabel(o.mode)}
                        {' · '}
                        {mins(o.minutes_min, o.minutes_max)}
                        {o.cost && o.cost[1] > 0 ? ` · ${money(o.cost)}` : ''}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </li>
      ),
    });
    if (stop?.estimable !== false && stop) {
      items.push({
        at: new Date(stop.arrive_range[0]).getTime() + 1,
        key: `s${i}`,
        node: (
          <li className="tl-stop">
            <span className="tl-ico solid">
              <Icon name="pin" size={18} />
            </span>
            <div className="tl-body">
              <div className="tl-stop-head">
                <b>
                  {i + 1}. {pn(stop.place)}
                </b>
                <span className={`badge ${stop.place.area === 'campus' ? 'sky' : 'navy'}`}>
                  {stop.place.area === 'campus' ? t('On campus') : t('Outside campus')}
                </span>
              </div>
              <dl className="tl-times">
                <div>
                  <dt>{t('Arrive')}</dt>
                  <dd>{fmtRange(stop.arrive_range)}</dd>
                </div>
                <div>
                  <dt>{t('Stay')}</dt>
                  <dd>{t('{n} min', { n: stop.stay_min })}</dd>
                </div>
                <div>
                  <dt>{t('Leave')}</dt>
                  <dd>{fmtRange(stop.leave_range)}</dd>
                </div>
              </dl>
              {stop.status !== 'ok' && (
                <span className="badge crit">
                  {stop.status === 'late'
                    ? t('Cannot arrive by {t}', { t: stop.arrive_by })
                    : t('Arriving by {t} is not certain', { t: stop.arrive_by })}
                </span>
              )}
              <Backups stop={stop} onSwap={onSwap} />
            </div>
          </li>
        ),
      });
    }
  });
  plan.fixed_blocks.forEach((b) =>
    items.push({
      at: new Date(b.start_iso).getTime(),
      key: `c${b.start}${b.title}`,
      node: (
        <li className={`tl-class ${b === nextClass ? 'next' : ''}`}>
          <span className="tl-ico">
            <Icon name="lock" size={18} />
          </span>
          <div className="tl-body">
            <b>
              {t('Class')}: {b.title}
            </b>{' '}
            {b === nextClass && <span className="badge warn">{t('Next class')}</span>}
            <div className="small">
              <span dir="ltr">
                {b.start}–{b.end}
              </span>
              {b.location_text ? ` · ${b.location_text}` : ''}
            </div>
          </div>
        </li>
      ),
    }),
  );
  items.sort((a, b) => a.at - b.at);
  return (
    <ol className="timeline" aria-label={t('Your plan, step by step')}>
      <li className="tl-start">
        <span className="tl-ico solid">
          <Icon name="home" size={18} />
        </span>
        <div className="tl-body">
          <div className="tl-stop-head">
            <b>
              {t('Start')}: {pn(plan.origin)}
            </b>
            <span className="small muted">{fmtTime(plan.start_at)}</span>
          </div>
        </div>
      </li>
      {items.map((x) => (
        <Fragment key={x.key}>{x.node}</Fragment>
      ))}
    </ol>
  );
}
