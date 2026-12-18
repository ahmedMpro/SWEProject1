import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// M2: the hand-made map helpers (clustering of overlapping buses, label de-cluttering). Pure functions, no React.
const client = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/src');
const { clusterPoints, fanOut, placeLabels, labelWidth } = await import(
  pathToFileURL(path.join(client, 'components/mapCluster.js')).href
);

test('MAP-01 buses that overlap share one cluster; far ones stay alone; the key is the smallest trip id', () => {
  const c = clusterPoints(
    [
      { id: 9, x: 100, y: 100 },
      { id: 4, x: 110, y: 104 },
      { id: 7, x: 400, y: 300 },
      { id: 2, x: 98, y: 96 },
    ],
    22,
  );
  assert.equal(c.length, 2);
  const big = c.find((k) => k.items.length === 3);
  assert.deepEqual(
    [...big.ids].sort((a, b) => a - b),
    [2, 4, 9],
  );
  assert.equal(big.key, 2);
  assert.ok(Math.abs(big.x - 102.67) < 0.1 && Math.abs(big.y - 100) < 0.1, 'centre is the mean');
  assert.equal(c.find((k) => k.items.length === 1).ids[0], 7);
  assert.deepEqual(clusterPoints([], 22), []);
  assert.equal(
    clusterPoints(
      [
        { id: 1, x: 0, y: 0 },
        { id: 2, x: 22, y: 0 },
      ],
      22,
    ).length,
    1,
    'exactly at the radius counts as close',
  );
  assert.equal(
    clusterPoints(
      [
        { id: 1, x: 0, y: 0 },
        { id: 2, x: 23, y: 0 },
      ],
      22,
    ).length,
    2,
  );
});

test('MAP-02 the result does not depend on the order buses arrive in', () => {
  const pts = [
    { id: 5, x: 10, y: 10 },
    { id: 1, x: 14, y: 12 },
    { id: 3, x: 300, y: 10 },
  ];
  const a = clusterPoints(pts, 22)
    .map((c) => c.ids.slice().sort())
    .sort();
  const b = clusterPoints([...pts].reverse(), 22)
    .map((c) => c.ids.slice().sort())
    .sort();
  assert.deepEqual(a, b);
});

test('MAP-03 an opened cluster fans its members out round the centre, none on top of another', () => {
  const c = clusterPoints(
    [
      { id: 1, x: 200, y: 200 },
      { id: 2, x: 201, y: 200 },
      { id: 3, x: 200, y: 201 },
    ],
    22,
  )[0];
  const f = fanOut(c, 34);
  assert.equal(f.length, 3);
  for (const p of f) assert.ok(Math.abs(Math.hypot(p.x - c.x, p.y - c.y) - 34) < 1e-9);
  for (let i = 0; i < f.length; i++)
    for (let j = i + 1; j < f.length; j++)
      assert.ok(Math.hypot(f[i].x - f[j].x, f[i].y - f[j].y) > 22, 'far enough apart to tap');
  assert.ok(f[0].y < c.y, 'the first one is at the top');
});

test('MAP-04 labels: overlapping names are dropped, the highest priority wins, a shared stop is labelled once, blocked areas are respected', () => {
  const labels = [
    { key: 'a', x: 100, y: 100, text: 'Garden Corner', priority: 0 },
    { key: 'b', x: 110, y: 100, text: 'Garden Corner 2', priority: 2 }, // overlaps a, but it is the chosen stop
    { key: 'c', x: 300, y: 100, text: 'Airport Link', priority: 0 },
    { key: 'c', x: 300, y: 100, text: 'Airport Link', priority: 0 }, // the same stop on a second route
    { key: 'd', x: 300, y: 300, text: 'Mall', priority: 0 },
  ];
  const ok = placeLabels(labels, [{ x: 280, y: 280, w: 60, h: 40 }]);
  assert.deepEqual([...ok].sort(), ['b', 'c']);
  assert.ok(!ok.has('a') && !ok.has('d'));
  assert.equal(placeLabels([]).size, 0);
  assert.ok(labelWidth('Mall') < labelWidth('Garden Corner'));
});
