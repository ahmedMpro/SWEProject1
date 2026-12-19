import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { usePoll, useDocumentTitle, useAiStatus, useAiSentence } from '../../hooks';
import AiSentence from '../../components/AiSentence';
import { Async, PageHead, Field, Loading, Modal, Empty, useToast, useConfirm } from '../../components/ui';
import Timeline from '../../components/Timeline';
import Icon from '../../components/Icons';
import { fmtTime, hhmmOf, hhmmToMinutes, minutesToHhmm, DAY_KEYS } from '../../format';
import { t, td, getLang } from '../../i18n';
import { POLL } from '../../constants';

const todayKey = () => DAY_KEYS[new Date().getDay()];
/** Minutes kept free before the next class when it is the plan's deadline (the server's default arrival buffer). */
const CLASS_BUFFER_MIN = 10;
const VERDICT = {
  feasible: ['Feasible', 'live', 'check'],
  tight: ['Tight', 'warn', 'clock'],
  not_feasible: ['Not feasible', 'crit', 'alert'],
  no_deadline: ['No deadline set', 'sky', 'clock'],
  unknown: ['Cannot estimate', 'warn', 'alert'],
};
const HEADLINE = {
  feasible: 'You can make it',
  tight: 'Possible, but tight',
  not_feasible: 'You will not make it',
  no_deadline: 'Here is your plan',
  unknown: 'We cannot estimate part of this trip',
};
let seq = 0;
const newStop = (over = {}) => ({
  key: ++seq,
  raw: '',
  place_id: '',
  candidates: [],
  stay_min: '',
  arrive_by: '',
  ...over,
});
const placeName = (p) => (p ? (getLang() === 'ar' && p.name_ar ? p.name_ar : p.name_en) : '');

