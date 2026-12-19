import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, BusStatusBadge, TripStatusBadge, useToast } from '../../components/ui';
import FormModal from '../../components/FormModal';
import TransitMap from '../../components/TransitMap';
import { fmtTime, ago } from '../../format';
import { t } from '../../i18n';
import { POLL } from '../../constants';

// What a supervisor may report about their bus (the server enforces the same list: services/supervision.js).
const STATUS_CHOICES = [
  ['delayed', 'Running late (delay the current trip)'],
  ['out_of_service', 'Out of service'],
  ['waiting', 'Back in service'],
];

export default function BusDetail() {
  const { id } = useParams();
  useDocumentTitle('Bus details');
  const toast = useToast();
  const state = usePoll(() => api.get(`/api/supervisor/buses/${id}`), POLL.ROUTINE, [id]);
  const cat = usePoll(() => api.get('/api/public/catalog'), POLL.ONCE);
  const [form, setForm] = useState(false);

  const fields = [
    {
      key: 'status',
      label: t('What is happening?'),
      type: 'select',
      required: true,
      noBlank: true,
      options: STATUS_CHOICES.map(([value, label]) => ({ value, label: t(label) })),
    },
    {
      key: 'minutes',
      label: t('Delay (minutes)'),
      type: 'number',
      int: true,
      min: 1,
      max: 240,
      hint: t('Only for "Running late". Students on the trip are told.'),
      validate: (v, all) =>
        all.status === 'delayed' && (v === '' || v == null) ? t('Enter the delay in minutes') : '',
    },
    { key: 'note', label: t('Note for the transport office'), type: 'textarea', required: true, max: 200 },
  ];
  const save = async (v) => {
    await api.patch(`/api/supervisor/buses/${id}/status`, {
      status: v.status,
      note: v.note,
      ...(v.status === 'delayed' ? { minutes: v.minutes } : {}),
    });
    toast(t('Bus status sent'));
    state.reload();
  };

  return (
    <Async state={state}>
      {(d) => {
        const b = d.bus;
        const route = cat.data?.routes?.filter((r) => r.id === b.route?.id) ?? [];
        const mapTrips = b.trip ? [b.trip] : [];
        return (
          <>
            <PageHead
              title={t('Bus {n}', { n: b.number })}
              actions={
                <button className="btn" onClick={() => setForm(true)}>
                  {t('Report bus status')}
                </button>
              }
            >
              {b.route ? `${b.route.code} · ${b.route.name}` : t('No route')} · {b.plate}
            </PageHead>
            <div className="row" style={{ gap: 8 }}>
              <BusStatusBadge status={b.status} />
              {b.status_note && <span className="small muted">{b.status_note}</span>}
            </div>
            <div className="mon-grid" style={{ marginTop: 12 }}>
              <div className="stack">
                {cat.data && route.length > 0 ? (
                  <TransitMap campus={cat.data.campus} routes={route} trips={mapTrips} selectedTripId={b.trip?.id} />
                ) : (
                  <Empty title={t('No map')}>{t('This bus has no route to draw.')}</Empty>
                )}
                <p className="small muted">
                  {b.position
                    ? b.position.fresh
                      ? t('Live · {ago}', { ago: ago(b.position.age_sec) })
                      : t('Last seen {ago}', { ago: ago(b.position.age_sec) })
                    : t('No GPS yet')}
                </p>
              </div>
              <section className="card stack" aria-label={t('Driver')}>
                <h2>{t('Driver')}</h2>
                {b.driver ? (
                  <p>
                    <b>{b.driver.name}</b>
                    {b.driver.phone && (
                      <>
                        <br />
                        <a href={`tel:${b.driver.phone.replace(/\s/g, '')}`} dir="ltr">
                          {b.driver.phone}
                        </a>
                      </>
                    )}
                  </p>
                ) : (
                  <p className="muted">{t('No driver assigned')}</p>
                )}
                <Link
                  className="btn secondary"
                  to={`/supervisor/incidents?bus=${b.id}${b.trip ? `&trip=${b.trip.id}` : ''}`}
                >
                  {t('Log an incident')}
                </Link>
              </section>
            </div>
            <h2 style={{ marginTop: 24 }}>{t("Today's trips")}</h2>
            {d.trips.length === 0 ? (
              <Empty title={t('No trips today')}>{t('This bus has no trips planned for today.')}</Empty>
            ) : (
              <div className="table-wrap">
                <table className="t t-cards">
                  <thead>
                    <tr>
                      <th>{t('Time')}</th>
                      <th>{t('Status')}</th>
                      <th>{t('Seats')}</th>
                      <th>{t('Headcount')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {d.trips.map((x) => (
                      <tr key={x.id}>
                        <td data-label={t('Time')} className="mono">
                          {fmtTime(x.scheduled_departure)}
                        </td>
                        <td data-label={t('Status')}>
                          <TripStatusBadge trip={x} />
                        </td>
                        <td data-label={t('Seats')}>
                          {t('{r}/{c} reserved', { r: x.seats.reserved, c: x.seats.capacity })}
                        </td>
                        <td data-label={t('Headcount')}>{x.observed_headcount ?? '—'}</td>
                        <td className="actions">
                          <Link className="btn sm secondary" to={`/supervisor/trips/${x.id}`}>
                            {t('Manifest')}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {form && (
              <FormModal
                title={t('Report bus status')}
                fields={fields}
                initial={{ status: 'delayed' }}
                submitLabel={t('Send')}
                onSubmit={save}
                onClose={() => setForm(false)}
                note={t(
                  'The transport office sees this at once. "Out of service" is refused while the bus is on the road.',
                )}
              />
            )}
          </>
        );
      }}
    </Async>
  );
}
