import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle, useAiStatus } from '../../hooks';
import { Student } from '../../auth';
import { Async, PageHead, Empty, Field, Loading, useToast, useConfirm } from '../../components/ui';
import RemindersCard from '../../components/RemindersCard';
import { AiNotice } from '../../components/AiSentence';
import { downloadCsv, DAY_KEYS, DAY_NAME } from '../../format';
import { t, getLang } from '../../i18n';
import { POLL, MAX_UPLOAD_BYTES } from '../../constants';
import { readFileAsBase64 } from '../../files';

const AR_DAYS = {
  الأحد: 'sun',
  الاحد: 'sun',
  الاثنين: 'mon',
  الإثنين: 'mon',
  الثلاثاء: 'tue',
  الأربعاء: 'wed',
  الاربعاء: 'wed',
  الخميس: 'thu',
  الجمعة: 'fri',
  السبت: 'sat',
};
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_FILE = MAX_UPLOAD_BYTES;
const LOW = 0.7;
const blank = () => ({ title: '', day: 'sun', start: '', end: '', location_text: '', source: 'manual' });

/** Small hand-written CSV reader (quotes, commas, CRLF). Returns rows of cells. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
      continue;
    }
    if (c === '"') q = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

function csvToRows(text) {
  const grid = parseCsv(text);
  const errors = [];
  const rows = [];
  if (!grid.length) return { rows, errors: [t('The file is empty.')] };
  const head = grid[0].map((h) => h.trim().toLowerCase());
  const col = (name) => head.indexOf(name);
  const idx = { title: col('title'), day: col('day'), start: col('start'), end: col('end'), loc: col('location') };
  if (idx.title < 0 || idx.day < 0 || idx.start < 0 || idx.end < 0)
    return { rows, errors: [t('The first line must be: title,day,start,end,location')] };
  grid.slice(1).forEach((r, i) => {
    const line = i + 2;
    const get = (k) => (k < 0 ? '' : (r[k] ?? '').trim());
    const dayRaw = get(idx.day).toLowerCase();
    const day =
      DAY_KEYS.includes(dayRaw.slice(0, 3)) && /^[a-z]+$/.test(dayRaw) ? dayRaw.slice(0, 3) : AR_DAYS[get(idx.day)];
    const row = {
      title: get(idx.title),
      day,
      start: get(idx.start),
      end: get(idx.end),
      location_text: get(idx.loc),
      source: 'csv',
    };
    const bad = [];
    if (!row.title) bad.push(t('title is missing'));
    if (!row.day) bad.push(t('day must be sun, mon, tue, wed, thu, fri or sat'));
    if (!HHMM.test(row.start)) bad.push(t('start must be HH:MM'));
    if (!HHMM.test(row.end)) bad.push(t('end must be HH:MM'));
    else if (HHMM.test(row.start) && row.end <= row.start) bad.push(t('end must be after start'));
    if (bad.length) errors.push(t('Line {n}: {why}', { n: line, why: bad.join(', ') }));
    else rows.push(row);
  });
  return { rows, errors };
}

function Week({ classes }) {
  const today = DAY_KEYS[new Date().getDay()];
  const days = DAY_KEYS.filter(
    (d) => ['sun', 'mon', 'tue', 'wed', 'thu'].includes(d) || classes.some((c) => c.day === d),
  );
  return (
    <div className="week" role="table" aria-label={t('My weekly timetable')}>
      {days.map((d) => (
        <section
          key={d}
          className={`week-day ${d === today ? 'today' : ''}`}
          role="rowgroup"
          aria-label={t(DAY_NAME[d])}
        >
          <h3>
            {t(DAY_NAME[d])}
            {d === today && <span className="badge sky">{t('Today')}</span>}
          </h3>
          {classes
            .filter((c) => c.day === d)
            .map((c) => (
              <div key={c.id ?? `${d}${c.start}${c.title}`} className="week-class">
                <b dir="ltr">
                  {c.start}–{c.end}
                </b>
                <span>{c.title}</span>
                {c.location_text && <span className="small muted">{c.location_text}</span>}
              </div>
            ))}
          {!classes.some((c) => c.day === d) && <span className="small muted">{t('No classes')}</span>}
        </section>
      ))}
    </div>
  );
}

function RowsEditor({ rows, onChange }) {
  const set = (i, patch) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="stack-sm">
      {rows.map((r, i) => {
        const low = r.confidence != null && r.confidence < LOW;
        const overlap = r.issues?.includes('overlap');
        return (
          <div className="card flat sched-row" key={i}>
            <div className="form-grid">
              <Field label={t('Class')} id={`c-t-${i}`}>
                <input
                  id={`c-t-${i}`}
                  className="input"
                  maxLength={80}
                  value={r.title}
                  onChange={(e) => set(i, { title: e.target.value })}
                />
              </Field>
              <Field label={t('Day')} id={`c-d-${i}`}>
                <select
                  id={`c-d-${i}`}
                  className="input"
                  value={r.day}
                  onChange={(e) => set(i, { day: e.target.value })}
                >
                  {DAY_KEYS.map((d) => (
                    <option key={d} value={d}>
                      {t(DAY_NAME[d])}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t('Starts')} id={`c-s-${i}`}>
                <input
                  id={`c-s-${i}`}
                  type="time"
                  className="input"
                  value={r.start}
                  onChange={(e) => set(i, { start: e.target.value })}
                />
              </Field>
              <Field label={t('Ends')} id={`c-e-${i}`}>
                <input
                  id={`c-e-${i}`}
                  type="time"
                  className="input"
                  value={r.end}
                  onChange={(e) => set(i, { end: e.target.value })}
                />
              </Field>
              <Field label={t('Location')} id={`c-l-${i}`}>
                <input
                  id={`c-l-${i}`}
                  className="input"
                  maxLength={80}
                  value={r.location_text ?? ''}
                  onChange={(e) => set(i, { location_text: e.target.value })}
                />
              </Field>
            </div>
            <div className="row between">
              {low || overlap ? (
                <span className="stack-sm">
                  {low && <span className="badge warn">⚠ {t('Please check this row: the reader was not sure')}</span>}
                  {overlap && (
                    <span className="badge warn">⚠ {t('This class overlaps another one. Check the times.')}</span>
                  )}
                </span>
              ) : (
                <span />
              )}
              <button
                type="button"
                className="btn sm secondary"
                onClick={() => onChange(rows.filter((_, j) => j !== i))}
              >
                {t('Remove row')}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function Schedule() {
  useDocumentTitle('My timetable');
  const toast = useToast();
  const [ask, dialog] = useConfirm();
  const { user } = Student.useAuth();
  const ai = useAiStatus();
  const saved = usePoll(() => api.get('/api/student/schedule'), POLL.ONCE);
  const [mode, setMode] = useState('view'); // view | enter
  const [tab, setTab] = useState('manual');
  const [rows, setRows] = useState([]);
  const [reviewing, setReviewing] = useState(false);
  const [errors, setErrors] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [aiErr, setAiErr] = useState(null); // { code, retryAfter } when reading the file failed because of the AI
  const fileRef = useRef(null);

  useEffect(() => {
    if (saved.data && saved.data.classes.length === 0) {
      setMode('enter');
      setRows((r) => (r.length ? r : [blank()]));
    }
  }, [saved.data]);

  const startEdit = () => {
    setRows(saved.data.classes.map((c) => ({ ...c, location_text: c.location_text ?? '' })));
    setReviewing(true);
    setTab('manual');
    setErrors([]);
    setErr('');
    setMode('enter');
  };
  const onCsv = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    const out = csvToRows(await f.text());
    setErrors(out.errors);
    setErr('');
    if (out.rows.length) {
      setRows(out.rows);
      setReviewing(true);
    }
  };
  const onPhoto = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setErr('');
    setErrors([]);
    setAiErr(null);
    if (!['image/png', 'image/jpeg', 'application/pdf'].includes(f.type)) {
      setErr(t('Choose a PNG, JPEG or PDF file.'));
      return;
    }
    if (f.size > MAX_FILE) {
      setErr(t('The file is larger than 5 MB.'));
      return;
    }
    setBusy(true);
    try {
      const d = await api.post('/api/student/timetable/read', {
        media_type: f.type,
        data_base64: await readFileAsBase64(f),
      });
      if (!d.rows.length) setErr(t('No classes were found in that file. Try a clearer photo or enter them manually.'));
      else {
        setRows(d.rows.map((r) => ({ ...r, location_text: r.location_text ?? '' })));
        setReviewing(true);
      }
      if (d.dropped) toast(t('{n} unreadable row(s) were skipped.', { n: d.dropped }), 'error');
    } catch (e2) {
      if (e2.code?.startsWith('ai_'))
        setAiErr({ code: e2.code, retryAfter: Number(/\d+/.exec(e2.message ?? '')?.[0]) || null });
      else setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const d = await api.put('/api/student/schedule', {
        classes: rows.map(({ title, day, start, end, location_text, source }) => ({
          title,
          day,
          start,
          end,
          location_text: location_text || null,
          source,
        })),
      });
      saved.reload();
      setMode('view');
      setReviewing(false);
      setRows([]);
      toast(t('Timetable saved ({n} classes)', { n: d.classes.length }));
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  const template = () => downloadCsv('timetable-template.csv', 'title,day,start,end,location');

  const hasSaved = (saved.data?.classes.length ?? 0) > 0;
  return (
    <>
      <PageHead
        title={t('My timetable')}
        actions={
          mode === 'view' && hasSaved ? (
            <button className="btn secondary" onClick={startEdit}>
              {t('Edit')}
            </button>
          ) : null
        }
      >
        {t(
          'Save your classes once. The errand planner uses them as deadlines and email reminders tell you which bus to take.',
        )}
      </PageHead>
      {dialog}
      <Async state={saved}>
        {(d) => (
          <>
            {mode === 'view' && d.classes.length > 0 && (
              <>
                <Week classes={d.classes} />
                <div className="row">
                  <button
                    className="btn sm danger"
                    onClick={() =>
                      ask({
                        title: 'Delete timetable',
                        danger: true,
                        confirmLabel: 'Delete',
                        body: t('Delete all your saved classes?'),
                        onConfirm: async () => {
                          await api.del('/api/student/schedule');
                          toast(t('Timetable deleted'));
                          saved.reload();
                          setMode('enter');
                          setRows([blank()]);
                          setReviewing(false);
                        },
                      })
                    }
                  >
                    {t('Delete my timetable')}
                  </button>
                </div>
                <RemindersCard user={user} />
              </>
            )}
            {mode === 'enter' && (
              <div className="card stack">
                {!reviewing && (
                  <>
                    <div className="seg" role="group" aria-label={t('How to add your classes')}>
                      {[
                        ['manual', 'Enter manually'],
                        ['csv', 'CSV'],
                        ['photo', 'Photo / PDF'],
                      ].map(([k, label]) => (
                        <button
                          key={k}
                          type="button"
                          aria-pressed={tab === k}
                          onClick={() => {
                            setTab(k);
                            setErr('');
                            setErrors([]);
                          }}
                        >
                          {t(label)}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                {!reviewing && tab !== 'manual' && (
                  <p className="small muted">
                    {t(
                      'Your file is read once to find your classes and is not kept. Only the classes you confirm are saved.',
                    )}
                  </p>
                )}
                {!reviewing && tab === 'csv' && (
                  <div className="stack-sm">
                    <p className="small">
                      {t(
                        'Use a CSV file with the columns title,day,start,end,location. In Excel, choose Save As, CSV.',
                      )}
                    </p>
                    <div className="row">
                      <button type="button" className="btn secondary" onClick={template}>
                        {t('Download template')}
                      </button>
                      <label className="btn" htmlFor="csv-file">
                        {t('Choose CSV file')}
                      </label>
                      <input id="csv-file" className="sr-only" type="file" accept=".csv,text/csv" onChange={onCsv} />
                    </div>
                  </div>
                )}
                {!reviewing &&
                  tab === 'photo' &&
                  (ai === false ? (
                    <div className="alert warn" role="status">
                      {t(
                        'Reading a photo or PDF needs the AI assistant, which is off on this server. Use the manual or CSV tab instead.',
                      )}
                    </div>
                  ) : (
                    <div className="stack-sm">
                      <p className="small">
                        {t(
                          'Upload a clear photo or PDF of your timetable (PNG, JPEG or PDF, up to 5 MB). You will review every row before anything is saved.',
                        )}
                      </p>
                      <div className="row">
                        <label className="btn" htmlFor="photo-file" aria-disabled={busy}>
                          {t('Choose file')}
                        </label>
                        <input
                          id="photo-file"
                          ref={fileRef}
                          className="sr-only"
                          type="file"
                          accept="image/png,image/jpeg,application/pdf"
                          onChange={onPhoto}
                          disabled={busy || ai == null}
                        />
                      </div>
                      {busy && <Loading label={t('Reading your timetable… this can take up to a minute')} />}
                    </div>
                  ))}
                {aiErr && (
                  <>
                    <AiNotice code={aiErr.code} retryAfter={aiErr.retryAfter} />
                    <p className="small">{t('You can still add your classes on the manual or CSV tab.')}</p>
                  </>
                )}
                {errors.length > 0 && (
                  <div className="alert error" role="alert">
                    <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                      {errors.slice(0, 8).map((e) => (
                        <li key={e}>{e}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {(reviewing || tab === 'manual') && (
                  <>
                    {reviewing && (
                      <p className="small">
                        {rows.some((r) => r.source === 'ai') && (
                          <span className="badge navy" style={{ marginInlineEnd: 8 }}>
                            {t('Read by AI')}
                          </span>
                        )}
                        {t('Looks wrong? Edit it before saving. Nothing is saved until you press Save.')}
                      </p>
                    )}
                    <RowsEditor rows={rows} onChange={setRows} />
                    <div className="row">
                      <button
                        type="button"
                        className="btn secondary"
                        onClick={() => setRows([...rows, blank()])}
                        disabled={rows.length >= 60}
                      >
                        {t('Add a class')}
                      </button>
                    </div>
                  </>
                )}
                {err && (
                  <div className="alert error" role="alert">
                    {err}
                  </div>
                )}
                <div className="row">
                  <button className="btn" onClick={save} disabled={busy || rows.length === 0}>
                    {busy ? t('Saving…') : t('Save timetable')}
                  </button>
                  {hasSaved && (
                    <button
                      className="btn secondary"
                      onClick={() => {
                        setMode('view');
                        setReviewing(false);
                        setRows([]);
                        setErr('');
                        setErrors([]);
                      }}
                    >
                      {t('Cancel')}
                    </button>
                  )}
                  {reviewing && (
                    <button
                      className="btn ghost"
                      onClick={() => {
                        setReviewing(false);
                        setRows(hasSaved ? [] : [blank()]);
                      }}
                    >
                      {t('Start over')}
                    </button>
                  )}
                </div>
              </div>
            )}
            {mode === 'view' && d.classes.length === 0 && (
              <Empty title={t('No timetable yet')}>{t('Add your classes to get started.')}</Empty>
            )}
          </>
        )}
      </Async>
    </>
  );
}
