import { useEffect, useState } from 'react';
import Icon from '../../components/Icons';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Student } from '../../auth';
import { Async, PageHead, Empty, Modal, useToast } from '../../components/ui';
import { TimetableView } from '../Timetable';
import TransitMap from '../../components/TransitMap';
import AccessibilityBadges from '../../components/AccessibilityBadges';
import { t } from '../../i18n';
import { POLL } from '../../constants';

export default function RoutesPage() {
  useDocumentTitle('Routes & stops');
  const { user, setUser } = Student.useAuth();
  const toast = useToast();
  const cat = usePoll(() => api.get('/api/student/catalog'), POLL.ONCE);
  const [routeId, setRouteId] = useState(null);
  const [showTT, setShowTT] = useState(false);
  const favs = usePoll(() => api.get('/api/student/favorites'), POLL.ONCE);
  const [favList, setFavList] = useState([]);
  useEffect(() => {
    if (favs.data) setFavList(favs.data.favorites);
  }, [favs.data]);
  const favOf = (rid, sid) => favList.find((f) => f.route_id === rid && f.stop_id === sid);
  const toggleFav = async (route, stop) => {
    const cur = favOf(route.id, stop.id);
    const before = favList;
    if (cur) {
      setFavList(before.filter((f) => f.id !== cur.id));
      try {
        await api.del(`/api/student/favorites/${cur.id}`);
        toast(t('Removed from favourites'));
      } catch (e) {
        setFavList(before);
        toast(e.message, 'error');
      }
    } else {
      setFavList([...before, { id: -1, route_id: route.id, stop_id: stop.id }]);
      try {
        const d = await api.post('/api/student/favorites', { route_id: route.id, stop_id: stop.id });
        setFavList([...before, d.favorite]);
        toast(t('Added to favourites'));
      } catch (e) {
        setFavList(before);
        toast(e.message, 'error');
      }
    }
  };
  const [loc, setLoc] = useState(null);
  const [near, setNear] = useState(null);
  const [geoErr, setGeoErr] = useState('');
  const [busy, setBusy] = useState(false);

  const find = () => {
    setGeoErr('');
    setBusy(true);
    if (!('geolocation' in navigator)) {
      setGeoErr(t('Your browser does not support location. Browse the routes below instead.'));
      setBusy(false);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        try {
          const d = await api.get(`/api/student/stops/nearest?lat=${here.lat}&lng=${here.lng}`);
          setLoc(here);
          setNear(d.stops);
        } catch (e) {
          setGeoErr(e.message);
        } finally {
          setBusy(false);
        }
      },
      (err) => {
        setGeoErr(
          err.code === 1
            ? t(
                'Location permission was denied. You can allow it in your browser settings, or browse the routes below.',
              )
            : t('Could not get your location. Browse the routes below instead.'),
        );
        setBusy(false);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    );
  };

  const choose = async (s) => {
    try {
      const d = await api.put('/api/student/profile', {
        route_id: s.route_id ?? s.routeId,
        stop_id: s.id,
        ...(s.walk_minutes ? { walk_minutes: s.walk_minutes } : {}),
      });
      setUser(d.user);
      toast(t('{name} is now your collection point', { name: s.name }));
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  return (
    <>
      <PageHead
        title={t('Routes & collection points')}
        actions={
          <button type="button" className="btn secondary" aria-haspopup="dialog" onClick={() => setShowTT(true)}>
            {t('Weekly timetable (works offline)')}
          </button>
        }
      >
        {t('Browse every route in order, or find the closest collection point to where you are.')}
      </PageHead>
      <div className="card tint stack">
        <div className="row between">
          <div>
            <h2>{t('Find the nearest collection point')}</h2>
            <p className="small">
              {t('Uses your device location once, only when you press the button. Your location is not stored.')}
            </p>
          </div>
          <button className="btn" onClick={find} disabled={busy}>
            {busy ? t('Locating…') : t('Use my location')}
          </button>
        </div>
        {geoErr && (
          <div className="alert warn" role="alert">
            {geoErr}
          </div>
        )}
        {near &&
          (near.length ? (
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>{t('Collection point')}</th>
                    <th>{t('Route')}</th>
                    <th>{t('Distance')}</th>
                    <th>{t('Walk')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {near.map((s) => (
                    <tr key={`${s.route_id}-${s.id}`}>
                      <td>
                        <b>{s.name}</b>
                      </td>
                      <td>
                        {s.route_code} · {s.route_name}
                      </td>
                      <td>
                        {s.distance_m >= 1000
                          ? t('{n} km', { n: (s.distance_m / 1000).toFixed(1) })
                          : t('{n} m', { n: s.distance_m })}
                      </td>
                      <td>~{t('{n} min', { n: s.walk_minutes })}</td>
                      <td className="actions">
                        <button className="btn sm" disabled={user.stop_id === s.id} onClick={() => choose(s)}>
                          {user.stop_id === s.id ? t('Current') : t('Use as my stop')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={t('No collection points found')} />
          ))}
      </div>
      <Async state={cat}>
        {(d) => (
          <div className="split">
            <TransitMap
              campus={d.campus}
              routes={d.routes}
              trips={[]}
              routeFilter={routeId}
              userLoc={loc}
              highlightStopId={user.stop_id}
            />
            <div className="stack">
              <div className="seg" role="group" aria-label={t('Filter by route')}>
                <button aria-pressed={!routeId} onClick={() => setRouteId(null)}>
                  {t('All')}
                </button>
                {d.routes
                  .filter((r) => r.active)
                  .map((r) => (
                    <button key={r.id} aria-pressed={routeId === r.id} onClick={() => setRouteId(r.id)}>
                      {r.code}
                    </button>
                  ))}
              </div>
              <div className="route-track" tabIndex={0} role="region" aria-label={t('Routes & stops')}>
                {d.routes
                  .filter((r) => (routeId ? r.id === routeId : true))
                  .map((r) => (
                    <section className="card" key={r.id} aria-label={r.name}>
                      <div className="card-head">
                        <div>
                          <h3>
                            {r.code} · {r.name}
                          </h3>
                          <span className="small muted">{r.area}</span>
                        </div>
                        {!r.active && <span className="badge crit">{t('Not running')}</span>}
                        {user.route_id === r.id && <span className="badge sky">{t('My route')}</span>}
                      </div>
                      <ol className="journey">
                        <li>
                          <span className="pip" style={{ borderColor: 'var(--ink)' }} />
                          <span className="muted">{t('{name} (start)', { name: d.campus?.name })}</span>
                          <span />
                        </li>
                        {r.stops.map((s) => (
                          <li key={s.id} className={user.stop_id === s.id ? 'mine' : ''}>
                            <span className="pip" />
                            <div>
                              <b>{s.name}</b>
                              <AccessibilityBadges stop={s.id} />
                            </div>
                            <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                              <button
                                type="button"
                                className="btn sm ghost star-btn"
                                aria-pressed={!!favOf(r.id, s.id)}
                                disabled={!r.active && !favOf(r.id, s.id)}
                                aria-label={
                                  favOf(r.id, s.id)
                                    ? t('Remove {stop} from favourites', { stop: s.name })
                                    : t('Add {stop} to favourites', { stop: s.name })
                                }
                                title={favOf(r.id, s.id) ? t('Remove from favourites') : t('Add to favourites')}
                                onClick={() => toggleFav(r, s)}
                              >
                                <Icon name="star" size={18} />
                              </button>
                              <button
                                className="btn sm ghost"
                                disabled={user.stop_id === s.id || !r.active}
                                onClick={() => choose({ ...s, route_id: r.id })}
                              >
                                {user.stop_id === s.id ? t('My stop') : t('Choose')}
                              </button>
                            </span>
                          </li>
                        ))}
                      </ol>
                    </section>
                  ))}
              </div>
            </div>
          </div>
        )}
      </Async>
      {showTT && (
        <Modal
          wide
          title={t('Weekly timetable')}
          onClose={() => setShowTT(false)}
          footer={
            <button className="btn" onClick={() => setShowTT(false)}>
              {t('Close')}
            </button>
          }
        >
          <p className="small muted">
            {t(
              'Planned departures from the weekly schedule. These are not live times: a bus can leave late or be cancelled. Live bus times are in the student app when you are online.',
            )}
          </p>
          <TimetableView />
        </Modal>
      )}
    </>
  );
}
