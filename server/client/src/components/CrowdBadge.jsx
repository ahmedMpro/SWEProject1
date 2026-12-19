import { useState } from 'react';
import Icon from './Icons';
import { Modal } from './ui';
import { t, getLang } from '../i18n';
import { api } from '../api';
import { useAiSentence } from '../hooks';
import AiSentence from './AiSentence';

const LEVEL = {
  low: ['Usually quiet', ''],
  medium: ['Usually busy', 'sky'],
  high: ['Usually very busy', 'warn'],
};

/**
 * How booked this departure usually is (from seat reservations of past trips), next to the real current numbers.
 * Text and icon always, never colour alone. Renders nothing when there is no forecast, unless showEmpty is set.
 */
export default function CrowdBadge({ crowd, seats, showEmpty = false, tripId = null }) {
  const [open, setOpen] = useState(false);
  const ai = useAiSentence(
    () => api.get(`/api/student/trips/${tripId}/crowd-explain?lang=${getLang()}`),
    open && Boolean(tripId),
  );
  if (!crowd) return showEmpty ? <span className="small muted">{t('Not enough history yet')}</span> : null;
  const [label, cls] = LEVEL[crowd.level];
  return (
    <span className="row crowd" style={{ gap: 8 }}>
      <span className={`badge ${cls}`}>
        <Icon name="users" size={14} /> {t(label)}
      </span>
      {seats && <span className="small">{t('Booked: {r} / {c}', { r: seats.reserved, c: seats.capacity })}</span>}
      <button type="button" className="btn sm ghost" onClick={() => setOpen(true)} aria-haspopup="dialog">
        {t('How is this worked out?')}
      </button>
      {open && (
        <Modal
          title={t('How this is worked out')}
          onClose={() => setOpen(false)}
          footer={
            <button className="btn" onClick={() => setOpen(false)}>
              {t('Close')}
            </button>
          }
        >
          <AiSentence state={ai} />
          <p>
            {t('Across {n} past trips at this time, about {p}% of the seats were usually booked.', {
              n: crowd.samples,
              p: crowd.typical_pct,
            })}
          </p>
          <p className="small muted">
            {t(
              'This counts seat reservations only. Students who board without reserving are not counted, so the bus may be fuller than this.',
            )}
          </p>
        </Modal>
      )}
    </span>
  );
}
