import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { usePoll } from '../hooks';
import { Modal, ErrorBox } from './ui';
import Icon from './Icons';
import { t } from '../i18n';
import { POLL, SECOND_MS } from '../constants';

const UNDO_SECONDS = 3;

/**
 * Emergency button for a running trip. Step 1: press. Step 2: confirm in a dialog. Then a 3-second countdown with an Undo
 * button; nothing is sent until it reaches zero. Usage: <SosButton trip={trip} /> (trip.id and trip.bus.number are used).
 */
export default function SosButton({ trip }) {
  const tripId = trip?.id;
  const busNumber = trip?.bus?.number ?? trip?.bus_number ?? '';
  const [phase, setPhase] = useState('idle'); // idle | confirm | countdown | sending | sent | error
  const [left, setLeft] = useState(UNDO_SECONDS);
  const [error, setError] = useState(null);
  const [cancelled, setCancelled] = useState(false);
  const [sent, setSent] = useState(null);
  const timer = useRef(null);

  const stop = () => {
    clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);

  const send = async () => {
    setPhase('sending');
    try {
      const out = await api.post('/api/sos', { trip_id: tripId });
      setSent(out.alert);
      setPhase('sent');
    } catch (e) {
      setError(e);
      setPhase('error');
    }
  };

  const startCountdown = () => {
    setCancelled(false);
    setLeft(UNDO_SECONDS);
    setPhase('countdown');
    let n = UNDO_SECONDS;
    timer.current = setInterval(() => {
      n -= 1;
      setLeft(n);
      if (n <= 0) {
        stop();
        send();
      }
    }, SECOND_MS);
  };
  const undo = () => {
    stop();
    setCancelled(true);
    setPhase('idle');
  };

  const mine = usePoll(
    () => (phase === 'sent' ? api.get('/api/sos/mine') : Promise.resolve(null)),
    phase === 'sent' ? POLL.STATUS : POLL.ONCE,
    [phase],
  );
  const live = mine.data?.alert && mine.data.alert.id === sent?.id ? mine.data.alert : sent;

  if (!tripId) return null;
  return (
    <div className="sos">
      <div aria-live="polite" role="status" className="sos-status">
        {cancelled && phase === 'idle' && (
          <div className="alert info small">
            <div>{t('Alert cancelled. Nothing was sent.')}</div>
          </div>
        )}
        {phase === 'countdown' && (
          <div className="alert error sos-count">
            <div>
              <b>{t('Sending the emergency alert in {n}…', { n: left })}</b>
            </div>
            <button className="btn sm secondary" onClick={undo} autoFocus>
              {t('Undo')}
            </button>
          </div>
        )}
        {phase === 'sending' && (
          <div className="alert info small">
            <div>{t('Sending the emergency alert…')}</div>
          </div>
        )}
        {phase === 'sent' && live && (
          <div className="alert info" role="alert">
            <div>
              <b>
                {live.status === 'new'
                  ? t('Alert sent. The transport administrators have been notified.')
                  : live.status === 'acknowledged'
                    ? t('An administrator has seen your alert.')
                    : t('The administrators marked your alert as resolved.')}
              </b>
              <div className="small">
                {live.position
                  ? t("The bus's last known GPS position was shared (fix {n} min old).", {
                      n: Math.max(1, Math.ceil(live.position.age_seconds / 60)),
                    })
                  : t('This bus has no GPS position on record, so the alert says its last position is unknown.')}
              </div>
              <div className="small">
                {t('If you are in danger, call campus security now. This button does not replace a phone call.')}
              </div>
            </div>
          </div>
        )}
        {phase === 'error' && <ErrorBox error={error} onRetry={() => setPhase('idle')} />}
      </div>

      {(phase === 'idle' || phase === 'error') && (
        <button
          className="btn danger sos-btn"
          onClick={() => {
            setError(null);
            setPhase('confirm');
          }}
        >
          <Icon name="alert" /> {t('Emergency (SOS)')}
        </button>
      )}

      {phase === 'confirm' && (
        <Modal
          title={t('Send an emergency alert?')}
          onClose={() => setPhase('idle')}
          footer={
            <>
              <button className="btn secondary" onClick={() => setPhase('idle')} autoFocus>
                {t('Cancel')}
              </button>
              <button className="btn danger" onClick={startCountdown}>
                {t('Yes, send the alert')}
              </button>
            </>
          }
        >
          <p>
            {t(
              "This alerts the transport administrators about bus {n} and shares the bus's last known GPS position. You will have {s} seconds to undo it.",
              { n: busNumber, s: UNDO_SECONDS },
            )}
          </p>
          <p className="small muted">
            {t('Use it only in a real emergency. If you are in danger, call campus security first.')}
          </p>
        </Modal>
      )}
    </div>
  );
}
