import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// M2: the status a driver sees is derived only from what really happened (a fix arrived, a batch was accepted). Pure function, no React run.
const client = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/src');
const { gpsStatus, GPS_TUNING } = await import(pathToFileURL(path.join(client, 'pages/driver/useGpsSender.js')).href);

const NOW = 1_000_000;
const ok = {
  hasKey: true,
  supported: true,
  running: true,
  denied: false,
  badKey: false,
  lastFixAt: NOW - 2000,
  queued: 0,
  lastFlushFailed: false,
};
const st = (o) => gpsStatus({ ...ok, ...o }, NOW);

test('DRV-GPS-01 "GPS sending" only while fixes are really arriving', () => {
  assert.equal(st({}), 'sending');
  assert.equal(st({ lastFixAt: NOW - GPS_TUNING.silentAfterMs - 1 }), 'nosignal', 'no fix for a while: not "sending"');
  assert.equal(st({ lastFixAt: null }), 'nosignal', 'GPS asked for but nothing has arrived yet');
});

test('DRV-GPS-02 offline: saved on the phone, said so, and only when something is waiting', () => {
  assert.equal(st({ lastFlushFailed: true, queued: 12 }), 'offline');
  assert.equal(
    st({ lastFlushFailed: true, queued: 0 }),
    'sending',
    'a failed send with nothing waiting is not a problem to show',
  );
});

test('DRV-GPS-03 not paired, key rejected, unsupported and permission denied are each their own state and outrank "sending"', () => {
  assert.equal(st({ hasKey: false }), 'nokey');
  assert.equal(st({ badKey: true }), 'badkey');
  assert.equal(st({ supported: false }), 'unsupported');
  assert.equal(st({ denied: true }), 'denied');
  assert.equal(st({ hasKey: false, denied: true }), 'nokey', 'the first thing to fix comes first');
});

test('DRV-GPS-04 paused by the driver: off, or off with positions still waiting to be sent', () => {
  assert.equal(st({ running: false }), 'off');
  assert.equal(st({ running: false, queued: 5 }), 'off_queued');
  assert.equal(
    st({ running: false, lastFixAt: NOW - 100 }),
    'off',
    'a recent fix does not make a paused phone "sending"',
  );
});
