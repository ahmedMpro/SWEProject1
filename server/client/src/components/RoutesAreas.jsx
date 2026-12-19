import { useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from './Icons';
import { t, tn } from '../i18n';
import { pad2 } from '../format';

/** Route cards that drive a stop-by-stop line (with the live bus) underneath. */
export function RoutesPicker({ routes, trips, colorOf, onShow }) {
  const [selId, setSelId] = useState(null);
  const cur = routes.find((x) => x.id === selId) || routes.find((x) => x.active !== 0) || routes[0];
  if (!cur) return null;
  const liveOf = (r) => trips.filter((x) => x.route?.id === r.id && x.status === 'departed').length;
  const on = cur.active !== 0;
  const trip =
    trips.find((x) => x.route?.id === cur.id && x.status === 'departed') || trips.find((x) => x.route?.id === cur.id);
  const n = cur.stops.length + 1;
  const live = liveOf(cur);
  const etaLabel = (s) => {
    const e = trip?.stops?.find((z) => z.id === s.id)?.eta;
    if (!e) return '';
    if (e.kind === 'passed') return t('Passed');
    return e.seconds != null ? `~${t('{n} min', { n: Math.max(1, Math.round(e.seconds / 60)) })}` : '';
  };
  const p = Math.max(0, Math.min(1, trip?.progress ?? 0));
  return (
    <>
      <div className="rp-cards" role="group" aria-label={t('Choose a route')}>
        {routes.map((r) => {
          const isOn = r.active !== 0,
            lv = liveOf(r);
          return (
            <button
              key={r.id}
              type="button"
              className={`rp-card${isOn ? '' : ' off'}`}
              aria-pressed={r.id === cur.id}
              aria-controls="rp-detail"
              style={{ '--c': colorOf[r.id] }}
              onClick={() => setSelId(r.id)}
            >
              <div className="rp-top">
                <span className="rp-id">
                  <i />
                  {r.code}
                </span>
                {isOn ? (
                  <span className="rp-badge">
                    {lv > 0 && <span className="lv" />}
                    {t('In service')}
                  </span>
                ) : (
                  <span className="rp-badge off">{t('Not in service')}</span>
                )}
              </div>
              <h3>{r.name}</h3>
              <div className="rp-mini" aria-hidden="true">
                {Array.from({ length: Math.min(r.stops.length, 6) }, (_, i) => (
                  <i key={i} />
                ))}
                <b>
                  <Icon name="bus" size={12} />
                </b>
                {lv > 0 && <span className="rp-mbus" />}
              </div>
              <div className="rp-meta">
                <span>{tn(r.stops.length, '{n} collection point', '{n} collection points')}</span>
                <span>{lv > 0 ? tn(lv, '{n} bus live', '{n} buses live') : isOn ? t('No bus live yet') : ''}</span>
              </div>
            </button>
          );
        })}
      </div>
      <div className="rp-detail" id="rp-detail" aria-live="polite">
        <div className="rp-head">
          <div>
            <h3>{t('{route} → University Campus', { route: `${cur.code} · ${cur.name}` })}</h3>
            <p>{on ? t('Collection points in boarding order.') : t('This route is not in service right now.')}</p>
          </div>
          <div className="rp-chips">
            <span className="rp-chip">{tn(cur.stops.length, '{n} stop', '{n} stops')}</span>
            {live > 0 && <span className="rp-chip">{tn(live, '{n} bus live', '{n} buses live')}</span>}
            {on && (
              <a className="rp-show" href="#live" onClick={() => onShow(cur.id)}>
                {t('Show on the map')}
                <Icon name="arrow" size={16} />
              </a>
            )}
          </div>
        </div>
        <div className="rp-stops" style={{ '--c': on ? colorOf[cur.id] : 'var(--border-strong)', '--n': n }}>
          {cur.stops.map((s, i) => (
            <div className="rp-stp" key={s.id}>
              <i>{i + 1}</i>
              <b>{s.name}</b>
              <span>{i === 0 && !etaLabel(s) ? t('Start') : etaLabel(s)}</span>
            </div>
          ))}
          <div className="rp-stp end">
            <i>
              <Icon name="bus" size={13} />
            </i>
            <b>{t('University Campus')}</b>
            <span />
          </div>
          {on && trip && trip.status === 'departed' && (
            <span className="rp-sbus" style={{ '--f': `${((0.5 + p * (n - 1)) / n) * 100}%` }}>
              <Icon name="bus" size={18} />
            </span>
          )}
        </div>
      </div>
    </>
  );
}

/** Student features: intro + call to action on one side, feature tiles on the other. */
export function AreasCards({ student }) {
  return (
    <div className="sf">
      <div className="sf-intro">
        <span className="eyebrow">{t('Built for students')}</span>
        <h2 id="acc">{t('One network, built around students.')}</h2>
        <p>{t('Track buses, get alerts, reserve seats and report problems. Create an account with your email.')}</p>
        <div className="sf-cta">
          <Link className="btn-big primary" to="/student/login">
            {t('Student sign in')}
          </Link>
          <span className="note">
            <Icon name="mail" size={16} />
            {t('Sign up in a minute with your email')}
          </span>
        </div>
      </div>
      <div className="sf-grid">
        {student.map(([i, ti, d], n) => (
          <div className="sf-tile" key={ti}>
            <span className="sf-num" aria-hidden="true">
              {pad2(n + 1)}
            </span>
            <span className="ico">
              <Icon name={i} size={20} />
            </span>
            <h4>{t(ti)}</h4>
            <p>{t(d)}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
