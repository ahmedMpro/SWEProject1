import { useEffect, useState } from 'react';
import Icon from './Icons';
import { useSpeech } from '../useSpeech';
import { t } from '../i18n';

const NOTE_KEY = 'speech-note-seen';

/** Mic button for voice input. Renders nothing when the browser has no speech recognition; the parent keeps its typed field. */
export default function MicButton({ onResult, disabled }) {
  const { supported, listening, interim, finalText, error, start, stop, reset } = useSpeech();
  const [first, setFirst] = useState(false);

  useEffect(() => {
    if (!finalText) return;
    onResult?.(finalText);
    reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finalText]);

  useEffect(() => {
    if (!listening) return undefined;
    const esc = (e) => {
      if (e.key === 'Escape') stop();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [listening, stop]);

  if (!supported) return null;

  const click = () => {
    if (listening) {
      stop();
      return;
    }
    try {
      if (!localStorage.getItem(NOTE_KEY)) {
        setFirst(true);
        localStorage.setItem(NOTE_KEY, '1');
      }
    } catch {
      /* ignore */
    }
    start();
  };

  return (
    <span className="mic">
      <button
        type="button"
        className="btn secondary mic-btn"
        onClick={click}
        disabled={disabled}
        aria-pressed={listening}
        aria-label={t('Speak')}
        title={t('Speak')}
      >
        <Icon name="mic" />
        {listening && <span className="mic-dot" aria-hidden="true" />}
      </button>
      {listening && (
        <span className="mic-state muted">
          {t('Listening…')}
          {interim ? ` ${interim}` : ''}
        </span>
      )}
      <span className="sr-only" aria-live="polite">
        {listening ? t('Listening…') : ''}
      </span>
      {error && (
        <span className="mic-err" role="alert">
          {error}
        </span>
      )}
      {first && (
        <span className="mic-note muted">
          {t(
            'Your browser may send audio to its speech service to turn it into text. Nothing is stored by Campus in Motion.',
          )}
        </span>
      )}
    </span>
  );
}
