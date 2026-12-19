import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { EtaView } from './ui';
import { fmtTime, hhmmOf } from '../format';
import { t, getLang } from '../i18n';

const VERDICT = {
  feasible: 'You can finish in time, even in the worst case.',
  tight: 'It is possible, but tight.',
  not_feasible: 'Even the best case misses the deadline.',
  no_deadline: 'No deadline was set.',
  unknown: 'Some travel times cannot be estimated.',
};

/** Each runner calls the real endpoint and returns what the server said. Nothing here is computed or invented in the browser. */
const RUN = {
  async reserve(a) {
    const d = await api.post('/api/student/reservations', {
      trip_id: a.trip_id,
      ...(a.stop_id ? { stop_id: a.stop_id } : {}),
    });
    return {
      kind: 'reserve',
      route: d.trip?.route?.code,
      time: d.trip?.expected_departure ?? d.trip?.scheduled_departure,
      stop: d.reservation?.stop_name ?? null,
    };
  },
  async track(a) {
    const d = await api.get(`/api/student/trips/${a.trip_id}`);
    const stop = (d.trip?.stops ?? []).find((s) => s.id === a.stop_id);
    return { kind: 'track', trip: d.trip, stop };
  },
  async plan(a) {
    const parsed = await api.post('/api/student/errands/parse', { text: a.text, lang: getLang() });
    const stops = parsed.stops ?? [];
    if (!stops.length) return { kind: 'plan', stops: 0 };
    const unmatched = stops.filter((s) => !s.matched_place_id).length;
    if (unmatched) return { kind: 'plan', stops: stops.length, unmatched };
    const p = await api.post('/api/student/errands/plan', {
      start_at: parsed.start_time || hhmmOf(),
      origin_place_id: 'campus',
      finish_by: parsed.finish_by || undefined,
      use_schedule: true,
      stops: stops.map((s) => ({
        place_id: Number(s.matched_place_id),
        stay_min: s.stay_min ?? undefined,
        arrive_by: s.arrive_by || undefined,
      })),
      chosen_modes: [],
      prev: [],
    });
    return {
      kind: 'plan',
      stops: stops.length,
      unmatched: 0,
      verdict: p.verdict,
      leave_by: p.leave_by,
      warnings: p.warnings?.length ?? 0,
      estimates: Boolean(p.offcampus_estimates),
    };
  },
};

function Result({ r, action }) {
  if (r.kind === 'reserve') {
    return (
      <>
        {t('Seat reserved on {route}, leaving about {time}.', { route: r.route ?? '', time: fmtTime(r.time) })}{' '}
        <Link to={action.to}>{t('Open the reservation page')}</Link>
      </>
    );
  }
  if (r.kind === 'track') {
    if (!r.stop)
      return (
        <>
          {t('Your collection point is not on this trip, so there is no ETA to show.')}{' '}
          <Link to={action.to}>{t('Open live tracking')}</Link>
        </>
      );
    return (
      <>
        <div className="small">{t('Bus {n} to {stop}', { n: r.trip.bus?.number ?? '', stop: r.stop.name })}</div>
        <EtaView eta={r.stop.eta} big={false} />
        <Link to={action.to}>{t('Open live tracking')}</Link>
      </>
    );
  }
  if (!r.stops)
    return (
      <>
        {t('I could not find any stops in that.')} <Link to={action.to}>{t('Open the planner')}</Link>
      </>
    );
  if (r.unmatched)
    return (
      <>
        {t('I found {n} stops, but {m} need you to pick the exact place.', { n: r.stops, m: r.unmatched })}{' '}
        <Link to={action.to}>{t('Open the planner')}</Link>
      </>
    );
  return (
    <>
      <div>{t(VERDICT[r.verdict] ?? VERDICT.unknown)}</div>
      {r.leave_by && <div>{t('Leave by {time}', { time: fmtTime(r.leave_by) })}</div>}
      {r.warnings > 0 && <div className="small">{t('{n} warning(s) in the plan.', { n: r.warnings })}</div>}
      {r.estimates && <div className="small muted">{t('Off-campus travel times are estimates.')}</div>}
      <Link to={action.to}>{t('Open the planner')}</Link>
    </>
  );
}

/**
 * One-tap chips under an assistant answer. `nav` chips only open a page. reserve / track / plan chips call the real endpoint
 * when tapped and show the real result (or the server's own error). The server only sends a chip that is possible right now.
 */
export default function ChatActions({ actions, onOpen }) {
  const [state, setState] = useState({}); // id -> { running } | { result } | { error }
  const run = async (a) => {
    setState((s) => ({ ...s, [a.id]: { running: true } }));
    try {
      const result = await RUN[a.kind](a);
      setState((s) => ({ ...s, [a.id]: { result } }));
    } catch (e) {
      setState((s) => ({ ...s, [a.id]: { error: e.message } }));
    }
  };
  return (
    <div className="chat-actions-wrap">
      <div className="chat-actions">
        {actions.map((a) => {
          const st = state[a.id];
          const acts = a.kind !== 'nav';
          return (
            <button
              key={a.id}
              type="button"
              className={`btn sm ${acts ? '' : 'secondary'}`}
              disabled={Boolean(st?.running || st?.result)}
              onClick={() => (acts ? run(a) : onOpen(a))}
            >
              {st?.running ? t('Working…') : a.label}
            </button>
          );
        })}
      </div>
      {actions
        .filter((a) => state[a.id]?.result || state[a.id]?.error)
        .map((a) => (
          <div key={a.id} className={`chat-result ${state[a.id].error ? 'err' : ''}`} role="status">
            {state[a.id].error ? (
              <>
                {t('That did not work: {why}', { why: state[a.id].error })}{' '}
                <button type="button" className="btn sm ghost" onClick={() => run(a)}>
                  {t('Try again')}
                </button>
              </>
            ) : (
              <Result r={state[a.id].result} action={a} />
            )}
          </div>
        ))}
    </div>
  );
}
