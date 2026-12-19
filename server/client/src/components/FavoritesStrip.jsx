import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { usePoll } from '../hooks';
import { EtaView, TripStatusBadge, useToast } from './ui';
import Icon from './Icons';
import { t } from '../i18n';
import { POLL } from '../constants';

const ACTIVE = ['departed', 'preparing', 'scheduled'];
const ORDER = { departed: 0, preparing: 1, scheduled: 2 };

/** The next trip on the favourite's route that has not passed the favourite's stop yet. Live ETAs come from the already polled board. */
function nextTrip(trips, fav) {
  return (
    trips
      .filter((tr) => tr.route.id === fav.route_id && ACTIVE.includes(tr.status))
      .map((tr) => ({ tr, stop: tr.stops.find((s) => s.id === fav.stop_id) }))
      .filter((x) => x.stop && x.stop.eta.kind !== 'passed')
      .sort(
        (a, b) =>
          ORDER[a.tr.status] - ORDER[b.tr.status] ||
          new Date(a.tr.expected_departure) - new Date(b.tr.expected_departure),
      )[0] ?? null
  );
}

/** "My favourites" strip for the dashboard. `trips` is the live board the dashboard already polls (no extra polling for ETAs). */
export default function FavoritesStrip({ trips }) {
  const favs = usePoll(() => api.get('/api/student/favorites'), POLL.ONCE);
  const toast = useToast();
  const [off, setOff] = useState({}); // favourites un-starred on this page; the star stays so it can be added back
  const serverId = useRef({});
  const toggle = async (f) => {
    const sid = serverId.current[f.id] ?? f.id;
    const removing = !off[f.id];
    setOff((o) => ({ ...o, [f.id]: removing }));
    try {
      if (removing) {
        await api.del(`/api/student/favorites/${sid}`);
        toast(t('Removed from favourites'));
      } else {
        const d = await api.post('/api/student/favorites', { route_id: f.route_id, stop_id: f.stop_id });
        serverId.current[f.id] = d.favorite.id;
        toast(t('Added to favourites'));
      }
    } catch (e) {
      setOff((o) => ({ ...o, [f.id]: !removing }));
      toast(e.message, 'error');
    }
  };
  if (favs.loading && !favs.data) return null;
  if (favs.error && !favs.data) return null;
  const list = favs.data?.favorites ?? [];
  return (
    <section className="stack-sm" aria-label={t('My favourites')}>
      <h2>{t('My favourites')}</h2>
      {list.length === 0 ? (
        <div className="card flat">
          <p className="small muted">
            {t('No favourites yet. Open Routes & stops and tap the star next to a collection point to add one.')}{' '}
            <Link to="/student/routes">{t('Routes & stops')}</Link>
          </p>
        </div>
      ) : (
        <div className="grid g3">
          {list.map((f) => {
            const n = nextTrip(trips, f);
            return (
              <article className="card fav-card" key={f.id}>
                <div className="row between">
                  <b className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn sm ghost star-btn"
                      style={{ width: 28, minHeight: 0, padding: 0 }}
                      aria-pressed={!off[f.id]}
                      aria-label={
                        off[f.id]
                          ? t('Add {stop} to favourites', { stop: f.stop_name })
                          : t('Remove {stop} from favourites', { stop: f.stop_name })
                      }
                      onClick={() => toggle(f)}
                    >
                      <Icon name="star" size={16} />
                    </button>
                    {f.label || f.stop_name}
                  </b>
                  <span className="badge navy">{f.route_code}</span>
                </div>
                <div className="small muted">
                  {f.label ? `${f.stop_name} · ` : ''}
                  {f.route_name}
                </div>
                {n ? (
                  <>
                    <div className="row" style={{ marginTop: 8 }}>
                      <span className="bus-chip">{n.tr.bus.number}</span>
                      <TripStatusBadge trip={n.tr} />
                    </div>
                    <EtaView eta={n.stop.eta} big={false} tripId={n.tr.id} stopId={f.stop_id} />
                  </>
                ) : (
                  <p className="small muted" style={{ marginTop: 8 }}>
                    {t('No bus is operating or due soon on this route.')}
                  </p>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
