import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// M2: every t('...') string in the tracking screens has an Egyptian Arabic entry (Arabic is the default language).
const client = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/src');
const { default: AR } = await import(pathToFileURL(path.join(client, 'ar.js')).href);
const FILES = [
  'pages/driver/DriverApp.jsx',
  'pages/driver/useGpsSender.js',
  'pages/student/Track.jsx',
  'components/TransitMap.jsx',
  'pages/admin/Monitor.jsx',
  'components/GpsDevices.jsx',
  'components/DriverLogins.jsx',
];
const KEY = /\bt\('((?:[^'\\]|\\.)*)'/g;

test('M2-I18N every t("...") in the driver, track, map and monitor screens has an Arabic translation', () => {
  const missing = [];
  for (const f of FILES) {
    const src = fs.readFileSync(path.join(client, f), 'utf8');
    for (const m of src.matchAll(KEY)) {
      const k = m[1].replace(/\\'/g, "'");
      if (AR[k] == null) missing.push(`${f}: ${k}`);
    }
  }
  assert.deepEqual(missing, [], `missing Arabic for:\n${missing.join('\n')}`);
});
