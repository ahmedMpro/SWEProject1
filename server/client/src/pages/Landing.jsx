import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../components/Icons';
import TransitMap from '../components/TransitMap';
import { Loading, ErrorBox, Empty, TripStatusBadge } from '../components/ui';
import { usePoll, useDocumentTitle } from '../hooks';
import { api } from '../api';
import { routeColors, ago, pad2, etaKindLabel } from '../format';
import { CityScene } from '../components/CityScene';
import { OverviewBoard, StepsGuide } from '../components/LandingSections';
import { RoutesPicker, AreasCards } from '../components/RoutesAreas';
import FinalScene from '../components/FinalScene';
import LangSwitch from '../components/LangSwitch';
import ThemeSwitch from '../components/ThemeSwitch';
import { t } from '../i18n';
import NextDepartures from '../components/NextDepartures';
import { POLL } from '../constants';

const STUDENT = [
  ['pin', 'Track your bus live', 'See the bus on the map with an arrival time for your collection point.'],
  ['route', 'Find routes & stops', 'Browse routes or find the nearest collection point from where you are.'],
  ['bell', 'Smart notifications', '“5 minutes away”, “time to leave”, departure, delay and cancellation alerts.'],
  ['seat', 'Reserve a seat', 'Check capacity and reserve a seat on a bus outside your usual route.'],
  ['bus', 'Live bus dashboard', 'Every bus operating or waiting at the university, with driver and status.'],
  ['history', 'History & reports', 'Your previous trips, plus a way to report problems to the admins.'],
];
const STEPS = [
  ['route', 'Step 1', 'Find your route.', 'Explore university routes and identify the correct collection point.'],
  ['pin', 'Step 2', 'Follow your bus.', 'View its location, trip status, and estimated arrival time.'],
  [
    'bell',
    'Step 3',
    'Arrive with confidence.',
    'Receive relevant alerts, check available seats, and stay informed about departures.',
  ],
];

