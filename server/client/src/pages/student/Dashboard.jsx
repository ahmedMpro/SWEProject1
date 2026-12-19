import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Student } from '../../auth';
import {
  Async,
  PageHead,
  ServiceAlert,
  TripStatusBadge,
  EtaView,
  Empty,
  Field,
  SimBanner,
  useToast,
} from '../../components/ui';
import Icon from '../../components/Icons';
import SuggestionCard from '../../components/SuggestionCard';
import RatePrompt from '../../components/RatePrompt';
import FavoritesStrip from '../../components/FavoritesStrip';
import TransitMap from '../../components/TransitMap';
import { useOnline } from '../../components/OfflineBanner';
import { fmtTime, fmtDate } from '../../format';
import { t, dateLocale } from '../../i18n';
import { POLL } from '../../constants';

/** "Today", "Tomorrow" or a short date, for the next-bus line. */
function fmtDay(iso) {
  const d = new Date(iso);
  const today = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(today.getDate() + 1);
  if (d.toDateString() === today.toDateString()) return t('Today');
  if (d.toDateString() === tomorrow.toDateString()) return t('Tomorrow');
  return fmtDate(iso);
}

export function JourneyList({ trip, myStopId }) {
  const passedAll = trip.status === 'completed';
  return (
    <ol className="journey" aria-label={t('Collection points in order')}>
      {trip.stops.map((s) => {
        const passed = passedAll || s.eta.kind === 'passed';
        return (
          <li key={s.id} className={`${passed ? 'passed' : ''} ${s.id === myStopId ? 'mine' : ''}`}>
            <span className="pip" />
            <span>
              <b>{s.name}</b>
              {s.id === myStopId && (
                <span className="badge sky" style={{ marginInlineStart: 8 }}>
                  {t('Your stop')}
                </span>
              )}
            </span>
            <span className="small mono">
              {passed
                ? t('passed')
                : s.eta.seconds != null
                  ? t('{n} min', { n: Math.max(1, Math.round(s.eta.seconds / 60)) })
                  : '—'}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const mins = (sec) => Math.max(1, Math.round(sec / 60));

/** Stop-by-stop progress line: filled up to the last stop the bus has passed, your stop ringed. */
function StopLine({ trip, myStopId }) {
  const done = (s) => trip.status === 'completed' || s.eta?.kind === 'passed';
  return (
    <ol className="mb-line" aria-label={t('Stops on your route')}>
      {trip.stops.map((s) => (
        <li key={s.id} className={`${done(s) ? 'done' : ''} ${s.id === myStopId ? 'you' : ''}`}>
          <span>{s.name}</span>
        </li>
      ))}
    </ol>
  );
}

function MyBusCard({ user, mine, online, next }) {
  const stop = mine && user.stop_id ? mine.stops.find((s) => s.id === user.stop_id) : null;
  const sec = stop?.eta?.seconds;
  const passed = stop?.eta?.kind === 'passed';
  return (
    <article className="card navy my-bus" aria-label={t('My bus')}>
      <div className="my-bus-top">
        <span className="my-bus-label">{t('My bus')}</span>
        {mine && (
          <span className="my-bus-route">
            {t('Route {code}', { code: mine.route.code })} · {mine.route.name}
          </span>
        )}
      </div>
      {!user.route_id ? (
        <p>{t('Choose your route above to see your bus here.')}</p>
      ) : !mine ? (
        <>
          {next ? (
            <div className="my-bus-next">
              <span className="small">{t('No bus on your route right now. Next one:')}</span>
              {/* the expected time (timetable + delay), the same one the assistant is given */}
              <b className="my-bus-where">
                {t('Bus {n}', { n: next.bus_number })} · {fmtDay(next.expected_departure ?? next.scheduled_departure)}{' '}
                {fmtTime(next.expected_departure ?? next.scheduled_departure)}
                {next.delay_minutes > 0 && <> {t('(delayed {n} min)', { n: next.delay_minutes })}</>}
              </b>
              <span className="my-bus-sub">
                {next.direction === 'from_campus' ? t('From the university') : t('To the university')}
                {' · '}
                {t('from the timetable, not live')}
              </span>
            </div>
          ) : (
            <p>{t('No bus on your route is scheduled in the next 7 days.')}</p>
          )}
          <div className="row">
            {next && (
              <Link className="btn sm" to={`/student/reserve?trip=${next.id}`}>
                {t('Reserve a seat')}
              </Link>
            )}
            <Link className="btn sm secondary" to="/student/schedule">
              {t('My timetable')}
            </Link>
          </div>
        </>
      ) : (
        <>
          <div className="my-bus-main">
            <div className="my-bus-eta">
              {online && sec != null ? (
                <>
                  <b>{mins(sec)}</b>
                  <span>{t('min')}</span>
                </>
              ) : (
                <b className="txt">{!online ? '—' : passed ? t('Passed') : '—'}</b>
              )}
            </div>
            <div className="my-bus-info">
              {stop ? (
                <>
                  <b className="my-bus-where">{stop.name}</b>
                  <span className="my-bus-sub">
                    {t('Collection point')} · {t('Bus {n}', { n: mine.bus.number })}
                  </span>
                </>
              ) : (
                <>
                  <b className="my-bus-where">{t('Bus {n}', { n: mine.bus.number })}</b>
                  <span className="my-bus-sub">
                    {t('Choose your collection point in settings for an arrival time.')}
                  </span>
                </>
              )}
              <div className="my-bus-badge">
                <TripStatusBadge trip={mine} />
              </div>
            </div>
          </div>
          <StopLine trip={mine} myStopId={user.stop_id} />
          <div className="my-bus-foot">
            {!online ? (
              <span className="small my-bus-eta-note" role="status">
                {t('Live bus times need the internet.')}
              </span>
            ) : stop ? (
              <div className="my-bus-eta-note">
                <EtaView eta={stop.eta} big={false} />
              </div>
            ) : (
              <span />
            )}
            <div className="row" style={{ gap: 8 }}>
              {['scheduled', 'preparing'].includes(mine.status) && (
                <Link className="btn secondary" to={`/student/reserve?trip=${mine.id}`}>
                  {t('Reserve a seat')}
                </Link>
              )}
              <Link className="btn" to={`/student/track?trip=${mine.id}`}>
                {t('Track on map')}
              </Link>
            </div>
          </div>
        </>
      )}
    </article>
  );
}

/** Usability fix B: a new student has no route, so nothing on Home can work yet. Ask for it right here, in two dropdowns. */
function FirstRunSetup({ catalog }) {
  const { setUser } = Student.useAuth();
  const toast = useToast();
  const [routeId, setRouteId] = useState('');
  const [stopId, setStopId] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const routes = (catalog?.routes ?? []).filter((r) => r.active);
  const stops = routes.find((r) => String(r.id) === routeId)?.stops ?? [];
  const save = async (e) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const d = await api.put('/api/student/profile', {
        route_id: Number(routeId),
        stop_id: stopId ? Number(stopId) : null,
      });
      setUser(d.user);
      toast(t('Your bus is set up'));
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card stack first-run" onSubmit={save} aria-labelledby="fr-h">
      <div>
        <h2 id="fr-h">{t('Which bus do you take?')}</h2>
        <p className="muted small">
          {t('Choose your route and the stop you get on at. Home will then show your bus and when to leave.')}
        </p>
      </div>
      <div className="grid-2">
        <Field label={t('My route')} id="fr-route">
          <select
            id="fr-route"
            className="input"
            value={routeId}
            onChange={(e) => {
              setRouteId(e.target.value);
              setStopId('');
            }}
            required
          >
            <option value="">{t('Choose…')}</option>
            {routes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code} · {r.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('My stop')} id="fr-stop">
          <select
            id="fr-stop"
            className="input"
            value={stopId}
            onChange={(e) => setStopId(e.target.value)}
            disabled={!routeId}
          >
            <option value="">{t('Choose…')}</option>
            {stops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {err && (
        <div className="alert error" role="alert">
          {err}
        </div>
      )}
      <div className="row">
        <button className="btn" disabled={busy || !routeId || !stopId}>
          {busy ? t('Saving…') : t('Save and show my bus')}
        </button>
      </div>
    </form>
  );
}

/** Usability fix A: notices for other routes are hidden, and the rest collapse into one line until opened. */
function Notices({ updates, routeId }) {
  const mine = updates.filter((u) => u.route_id == null || u.route_id === routeId);
  if (!mine.length) return null;
  return (
    <details className="notices card">
      <summary>
        <b>{mine.length === 1 ? t('1 service notice') : t('{n} service notices', { n: mine.length })}</b>{' '}
        <span className="muted small">{t('Tap to read')}</span>
      </summary>
      <div className="map-alerts">
        {mine.map((u) => (
          <ServiceAlert key={u.id} u={u} />
        ))}
      </div>
    </details>
  );
}

function BusCard({ x, user }) {
  const mine = x.route.id === user.route_id && user.stop_id ? x.stops.find((s) => s.id === user.stop_id) : null;
  const sec = mine?.eta?.seconds;
  const big =
    sec != null
      ? { v: `${mins(sec)} ${t('min')}`, l: t('to your stop') }
      : x.status === 'departed'
        ? { v: `${Math.round(x.progress * 100)}%`, l: t('Trip progress') }
        : { v: fmtTime(x.expected_departure), l: t('Departs') };
  return (
    <Link
      className="bus-card"
      to={`/student/track?trip=${x.id}`}
      aria-label={`${t('Bus {n}', { n: x.bus.number })} ${x.route.name}`}
    >
      <div className="bc-top">
        <span className="bus-chip">{x.route.code}</span>
        <b>{x.route.name}</b>
      </div>
      <div className="bc-status">
        <TripStatusBadge trip={x} />
      </div>
      <div className="bc-big">
        <b>{big.v}</b>
        <span>{big.l}</span>
      </div>
      {x.status === 'departed' ? (
        <div
          className="bar"
          role="progressbar"
          aria-valuenow={Math.round(x.progress * 100)}
          aria-valuemin="0"
          aria-valuemax="100"
          aria-label={t('Trip progress')}
        >
          <i style={{ width: `${x.progress * 100}%` }} />
        </div>
      ) : (
        <div className="bar">
          <i style={{ width: 0 }} />
        </div>
      )}
      <div className="bc-foot small muted">
        <span>{t('Bus {n}', { n: x.bus.number })}</span>
        <span>{x.driver?.name ?? ''}</span>
      </div>
    </Link>
  );
}

/** Horizontal rail of bus cards with a tab for buses on the road and buses at the university. */
function BusRail({ moving, idle, user }) {
  const [tab, setTab] = useState('road');
  const track = useRef(null);
  const [edge, setEdge] = useState({ l: true, r: true });
  const list = tab === 'road' ? moving : idle;
  const measure = () => {
    const el = track.current;
    if (!el) {
      setEdge({ l: true, r: true });
      return;
    }
    setEdge({ l: el.scrollLeft <= 2, r: el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 });
  };
  useEffect(() => {
    if (track.current) track.current.scrollLeft = 0;
    measure();
  }, [tab]); // eslint-disable-line
  useEffect(measure, [list.length]); // eslint-disable-line
  const scroll = (dir) => {
    const el = track.current;
    if (!el) return;
    const rtl = getComputedStyle(el).direction === 'rtl';
    el.scrollBy({ left: dir * (rtl ? -1 : 1) * Math.max(300, el.clientWidth * 0.8), behavior: 'smooth' });
  };
  return (
    <section className="bus-rail" aria-label={t('Buses right now')}>
      <div className="rail-bar">
        <div className="rail-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'road'} onClick={() => setTab('road')}>
            {t('On the road ({n})', { n: moving.length })}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'idle'} onClick={() => setTab('idle')}>
            {t('At the university ({n})', { n: idle.length })}
          </button>
        </div>
        <div className="rail-arrows">
          <button
            type="button"
            className="rail-btn"
            disabled={edge.l}
            onClick={() => scroll(-1)}
            aria-label={t('Scroll left')}
          >
            <Icon name="chevleft" size={20} />
          </button>
          <button
            type="button"
            className="rail-btn"
            disabled={edge.r}
            onClick={() => scroll(1)}
            aria-label={t('Scroll right')}
          >
            <Icon name="chevright" size={20} />
          </button>
        </div>
      </div>
      {list.length ? (
        <div className="bus-track" tabIndex={0} ref={track} onScroll={measure}>
          {list.map((x) => (
            <BusCard key={x.id} x={x} user={user} />
          ))}
        </div>
      ) : tab === 'road' ? (
        <Empty title={t('No bus is on the road')}>{t('Buses appear here once they depart.')}</Empty>
      ) : (
        <Empty title={t('Nothing waiting')}>{t('No buses are waiting or due in the next hours.')}</Empty>
      )}
    </section>
  );
}

export default function Dashboard() {
  useDocumentTitle('Live dashboard');
  const { user } = Student.useAuth();
  const live = usePoll((s) => api.get('/api/student/live', s), POLL.LIVE);
  const cat = usePoll(() => api.get('/api/student/catalog'), POLL.ONCE);
  const mode = usePoll(() => api.get('/api/public/overview'), POLL.BACKGROUND);
  const online = useOnline();
  const [mapFull, setMapFull] = useState(false);
  useEffect(() => {
    document.body.classList.toggle('map-full-open', mapFull);
    const esc = (e) => {
      if (e.key === 'Escape') setMapFull(false);
    };
    document.addEventListener('keydown', esc);
    return () => {
      document.body.classList.remove('map-full-open');
      document.removeEventListener('keydown', esc);
    };
  }, [mapFull]);
  return (
    <>
      <PageHead title={t('Hello, {name}', { name: user.name.split(' ')[0] })}>
        <span className="today-line">
          {new Date().toLocaleDateString(dateLocale(), { weekday: 'long', day: 'numeric', month: 'long' })}
        </span>
        {' · '}
        {t('Live, updates every few seconds')}
      </PageHead>
      <SimBanner mode={mode.data?.data_mode} />
      <Async state={live}>
        {(d) => {
          const moving = d.trips.filter((x) => x.status === 'departed');
          const idle = d.trips.filter((x) => x.status === 'preparing' || x.status === 'scheduled');
          const mine = d.trips.find((x) => x.route.id === user.route_id);
          return (
            <>
              {!user.route_id && <FirstRunSetup catalog={cat.data} />}
              <div className="dash-top">
                {user.route_id && <MyBusCard user={user} mine={mine} online={online} next={d.my_next} />}
                <Notices updates={d.updates} routeId={user.route_id} />
              </div>
              <div className="dash-main">
                {cat.data ? (
                  <section className={`card dash-map ${mapFull ? 'full' : ''}`} aria-label={t('Live map')}>
                    <div className="card-head">
                      <h2>{t('Live map')}</h2>
                      <div className="row" style={{ gap: 12 }}>
                        <span className="small muted">{t('On the road ({n})', { n: moving.length })}</span>
                        <button
                          type="button"
                          className="btn sm secondary"
                          aria-pressed={mapFull}
                          onClick={() => setMapFull(!mapFull)}
                        >
                          {mapFull ? t('Exit full screen') : t('Full screen')}
                        </button>
                      </div>
                    </div>
                    <TransitMap
                      campus={cat.data.campus}
                      routes={cat.data.routes}
                      trips={d.trips}
                      highlightStopId={user.stop_id}
                      size={
                        mapFull
                          ? [Math.max(900, Math.min(window.innerWidth, 1600)), Math.max(500, window.innerHeight - 150)]
                          : [760, 640]
                      }
                    />
                  </section>
                ) : null}
                <div className="dash-side">
                  <RatePrompt />
                  <SuggestionCard />
                </div>
              </div>
              <FavoritesStrip trips={d.trips} />
              <BusRail moving={moving} idle={idle} user={user} />
            </>
          );
        }}
      </Async>
    </>
  );
}
