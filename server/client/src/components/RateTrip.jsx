// M3 RATE: "Rate this trip" for one reservation. Shows nothing until the ride is finished, then a button, then the given stars.
// Wiring (owner of the page applies it): <RateTrip reservationId={r.id} status={r.status} tripStatus={r.trip_status} />
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useToast } from './ui';
import FormModal from './FormModal';
import { t } from '../i18n';

// One request for every RateTrip on the page: the student's own ratings, keyed by reservation id.
let mine = null;
const loadMine = (force = false) => {
  if (force || !mine)
    mine = api
      .get('/api/student/ratings/mine')
      .then((d) => new Map(d.ratings.map((x) => [x.reservation_id, x])))
      .catch((e) => {
        mine = null;
        throw e;
      });
  return mine;
};

const LABEL = { 1: 'Very poor', 2: 'Poor', 3: 'OK', 4: 'Good', 5: 'Excellent' };
export const starsText = (n) => `${'★'.repeat(n)}${'☆'.repeat(5 - n)}`;

export default function RateTrip({ reservationId, status, tripStatus }) {
  const toast = useToast();
  const finished = status === 'completed' && (tripStatus == null || tripStatus === 'completed');
  const [state, setState] = useState({ loading: finished, rating: null, error: null });
  const [open, setOpen] = useState(false);

  const load = (force) => {
    setState((s) => ({ ...s, loading: true, error: null }));
    loadMine(force).then(
      (m) => setState({ loading: false, rating: m.get(reservationId) ?? null, error: null }),
      (e) => setState({ loading: false, rating: null, error: e }),
    );
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (finished) load(false);
  }, [finished, reservationId]);

  if (!finished) return null;
  if (state.loading)
    return (
      <span className="small muted" role="status">
        {t('Loading…')}
      </span>
    );
  if (state.error)
    return (
      <span className="small">
        {t('Could not load your rating.')}{' '}
        <button className="btn sm ghost" onClick={() => load(true)}>
          {t('Retry')}
        </button>
      </span>
    );
  if (state.rating) {
    const n = state.rating.stars;
    return (
      <span className="small" aria-label={t('You rated this trip {n} out of 5', { n })}>
        <span aria-hidden="true">{starsText(n)}</span> <span className="muted">{t('Rated')}</span>
      </span>
    );
  }
  return (
    <>
      <button className="btn sm secondary" onClick={() => setOpen(true)}>
        {t('Rate this trip')}
      </button>
      {open && (
        <FormModal
          title={t('Rate this trip')}
          submitLabel={t('Send rating')}
          note={t(
            'Your rating helps the transport office. Administrators see the stars and comment with the trip, route and driver.',
          )}
          fields={[
            {
              key: 'stars',
              label: t('Stars'),
              type: 'select-number',
              required: true,
              blank: t('Choose…'),
              options: [5, 4, 3, 2, 1].map((n) => ({ value: n, label: `${starsText(n)}  ${n} · ${t(LABEL[n])}` })),
            },
            {
              key: 'comment',
              label: t('Comment'),
              type: 'textarea',
              max: 500,
              hint: t('Optional, up to 500 characters.'),
            },
          ]}
          onSubmit={async (v) => {
            const out = await api.post('/api/student/ratings', {
              reservation_id: reservationId,
              stars: v.stars,
              comment: v.comment || null,
            });
            (await loadMine()).set(reservationId, out.rating);
            setState({ loading: false, rating: out.rating, error: null });
            toast(t('Thanks, your rating was saved'));
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
