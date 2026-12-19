import { useCallback, useEffect, useRef, useState } from 'react';
import { GPS_TUNING } from '../../gpsDevice.js';

// The phone's GPS -> POST /api/ingest/batch with the bus device key (M2).
// Fixes are written to a small buffer on the phone first and sent in batches, so a tunnel or a dead zone loses nothing.
// The status shown to the driver is derived only from what really happened (a fix arrived, a batch was accepted), never assumed.
// How the GPS box buffers and uploads (client/src/gpsDevice.js) is shared with the Campus Simulator, so both send the same way.
export { GPS_TUNING };

const BUF_KEY = 'driver-gps-buffer';
const KEY_KEY = 'driver-device-key';

const read = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k, v) => {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* storage blocked: keep going in memory */
  }
};
export const loadDeviceKey = () => read(KEY_KEY);
export const saveDeviceKey = (k) => write(KEY_KEY, k);
const ON_KEY = 'driver-gps-on'; // survives a language switch or a page reload (sessionStorage), so GPS resumes by itself
const flag = (v) => {
  try {
    if (v) sessionStorage.setItem(ON_KEY, '1');
    else sessionStorage.removeItem(ON_KEY);
  } catch {
    /* ignore */
  }
};
const wasOn = () => {
  try {
    return sessionStorage.getItem(ON_KEY) === '1';
  } catch {
    return false;
  }
};
const loadBuffer = () => {
  try {
    const v = JSON.parse(read(BUF_KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** Pure: the one honest status the driver sees. `s` = { hasKey, supported, running, denied, badKey, lastFixAt, queued, lastFlushFailed }. */
export function gpsStatus(s, now = Date.now()) {
  if (!s.hasKey) return 'nokey';
  if (s.badKey) return 'badkey';
  if (!s.supported) return 'unsupported';
  if (s.denied) return 'denied';
  if (!s.running) return s.queued > 0 ? 'off_queued' : 'off';
  if (s.lastFlushFailed && s.queued > 0) return 'offline';
  if (!s.lastFixAt || now - s.lastFixAt > GPS_TUNING.silentAfterMs) return 'nosignal';
  return 'sending';
}

export function useGpsSender(deviceKey) {
  const supported = typeof navigator !== 'undefined' && 'geolocation' in navigator;
  const [running, setRunning] = useState(false);
  const [denied, setDenied] = useState(false);
  const [badKey, setBadKey] = useState(false);
  const [lastFlushFailed, setLastFlushFailed] = useState(false);
  const [lastFixAt, setLastFixAt] = useState(null);
  const [stats, setStats] = useState({
    queued: loadBuffer().length,
    sent: 0,
    duplicates: 0,
    rejected: 0,
    dropped: 0,
    lastSentAt: null,
  });
  const [now, setNow] = useState(Date.now());

  const buf = useRef(loadBuffer());
  const watch = useRef(null);
  const flushing = useRef(false);
  const lastKept = useRef(0);
  const wake = useRef(null);
  const key = useRef(deviceKey);
  key.current = deviceKey;

  const persist = useCallback(() => {
    write(BUF_KEY, buf.current.length ? JSON.stringify(buf.current) : null);
    setStats((s) => ({ ...s, queued: buf.current.length }));
  }, []);

  const flush = useCallback(async () => {
    if (flushing.current || !key.current || !buf.current.length) return;
    flushing.current = true;
    const batch = buf.current.slice(0, GPS_TUNING.batchMax);
    try {
      const res = await fetch('/api/ingest/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Key': key.current },
        body: JSON.stringify({ fixes: batch }),
      });
      if (res.status === 401) {
        setBadKey(true);
        return;
      } // keep the buffer: the office can issue a new key
      if (res.status === 400) {
        // a batch the server calls malformed would block the queue for ever: drop it and say so
        buf.current = buf.current.slice(batch.length);
        setStats((s) => ({ ...s, rejected: s.rejected + batch.length }));
        setLastFlushFailed(false);
      } else if (!res.ok) throw new Error(`HTTP ${res.status}`);
      else {
        const j = await res.json();
        buf.current = buf.current.slice(batch.length);
        setStats((s) => ({
          ...s,
          sent: s.sent + (j.accepted ?? 0),
          duplicates: s.duplicates + (j.duplicates ?? 0),
          rejected: s.rejected + (j.rejected ?? 0),
          lastSentAt: Date.now(),
        }));
        setLastFlushFailed(false);
        setBadKey(false);
      }
    } catch {
      setLastFlushFailed(true);
    } finally {
      flushing.current = false;
      persist();
    }
  }, [persist]);

  const onFix = useCallback(
    (pos) => {
      const t = pos.timestamp || Date.now();
      setLastFixAt(Date.now());
      setDenied(false);
      if (t - lastKept.current < GPS_TUNING.minGapMs) return;
      lastKept.current = t;
      const c = pos.coords;
      const fix = { ts: new Date(t).toISOString(), lat: c.latitude, lng: c.longitude };
      if (Number.isFinite(c.accuracy)) fix.accuracy_m = Math.round(c.accuracy);
      if (Number.isFinite(c.speed) && c.speed >= 0) fix.speed_mps = Math.round(c.speed * 100) / 100;
      if (Number.isFinite(c.heading) && c.heading >= 0 && c.heading <= 360) fix.heading = Math.round(c.heading);
      buf.current.push(fix);
      if (buf.current.length > GPS_TUNING.maxBuffer) {
        const over = buf.current.length - GPS_TUNING.maxBuffer;
        buf.current = buf.current.slice(over);
        setStats((s) => ({ ...s, dropped: s.dropped + over }));
      }
      persist();
      if (buf.current.length >= GPS_TUNING.flushAt) flush();
    },
    [flush, persist],
  );

  const onError = useCallback((e) => {
    if (e.code === 1) {
      setDenied(true);
      setRunning(false);
    } /* 2 = no position, 3 = timeout: the watch keeps trying and the status turns to "no signal" by itself */
  }, []);

  const releaseWake = () => {
    try {
      wake.current?.release?.();
    } catch {
      /* ignore */
    }
    wake.current = null;
  };
  const takeWake = async () => {
    try {
      if (!wake.current && navigator.wakeLock) wake.current = await navigator.wakeLock.request('screen');
    } catch {
      wake.current = null;
    }
  };

  const start = useCallback(() => {
    if (!supported || watch.current != null) return;
    setDenied(false);
    watch.current = navigator.geolocation.watchPosition(onFix, onError, {
      enableHighAccuracy: true,
      maximumAge: 2000,
      timeout: 30000,
    });
    setRunning(true);
    flag(true);
    takeWake();
  }, [supported, onFix, onError]);

  const stop = useCallback(() => {
    if (watch.current != null) navigator.geolocation.clearWatch(watch.current);
    watch.current = null;
    setRunning(false);
    flag(false);
    releaseWake();
    flush();
  }, [flush]);

  useEffect(() => {
    const id = setInterval(() => {
      setNow(Date.now());
      flush();
    }, GPS_TUNING.flushMs);
    const tick = setInterval(() => setNow(Date.now()), 2000);
    const online = () => flush();
    const vis = () => {
      if (!document.hidden && watch.current != null) takeWake();
    };
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(id);
      clearInterval(tick);
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', vis);
      if (watch.current != null) navigator.geolocation.clearWatch(watch.current);
      releaseWake();
    };
  }, [flush]);

  // the page was re-rendered from scratch (language switch, reload) while GPS was on: pick the watch up again
  useEffect(() => {
    if (wasOn() && deviceKey) start();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // a new key (re-paired phone) gets a fresh chance
  useEffect(() => {
    setBadKey(false);
  }, [deviceKey]);

  const status = gpsStatus(
    {
      hasKey: Boolean(deviceKey),
      supported,
      running,
      denied,
      badKey,
      lastFixAt,
      queued: stats.queued,
      lastFlushFailed,
    },
    now,
  );
  return { status, running, start, stop, flush, stats, lastFixAt, now };
}
