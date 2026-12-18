// M5: every t('...') string in M5 screens has an Egyptian Arabic entry in ar.js (Arabic is the default language).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const client = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/src');
const { default: AR } = await import(new URL(`file:///${client.replace(/\\/g, '/')}/ar.js`));

const FILES = [
  'pages/Timetable.jsx',
  'components/OfflineBanner.jsx',
  'pages/student/Errands.jsx',
  'pages/student/RoutesPage.jsx',
  'pages/Landing.jsx',
  'components/NextDepartures.jsx',
  'components/LandingSections.jsx',
].filter((f) => fs.existsSync(path.join(client, f)));
const KEY = /\bt\('((?:[^'\\]|\\.)*)'/g;

test('M5-I18N every t("...") string in M5 screens has an Arabic translation', () => {
  const missing = [];
  for (const f of FILES) {
    for (const m of fs.readFileSync(path.join(client, f), 'utf8').matchAll(KEY)) {
      const k = m[1].replace(/\\'/g, "'");
      if (AR[k] == null) missing.push(`${f}: ${k}`);
    }
  }
  assert.deepEqual(missing, [], `missing Arabic for:\n${missing.join('\n')}`);
});

test('M5-I18N labels passed through variables are translated too', () => {
  for (const k of [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'To university',
    'From university',
    'road routes (OSRM)',
    'straight-line estimates',
    'Outside-campus times are straight-line estimates, not road routes. Traffic can change them.',
    'The road-route service (OSRM) did not answer, so outside-campus times are straight-line estimates, not road routes. Traffic can change them.',
  ]) {
    assert.ok(AR[k], `AR is missing "${k}"`);
  }
});