export default function Errands() {
  useDocumentTitle('Errand planner');
  const toast = useToast();
  const [ask, dialog] = useConfirm();
  const ai = useAiStatus();
  const [params] = useSearchParams();
  const places = usePoll(() => api.get('/api/student/places'), POLL.ONCE);
  const classes = usePoll(() => api.get('/api/student/schedule'), POLL.ONCE);
  const saved = usePoll(() => api.get('/api/student/errands/saved'), POLL.ONCE);

  const [step, setStep] = useState(1);
  const [stops, setStops] = useState([]);
  const [origin, setOrigin] = useState('campus');
  const [startAt, setStartAt] = useState(hhmmOf());
  const [finishBy, setFinishBy] = useState('');
  const [useSchedule, setUseSchedule] = useState(true);
  const [deadlineClass, setDeadlineClass] = useState(''); // '' = the first class after the start
  const [modes, setModes] = useState([]);
  const [how, setHow] = useState(false);
  const [pick, setPick] = useState('');
  const [area, setArea] = useState('campus'); // which kind of place the add list shows
  const [originArea, setOriginArea] = useState('campus');
  const [customName, setCustomName] = useState('');
  const [customBusy, setCustomBusy] = useState(false);
  const [customError, setCustomError] = useState('');
  const [originCoords, setOriginCoords] = useState(null);
  const prev = useRef([]);

  // one entry per place: the shared database can hold repeated rows for the same campus place
  const list = (places.data?.places ?? []).filter(
    (p, i, a) => a.findIndex((q) => q.area === p.area && q.name_en === p.name_en) === i,
  );
  const byId = (id) => list.find((p) => p.id === Number(id));
  const upcoming = (classes.data?.classes ?? []).filter((c) => c.day === todayKey() && c.start > hhmmOf());

  // keep the chosen start only if it belongs to the tab being opened; otherwise fall back to the campus
  const changeOriginArea = (a) => {
    const cur = byId(origin);
    setOriginCoords(null);
    setOriginArea(a);
    setOrigin(a === 'campus' ? (cur?.area === 'campus' ? origin : 'campus') : cur?.area === 'off_campus' ? origin : '');
  };
  const useMyLocation = () => {
    setCustomError('');
    if (!navigator.geolocation) {
      setCustomError(t('Your browser does not provide location access'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setOriginCoords({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          name: t('My current location'),
        });
        setOrigin('current');
      },
      () => setCustomError(t('Location access was denied. Choose a place or allow location access and try again.')),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    );
  };
  const addCustomPlace = async () => {
    setCustomError('');
    const name = customName.trim();
    if (name.length < 3) {
      setCustomError(t('Enter a place name or address'));
      return;
    }
    setCustomBusy(true);
    try {
      const d = await api.post('/api/student/places/custom', { name });
      places.reload();
      setStops((s) => [
        ...s,
        newStop({ raw: d.place.name_en, place_id: d.place.id, stay_min: d.place.default_stay_min }),
      ]);
      setCustomName('');
    } catch (e) {
      setCustomError(e.message);
    } finally {
      setCustomBusy(false);
    }
  };
  const move = (i, d) =>
    setStops((s) => {
      const a = [...s];
      [a[i], a[i + d]] = [a[i + d], a[i]];
      return a;
    });
  const setStop = (i, patch) => setStops((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const blocked = stops.length === 0 || stops.some((s) => !s.place_id);
  const summary = stops.map((s) => placeName(byId(s.place_id)) || s.raw).join(' → ');

  // ---- the plan ----
  const deadline = deadlineClass ? upcoming.find((c) => String(c.id) === String(deadlineClass)) : null;
  const finishParam =
    finishBy || (deadline ? minutesToHhmm(hhmmToMinutes(deadline.start) - CLASS_BUFFER_MIN) : undefined);
  const body = () => ({
    start_at: startAt || undefined,
    origin_place_id: origin === 'campus' ? 'campus' : origin === 'current' ? null : Number(origin),
    origin_coords: origin === 'current' ? originCoords : undefined,
    finish_by: finishParam,
    use_schedule: useSchedule,
    stops: stops.map((s) => ({
      place_id: Number(s.place_id),
      stay_min: s.stay_min === '' ? undefined : Number(s.stay_min),
      arrive_by: s.arrive_by || undefined,
    })),
    chosen_modes: modes,
    prev: prev.current,
  });
  const planKey = JSON.stringify([
    step,
    stops.map((s) => [s.place_id, s.stay_min, s.arrive_by]),
    origin,
    originCoords,
    startAt,
    finishParam,
    useSchedule,
    modes,
  ]);
  const plan = usePoll(
    async () => {
      if (step !== 3) return null;
      const d = await api.post('/api/student/errands/plan', body());
      prev.current = d.legs.map((l) => ({
        leg: l.index,
        mode: l.mode,
        trip_id: l.meta?.trip_id ?? null,
        expected_departure: l.meta?.expected_departure ?? null,
      }));
      return d;
    },
    step === 3 ? POLL.BACKGROUND : POLL.ONCE,
    [planKey],
  );

  const summary_ai = useAiSentence(
    () => api.post('/api/student/errands/summary', { ...body(), prev: undefined, lang: getLang() }),
    step === 3 && ai === true && Boolean(plan.data) && Boolean(plan.data.verdict),
  );
  const goPlan = () => {
    prev.current = [];
    setModes([]);
    setStep(3);
  };
  const setMode = (i, mode) =>
    setModes((m) => {
      const a = [...m];
      a[i] = mode;
      return a;
    });
  const swap = (i, place) => {
    setStops((s) => s.map((x, j) => (j === i ? { ...x, place_id: place.id, raw: place.name_en } : x)));
    setModes([]);
  };
  const skip = (i) => {
    setStops((s) => s.filter((_, j) => j !== i));
    setModes([]);
  };
  const save = async () => {
    try {
      await api.post('/api/student/errands/save', {
        stops: stops.map((s) => ({
          place_id: Number(s.place_id),
          stay_min: s.stay_min === '' ? null : Number(s.stay_min),
          arrive_by: s.arrive_by || null,
        })),
        origin_place_id: origin === 'campus' ? 'campus' : origin === 'current' ? null : Number(origin),
        origin_coords: origin === 'current' ? originCoords : null,
        finish_by: finishParam ?? null,
        name: summary.slice(0, 60),
      });
      toast(t('Plan saved for 7 days'));
      saved.reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const loadSaved = (p) => {
    setStops(
      p.stops.map((s) => newStop({ place_id: s.place_id, stay_min: s.stay_min ?? '', arrive_by: s.arrive_by ?? '' })),
    );
    setOrigin(p.origin_coords ? 'current' : p.origin_place_id === 'campus' ? 'campus' : String(p.origin_place_id));
    setOriginCoords(p.origin_coords ?? null);
    setOriginArea(p.origin_coords ? 'off_campus' : p.origin_place_id === 'campus' ? 'campus' : 'off_campus');
    setFinishBy(p.finish_by ?? '');
    setStep(2);
  };

  return (
    <>
      <PageHead title={t('Errand planner')}>
        {t(
          'Tell us what you need to do. We check whether you can finish in time, and show times as ranges with how they were worked out.',
        )}
      </PageHead>
      {dialog}
      <Async state={places}>
        {() => (
          <>
            <ol className="er-steps" aria-label={t('Steps')}>
              {[
                [1, 'Stops'],
                [2, 'Details'],
                [3, 'Your plan'],
              ].map(([n, label]) => (
                <li key={n} className={step === n ? 'on' : step > n ? 'done' : ''}>
                  <button
                    type="button"
                    aria-current={step === n ? 'step' : undefined}
                    disabled={n >= step}
                    onClick={() => setStep(n)}
                  >
                    <span className="er-n">{step > n ? <Icon name="check" size={14} /> : n}</span>
                    <span>{t(label)}</span>
                  </button>
                </li>
              ))}
            </ol>
            {step === 1 && (
              <div className="stack">
                <div className="card stack">
                  <div>
                    <h2 className="er-h">{t('Where do you need to go?')}</h2>
                    <p className="small muted" style={{ margin: '4px 0 0' }}>
                      {t('Add one or more places. We work out the ways to get there and whether you finish in time.')}
                    </p>
                  </div>
                  {!list.some((p) => p.area === 'off_campus') && (
                    <div className="alert info" role="note">
                      <div>
                        {t(
                          'No places outside the campus have been added yet, so only campus places can be planned for now. The office adds banks, pharmacies and other off-campus places in the admin Places page.',
                        )}
                      </div>
                    </div>
                  )}
                  {stops.length > 0 && (
                    <ol className="er-chips" aria-label={t('Your stops')}>
                      {stops.map((s, i) => (
                        <li key={s.key}>
                          <span className="er-chip">
                            <b>{i + 1}</b>
                            {placeName(byId(s.place_id)) || s.raw}
                            <button
                              type="button"
                              className="er-x"
                              onClick={() => setStops((x) => x.filter((_, j) => j !== i))}
                              aria-label={t('Remove')}
                            >
                              <Icon name="close" size={14} />
                            </button>
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                  <div className="seg" role="group" aria-label={t('Where is the place?')}>
                    <button
                      type="button"
                      aria-pressed={area === 'campus'}
                      onClick={() => {
                        setArea('campus');
                        setPick('');
                      }}
                    >
                      {t('On campus')}
                    </button>
                    <button
                      type="button"
                      aria-pressed={area === 'off_campus'}
                      onClick={() => {
                        setArea('off_campus');
                        setPick('');
                      }}
                    >
                      {t('Outside campus')}
                    </button>
                  </div>
                  <div className="er-add">
                    <Field
                      label={area === 'campus' ? t('Add a campus place') : t('Add a place outside campus')}
                      id="er-pick"
                    >
                      <select id="er-pick" className="input" value={pick} onChange={(e) => setPick(e.target.value)}>
                        <option value="">{t('Choose…')}</option>
                        {list
                          .filter((p) => p.area === area)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {placeName(p)}
                            </option>
                          ))}
                      </select>
                    </Field>
                    <button
                      className="btn"
                      disabled={!pick}
                      onClick={() => {
                        const p = byId(pick);
                        setStops((s) => [
                          ...s,
                          newStop({ raw: p.name_en, place_id: p.id, stay_min: p.default_stay_min }),
                        ]);
                        setPick('');
                      }}
                    >
                      {t('Add')}
                    </button>
                  </div>
                  {area === 'off_campus' && (
                    <div className="er-add">
                      <Field label={t('Enter a supermarket, hospital or address')} id="er-custom">
                        <input
                          id="er-custom"
                          className="input"
                          value={customName}
                          onChange={(e) => setCustomName(e.target.value)}
                          placeholder={t('Example: supermarket in Sheikh Zayed')}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') addCustomPlace();
                          }}
                        />
                      </Field>
                      <button className="btn" disabled={customBusy || !customName.trim()} onClick={addCustomPlace}>
                        {customBusy ? t('Searching…') : t('Find & add')}
                      </button>
                    </div>
                  )}
                  {customError && (
                    <div className="alert error" role="alert">
                      {customError}
                    </div>
                  )}
                </div>

                <div className="card stack">
                  <h2 className="er-h">{t('Starting point and times')}</h2>
                  <div className="form-grid">
                    <Field label={t('Starting from')} id="er-from">
                      <div className="stack-sm">
                        <div className="seg" role="group" aria-label={t('Where do you start?')}>
                          <button
                            type="button"
                            aria-pressed={originArea === 'campus'}
                            onClick={() => changeOriginArea('campus')}
                          >
                            {t('On campus')}
                          </button>
                          <button
                            type="button"
                            aria-pressed={originArea === 'off_campus'}
                            onClick={() => changeOriginArea('off_campus')}
                          >
                            {t('Outside campus')}
                          </button>
                        </div>
                        {originArea === 'off_campus' && (
                          <button type="button" className="btn sm secondary" onClick={useMyLocation}>
                            {origin === 'current' ? t('Use a new current location') : t('Use my current location')}
                          </button>
                        )}
                        <select
                          id="er-from"
                          className="input"
                          value={origin}
                          onChange={(e) => {
                            setOriginCoords(null);
                            setOrigin(e.target.value);
                          }}
                        >
                          {originArea === 'campus' ? (
                            <option value="campus">{t('Campus (main gate)')}</option>
                          ) : (
                            <option value="" disabled>
                              {t('Choose a place…')}
                            </option>
                          )}
                          {origin === 'current' && <option value="current">{t('My current location')}</option>}
                          {list
                            .filter((p) => p.area === originArea)
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {placeName(p)}
                              </option>
                            ))}
                        </select>
                      </div>
                    </Field>
                    <Field label={t('Start at')} id="er-start">
                      <input
                        id="er-start"
                        type="time"
                        className="input"
                        value={startAt}
                        onChange={(e) => setStartAt(e.target.value)}
                      />
                    </Field>
                    <Field label={t('Finish by (optional)')} id="er-fin">
                      <input
                        id="er-fin"
                        type="time"
                        className="input"
                        value={finishBy}
                        onChange={(e) => setFinishBy(e.target.value)}
                      />
                    </Field>
                  </div>
                  {upcoming.length > 0 && !finishBy && (
                    <div className="alert info" role="note">
                      <div>
                        <label className="check">
                          <input
                            type="checkbox"
                            checked={useSchedule}
                            onChange={(e) => setUseSchedule(e.target.checked)}
                          />
                          {t('You have {c} at {time}{loc}. Use it as your deadline?', {
                            c: (deadline ?? upcoming[0]).title,
                            time: (deadline ?? upcoming[0]).start,
                            loc: (deadline ?? upcoming[0]).location_text
                              ? ` ${t('in {l}', { l: (deadline ?? upcoming[0]).location_text })}`
                              : '',
                          })}
                        </label>
                        {useSchedule && upcoming.length > 1 && (
                          <Field label={t('Use a different class')} id="er-cls">
                            <select
                              id="er-cls"
                              className="input"
                              value={deadlineClass}
                              onChange={(e) => setDeadlineClass(e.target.value)}
                            >
                              <option value="">{t('The next class')}</option>
                              {upcoming.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.start} · {c.title}
                                </option>
                              ))}
                            </select>
                          </Field>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <Async state={saved} empty={(d) => d.plans.length === 0}>
                  {(d) => (
                    <div className="card stack-sm">
                      <h2 className="er-h">{t('Saved plans')}</h2>
                      {d.plans.map((p) => (
                        <div key={p.id} className="er-saved">
                          <div className="er-saved-txt">
                            <b>{p.name || `${p.stops.length} ${t('stops')}`}</b>
                            <span className="small muted">
                              {p.stops
                                .map((s) => placeName(byId(s.place_id)))
                                .filter(Boolean)
                                .join(' → ')}
                              {' · '}
                              {t('kept until {d}', { d: new Date(p.expires_at).toLocaleDateString() })}
                            </span>
                          </div>
                          <span className="row">
                            <button className="btn sm" onClick={() => loadSaved(p)}>
                              {t('Open')}
                            </button>
                            <button
                              className="btn sm danger"
                              onClick={() =>
                                ask({
                                  title: 'Delete saved plan',
                                  danger: true,
                                  confirmLabel: 'Delete',
                                  body: t('Delete this saved plan?'),
                                  onConfirm: async () => {
                                    await api.del(`/api/student/errands/saved/${p.id}`);
                                    toast(t('Plan deleted'));
                                    saved.reload();
                                  },
                                })
                              }
                            >
                              {t('Delete')}
                            </button>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </Async>

                <div className="er-actions">
                  <button
                    className="btn"
                    disabled={stops.length === 0}
                    onClick={() => {
                      if (stops.length) setStep(2);
                    }}
                  >
                    {t('Continue')} <Icon name="arrow" size={16} />
                  </button>
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="stack">
                <div className="card stack">
                  <div>
                    <h2 className="er-h">{t('Check your stops')}</h2>
                    <p className="small muted" style={{ margin: '4px 0 0' }} aria-live="polite">
                      {summary || t('No stops yet')}
                      {(finishParam ?? finishBy) ? ` · ${t('finish by {t}', { t: finishParam ?? finishBy })}` : ''}
                    </p>
                  </div>
                  {stops.map((s, i) => {
                    const p = byId(s.place_id);
                    const options = s.candidates.length
                      ? list.filter((x) => s.candidates.some((c) => c.id === x.id))
                      : list;
                    return (
                      <div className="card flat stack-sm er-stop" key={s.key}>
                        <div className="row between">
                          <b>
                            <span className="er-num">{i + 1}</span> {s.raw || placeName(p)}
                          </b>
                          {p ? (
                            <span className={`badge ${p.area === 'campus' ? 'sky' : 'navy'}`}>
                              {p.area === 'campus' ? t('On campus') : t('Outside campus')}
                            </span>
                          ) : (
                            <span className="badge crit">{t('Needs a place')}</span>
                          )}
                        </div>
                        <div className="form-grid">
                          <Field label={t('Place')} id={`st-p-${s.key}`}>
                            <select
                              id={`st-p-${s.key}`}
                              className="input"
                              value={s.place_id}
                              onChange={(e) => {
                                const np = byId(e.target.value);
                                setStop(i, {
                                  place_id: e.target.value ? Number(e.target.value) : '',
                                  stay_min: s.stay_min === '' && np ? np.default_stay_min : s.stay_min,
                                });
                              }}
                            >
                              <option value="">{t('Pick a place')}</option>
                              {options.map((x) => (
                                <option key={x.id} value={x.id}>
                                  {placeName(x)}
                                </option>
                              ))}
                            </select>
                          </Field>
                          <Field
                            label={t('Time spent (min)')}
                            id={`st-s-${s.key}`}
                            hint={p ? t('Usually {n} min', { n: p.default_stay_min }) : undefined}
                          >
                            <input
                              id={`st-s-${s.key}`}
                              type="number"
                              min="0"
                              max="480"
                              className="input"
                              value={s.stay_min}
                              onChange={(e) => setStop(i, { stay_min: e.target.value })}
                              placeholder={p ? String(p.default_stay_min) : ''}
                            />
                          </Field>
                          <Field label={t('Arrive by (optional)')} id={`st-a-${s.key}`}>
                            <input
                              id={`st-a-${s.key}`}
                              type="time"
                              className="input"
                              value={s.arrive_by}
                              onChange={(e) => setStop(i, { arrive_by: e.target.value })}
                            />
                          </Field>
                        </div>
                        <div className="row">
                          <button className="btn sm secondary" disabled={i === 0} onClick={() => move(i, -1)}>
                            {t('Move up')}
                          </button>
                          <button
                            className="btn sm secondary"
                            disabled={i === stops.length - 1}
                            onClick={() => move(i, 1)}
                          >
                            {t('Move down')}
                          </button>
                          <button
                            className="btn sm danger outline"
                            onClick={() => setStops((x) => x.filter((_, j) => j !== i))}
                          >
                            {t('Remove')}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  <div className="row">
                    <button
                      className="btn secondary"
                      disabled={stops.length >= 8}
                      onClick={() => setStops((s) => [...s, newStop()])}
                    >
                      {t('Add stop')}
                    </button>
                  </div>
                  {blocked && stops.length > 0 && (
                    <div className="alert warn" role="status">
                      {t('Every stop needs a place before we can plan.')}
                    </div>
                  )}
                </div>
                <div className="er-actions">
                  <button className="btn secondary" onClick={() => setStep(1)}>
                    {t('Back')}
                  </button>
                  <button className="btn" disabled={blocked} onClick={goPlan}>
                    {t('Plan it')} <Icon name="arrow" size={16} />
                  </button>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="stack">
                <div className="er-toolbar">
                  <button className="btn secondary" onClick={() => setStep(2)}>
                    <Icon name="chevleft" size={16} /> {t('Back')}
                  </button>
                  <button className="btn secondary" onClick={() => plan.reload()}>
                    {t('Re-plan')}
                  </button>
                  <button className="btn secondary" onClick={save} disabled={!plan.data}>
                    {t('Save this plan')}
                  </button>
                  <button className="btn ghost" onClick={() => setHow(true)}>
                    {t('How is this calculated?')}
                  </button>
                </div>
                {plan.loading && !plan.data && <Loading label={t('Planning…')} />}
                {plan.error && !plan.data && (
                  <div className="alert error" role="alert">
                    {plan.error.message}{' '}
                    <button className="btn sm secondary" onClick={plan.reload}>
                      {t('Retry')}
                    </button>
                  </div>
                )}
                {plan.data &&
                  (() => {
                    const p = plan.data;
                    const [vl, vc, vi] = VERDICT[p.verdict];
                    return (
                      <div className="stack" aria-live="polite">
                        <section className={`card stack-sm plan-hero ${vc}`}>
                          <div className="row between">
                            <span className={`badge ${vc}`}>
                              <Icon name={vi} size={14} /> {t(vl)}
                            </span>
                            <span className="small muted">{t('Updated {t}', { t: fmtTime(p.generated_at) })}</span>
                          </div>
                          <h2 className="plan-headline">{t(HEADLINE[p.verdict])}</h2>
                          <div className="plan-stats">
                            {p.leave_by && (
                              <div className="plan-stat">
                                <span>{t('Leave by')}</span>
                                <b dir="ltr">{fmtTime(p.leave_by_iso)}</b>
                              </div>
                            )}
                            {p.finish_range && (
                              <div className="plan-stat">
                                <span>{t('Done between')}</span>
                                <b dir="ltr">
                                  {fmtTime(p.finish_range[0])}
                                  {p.finish_range[1] ? ` – ${fmtTime(p.finish_range[1])}` : ' –'}
                                </b>
                              </div>
                            )}
                            {p.finish_by && (
                              <div className="plan-stat">
                                <span>
                                  {t('Deadline')}
                                  {p.finish_source === 'class' ? ` (${t('from your class')})` : ''}
                                </span>
                                <b dir="ltr">{p.finish_by}</b>
                              </div>
                            )}
                            {p.legs.some((l) => l.mode === 'bus') && (
                              <div className="plan-stat">
                                <span>{t('University bus')}</span>
                                <b>
                                  {p.legs.filter((l) => l.mode === 'bus').length === 1
                                    ? t('1 ride')
                                    : t('{n} rides', { n: p.legs.filter((l) => l.mode === 'bus').length })}
                                </b>
                              </div>
                            )}
                            <div className="plan-stat">
                              <span>{t('Stops')}</span>
                              <b>{p.stops.length}</b>
                            </div>
                          </div>
                          <AiSentence state={summary_ai} />
                          {p.verdict === 'not_feasible' && p.suggestions.length === 0 && (
                            <p className="small">{t('Even the best case misses the deadline.')}</p>
                          )}
                        </section>
                        {p.offcampus_estimates && (
                          <div className="alert info" role="note">
                            {t(
                              p.routing_fell_back
                                ? 'The road-route service (OSRM) did not answer, so outside-campus times are straight-line estimates, not road routes. Traffic can change them.'
                                : 'Outside-campus times are straight-line estimates, not road routes. Traffic can change them.',
                            )}
                          </div>
                        )}
                        {!p.offcampus_estimates && p.legs.some((l) => l.meta?.provider === 'osrm') && (
                          <div className="alert info small" role="note">
                            {t('Outside-campus times follow road routes (OSRM). Traffic is not included.')}
                          </div>
                        )}
                        {p.changed.length > 0 &&
                          p.changed.map((c) => (
                            <div key={c.leg} className="alert warn" role="alert">
                              <div>
                                <b>{t('A bus on this plan changed.')}</b>{' '}
                                {c.now.trip_id ? t('Its departure moved.') : t('It is no longer available.')}
                              </div>
                              <button
                                className="btn sm"
                                onClick={() =>
                                  setModes((m) => {
                                    const a = [...m];
                                    a[c.leg] = null;
                                    return a;
                                  })
                                }
                              >
                                {t('Use backup')}
                              </button>
                            </div>
                          ))}
                        {p.conflicts.map((c) => (
                          <div key={c.title} className="alert warn" role="alert">
                            {t('This overlaps your class {c} ({a}–{b}).', { c: c.title, a: c.start, b: c.end })}
                          </div>
                        ))}
                        {p.warnings.map((w, i) => (
                          <div key={i} className="alert warn" role="status">
                            {td(w.text)}
                          </div>
                        ))}
                        {p.suggestions.length > 0 && (
                          <div className="card stack-sm">
                            <b>{t('You could make it work by skipping one stop:')}</b>
                            <div className="row">
                              {p.suggestions.map((s) => (
                                <button
                                  key={s.drop_index}
                                  className="btn sm secondary"
                                  onClick={() => skip(s.drop_index)}
                                >
                                  {t('Skip {name}', { name: placeName(s.place) })}
                                  {' → '}
                                  {t(VERDICT[s.resulting_verdict][0])}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                        <Timeline plan={p} onMode={setMode} onSwap={swap} />
                      </div>
                    );
                  })()}
                {how && plan.data && (
                  <Modal
                    title={t('How is this calculated?')}
                    onClose={() => setHow(false)}
                    footer={
                      <button className="btn" onClick={() => setHow(false)}>
                        {t('Close')}
                      </button>
                    }
                  >
                    <p>
                      {t(
                        'Every time is a range. The best case uses the fastest end of each trip; the worst case the slowest. "Feasible" means even the worst case meets your deadline; "Tight" means only the best case does.',
                      )}
                    </p>
                    <ul>
                      {plan.data.basis_notes.map((n) => (
                        <li key={n.key}>
                          {t(
                            {
                              walk: 'Walking',
                              bus_live: 'Bus with live GPS',
                              bus_scheduled: 'Bus from the timetable',
                              taxi: 'Taxi',
                              car: 'Car',
                              transit: 'Public transport',
                            }[n.key],
                          )}
                          : ±{n.pct}%
                        </li>
                      ))}
                    </ul>
                    <p className="small muted">
                      {t(
                        'Bus times come from the live board and are labelled live or scheduled. Outside the campus, times come from the "{p}" estimator.',
                        {
                          p: t(
                            plan.data.routing_provider === 'osrm' && !plan.data.routing_fell_back
                              ? 'road routes (OSRM)'
                              : 'straight-line estimates',
                          ),
                        },
                      )}
                    </p>
                  </Modal>
                )}
              </div>
            )}
            {step === 1 && list.length === 0 && <Empty title={t('No places yet')} />}
          </>
        )}
      </Async>
    </>
  );
}
