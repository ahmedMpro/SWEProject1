import { useCallback, useEffect, useRef, useState } from 'react';
import { getLang, t } from './i18n';

const Ctor = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

// Plain-language messages for each SpeechRecognition error code (NFR-03).
const messageFor = (code) => {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return t('Microphone access was blocked. Allow it in your browser settings, then try again.');
    case 'no-speech':
      return t('We did not hear anything. Try again.');
    case 'network':
      return t('Voice input needs an internet connection. Type instead.');
    case 'audio-capture':
      return t('No microphone was found.');
    case 'language-not-supported':
      return t('Voice input is not available for this language in your browser. Type instead.');
    default:
      return t('Voice input stopped. Try again or type instead.');
  }
};

/** Browser speech-to-text. Never starts by itself: call start() from a click. Language follows the UI language. */
export function useSpeech() {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [finalText, setFinalText] = useState('');
  const [error, setError] = useState(null);
  const rec = useRef(null);

  const stop = useCallback(() => {
    try {
      rec.current?.stop();
    } catch {
      /* ignore */
    }
  }, []);
  const reset = useCallback(() => {
    setInterim('');
    setFinalText('');
    setError(null);
  }, []);

  const start = useCallback(() => {
    if (!Ctor || rec.current) return;
    reset();
    const r = new Ctor();
    r.lang = getLang() === 'ar' ? 'ar-EG' : 'en-US';
    r.continuous = false;
    r.interimResults = true;
    r.onresult = (e) => {
      let fin = '';
      let int = '';
      for (let i = 0; i < e.results.length; i++) {
        if (e.results[i].isFinal) fin += e.results[i][0].transcript;
        else int += e.results[i][0].transcript;
      }
      setInterim(int);
      if (fin) setFinalText(fin.trim());
    };
    r.onerror = (e) => {
      if (e.error !== 'aborted') setError(messageFor(e.error));
    };
    r.onend = () => {
      rec.current = null;
      setListening(false);
      setInterim('');
    };
    rec.current = r;
    try {
      r.start();
      setListening(true);
    } catch {
      rec.current = null;
      setError(messageFor());
    }
  }, [reset]);

  useEffect(
    () => () => {
      try {
        rec.current?.abort();
      } catch {
        /* ignore */
      }
    },
    [],
  );

  return { supported: Boolean(Ctor), listening, interim, finalText, error, start, stop, reset };
}
