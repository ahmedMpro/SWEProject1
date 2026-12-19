import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, networkMessage } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, Empty, Field, Loading, TripStatusBadge, useConfirm, useToast } from '../../components/ui';
import LangSwitch from '../../components/LangSwitch';
import ThemeSwitch from '../../components/ThemeSwitch';
import { fmtTime } from '../../format';
import { t } from '../../i18n';
import { loadDeviceKey, saveDeviceKey, useGpsSender } from './useGpsSender';
import { POLL, SECOND_MS } from '../../constants';

// Driver phone screen (M2, DRV). One screen, big buttons: start / depart / complete a trip, and send this phone's GPS to the server.
// Nothing here pretends: the GPS status is derived from what the phone and the server really did, and every refusal is shown.

const ERRORS = {
  trip_not_started: 'This trip has not started yet. Press Depart first.',
  trip_already_started: 'This trip has already left.',
  trip_finished: 'This trip is already finished.',
  not_today: "Only today's trips can be changed.",
  out_of_service: 'This bus is out of service. Tell the office.',
  driver_busy: 'You are on another trip right now. Complete it first, or tell the office.',
};
const errText = (e) => (ERRORS[e.code] ? t(ERRORS[e.code]) : e.message);

/** A driver link ends in #key=<bus key>. The key is moved to this phone's storage and removed from the address bar. */
function takeKeyFromUrl() {
  try {
    const m = /[#&]key=([\w-]+)/.exec(window.location.hash);
    if (m) {
      saveDeviceKey(m[1]);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  } catch {
    /* ignore */
  }
  return loadDeviceKey();
}

export default function DriverApp() {
  useDocumentTitle('Driver');
  const [me, setMe] = useState({ loading: true, driver: null });
  useEffect(() => {
    let on = true;
    api
      .get('/api/driver/auth/session')
      .then((d) => on && setMe({ loading: false, driver: d.driver }))
      .catch(() => on && setMe({ loading: false, driver: null }));
    return () => {
      on = false;
    };
  }, []);
  if (me.loading)
    return (
      <main className="drv">
        <Loading label={t('Checking your session…')} />
      </main>
    );
  if (!me.driver) return <DriverLogin onDone={(driver) => setMe({ loading: false, driver })} />;
  return <DriverHome driver={me.driver} onLogout={() => setMe({ loading: false, driver: null })} />;
}

function DriverLogin({ onDone }) {
  const [f, setF] = useState({ username: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      onDone((await api.post('/api/driver/auth/login', f)).driver);
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="drv">
      <div className="card stack">
        <h1>{t('Driver sign in')}</h1>
        <p className="muted">
          {t('Use the username and password the office gave you. Student and admin accounts do not work here.')}
        </p>
        <form className="stack" onSubmit={submit} noValidate>
          <Field label={t('Username')} id="drv-user">
            <input
              id="drv-user"
              className="input"
              value={f.username}
              onChange={(e) => setF({ ...f, username: e.target.value })}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck="false"
              dir="ltr"
              required
            />
          </Field>
          <Field label={t('Password')} id="drv-pw">
            <input
              id="drv-pw"
              type="password"
              className="input"
              value={f.password}
              onChange={(e) => setF({ ...f, password: e.target.value })}
              autoComplete="current-password"
              required
            />
          </Field>
          {err && (
            <div className="alert error" role="alert">
              {err}
            </div>
          )}
          <button className="btn drv-btn" disabled={busy}>
            {busy ? t('Please wait…') : t('Sign in')}
          </button>
        </form>
        <div className="row">
          <LangSwitch />
          <ThemeSwitch />
        </div>
        <Link to="/" className="small">
          {t('Back to the home page')}
        </Link>
      </div>
    </main>
  );
}

function DriverHome({ driver, onLogout }) {
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [deviceKey, setDeviceKey] = useState(takeKeyFromUrl);
  const gps = useGpsSender(deviceKey);
  const trips = usePoll((s) => api.get('/api/driver/trips', s), POLL.ROUTINE);
  const [busy, setBusy] = useState(null);

  const run = useCallback(
    async (trip, action) => {
      setBusy(`${trip.id}:${action}`);
      try {
        if (action === 'depart' && deviceKey && !gps.running) gps.start(); // inside the tap, so the browser may ask for location permission
        await api.post(`/api/driver/trips/${trip.id}/${action}`);
        toast(
          {
            start: t('Trip started. Students see "preparing to leave".'),
            depart: t('Departed. Students can now see this bus.'),
            complete: t('Trip completed.'),
            unprepare: t('Not leaving yet. Students see the trip as scheduled again.'),
          }[action],
        );
        if (action === 'complete') gps.stop();
        trips.refresh();
      } catch (e) {
        toast(errText(e), 'error');
        trips.refresh();
      } finally {
        setBusy(null);
      }
    },
    [deviceKey, gps, toast, trips],
  );

  const act = (trip, action) => {
    if (action !== 'complete') return run(trip, action);
    return confirm({
      title: 'Complete this trip?',
      body: t('Bus {n} will be marked as arrived and the trip closed. Students stop seeing it as live.', {
        n: trip.bus.number,
      }),
      confirmLabel: 'Complete trip',
      onConfirm: () => run(trip, 'complete'),
    });
  };

  const logout = async () => {
    gps.stop();
    try {
      await api.post('/api/driver/auth/logout');
    } catch {
      /* the cookie expires on its own */
    }
    onLogout();
  };

  return (
    <main className="drv">
      {dialog}
      <header className="drv-head">
        <div>
          <h1>{t('Driver')}</h1>
          <p className="muted">{driver.name}</p>
        </div>
        <div className="row">
          <LangSwitch />
          <ThemeSwitch />
          <button className="btn sm secondary" onClick={logout}>
            {t('Sign out')}
          </button>
        </div>
      </header>

      <GpsPanel gps={gps} deviceKey={deviceKey} setDeviceKey={setDeviceKey} />

      <section className="stack" aria-labelledby="drv-trips-h">
        <h2 id="drv-trips-h">{t('My trips today')}</h2>
        <Async state={trips} empty={(d) => d.trips.length === 0}>
          {(d) => (
            <ul className="drv-list">
              {d.trips.map((tr) => (
                <li key={tr.id}>
                  <TripCard trip={tr} busy={busy} onAct={act} gpsOn={gps.running} />
                </li>
              ))}
            </ul>
          )}
        </Async>
        {trips.data && trips.data.trips.length === 0 && (
          <Empty title={t('No trips assigned to you today')}>
            {t('If you expected one, ask the office to check the schedule and your assigned bus.')}
          </Empty>
        )}
      </section>
    </main>
  );
}

function TripCard({ trip, busy, onAct, gpsOn }) {
  const label = {
    start: t('Start trip'),
    depart: t('Depart now'),
    complete: t('Complete trip'),
    unprepare: t('Not leaving yet'),
  };
  const sub = {
    start: t('I am at the first stop, getting ready'),
    depart: t('The bus is leaving'),
    complete: t('The bus has arrived'),
    unprepare: t('Undo "getting ready": pressed by mistake, or the trip will not leave now'),
  };
  const other = trip.busy_with;
  const noGps = trip.status === 'departed' && !gpsOn;
  return (
    <article className="drv-trip" aria-label={t('Bus {n}', { n: trip.bus.number })}>
      <div className="row between">
        <div>
          <b className="drv-time">{fmtTime(trip.scheduled_departure)}</b>
          <div className="muted">
            {t('Bus {n}', { n: trip.bus.number })} · {trip.route?.code} {trip.route?.name}
          </div>
        </div>
        <TripStatusBadge trip={trip} />
      </div>
      {trip.blocked === 'bus_busy' && (
        <div className="alert warn">
          {!other
            ? t('This bus is still on another trip. Complete that one first.')
            : other.status === 'departed'
              ? t('This bus is still on the road with its {time} trip. Complete that trip first.', { time: other.time })
              : t(
                  'This bus is getting ready for its {time} trip. Depart that trip, or press "Not leaving yet" on it, first.',
                  { time: other.time },
                )}
        </div>
      )}
      {trip.blocked === 'driver_busy' && other && (
        <div className="alert warn">
          {t('You are on another trip (bus {bus}, {time}). Complete it first, or tell the office.', {
            bus: other.bus,
            time: other.time,
          })}
        </div>
      )}
      {trip.blocked === 'out_of_service' && (
        <div className="alert warn">{t('This bus is out of service. Tell the office.')}</div>
      )}
      {noGps && (
        <div className="alert warn" role="status">
          {t('This trip is on the road but this phone is not sending GPS. Students cannot see the bus.')}
        </div>
      )}
      {trip.actions.map((a, i) => (
        <button
          key={a}
          className={`btn drv-btn ${i > 0 || a === 'start' || a === 'unprepare' ? 'secondary' : ''} ${a === 'complete' ? 'dark' : ''}`}
          disabled={busy != null}
          onClick={() => onAct(trip, a)}
        >
          <span>{busy === `${trip.id}:${a}` ? t('Working…') : label[a]}</span>
          <span className="drv-sub">{sub[a]}</span>
        </button>
      ))}
    </article>
  );
}

const STATUS = {
  sending: {
    tone: 'ok',
    title: 'GPS sending',
    help: 'This phone is sending its position. Keep this screen open and the phone awake.',
  },
  nosignal: {
    tone: 'warn',
    title: 'No GPS signal',
    help: 'No position has arrived from the phone for a while. Move to open sky. Nothing is sent until a position arrives.',
  },
  offline: {
    tone: 'warn',
    title: 'Offline: saving positions',
    help: 'No connection. Positions are saved on this phone and are sent when the connection is back.',
  },
  off: {
    tone: 'off',
    title: 'GPS is off',
    help: 'Press Start GPS. Students cannot see this bus move while it is off.',
  },
  off_queued: {
    tone: 'warn',
    title: 'GPS paused',
    help: 'Positions saved on this phone are sent when there is a connection.',
  },
  denied: {
    tone: 'bad',
    title: 'Location permission denied',
    help: 'Allow location for this site in the browser settings, then press Start GPS.',
  },
  unsupported: {
    tone: 'bad',
    title: 'GPS is not available on this device',
    help: 'Use a phone with a browser that supports location.',
  },
  nokey: {
    tone: 'bad',
    title: 'This phone is not paired with a bus',
    help: 'Open the driver link the office sent you, or paste the bus key below.',
  },
  badkey: {
    tone: 'bad',
    title: 'The bus key was rejected',
    help: 'The office may have replaced it. Ask for a new driver link. Positions saved on this phone are kept.',
  },
};
const SYMBOL = { ok: '●', warn: '▲', bad: '✕', off: '○' };

function GpsPanel({ gps, deviceKey, setDeviceKey }) {
  const s = STATUS[gps.status];
  const [bus, setBus] = useState(null);
  const [paste, setPaste] = useState('');
  const [pairErr, setPairErr] = useState('');
  useEffect(() => {
    let on = true;
    setBus(null);
    if (!deviceKey) return undefined;
    fetch('/api/ingest/whoami', { headers: { 'X-Device-Key': deviceKey } })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => on && setBus(j?.bus_number ?? null))
      .catch(() => {});
    return () => {
      on = false;
    };
  }, [deviceKey]);

  const pair = async (e) => {
    e.preventDefault();
    setPairErr('');
    const k = paste.trim();
    try {
      const r = await fetch('/api/ingest/whoami', { headers: { 'X-Device-Key': k } });
      if (!r.ok) {
        setPairErr(r.status === 401 ? t('That key is not valid.') : networkMessage());
        return;
      }
      saveDeviceKey(k);
      setDeviceKey(k);
      setPaste('');
    } catch {
      setPairErr(networkMessage());
    }
  };
  const unpair = () => {
    gps.stop();
    saveDeviceKey(null);
    setDeviceKey(null);
  };
  const st = gps.stats;
  const silentSec = gps.lastFixAt ? Math.round((gps.now - gps.lastFixAt) / SECOND_MS) : null;

  return (
    <section className="card stack" aria-labelledby="drv-gps-h">
      <div className="row between">
        <h2 id="drv-gps-h">{t("This phone's GPS")}</h2>
        {bus && <span className="badge sky">{t('Paired with bus {n}', { n: bus })}</span>}
      </div>
      <div className={`drv-status ${s.tone}`} role="status" aria-live="polite">
        <span className="drv-sym" aria-hidden="true">
          {SYMBOL[s.tone]}
        </span>
        <div>
          <b>{t(s.title)}</b>
          <p>
            {t(s.help)}
            {gps.status === 'nosignal' && silentSec != null && <> {t('Last position {n}s ago.', { n: silentSec })}</>}
          </p>
        </div>
      </div>
      {deviceKey &&
        gps.status !== 'unsupported' &&
        (gps.running ? (
          <button className="btn drv-btn secondary" onClick={gps.stop}>
            {t('Pause GPS')}
          </button>
        ) : (
          <button className="btn drv-btn" onClick={gps.start}>
            {t('Start GPS')}
          </button>
        ))}
      {deviceKey && (
        <p className="small muted" aria-live="off">
          {t('Sent {n}', { n: st.sent })} · {t('waiting {n}', { n: st.queued })}
          {' · '}
          {t('refused by server {n}', { n: st.rejected })}
          {st.duplicates > 0 && <> · {t('already received {n}', { n: st.duplicates })}</>}
          {st.dropped > 0 && <> · {t('lost, phone offline too long {n}', { n: st.dropped })}</>}
        </p>
      )}
      {!deviceKey ? (
        <form className="stack" onSubmit={pair}>
          <Field label={t('Bus key')} id="drv-key" hint={t('Paste the key the office gave you for this bus.')}>
            <input
              id="drv-key"
              className="input"
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              dir="ltr"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck="false"
              autoComplete="off"
            />
          </Field>
          {pairErr && (
            <div className="alert error" role="alert">
              {pairErr}
            </div>
          )}
          <button className="btn secondary" disabled={paste.trim().length < 20}>
            {t('Pair this phone')}
          </button>
        </form>
      ) : (
        <button className="btn sm ghost" onClick={unpair}>
          {t('Unpair this phone')}
        </button>
      )}
      <p className="small muted">
        {t(
          'Browsers pause GPS when the screen is off or the page is in the background. Keep this page open while driving.',
        )}
      </p>
    </section>
  );
}
