// Pure helpers for the hand-made SVG map (no map library): cluster markers that sit on top of each other, and drop labels that would overlap.
// Everything works in the map's own viewBox units. Kept free of React so the server test suite can check it.

/**
 * Greedy clustering. `items` = [{ id, x, y }]; an item joins the first cluster whose centre is within `radius`.
 * Deterministic (items are visited in id order) and stable enough for markers that move a few units per refresh.
 * Returns [{ key, ids, items, x, y }] where `key` is the smallest id in the cluster and x,y is its centre.
 */
export function clusterPoints(items, radius) {
  const clusters = [];
  for (const it of [...items].sort((a, b) => a.id - b.id)) {
    const c = clusters.find((k) => Math.hypot(k.x - it.x, k.y - it.y) <= radius);
    if (c) {
      c.items.push(it);
      c.x = c.items.reduce((s, i) => s + i.x, 0) / c.items.length;
      c.y = c.items.reduce((s, i) => s + i.y, 0) / c.items.length;
    } else clusters.push({ items: [it], x: it.x, y: it.y });
  }
  return clusters.map((c) => ({ ...c, ids: c.items.map((i) => i.id), key: c.items[0].id }));
}

/** Positions for the members of an opened cluster: evenly round a circle, starting at the top. */
export function fanOut(cluster, radius = 34) {
  const n = cluster.items.length;
  return cluster.items.map((it, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
    return { id: it.id, x: cluster.x + radius * Math.cos(a), y: cluster.y + radius * Math.sin(a) };
  });
}

export const labelWidth = (text) => String(text).length * 6.6 + 8;
const LABEL_H = 14;
const box = (x, y, text) => {
  const w = labelWidth(text);
  return { x: x - w / 2, y: y - 14 - LABEL_H + 3, w, h: LABEL_H };
};
const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Which labels fit. `labels` = [{ key, x, y, text, priority }] (higher priority is placed first); `blocked` = rectangles already taken
 * ({ x, y, w, h }). A label that would overlap a placed one is left out: the point itself is still drawn and keeps its accessible name.
 * Duplicate keys (a stop shared by two routes) get one label. Returns the Set of keys that get a label.
 */
export function placeLabels(labels, blocked = []) {
  const placed = [...blocked];
  const ok = new Set();
  for (const l of [...labels].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))) {
    if (ok.has(l.key)) continue;
    const r = box(l.x, l.y, l.text);
    if (placed.some((p) => hit(p, r))) continue;
    placed.push(r);
    ok.add(l.key);
  }
  return ok;
}
