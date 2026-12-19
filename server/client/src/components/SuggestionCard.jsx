import { Link } from 'react-router-dom';
import { api } from '../api';
import { useRef, useState } from 'react';
import { usePoll, useAiSentence } from '../hooks';
import AiSentence from './AiSentence';
import { EtaView, TripStatusBadge, useConfirm, useToast } from './ui';
import { fmtTime, dayName } from '../format';
import { t, getLang } from '../i18n';
import { POLL } from '../constants';

/** "For you": the student's own usual bus today, with the reason. Absent entirely when there is nothing to say. */
export default function SuggestionCard() {
  const toast = useToast();
  const [ask, dialog] = useConfirm();
  const sug = usePoll(() => api.get('/api/student/suggestions'), POLL.BACKGROUND);
  const track = useRef(null);
  const items = sug.data?.items ?? [];
  if (!sug.data || !sug.data.enabled || items.length === 0) return null;
  const scroll = (dir) => {
    const el = track.current;
    if (!el) return;
    const rtl = getComputedStyle(el).direction === 'rtl';
    el.scrollBy({ left: dir * (rtl ? -1 : 1) * el.clientWidth, behavior: 'smooth' });
  };
  return (
    <section className="card tint stack-sm" aria-label={t('For you')}>
      {dialog}
      <div className="row between">
        <h2>{t('For you')}</h2>
        {items.length > 1 && (
          <div className="sg-nav row" style={{ gap: 6 }}>
            <button type="button" className="sg-arrow" onClick={() => scroll(-1)} aria-label={t('Previous')}>
              &#8249;
            </button>
            <button type="button" className="sg-arrow" onClick={() => scroll(1)} aria-label={t('Next')}>
              &#8250;
            </button>
          </div>
        )}
      </div>
      <div className="sg-track" ref={track}>
        {items.map((s) => (
          <Item key={s.key} s={s} tr={s.trip} ask={ask} toast={toast} sug={sug} />
        ))}
      </div>
    </section>
  );
}

function Item({ s, tr, ask, toast, sug }) {
  const [open, setOpen] = useState(false);
  const ai = useAiSentence(() => api.post('/api/student/suggestions/explain', { key: s.key, lang: getLang() }), open);
  return (
    <article className="sg">
      <div className="row between">
        <div>
          <b>
            {t('Your usual {time} bus (Bus {n}) leaves in {m} min', {
              time: fmtTime(tr.scheduled_departure),
              n: tr.bus.number,
              m: tr.minutes_until,
            })}
          </b>
          {tr.delay_minutes > 0 && (
            <span className="badge warn" style={{ marginInlineStart: 8 }}>
              {t('+{n} min delay', { n: tr.delay_minutes })}
            </span>
          )}
          <div className="row" style={{ gap: 8 }}>
            <TripStatusBadge trip={tr} />
            <span className="small muted">
              {tr.route.code} · {tr.route.name}
            </span>
          </div>
        </div>
        {s.can_reserve && (
          <Link className="btn" to={`/student/reserve?trip=${tr.id}`}>
            {t('Reserve a seat')}
          </Link>
        )}
      </div>
      {tr.eta && <EtaView eta={tr.eta} big={false} />}
      <details onToggle={(e) => e.currentTarget.open && setOpen(true)}>
        <summary>{t('Why am I seeing this?')}</summary>
        <AiSentence state={ai} />
        <p className="small">
          {t('You took this bus {a} of the last {b} {day}s.', {
            a: s.reason_parts.count,
            b: s.reason_parts.of,
            day: t(dayName(s.reason_parts.weekday)),
          })}{' '}
          {t('Only your own trips are used.')}
        </p>
      </details>
      <div>
        <button
          className="btn sm ghost"
          onClick={() =>
            ask({
              title: 'Stop suggesting this',
              confirmLabel: 'Stop suggesting',
              body: t('We will stop suggesting this bus.'),
              onConfirm: async () => {
                await api.post('/api/student/suggestions/suppress', { pattern_key: s.key });
                toast(t('Got it. We will not suggest this again.'));
                sug.reload();
              },
            })
          }
        >
          {t("Don't suggest this")}
        </button>
      </div>
    </article>
  );
}
