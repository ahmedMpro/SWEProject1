import { useEffect, useRef, useState } from 'react';
import Icon from './Icons';
import { t, tn } from '../i18n';
import { MINUTE_MS } from '../constants';

const REDUCE = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Counts up to n (and from the old value to a new one when n changes). */
function nextDepartureText({ unavailable, hasNext, mins }) {
  if (unavailable) return '—';
  if (!hasNext) return t('No buses are running or about to leave right now.');
  return mins > 0 ? t('Departs in {n} min', { n: mins }) : t('Boarding now');
}

function Count({ n }) {
  const [v, setV] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (n == null) return undefined;
    if (REDUCE) {
      setV(n);
      return undefined;
    }
    const a = from.current,
      t0 = performance.now();
    let raf;
    const f = (now) => {
      const p = Math.min(1, (now - t0) / 800);
      const val = Math.round(a + (n - a) * (1 - (1 - p) ** 3));
      setV(val);
      from.current = val;
      if (p < 1) raf = requestAnimationFrame(f);
    };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, [n]);
  return n == null ? '—' : v;
}

/** One status board instead of four loose tiles. */
export function OverviewBoard({ o, routes, trips, colorOf, unavailable = false }) {
  const total = o?.buses_total ?? 0;
  const live = o?.trips_live ?? null,
    waiting = o?.trips_waiting ?? null,
    ra = o?.routes_active ?? null,
    upd = o?.updates ?? null;
  const next = trips.find((x) => x.status !== 'departed');
  const dep = next?.expected_departure ? new Date(next.expected_departure) : null;
  const depOk = dep && !Number.isNaN(dep.getTime());
  const mins = depOk ? Math.round((dep.getTime() - Date.now()) / MINUTE_MS) : null;
  const off = routes.filter((r) => r.active === 0);
  return (
    <div className="ov-board">
      <div className="ov-top">
        <span className="ov-live">
          <i />
          {t(unavailable ? 'Live data unavailable' : 'Network live')}
        </span>
        <span>{t('Refreshes every 20 seconds')}</span>
      </div>
      {unavailable && (
        <p className="ov-sub" role="status">
          {t(
            'The live bus status could not be loaded. The numbers below are hidden until it is back; the planned departures still work.',
          )}
        </p>
      )}
      <div className="ov-cells">
        <article className="ov-cell">
          <div className="ov-h">
            <span>{t('Buses on the road')}</span>
            <Icon name="bus" />
          </div>
          <div className="ov-num">
            <Count n={live} />
            {total > 0 && <small>{t('of {n}', { n: total })}</small>}
          </div>
          <div className="ov-viz" aria-hidden="true">
            {Array.from({ length: Math.min(total, 8) }, (_, i) => (
              <i key={i} className={`ov-pip${i < (live || 0) ? ' on' : ''}`} />
            ))}
          </div>
          <p className="ov-sub">
            {unavailable || live == null
              ? '—'
              : total > 0
                ? t('{a} driving, {b} parked at the university.', { a: live, b: Math.max(0, total - live) })
                : t('No buses are in service.')}
          </p>
        </article>
        <article className="ov-cell">
          <div className="ov-h">
            <span>{t('Waiting / soon')}</span>
            <Icon name="clock" />
          </div>
          <div className="ov-num">
            <Count n={waiting} />
          </div>
          {next && depOk ? (
            <div className="ov-dep">
              <div className="ov-dep-row">
                <span className="ov-time">{dep.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                {t('Next: {route}', { route: `${next.route.code} ${next.route.name}` })}
              </div>
              <div className="ov-bar" aria-hidden="true">
                <i style={{ width: `${Math.max(6, Math.min(100, 100 - Math.max(0, mins) * 3))}%` }} />
              </div>
            </div>
          ) : (
            <div className="ov-viz" aria-hidden="true" />
          )}
          <p className="ov-sub">{nextDepartureText({ unavailable, hasNext: next && depOk, mins })}</p>
        </article>
        <article className="ov-cell">
          <div className="ov-h">
            <span>{t('Routes in operation')}</span>
            <Icon name="route" />
          </div>
          <div className="ov-num">
            <Count n={ra} />
            {routes.length > 0 && <small>{t('of {n}', { n: routes.length })}</small>}
          </div>
          <div className="ov-viz">
            {routes.slice(0, 6).map((r) => (
              <span key={r.id} className={`ov-rt${r.active === 0 ? ' off' : ''}`} style={{ '--c': colorOf[r.id] }}>
                <i />
                {r.code}
              </span>
            ))}
          </div>
          <p className="ov-sub">
            {off.length
              ? t('{codes} not in service.', { codes: off.map((r) => r.code).join(', ') })
              : t('Every route is in service.')}
          </p>
        </article>
        <article className="ov-cell">
          <div className="ov-h">
            <span>{t('Service updates')}</span>
            <Icon name="alert" />
          </div>
          <div className="ov-num">
            <Count n={upd} />
          </div>
          <div className="ov-viz">
            {upd == null ? null : upd > 0 ? (
              <span className="ov-state warn">
                <Icon name="alert" size={14} />
                {t('Check updates')}
              </span>
            ) : (
              <span className="ov-state">
                <Icon name="check" size={14} />
                {t('Normal service')}
              </span>
            )}
          </div>
          <p className="ov-sub">
            {upd == null
              ? '—'
              : upd > 0
                ? tn(upd, '{n} service update is active.', '{n} service updates are active.')
                : t('No delays or changes right now.')}
          </p>
        </article>
      </div>
    </div>
  );
}

/** The three steps on a transit line: a bus rides between stations and each card shows a small demo. */
export function StepsGuide({ steps, routes, colorOf, busNo, seats }) {
  const [step, setStep] = useState(0);
  const [auto, setAuto] = useState(!REDUCE);
  const [hold, setHold] = useState(false);
  const [pi, setPi] = useState(0);
  const rs = routes.filter((r) => r.active !== 0).slice(0, 3);
  const pick = rs[Math.min(pi, Math.max(0, rs.length - 1))];
  const cp = pick ? (pick.stops[1] || pick.stops[0])?.name : null;
  const pathRef = useRef(null),
    busRef = useRef(null),
    etaRef = useRef(null);

  useEffect(() => {
    if (!auto || hold) return undefined;
    const id = setInterval(() => setStep((s) => (s + 1) % 3), 4200);
    return () => clearInterval(id);
  }, [auto, hold]);
  useEffect(() => {
    if (step !== 0 || REDUCE || rs.length < 2) return undefined;
    const id = setInterval(() => setPi((p) => (p + 1) % rs.length), 1700);
    return () => clearInterval(id);
  }, [step, rs.length]);
  useEffect(() => {
    const path = pathRef.current,
      bus = busRef.current;
    if (!path || !bus) return undefined;
    const L = path.getTotalLength();
    let p = 0.35,
      raf;
    const place = () => {
      const q = path.getPointAtLength(L * p);
      bus.setAttribute('transform', `translate(${q.x} ${q.y})`);
      if (etaRef.current) etaRef.current.textContent = Math.max(1, Math.round((1 - p) * 6));
    };
    place();
    if (REDUCE || step !== 1) return undefined;
    const loop = () => {
      p += 0.0016;
      if (p > 0.92) p = 0.05;
      place();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [step]);

  const go = (i) => {
    setStep(i);
    setAuto(false);
  };
  const free = seats?.capacity ? Math.max(0, Math.min(10, Math.round((10 * seats.available) / seats.capacity))) : 5;
  const roadD = 'M24 128L24 96L70 50L142 50L182 90L240 90';

  return (
    <div
      className="hw"
      onMouseEnter={() => setHold(true)}
      onMouseLeave={() => setHold(false)}
      onFocus={() => setHold(true)}
      onBlur={() => setHold(false)}
    >
      <div className="hw-rail" role="group" aria-label={t('Steps')}>
        <div className="hw-line" style={{ '--p': step / 2 }}>
          <div className="hw-fill" />
          {steps.map(([, , ti], i) => (
            <button
              key={ti}
              type="button"
              className={`hw-node${i === step ? ' on' : i < step ? ' done' : ''}`}
              style={{ '--i': i }}
              aria-current={i === step ? 'step' : undefined}
              aria-label={`${t('Step {n}', { n: i + 1 })}: ${t(ti)}`}
              onClick={() => go(i)}
            >
              {i + 1}
            </button>
          ))}
          <span className="hw-bus" aria-hidden="true">
            <Icon name="bus" />
          </span>
        </div>
      </div>
      <div className="hw-steps">
        {steps.map(([, k, ti, d], i) => (
          <article key={k} className={`hw-step${i === step ? ' on' : ''}`} onClick={() => go(i)}>
            <div className="hw-art" aria-hidden="true">
              {i === 0 && (
                <>
                  {rs.map((r, j) => (
                    <div key={r.id} className={`hw-pick${j === pi ? ' sel' : ''}`}>
                      <span className="hw-sw" style={{ background: colorOf[r.id] }} />
                      {r.code} {r.name}
                      <em>{tn(r.stops.length, '{n} stop', '{n} stops')}</em>
                    </div>
                  ))}
                  {cp && (
                    <span className="hw-cp">
                      <Icon name="pin" size={12} />
                      {cp}
                    </span>
                  )}
                </>
              )}
              {i === 1 && (
                <>
                  <svg className="hw-map" viewBox="0 0 300 168" preserveAspectRatio="xMidYMid slice">
                    <g stroke="var(--road)" strokeWidth="3" fill="none" strokeLinecap="round">
                      <path d="M-10 120C60 108 130 140 310 118" />
                      <path d="M110 -10C120 50 100 100 124 180" />
                    </g>
                    <path
                      d="M222 138q22-12 40 2t-2 26q-24 4-38-8t0-20z"
                      fill="color-mix(in srgb, var(--g3) 24%, var(--map-bg))"
                    />
                    <path
                      ref={pathRef}
                      d={roadD}
                      fill="none"
                      stroke="var(--road)"
                      strokeWidth="10"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                    <path
                      d={roadD}
                      fill="none"
                      stroke="var(--brand)"
                      strokeWidth="4.5"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                    <g fill="var(--white)" stroke="var(--brand)" strokeWidth="3">
                      <circle cx="24" cy="128" r="6" />
                      <circle cx="70" cy="50" r="6" />
                      <circle cx="142" cy="50" r="6" />
                      <circle cx="182" cy="90" r="6" />
                    </g>
                    <rect x="228" y="78" width="24" height="24" rx="7" fill="var(--navy)" />
                    <path
                      d="M234 95v-7l6-3 6 3v7M238 95v-4h4v4"
                      stroke="#fff"
                      strokeWidth="1.6"
                      fill="none"
                      strokeLinejoin="round"
                    />
                    <g ref={busRef}>
                      <circle r="13" fill="var(--white)" stroke="var(--brand)" strokeWidth="3.5" />
                      <g transform="translate(-7 -7) scale(.58)" style={{ color: 'var(--brand)' }}>
                        <path
                          d="M5 17V8a3 3 0 013-3h8a3 3 0 013 3v9M5 13h14M8 20v-3M16 20v-3"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </g>
                    </g>
                  </svg>
                  <div className="hw-eta">
                    <b ref={etaRef}>4</b>
                    <span>{t('min')}</span>
                  </div>
                </>
              )}
              {i === 2 && (
                <>
                  <div className="hw-toast">
                    <span className="ic">
                      <Icon name="bell" size={16} />
                    </span>
                    <div>
                      <b>{busNo ? t('Bus {n} is {m} min away', { n: busNo, m: 5 }) : t('Your bus is 5 min away')}</b>
                      <span>{t('Time to leave for {stop}', { stop: cp || t('your collection point') })}</span>
                    </div>
                  </div>
                  <div className="hw-seats">
                    <div className="dots">
                      {Array.from({ length: 10 }, (_, j) => (
                        <i key={j} className={j >= 10 - free ? 'f' : ''} style={{ '--k': j }} />
                      ))}
                    </div>
                    <span>{t('{a} of {c} seats open', { a: seats?.available ?? 18, c: seats?.capacity ?? 40 })}</span>
                  </div>
                </>
              )}
            </div>
            <span className="hw-label" data-n={i + 1}>
              {t(k)}
            </span>
            <h3>{t(ti)}</h3>
            <p>{t(d)}</p>
          </article>
        ))}
      </div>
      <div className="hw-ctrl">
        <button type="button" aria-pressed={auto} onClick={() => setAuto(!auto)}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {auto ? <path d="M8 5v14M16 5v14" /> : <path d="M7 4l13 8-13 8z" />}
          </svg>
          {auto ? t('Pause tour') : t('Play tour')}
        </button>
      </div>
    </div>
  );
}
