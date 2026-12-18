import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const client = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/src');
const { default: AR, SERVER } = await import(new URL(`file:///${client.replace(/\\/g, '/')}/ar.js`));

// Screens added after the first release: every visible string must have an Arabic translation (Arabic is the default language).
const FILES = [
  'pages/student/Schedule.jsx',
  'pages/student/Errands.jsx',
  'components/Timeline.jsx',
  'components/RemindersCard.jsx',
  'components/CrowdBadge.jsx',
  'components/SuggestionCard.jsx',
  'components/AnomalyPanel.jsx',
  'components/EtaAccuracy.jsx',
  'components/ChatBot.jsx',
  'components/ChatActions.jsx',
  'components/MicButton.jsx',
  'components/AiSentence.jsx',
  'components/ThemeSwitch.jsx',
  'components/FavoritesStrip.jsx',
  'components/FavoritesList.jsx',
  'pages/admin/Places.jsx',
  'pages/admin/Optimise.jsx',
  'pages/admin/Outbox.jsx',
  'pages/admin/Students.jsx', // second QA audit, A2-GAP1
];
const KEY = /\bt\('((?:[^'\\]|\\.)*)'/g;

test('I18N-01 every t("...") string in the newer screens has an Arabic translation in the main table', () => {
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

test('I18N-02 UI strings are in the AR table, not only in the server-pattern table', () => {
  for (const k of [
    'Speak',
    'Theme',
    'My favourites',
    'My timetable',
    'Errand planner',
    'Needs attention',
    'Capacity suggestions',
  ])
    assert.ok(AR[k], `AR is missing "${k}"`);
  assert.ok(
    SERVER['Bus {n} has been stopped for {m} min away from any collection point'],
    'server patterns stay in SERVER',
  );
});
