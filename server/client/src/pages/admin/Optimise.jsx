import { Fragment, useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Field, Empty, RouteOptions, useToast, useConfirm } from '../../components/ui';
import { t, tn, getLang } from '../../i18n';
import { dayName } from '../../format';
import { POLL } from '../../constants';

/** Tiny bar chart of the booked % per week. Decorative: the same numbers are in the evidence table. */
function Spark({ values }) {
  const w = 8,
    h = 28;
  return (
    <svg width={values.length * (w + 2)} height={h} aria-hidden="true" focusable="false">
      {values.map((v, i) => (
        <rect
          key={i}
          x={i * (w + 2)}
          y={h - Math.max(2, (Math.min(100, v) / 100) * h)}
          width={w}
          height={Math.max(2, (Math.min(100, v) / 100) * h)}
          rx="2"
          fill="currentColor"
          opacity=".75"
        />
      ))}
    </svg>
  );
}

export default function Optimise() {
  useDocumentTitle('Capacity suggestions');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [route, setRoute] = useState('');
  const [weeks, setWeeks] = useState(8);
  const [open, setOpen] = useState(null);
  const routes = usePoll(() => api.get('/api/admin/routes'), POLL.ONCE);
  const list = usePoll(
    () => api.get(`/api/admin/optimise?weeks=${weeks}${route ? `&route=${route}` : ''}&wording=ai&lang=${getLang()}`),
    POLL.ONCE,
    [route, weeks],
  );

  return (
    <>
      <PageHead title={t('Capacity suggestions')}>
        {t(
          'Where a departure is often full or almost empty, based on past trips. These are suggestions with their evidence: you decide, and nothing changes by itself.',
        )}
      </PageHead>
      <div className="alert info small" role="note">
        <div>{t('Based on seat reservations only; walk-on riders are not counted.')}</div>
      </div>
      {dialog}
      <div className="row">
        <Field label={t('Route')} id="op-route">
          <select id="op-route" className="input" value={route} onChange={(e) => setRoute(e.target.value)}>
            <RouteOptions routes={routes.data?.routes} />
          </select>
        </Field>
        <Field label={t('Weeks of history')} id="op-weeks">
          <select id="op-weeks" className="input" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
            {[4, 6, 8].map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Async state={list}>
        {(d) =>
          d.reason === 'not_enough_history' ? (
            <Empty title={t('Not enough history yet')}>
              {tn(
                d.weeks_missing,
                '{n} more week of trips is needed (4 weeks in total).',
                '{n} more weeks of trips are needed (4 weeks in total).',
              )}
            </Empty>
          ) : d.suggestions.length === 0 ? (
            <Empty title={t('No suggestions')}>
              {t('No departure is consistently full or empty. Nothing needs changing.')}
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>{t('Suggestion')}</th>
                    <th>{t('Departure')}</th>
                    <th>{t('Evidence')}</th>
                    <th>{t('Weekly impact')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.suggestions.map((s) => (
                    <Fragment key={s.key}>
                      <tr>
                        <td>
                          <span className={`badge ${s.type === 'add' ? 'warn' : 'sky'}`}>
                            {s.type === 'add' ? t('Add a departure') : t('Consider merging or removing')}
                          </span>
                        </td>
                        <td>
                          <b>{s.route}</b>
                          <div className="small">
                            {t(dayName(s.weekday))} · {s.time}
                          </div>
                        </td>
                        <td>
                          {s.ai_sentence && (
                            <div>
                              <span className="badge navy" style={{ marginInlineEnd: 8 }}>
                                {t('AI-written')}
                              </span>
                              {s.ai_sentence}
                            </div>
                          )}
                          <div className={s.ai_sentence ? 'small muted' : ''}>
                            {t('{route} on {day}s at {time} averaged {p}% booked over {n} weeks.', {
                              route: s.route,
                              day: t(dayName(s.weekday)),
                              time: s.time,
                              p: s.avg_occupancy_pct,
                              n: s.weeks,
                            })}
                          </div>
                          <div className="row" style={{ gap: 8 }}>
                            <Spark values={s.spark} />
                            <button
                              className="btn sm ghost"
                              aria-expanded={open === s.key}
                              onClick={() => setOpen(open === s.key ? null : s.key)}
                            >
                              {t('Evidence')}
                            </button>
                          </div>
                        </td>
                        <td className="mono">
                          {s.impact_seats_per_week > 0 ? '+' : ''}
                          {s.impact_seats_per_week} {t('seats / week')}
                        </td>
                        <td className="actions">
                          {s.type === 'add' ? (
                            <button
                              className="btn sm"
                              onClick={() =>
                                confirm({
                                  title: 'Create a draft departure',
                                  confirmLabel: 'Create draft',
                                  body: t(
                                    'This creates an inactive schedule with no bus. It does nothing until you assign a bus and activate it in Schedules & trips.',
                                  ),
                                  onConfirm: async () => {
                                    await api.post('/api/admin/optimise/apply', { suggestion_key: s.key, weeks });
                                    toast(t('Draft schedule created'));
                                  },
                                })
                              }
                            >
                              {t('Apply as draft')}
                            </button>
                          ) : (
                            <span className="small muted">{t('Review it in Schedules & trips')}</span>
                          )}
                        </td>
                      </tr>
                      {open === s.key && (
                        <tr>
                          <td colSpan={5}>
                            <table className="t">
                              <thead>
                                <tr>
                                  <th>{t('Date')}</th>
                                  <th>{t('Booked')}</th>
                                  <th>{t('Seats')}</th>
                                  <th>%</th>
                                </tr>
                              </thead>
                              <tbody>
                                {s.evidence.map((e) => (
                                  <tr key={e.date}>
                                    <td>{e.date}</td>
                                    <td>{e.booked}</td>
                                    <td>{e.capacity}</td>
                                    <td>{e.pct}%</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                            <p className="small muted">
                              {t('Cancelled {a}% · delayed {b}% of these trips.', {
                                a: s.cancel_rate_pct,
                                b: s.delay_rate_pct,
                              })}
                            </p>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Async>
    </>
  );
}