function useWide() {
  const [w, setW] = useState(() => window.matchMedia('(min-width: 1200px)').matches);
  useEffect(() => {
    const m = window.matchMedia('(min-width: 1200px)');
    const f = () => setW(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return w;
}

/** Dotted line from the headline underline to the first collection point on the map. */
function JourneyLine({ heroRef, routeId, deps }) {
  const [d, setD] = useState(null);
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  useLayoutEffect(() => {
    const calc = () => {
      const hero = heroRef.current;
      const a = hero?.querySelector('.jn'),
        b =
          hero?.querySelector(`.map-stop[data-first][data-route="${routeId}"] .ring`) ||
          hero?.querySelector('.map-stop[data-first] .ring');
      if (!a || !b || getComputedStyle(hero.querySelector('.journey')).display === 'none') {
        setD(null);
        return;
      }
      const h = hero.getBoundingClientRect(),
        ra = a.getBoundingClientRect(),
        rb = b.getBoundingClientRect();
      const x1 = ra.left + ra.width / 2 - h.left,
        y1 = ra.top + ra.height / 2 - h.top;
      const x2 = rb.left + rb.width / 2 - h.left,
        y2 = rb.top + rb.height / 2 - h.top;
      const s = x2 >= x1 ? 1 : -1; // the map sits to the left of the headline in Arabic
      setD({
        w: h.width,
        h: h.height,
        p: `M${x1} ${y1}C${x1 + 80 * s} ${y1 + 6} ${x2 - 90 * s} ${y2 - 8} ${x2} ${y2}`,
      });
    };
    calc();
    window.addEventListener('resize', calc);
    document.fonts?.ready.then(calc);
    return () => window.removeEventListener('resize', calc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return (
    <svg className="journey" aria-hidden="true" viewBox={d ? `0 0 ${d.w} ${d.h}` : '0 0 1 1'}>
      {d && (
        <g key={`${routeId}-${Math.round(d.w)}`}>
          <path
            className="draw"
            pathLength="1"
            d={d.p}
            fill="none"
            stroke="#8DB4F8"
            strokeWidth="6"
            strokeLinecap="round"
          />
          <path
            className="fade"
            d={d.p}
            fill="none"
            stroke="#0F1B2D"
            strokeWidth="1.5"
            strokeDasharray="2 7"
            strokeLinecap="round"
          />
          {!reduce && (
            <circle r="6" fill="#0F1B2D" stroke="#fff" strokeWidth="2.5" className="fade late">
              <animateMotion dur="5s" begin="2s" repeatCount="indefinite" path={d.p} />
            </circle>
          )}
        </g>
      )}
    </svg>
  );
}

function liveStatusText({ liveDown, overview, service }) {
  if (liveDown) return t('Live bus status is unavailable right now');
  if (!overview) return t('Loading…');
  if (overview.trips_live === 0) return t('No buses running right now');
  return `${t(service)} · ${t('live now')}`;
}

export default function Landing() {
  useDocumentTitle('University bus tracking');
  const [paused, setPaused] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const ov = usePoll(() => api.get('/api/public/overview'), POLL.OVERVIEW);
  const cat = usePoll(() => api.get('/api/public/catalog'), POLL.ONCE);
  const live = usePoll((s) => api.get('/api/public/live', s), paused ? POLL.ONCE : POLL.LIVE);
  const wide = useWide();
  const heroRef = useRef(null);
  const o = ov.data;
  const routes = cat.data?.routes || [];
  const trips = live.data?.trips || [];
  // Live figures are shown only when the server actually answered; otherwise the page says they are unavailable (never "0").
  const liveDown = (ov.error && !ov.data) || (live.error && !live.data);
  const num = (v) => (o && v != null ? pad2(v) : '—');
  const colorOf = useMemo(() => routeColors(routes), [routes]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const handleKey = (e) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [mobileNavOpen]);

  const [routeId, setRouteId] = useState(null);
  const [tripId, setTripId] = useState(null);
  const [stopId, setStopId] = useState(null);
  const [userLoc, setUserLoc] = useState(null);
  const [locMsg, setLocMsg] = useState('');
  const activeRoutes = routes.filter((r) => r.active !== 0);
  const primary = (rid) =>
    trips.find((t) => t.route?.id === rid && t.status === 'departed') || trips.find((t) => t.route?.id === rid);
  const selTrip =
    trips.find((t) => t.id === tripId) ||
    (routeId ? primary(routeId) : null) ||
    trips.find((t) => t.status === 'departed') ||
    trips[0] ||
    null;
  const selRouteId = routeId ?? selTrip?.route?.id ?? activeRoutes[0]?.id ?? null;
  const selRoute = routes.find((r) => r.id === selRouteId) || null;
  const stopList = selTrip?.stops || selRoute?.stops || [];
  const defaultStop = (selTrip?.stops || []).find((s) => s.eta?.kind !== 'passed') || stopList[stopList.length - 1];
  const selStop = stopList.find((s) => s.id === stopId) || defaultStop || null;
  const eta = selTrip?.stops?.find((s) => s.id === selStop?.id)?.eta || null;
  const pickRoute = (rid) => {
    setRouteId(rid);
    setTripId(primary(rid)?.id ?? null);
    setStopId(null);
  };
  const pickTrip = (t) => {
    setTripId(t.id);
    setRouteId(t.route.id);
    setStopId(null);
  };
  const pickStop = (s, r) => {
    if (selRouteId !== r.id) pickRoute(r.id);
    setStopId(s.id);
  };
  const findNearest = () => {
    if (!navigator.geolocation) {
      setLocMsg(t('Location is not available in this browser.'));
      return;
    }
    setLocMsg(t('Finding your nearest stop…'));
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const me = { lat: p.coords.latitude, lng: p.coords.longitude };
        let best = null;
        activeRoutes.forEach((r) =>
          r.stops.forEach((s) => {
            const d = Math.hypot((s.lat - me.lat) * 111000, (s.lng - me.lng) * 96000);
            if (!best || d < best.d) best = { d, s, r };
          }),
        );
        setUserLoc(me);
        if (!best) {
          setLocMsg('');
          return;
        }
        pickStop(best.s, best.r);
        setLocMsg(
          t('Nearest: {name} · {dist} away', {
            name: best.s.name,
            dist: best.d < 1000 ? `${Math.round(best.d)} m` : `${(best.d / 1000).toFixed(1)} km`,
          }),
        );
      },
      () => setLocMsg(t('Could not get your location. Check the browser permission.')),
      { timeout: 8000 },
    );
  };
  const hour = new Date().getHours();
  const service = hour < 12 ? 'Morning service' : hour < 18 ? 'Afternoon service' : 'Evening service';
  const mins = eta?.seconds != null ? Math.max(1, Math.round(eta.seconds / 60)) : null;
  const sc = selTrip?.seats;

  return (
    <div className="land">
      <a className="skip" href="#main">
        {t('Skip to content')}
      </a>
      <header className="land-head">
        <div className="land-wrap land-nav">
          <Link to="/" className="brand" aria-label={t('Campus in Motion, University Transit Network')}>
            <span className="brand-mark navy">
              <Icon name="route" />
            </span>
            <span>
              <span className="brand-name">{t('Campus in Motion')}</span>
              <span className="brand-sub">{t('University Transit Network')}</span>
            </span>
          </Link>
          <nav className="land-links" aria-label={t('Main')}>
            <a href="#live">{t('Live Tracking')}</a>
            <a href="#routes">{t('Routes')}</a>
            <a href="#overview">{t('Schedules')}</a>
            <Link to="/timetable">{t('Weekly timetable')}</Link>
            <a href="#how">{t('How It Works')}</a>
          </nav>
          <div className="row land-tools" style={{ gap: 10 }}>
            <LangSwitch className="btn sm" />
            <ThemeSwitch />
            <Link className="btn sm desk-only" to="/admin/login">
              {t('Staff')}
            </Link>
            <Link className="btn sm fill desk-only" to="/student/login">
              {t('Get Started')}
            </Link>
            <button
              className="btn sm secondary mobile-nav-btn"
              onClick={() => setMobileNavOpen(!mobileNavOpen)}
              aria-expanded={mobileNavOpen}
              aria-controls="land-mobile-nav"
              aria-label={t('Toggle navigation menu')}
            >
              <Icon name={mobileNavOpen ? 'close' : 'menu'} size={18} />
            </button>
          </div>
        </div>
        {mobileNavOpen && (
          <>
            <div className="scrim" onClick={() => setMobileNavOpen(false)} aria-hidden="true" />
            <div className="land-mobile-menu" id="land-mobile-nav" role="dialog" aria-label={t('Navigation menu')}>
              <div className="land-mobile-menu-head">
                <span className="brand-name">{t('Campus in Motion')}</span>
                <button className="btn sm ghost" onClick={() => setMobileNavOpen(false)} aria-label={t('Close menu')}>
                  <Icon name="close" size={18} />
                </button>
              </div>
              <nav className="stack" style={{ gap: 6 }}>
                <a href="#live" className="land-mob-link" onClick={() => setMobileNavOpen(false)}>
                  <Icon name="pin" size={18} />
                  {t('Live Tracking')}
                </a>
                <a href="#routes" className="land-mob-link" onClick={() => setMobileNavOpen(false)}>
                  <Icon name="route" size={18} />
                  {t('Routes & Stops')}
                </a>
                <a href="#overview" className="land-mob-link" onClick={() => setMobileNavOpen(false)}>
                  <Icon name="cal" size={18} />
                  {t('Schedules')}
                </a>
                <Link to="/timetable" className="land-mob-link" onClick={() => setMobileNavOpen(false)}>
                  <Icon name="clock" size={18} />
                  {t('Weekly timetable')}
                </Link>
                <a href="#how" className="land-mob-link" onClick={() => setMobileNavOpen(false)}>
                  <Icon name="check" size={18} />
                  {t('How It Works')}
                </a>
              </nav>
              <hr style={{ border: 0, borderTop: '1px solid var(--border)', marginBlock: 12 }} />
              <div className="land-mob-theme">
                <ThemeSwitch />
              </div>
              <div className="stack" style={{ gap: 8 }}>
                <Link className="btn fill" to="/student/login" onClick={() => setMobileNavOpen(false)}>
                  {t('Get Started as Student')}
                </Link>
                <Link className="btn secondary" to="/admin/login" onClick={() => setMobileNavOpen(false)}>
                  {t('Staff sign in')}
                </Link>
                <Link className="btn ghost" to="/supervisor/login" onClick={() => setMobileNavOpen(false)}>
                  {t('Bus supervisor sign in')}
                </Link>
              </div>
            </div>
          </>
        )}
      </header>

      <main id="main" tabIndex={-1}>
        <section className="hero" id="live" aria-labelledby="h" ref={heroRef}>
          <JourneyLine heroRef={heroRef} routeId={selRouteId} deps={[cat.data, wide, selRouteId]} />
          <div className="land-wrap hero-grid">
            <div className="hero-copy">
              <p className="live-pill" role="status">
                <i className={o && o.trips_live === 0 ? 'off' : ''} />
                {liveStatusText({ liveDown, overview: o, service })}
              </p>
              <p className="eyebrow">{t('University transit, reimagined')}</p>
              <h1 id="h">
                <span className="w">{t('Your campus.')}</span>
                <em>
                  <span className="w">{t('In motion.')}</span>
                  <svg className="ul" viewBox="0 0 300 16" preserveAspectRatio="none" aria-hidden="true">
                    <path
                      className="draw"
                      pathLength="1"
                      d="M2 9C50 2 90 15 140 8S230 4 296 9"
                      fill="none"
                      stroke="#8DB4F8"
                      strokeWidth="7"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                    <path
                      className="fade"
                      d="M2 9C50 2 90 15 140 8S230 4 296 9"
                      fill="none"
                      stroke="#0F1B2D"
                      strokeWidth="1.5"
                      strokeDasharray="2 6"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                  <i className="jn" />
                </em>
              </h1>
              <p className="lead">
                {t(
                  'Know where your bus is, when it arrives, and when it is ready to leave. Your entire university journey, connected in real time.',
                )}
              </p>
              <div className="row cta-row">
                <Link className="btn-big primary" to="/student/login">
                  {t('Track My Bus')}{' '}
                  <span className="arr">
                    <Icon name="arrow" size={18} />
                  </span>
                </Link>
                <a className="btn-big" href="#routes">
                  <Icon name="route" size={18} />
                  {t('Explore Routes')}
                </a>
                <button className="btn-big" type="button" onClick={findNearest}>
                  <Icon name="pin" size={18} />
                  {t('Nearest stop')}
                </button>
              </div>
              {locMsg && (
                <p className="small muted loc-msg" role="status">
                  {locMsg}
                </p>
              )}
              <p className="small muted">{t('Live bus locations · Smarter arrivals · Connected campus routes')}</p>
            </div>

            <div className="map-stage">
              <div className="map-frame">
                <div className="map-art">
                  {o?.data_mode === 'demo' && (
                    <span className="sim-tag">
                      <span className="dot" />
                      {t('Simulated data · no live GPS')}
                    </span>
                  )}
                  {cat.data ? (
                    <TransitMap
                      campus={cat.data.campus}
                      routes={cat.data.routes}
                      trips={trips}
                      wide
                      insetRight={wide ? 310 : 0}
                      selectedRouteId={selRouteId}
                      selectedTripId={selTrip?.id}
                      highlightStopId={selStop?.id}
                      userLoc={userLoc}
                      onSelectTrip={pickTrip}
                      onSelectStop={pickStop}
                    />
                  ) : cat.error ? (
                    <ErrorBox error={cat.error} onRetry={cat.reload} />
                  ) : (
                    <Loading label={t('Loading map…')} />
                  )}
                  {selTrip && selStop && mins != null && mins <= 5 && (
                    <div className="toast" role="status" key={`${selTrip.id}-${selStop.id}`}>
                      <span className="bus-ico">
                        <Icon name="bell" size={16} />
                      </span>
                      <div>
                        <b>{t('Bus {n} is {m} min away', { n: selTrip.bus.number, m: mins })}</b>
                        <span>{t('Time to leave for {stop}', { stop: selStop.name })}</span>
                      </div>
                    </div>
                  )}
                </div>
                <div className="panels">
                  <article className="panel p-net" aria-label={t('Campus network status')}>
                    <div>
                      <b>{num(o?.trips_live)}</b>
                      <span>{t('Buses active')}</span>
                    </div>
                    <div>
                      <b>{num(o?.trips_waiting)}</b>
                      <span>{t('At university')}</span>
                    </div>
                    <div>
                      <b>{num(o?.updates)}</b>
                      <span>{t('Service alerts')}</span>
                    </div>
                  </article>

                  <article className="panel p-bus" aria-label={t('Selected bus')} aria-live="polite">
                    <div className="bus-top">
                      <div className="p-head">
                        <span className="p-label">{t('Selected bus')}</span>
                        {selTrip && <TripStatusBadge trip={selTrip} />}
                      </div>
                      {selTrip ? (
                        <>
                          <div className="bus-title">
                            <span className="bus-ico">
                              <Icon name="bus" size={18} />
                            </span>
                            <span className="bus-no">{t('BUS {n}', { n: selTrip.bus.number })}</span>
                          </div>
                          <p className="route-line">
                            {t('{route} → University Campus', { route: selTrip.route.name })}
                          </p>
                          <dl className="dl">
                            <div>
                              <dt>{t('Next stop')}</dt>
                              <dd>{(selTrip.stops.find((s) => s.eta?.kind !== 'passed') || {}).name || t('None')}</dd>
                            </div>
                            <div>
                              <dt>{t('Seats open')}</dt>
                              <dd className="mono">
                                {sc ? t('{a} of {c}', { a: sc.available, c: sc.capacity }) : '—'}
                              </dd>
                            </div>
                          </dl>
                        </>
                      ) : (
                        <p className="small muted">{t('No buses are running or about to leave right now.')}</p>
                      )}
                    </div>
                    <div className="eta" aria-label={t('Estimated arrival')}>
                      <div className="p-label">
                        {eta ? etaKindLabel(eta.kind) : t('No ETA')} · {t('arriving in')}
                      </div>
                      <div className="eta-main">
                        {mins != null ? (
                          <>
                            <span className="eta-num tick" key={mins}>
                              {pad2(mins)}
                            </span>
                            <span className="eta-unit">{t('min')}</span>
                          </>
                        ) : (
                          <span className="eta-num txt">{eta?.kind === 'passed' ? t('Passed') : '—'}</span>
                        )}
                      </div>
                      <div className="eta-stop">{selStop?.name || t('Pick a collection point')}</div>
                      <div
                        className="prog"
                        role="progressbar"
                        aria-label={t('Trip progress toward the selected stop')}
                        aria-valuemin="0"
                        aria-valuemax="100"
                        aria-valuenow={Math.round((selTrip?.progress ?? 0) * 100)}
                      >
                        <i style={{ width: `${(selTrip?.progress ?? 0) * 100}%` }} />
                      </div>
                      <small>
                        {selTrip?.position
                          ? `${selTrip.position.fresh ? t('GPS') : t('GPS silent')} · ${ago(selTrip.position.age_sec)}`
                          : eta?.basis || t('Estimates appear once a bus is assigned to this route.')}
                      </small>
                    </div>
                  </article>
                </div>
              </div>

              <div className="hero-bar">
                <div className="seg-chips" role="group" aria-label={t('Choose a route')}>
                  {routes.map((r) => {
                    const on = r.active !== 0;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        className="chip"
                        aria-pressed={r.id === selRouteId}
                        disabled={!on}
                        onClick={() => pickRoute(r.id)}
                        aria-label={
                          on ? undefined : t('Route {code}, {name}, not in service', { code: r.code, name: r.name })
                        }
                      >
                        <span className="sw" style={{ background: colorOf[r.id] }} />
                        {r.code} {r.name}
                      </button>
                    );
                  })}
                </div>
                <div className="feed">
                  <span className="row" style={{ gap: 8 }}>
                    {paused ? (
                      <>
                        <Icon name="alert" size={16} />
                        {t('Feed paused')}
                      </>
                    ) : (
                      <>
                        <span className="dot" />
                        {t('Feed running')}
                      </>
                    )}
                  </span>
                  <button className="btn sm" type="button" aria-pressed={paused} onClick={() => setPaused(!paused)}>
                    {paused ? t('Resume feed') : t('Pause feed')}
                  </button>
                </div>
              </div>
              {live.error && !live.data && <ErrorBox error={live.error} onRetry={live.reload} />}
            </div>
          </div>
          <CityScene stops={selRoute?.stops} busNo={selTrip?.bus?.number} code={selRoute?.code} />
        </section>

        <div className="marquee" aria-hidden="true">
          <div className="marquee-track">
            {[0, 1].map((k) => (
              <div className="marquee-set" key={k}>
                {[
                  ...routes.map((r) => `${r.code} · ${r.name}`),
                  t('Live bus locations'),
                  t('Smarter arrivals'),
                  t('Connected campus routes'),
                ].map((txt, i) => (
                  <span className="marquee-item" key={i}>
                    <i />
                    {txt}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>

        <section
          className="section"
          id="overview"
          aria-labelledby="ov-h"
          style={{ paddingTop: 'clamp(40px, 6vw, 72px)' }}
        >
          <div className="land-wrap">
            <div className="sec-head">
              <span className="eyebrow">{t('Live transportation overview')}</span>
              <h2 id="ov-h">{t('Every bus, route and alert in one strip.')}</h2>
            </div>
            <OverviewBoard o={o} routes={routes} trips={trips} colorOf={colorOf} unavailable={liveDown} />
            <NextDepartures routes={routes} colorOf={colorOf} />
          </div>
        </section>

        <section className="section" id="how" aria-labelledby="how-h">
          <div className="land-wrap">
            <div className="sec-head">
              <span className="eyebrow">{t('How it works')}</span>
              <h2 id="how-h">{t('Three steps from the dorm to the door.')}</h2>
            </div>
            <StepsGuide
              steps={STEPS}
              routes={routes}
              colorOf={colorOf}
              busNo={selTrip?.bus?.number}
              seats={selTrip?.seats}
            />
          </div>
        </section>

        <section className="section" id="routes" aria-labelledby="rt-h" style={{ paddingTop: 0 }}>
          <div className="land-wrap">
            <div className="sec-head">
              <span className="eyebrow">{t('Routes around your campus')}</span>
              <h2 id="rt-h">{t('Pick a route. See it on the map.')}</h2>
            </div>
            {cat.loading && !cat.data ? (
              <Loading />
            ) : routes.length === 0 ? (
              <Empty title={t('No routes published yet')}>
                {t('Routes appear here once the transit team adds them.')}
              </Empty>
            ) : (
              <RoutesPicker routes={routes} trips={trips} colorOf={colorOf} onShow={pickRoute} />
            )}
          </div>
        </section>

        <section className="section alt" id="areas" aria-labelledby="acc">
          <div className="land-wrap">
            <AreasCards student={STUDENT} />
          </div>
        </section>

        <section className="final final-full" aria-labelledby="fin-h">
          <div className="land-wrap fin-in">
            <h2 id="fin-h">
              {t('Less waiting.')}
              <span>{t('More moving.')}</span>
            </h2>
            <p>{t('Make every campus journey easier to plan.')}</p>
            <div className="fin-cta">
              <Link className="btn-big primary on-dark" to="/student/login">
                {t('Get started')}{' '}
                <span className="arr">
                  <Icon name="check" size={18} />
                </span>
              </Link>
              <a className="fin-ghost" href="#routes">
                <Icon name="route" size={18} />
                {t('Explore routes')}
              </a>
            </div>
            <div className="fin-perks">
              <span>
                <Icon name="pin" size={14} />
                {t('Live GPS arrivals')}
              </span>
              <span>
                <Icon name="seat" size={14} />
                {t('Seat reservations')}
              </span>
              <span>
                <Icon name="bell" size={14} />
                {t('Delay alerts')}
              </span>
            </div>
          </div>
          <FinalScene />
        </section>
      </main>
      <footer className="footer">
        <div className="land-wrap">
          {t(
            'Campus in Motion. Arrival times are only shown as “live” when they come from a recent GPS position; otherwise they are labelled as scheduled estimates.',
          )}
        </div>
      </footer>
    </div>
  );
}
