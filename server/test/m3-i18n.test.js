// M3: every t('...') string in M3's screens has an Egyptian Arabic entry in ar.js (Arabic is the default language).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const client = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/src');
const { default: AR } = await import(new URL(`file:///${client.replace(/\\/g, '/')}/ar.js`));

const FILES = [
  'components/RateTrip.jsx',
  'pages/admin/Reports.jsx',
  'components/Pager.jsx',
  'pages/student/LostFound.jsx',
  'pages/admin/LostFound.jsx',
  'components/ListTools.jsx',
  'pages/admin/Buses.jsx',
  'pages/admin/Drivers.jsx',
  'pages/admin/Places.jsx',
  'pages/admin/Updates.jsx',
  'pages/admin/Issues.jsx',
  'pages/admin/Audit.jsx',
  'pages/admin/Reservations.jsx',
  'pages/admin/ScheduleTimetable.jsx',
].filter((f) => fs.existsSync(path.join(client, f)));
const KEY = /\bt\('((?:[^'\\]|\\.)*)'/g;

test('M3-I18N every t("...") string in M3 screens has an Arabic translation', () => {
  const missing = [];
  for (const f of FILES) {
    for (const m of fs.readFileSync(path.join(client, f), 'utf8').matchAll(KEY)) {
      const k = m[1].replace(/\\'/g, "'");
      if (AR[k] == null) missing.push(`${f}: ${k}`);
    }
  }
  assert.deepEqual(missing, [], `missing Arabic for:\n${missing.join('\n')}`);
});

test('M3-I18N server messages shown by M3 screens are translated', () => {
  for (const k of [
    'You can rate a trip only after you rode it and it finished',
    'You already rated this trip',
    'Reservation not found',
  ]) {
    assert.ok(AR[k], `AR is missing "${k}"`);
  }
});
