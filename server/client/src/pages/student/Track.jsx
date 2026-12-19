import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Student } from '../../auth';
import CrowdBadge from '../../components/CrowdBadge';
import SosButton from '../../components/SosButton';
import AccessibilityBadges from '../../components/AccessibilityBadges';
import { useOnline } from '../../components/OfflineBanner';
import {
  Async,
  PageHead,
  TripStatusBadge,
  BusStatusBadge,
  EtaView,
  SeatBar,
  GpsNote,
  Empty,
  Field,
} from '../../components/ui';
import TransitMap from '../../components/TransitMap';
import { JourneyList } from './Dashboard';
import { fmtTime } from '../../format';
import { t } from '../../i18n';
import { POLL } from '../../constants';

export default function Track() {
  useDocumentTitle('Track my bus');
  const { user } = Student.useAuth();
  const [params, setParams] = useSearchParams();
  const live = usePoll((s) => api.get('/api/student/live', s), POLL.TRACKING);
  const cat = usePoll(() => api.get('/api/student/catalog'), POLL.ONCE);
  const [stopId, setStopId] = useState(user.stop_id);
  const trips = live.data?.trips ?? [];
  const wanted = Number(params.get('trip'));
  const trip = trips.find((t) => t.id === wanted) || trips.find((t) => t.route.id === user.route_id) || trips[0];
  useEffect(() => {
    if (trip && !trip.stops.some((s) => s.id === stopId))
      setStopId(trip.route.id === user.route_id ? user.stop_id : null);
  }, [trip?.id]); // eslint-disable-line
  const mine = trip?.stops.find((s) => s.id === stopId);
  const online = useOnline();
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const found = trips.filter(
    (x) =>
      !needle ||
      [x.bus.number, x.route.code, x.route.name, fmtTime(x.expected_departure)].some((v) =>
        String(v ?? '')
          .toLowerCase()
          .includes(needle),
      ),
  );

  return (
    <>
      <PageHead title={t('Track my bus')}>
        {t('Live position, arrival time at your collection point and progress along the route.')}
      </PageHead>
      <Async state={live} empty={(d) => d.trips.length === 0}>
        {() => null}
      </Async>
      {live.data && trips.length === 0 && (
        <Empty title={t('No buses to track right now')}>
          {t('When a bus is scheduled soon, preparing or on the road it will appear here.')}
        </Empty>
      )}
      {trips.length > 0 && trip && (
        <>
          <div className="card stack-sm" role="search">
            <input
              className="input"
              type="search"
              autoComplete="off"
              placeholder={t('Search by bus number or route…')}
              aria-label={t('Choose a bus')}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            {!needle && (
              <p className="small muted" style={{ margin: 0 }}>
                {t('Showing')} <b className="mono">{t('Bus {n}', { n: trip.bus.number })}</b> · {trip.route.code}{' '}
                {trip.route.name}
              </p>
            )}
            <div className="bus-results" role="listbox" aria-label={t('Choose a bus')} hidden={!needle}>
              {found.length === 0 ? (
                <p className="small muted" style={{ padding: '10px 12px', margin: 0 }}>
                  {t('No buses match your search.')}
                </p>
              ) : (
                found.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    role="option"
                    className="bus-result"
                    aria-selected={x.id === trip.id}
                    onClick={() => {
                      setParams({ trip: x.id });
                      setQ('');
                    }}
                  >
                    <b className="mono">{t('Bus {n}', { n: x.bus.number })}</b>
                    <span className="muted small">
                      · {x.route.code} {x.route.name}
                      {x.route.id === user.route_id ? ' ★' : ''}
                    </span>
                    <span className="small muted" style={{ marginInlineStart: 'auto' }}>
                      {fmtTime(x.expected_departure)}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
          <div className="split">
            <div className="stack">
              {cat.data && (
                <TransitMap
                  campus={cat.data.campus}
                  routes={cat.data.routes}
                  trips={[trip]}
                  selectedTripId={trip.id}
                  highlightStopId={stopId}
                  routeFilter={trip.route.id}
                  onSelectStop={(s) => trip.stops.some((x) => x.id === s.id) && setStopId(s.id)}
                />
              )}
              <div className="card">
                <div className="card-head">
                  <h2>{t('Trip progress')}</h2>
                  <GpsNote trip={trip} />
                </div>
                <div
                  className="bar"
                  role="progressbar"
                  aria-valuenow={Math.round(trip.progress * 100)}
                  aria-valuemin="0"
                  aria-valuemax="100"
                  aria-label={t('Trip progress')}
                >
                  <i style={{ width: `${trip.progress * 100}%` }} />
                </div>
                <p className="small muted" style={{ marginTop: 6 }}>
                  {trip.status === 'departed'
                    ? t('{n}% of the round trip (university → collection points → university)', {
                        n: Math.round(trip.progress * 100),
                      })
                    : t('The trip has not started yet.')}
                </p>
                {trip.off_route && (
                  <div className="alert warn" style={{ marginTop: 10 }}>
                    {t('The bus appears to be away from its usual route line, so the ETA may be less accurate.')}
                  </div>
                )}
              </div>
            </div>
            <div className="stack">
              <div className="card tint">
                <div className="card-head">
                  <h2>{t('Arrival at')}</h2>
                </div>
                <Field label={t('Collection point')} id="stop">
                  <select
                    id="stop"
                    className="input"
                    value={stopId ?? ''}
                    onChange={(e) => setStopId(Number(e.target.value) || null)}
                  >
                    <option value="">{t('Select a collection point…')}</option>
                    {trip.stops.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {s.id === user.stop_id ? ` ${t('(my stop)')}` : ''}
                      </option>
                    ))}
                  </select>
                </Field>
                <div style={{ marginTop: 14 }}>
                  {!online ? (
                    <p role="status">{t('Live bus times need the internet.')}</p>
                  ) : mine ? (
                    <EtaView eta={mine.eta} tripId={trip.id} stopId={stopId} />
                  ) : (
                    <p>{t('Choose a collection point to see when this bus arrives there.')}</p>
                  )}
                </div>
                {stopId && <AccessibilityBadges stop={stopId} />}
              </div>
              <div className="card stack">
                <div className="card-head">
                  <h2>{t('Bus & driver')}</h2>
                  <TripStatusBadge trip={trip} />
                </div>
                <CrowdBadge crowd={trip.crowd} seats={trip.seats} tripId={trip.id} />
                <AccessibilityBadges bus={trip.bus.id} />
                <dl className="meta">
                  <div>
                    <dt>{t('Bus number')}</dt>
                    <dd className="mono">{trip.bus.number}</dd>
                  </div>
                  <div>
                    <dt>{t('Plate')}</dt>
                    <dd className="mono">{trip.bus.plate ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>{t('Route')}</dt>
                    <dd>
                      {trip.route.code} · {trip.route.name}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('Driver')}</dt>
                    <dd>{trip.driver?.name ?? t('Not assigned')}</dd>
                  </div>
                  <div>
                    <dt>{t('Bus status')}</dt>
                    <dd>
                      <BusStatusBadge status={trip.bus.status} />
                    </dd>
                  </div>
                  <div>
                    <dt>{t('Scheduled')}</dt>
                    <dd>{fmtTime(trip.scheduled_departure)}</dd>
                  </div>
                  <div>
                    <dt>{trip.actual_departure ? t('Left at') : t('Expected')}</dt>
                    <dd>{fmtTime(trip.actual_departure || trip.expected_departure)}</dd>
                  </div>
                </dl>
                {trip.bus.status_note && (
                  <p className="small muted">
                    {t('Note:')} {trip.bus.status_note}
                  </p>
                )}
                {['preparing', 'departed'].includes(trip.status) && <SosButton trip={trip} />}
                {trip.status !== 'departed' && trip.status !== 'completed' && (
                  <>
                    <SeatBar seats={trip.seats} />
                    <Link className="btn sm secondary" to="/student/reserve">
                      {t('Reserve a seat')}
                    </Link>
                  </>
                )}
              </div>
              <div className="card">
                <div className="card-head">
                  <h2>{t('Journey')}</h2>
                </div>
                <JourneyList trip={trip} myStopId={stopId} />
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
