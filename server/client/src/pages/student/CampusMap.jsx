import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { PageHead, TripStatusBadge } from '../../components/ui';
import { fmtTime } from '../../format';
import { t, tn } from '../../i18n';
import { POLL } from '../../constants';

const W = 360,
  H = 760;
const ink = 'var(--ink)',
  navy = 'var(--navy)',
  halo = 'var(--map-bg)',
  road = 'var(--road)',
  bld = 'var(--bld)';

// Layout is drawn from the official MIU campus map (not to scale).
const BUILDINGS = [
  {
    id: 'R',
    name: 'R Building',
    x: 250,
    y: 34,
    w: 84,
    h: 150,
    floors: [
      ['Ground', 'Bookstore, RA1, RA2…', ['RA']],
      ['1st', 'Gym, RB1–RB6…', ['RB']],
      ['2nd', 'RC1, RC2, RC5…', ['RC']],
      ['3rd', 'RD1, RD2, RD5…', ['RD']],
    ],
  },
  { id: 'N', name: 'N Building', x: 28, y: 214, w: 58, h: 160, floors: [] },
  {
    id: 'S',
    name: 'S Building',
    x: 178,
    y: 214,
    w: 46,
    h: 160,
    floors: [
      ['Underground', 'Morgue 1, Morgue 2'],
      ['Ground', 'Preclinical, S1, S2, S3…'],
      ['1st', 'S14, S15, S16…'],
      ['2nd', 'S29, S30…'],
      ['3rd & 4th', 'Clinics'],
      ['5th', 'S60, S61…'],
    ],
  },
  { id: 'Pharmacy', name: 'Pharmacy Building', x: 244, y: 392, w: 78, h: 152, floors: [] },
  { id: 'E', name: 'E Building', x: 268, y: 590, w: 52, h: 58, floors: [] },
  { id: 'Main', name: 'Main Building', x: 28, y: 574, w: 222, h: 132, floors: [] },
];

const POIS = [
  { id: 'mosque', name: 'Mosque', cat: 'Facilities', x: 44, y: 446, kind: 'mosque' },
  { id: 'dental', name: 'Dental clinic', cat: 'Facilities', x: 262, y: 196, w: 62, h: 108, kind: 'zone' },
  { id: 'court', name: 'Basketball court', cat: 'Facilities', x: 128, y: 178, kind: 'court' },
  { id: 'copy', name: 'Copy center', cat: 'Facilities', x: 60, y: 520, kind: 'copy' },
];
const BENCHES = [
  [104, 190],
  [118, 196],
  [150, 190],
  [166, 196],
  [60, 392],
  [74, 396],
  [190, 392],
  [204, 396],
  [226, 556],
  [60, 556],
  [100, 556],
  [222, 410],
  [222, 440],
];

const FOOD = [
  // x/y are approximate pin positions (the official map lists these places without pinning them)
  { id: 'f1', n: 1, name: 'R2go, The Backyard', group: 'Restaurants', x: 242, y: 192 },
  { id: 'f2', n: 2, name: 'Shobrawy, Man’oucheh', group: 'Restaurants', x: 97, y: 232 },
  { id: 'f3', n: 3, name: 'Cinnabon, TBS', group: 'Restaurants', x: 97, y: 352 },
  { id: 'f4', n: 4, name: 'Transit', group: 'Restaurants', x: 241, y: 262 },
  { id: 'f5', n: 5, name: 'Shawerma Elsham', group: 'Restaurants', x: 241, y: 376 },
  { id: 'f6', n: 6, name: 'Batates & Zalabeya', group: 'Restaurants', x: 97, y: 424 },
  { id: 'f7', n: 7, name: 'Adam’s', group: 'Restaurants', x: 241, y: 568 },
  { id: 'f8', name: 'Farghaly', group: 'Drinks', x: 97, y: 500 },
];

const center = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9\u0600-\u06FF ]/g, '');
// search text in both languages so English and Arabic queries both work
const hay = (...xs) => norm(xs.map((x) => `${x} ${t(x)}`).join(' '));

function search(q) {
  const n = norm(q.trim());
  if (!n) return [];
  const out = [];
  BUILDINGS.forEach((b) => {
    if (hay(b.name).includes(n) || norm(b.id) === n)
      out.push({ key: `b-${b.id}`, label: t(b.name), sub: t('Building'), sel: { type: 'b', id: b.id } });
    b.floors.forEach(([f, rooms, codes]) => {
      const hit = hay(f, 'floor', rooms).includes(n) || (codes && codes.some((c) => n.startsWith(norm(c))));
      if (hit)
        out.push({
          key: `b-${b.id}-${f}`,
          label: `${t(b.name)} · ${t('{f} floor', { f: t(f) })}`,
          sub: t(rooms),
          sel: { type: 'b', id: b.id, floor: f },
        });
    });
  });
  POIS.forEach(
    (p) =>
      hay(p.name).includes(n) &&
      out.push({ key: `p-${p.id}`, label: t(p.name), sub: t('Facility'), sel: { type: 'p', id: p.id } }),
  );
  FOOD.forEach(
    (f) =>
      (hay(f.name).includes(n) || hay(f.group).includes(n)) &&
      out.push({ key: f.id, label: t(f.name), sub: t(f.group), sel: { type: 'f', id: f.id } }),
  );
  return out.slice(0, 8);
}

export default function CampusMap() {
  useDocumentTitle('Campus map');
  const live = usePoll((s) => api.get('/api/student/live', s), POLL.LIVE);
  const trips = live.data?.trips ?? [];
  const atCampus = trips.filter((t) => t.status === 'scheduled' || t.status === 'preparing');
  const onRoad = trips.filter((t) => t.status === 'departed');

  const [q, setQ] = useState('');
  const [sel, setSel] = useState(null);
  const [layers, setLayers] = useState({ facilities: true, food: true, benches: false });
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const drag = useRef(null);
  const results = useMemo(() => search(q), [q]);

  const vbW = W / view.k,
    vbH = H / view.k;
  const clamp = (v) => ({
    k: v.k,
    x: Math.min(Math.max(v.x, 0), W - W / v.k),
    y: Math.min(Math.max(v.y, 0), H - H / v.k),
  });
  const zoomTo = (k, cx = view.x + vbW / 2, cy = view.y + vbH / 2) =>
    setView(clamp({ k, x: cx - W / k / 2, y: cy - H / k / 2 }));

  const pick = (s) => {
    setSel(s);
    const b = s.type === 'b' && BUILDINGS.find((x) => x.id === s.id);
    const p =
      (s.type === 'p' && POIS.find((x) => x.id === s.id)) || (s.type === 'f' && FOOD.find((x) => x.id === s.id));
    const c = b ? center(b) : p ? { x: p.x + (p.w || 0) / 2, y: p.y + (p.h || 0) / 2 } : null;
    if (c) zoomTo(Math.max(view.k, 1.8), c.x, c.y);
  };

  const onDown = (e) => {
    drag.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y, moved: false };
  };
  const onMove = (e) => {
    const d = drag.current;
    if (!d || view.k === 1) return;
    const dx = e.clientX - d.px,
      dy = e.clientY - d.py;
    if (Math.abs(dx) + Math.abs(dy) > 4) {
      d.moved = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    if (d.moved) {
      const r = e.currentTarget.getBoundingClientRect();
      setView(clamp({ k: view.k, x: d.x - dx * (vbW / r.width), y: d.y - dy * (vbH / r.height) }));
    }
  };
  const onUp = () => {
    setTimeout(() => {
      drag.current = null;
    }, 0);
  };
  const click = (fn) => ({
    tabIndex: 0,
    role: 'button',
    style: { cursor: 'pointer' },
    onClick: () => {
      if (!drag.current?.moved) fn();
    },
    onKeyDown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fn();
      }
    },
  });

  const selB = sel?.type === 'b' ? BUILDINGS.find((b) => b.id === sel.id) : null;
  const selP = sel?.type === 'p' ? POIS.find((p) => p.id === sel.id) : null;
  const selF = sel?.type === 'f' ? FOOD.find((f) => f.id === sel.id) : null;
  const matched = new Set(results.filter((r) => r.sel.type === 'b').map((r) => r.sel.id));

  return (
    <>
      <PageHead
        title={t('Campus map')}
        actions={
          <span className="badge live">
            <span className="dot" />
            {t('Live')}
          </span>
        }
      >
        {t('Find buildings, floors, rooms and facilities, and see which buses are waiting on campus right now.')}
      </PageHead>

      <div className="split">
        <div className="stack">
          <div className="card tint stack">
            <div className="field">
              <label htmlFor="cm-q" style={{ fontWeight: 700 }}>
                {t('Search the campus')}
              </label>
              <input
                id="cm-q"
                className="input"
                type="search"
                autoComplete="off"
                placeholder={t('Try “RB3”, “Gym”, “Clinics”, “Cinnabon”, “Mosque”…')}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            {q.trim() &&
              (results.length ? (
                <ul className="cm-results" aria-label={t('Search results')}>
                  {results.map((r) => (
                    <li key={r.key}>
                      <button
                        type="button"
                        onClick={() => {
                          pick(r.sel);
                          setQ('');
                        }}
                      >
                        <b>{r.label}</b>
                        <span className="small muted">{r.sub}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="small muted">
                  {t('Nothing matches “{q}”. Try a building letter, floor or place name.', { q })}
                </p>
              ))}
          </div>

          <div className="map-wrap cm-wrap">
            <div className="cm-tools">
              <div className="seg-chips" role="group" aria-label={t('Map layers')}>
                <button
                  type="button"
                  className="chip"
                  aria-pressed={layers.facilities}
                  onClick={() => setLayers((l) => ({ ...l, facilities: !l.facilities }))}
                >
                  {t('Facilities')}
                </button>
                <button
                  type="button"
                  className="chip"
                  aria-pressed={layers.food}
                  onClick={() => setLayers((l) => ({ ...l, food: !l.food }))}
                >
                  {t('Food & drinks')}
                </button>
                <button
                  type="button"
                  className="chip"
                  aria-pressed={layers.benches}
                  onClick={() => setLayers((l) => ({ ...l, benches: !l.benches }))}
                >
                  {t('Seats & benches')}
                </button>
              </div>
              <div className="cm-zoom" role="group" aria-label={t('Zoom')}>
                <button
                  type="button"
                  className="btn sm secondary"
                  aria-label={t('Zoom out')}
                  disabled={view.k <= 1}
                  onClick={() => zoomTo(Math.max(1, view.k - 0.6))}
                >
                  −
                </button>
                <button
                  type="button"
                  className="btn sm secondary"
                  aria-label={t('Zoom in')}
                  disabled={view.k >= 3}
                  onClick={() => zoomTo(Math.min(3, view.k + 0.6))}
                >
                  +
                </button>
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={view.k === 1}
                  onClick={() => setView({ k: 1, x: 0, y: 0 })}
                >
                  {t('Reset')}
                </button>
              </div>
            </div>
            <svg
              className="cm-svg"
              viewBox={`${view.x} ${view.y} ${vbW} ${vbH}`}
              role="group"
              aria-label={t('Interactive campus map. Select a building or facility for details.')}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              style={{ touchAction: view.k === 1 ? 'pan-y' : 'none', cursor: view.k > 1 ? 'grab' : 'default' }}
            >
              <defs>
                <pattern id="cm-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <rect width="6" height="6" fill="var(--hatch-bg)" />
                  <path d="M0 0V6" stroke="#2B63D9" strokeWidth="2" />
                </pattern>
                <pattern id="cm-grass" width="12" height="12" patternUnits="userSpaceOnUse">
                  <rect width="12" height="12" fill="var(--grass)" />
                  <circle cx="3" cy="3" r="1" fill="var(--grass-dot)" />
                  <circle cx="9" cy="9" r="1" fill="var(--grass-dot)" />
                </pattern>
              </defs>
              <rect x="0" y="0" width={W} height={H} fill={halo} />
              <rect x="8" y="8" width={W - 16} height={H - 16} rx="22" fill={bld} opacity=".55" />
              <rect x="8" y="8" width={W - 16} height={H - 16} rx="22" fill="none" stroke="#2B63D9" strokeWidth="2.5" />

              {/* paths and roads */}
              <g
                stroke={road}
                strokeWidth="9"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M20 200H340" />
                <path d="M20 388H340" />
                <path d="M20 552H340" />
                <path d="M20 726H340" />
                <path d="M96 196V560" />
                <path d="M236 196V560" />
                <path d="M262 392V196" />
                <path d="M140 726V740" />
              </g>

              {/* sports field & workshop */}
              <g aria-hidden="true">
                <rect
                  x="28"
                  y="40"
                  width="206"
                  height="124"
                  rx="10"
                  fill="url(#cm-grass)"
                  stroke="#8DB4F8"
                  strokeWidth="2"
                />
                <rect
                  x="40"
                  y="52"
                  width="182"
                  height="100"
                  rx="4"
                  fill="none"
                  stroke={road}
                  strokeWidth="2"
                  opacity=".9"
                />
                <path d="M131 52V152" stroke={road} strokeWidth="2" opacity=".9" />
                <circle cx="131" cy="102" r="14" fill="none" stroke={road} strokeWidth="2" opacity=".9" />
                <rect x="96" y="14" width="68" height="16" rx="4" fill={navy} />
                <text x="130" y="25.5" textAnchor="middle" fontSize="9" fontWeight="700" fill="#fff">
                  {t('Workshop')}
                </text>
              </g>

              {/* garden */}
              <g aria-hidden="true">
                <rect
                  x="108"
                  y="410"
                  width="120"
                  height="132"
                  rx="14"
                  fill="url(#cm-grass)"
                  stroke="#8DB4F8"
                  strokeWidth="2"
                />
                <rect x="132" y="440" width="72" height="72" rx="8" fill="#B9D0F5" opacity=".7" />
                {[
                  [120, 424],
                  [140, 420],
                  [216, 428],
                  [214, 524],
                  [120, 530],
                  [184, 530],
                  [112, 478],
                  [222, 474],
                ].map(([x, y], i) => (
                  <circle key={i} cx={x} cy={y} r="8" fill="#8DB4F8" opacity=".85" />
                ))}
                <circle cx="132" cy="298" r="38" fill="#C9DDF6" stroke="#8DB4F8" strokeWidth="2" />
                <circle cx="132" cy="298" r="9" fill="#fff" stroke="#8DB4F8" strokeWidth="2" />
              </g>

              {/* dental clinic & other zones */}
              {POIS.filter((p) => p.kind === 'zone').map((p) => {
                const on = selP?.id === p.id;
                return (
                  <g key={p.id} aria-label={t(p.name)} {...click(() => pick({ type: 'p', id: p.id }))}>
                    <title>{t(p.name)}</title>
                    <rect
                      x={p.x}
                      y={p.y}
                      width={p.w}
                      height={p.h}
                      rx="8"
                      fill="url(#cm-hatch)"
                      stroke={on ? ink : '#2B63D9'}
                      strokeWidth={on ? 4 : 2}
                    />
                    <text
                      x={p.x + p.w / 2}
                      y={p.y + p.h / 2}
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight="800"
                      fill={ink}
                      stroke={bld}
                      strokeWidth="3"
                      paintOrder="stroke"
                      transform={`rotate(-90 ${p.x + p.w / 2} ${p.y + p.h / 2})`}
                    >
                      {t('Dental clinic')}
                    </text>
                  </g>
                );
              })}

              {/* buildings */}
              {BUILDINGS.map((b) => {
                const on = selB?.id === b.id,
                  hit = matched.has(b.id),
                  c = center(b);
                const tall = b.h > b.w;
                const lbl = b.id === 'Pharmacy' || b.id === 'Main';
                return (
                  <g
                    key={b.id}
                    className="cm-bld"
                    aria-label={`${t(b.name)}${on ? `, ${t('selected')}` : ''}`}
                    {...click(() => pick({ type: 'b', id: b.id }))}
                  >
                    <title>{t(b.name)}</title>
                    <rect
                      x={b.x}
                      y={b.y}
                      width={b.w}
                      height={b.h}
                      rx="12"
                      fill={on ? '#2B63D9' : hit ? '#8DB4F8' : bld}
                      stroke={on ? ink : '#2B63D9'}
                      strokeWidth={on ? 4 : 2.5}
                    />
                    <rect
                      x={b.x + 6}
                      y={b.y + 6}
                      width={b.w - 12}
                      height={b.h - 12}
                      rx="8"
                      fill="none"
                      stroke={on ? '#fff' : '#B9D0F5'}
                      strokeWidth="1.5"
                      strokeDasharray="3 4"
                    />
                    <text
                      x={c.x}
                      y={c.y}
                      dy=".35em"
                      textAnchor="middle"
                      fontSize={lbl ? 14 : 26}
                      fontWeight="800"
                      fill={on ? '#fff' : ink}
                      transform={lbl && tall ? `rotate(90 ${c.x} ${c.y})` : undefined}
                    >
                      {lbl ? t(b.id) : b.id}
                    </text>
                  </g>
                );
              })}

              {/* entrance */}
              <g aria-hidden="true">
                <rect x="118" y="728" width="44" height="16" rx="4" fill={navy} />
                <text x="140" y="739.5" textAnchor="middle" fontSize="9" fontWeight="700" fill="#fff">
                  {t('Entrance')}
                </text>
              </g>

              {layers.benches && (
                <g aria-hidden="true">
                  {BENCHES.map(([x, y], i) => (
                    <rect key={i} x={x} y={y} width="10" height="5" rx="2" fill="#2B63D9" opacity=".8" />
                  ))}
                </g>
              )}

              {/* point facilities */}
              {layers.facilities &&
                POIS.filter((p) => p.kind !== 'zone').map((p) => {
                  const on = selP?.id === p.id;
                  return (
                    <g
                      key={p.id}
                      className="cm-poi"
                      transform={`translate(${p.x},${p.y})`}
                      aria-label={t(p.name)}
                      {...click(() => pick({ type: 'p', id: p.id }))}
                    >
                      <title>{t(p.name)}</title>
                      <circle r="16" fill="transparent" />
                      <circle
                        r={on ? 13 : 11}
                        fill={p.kind === 'court' ? navy : bld}
                        stroke={on ? ink : '#2B63D9'}
                        strokeWidth={on ? 4 : 3}
                      />
                      {p.kind === 'mosque' && (
                        <path
                          d="M-5 5V-1a5 5 0 0110 0v6M-5 5h10M0 -8v-3"
                          fill="none"
                          stroke={ink}
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                      )}
                      {p.kind === 'court' && (
                        <>
                          <circle r="5.5" fill="none" stroke="#fff" strokeWidth="1.6" />
                          <path d="M-5.5 0h11M0 -5.5v11" stroke="#fff" strokeWidth="1.2" />
                        </>
                      )}
                      {p.kind === 'copy' && (
                        <path
                          d="M-5 2V-3h10v5M-5 2h10v4h-10zM-3 -3V-6h6v3"
                          fill="none"
                          stroke={ink}
                          strokeWidth="1.6"
                          strokeLinejoin="round"
                        />
                      )}
                      <text
                        y="25"
                        textAnchor="middle"
                        fontSize="9.5"
                        fontWeight="700"
                        fill={ink}
                        stroke={halo}
                        strokeWidth="3"
                        paintOrder="stroke"
                        strokeLinejoin="round"
                      >
                        {t(p.name)}
                      </text>
                    </g>
                  );
                })}

              {/* food & drinks */}
              {layers.food &&
                FOOD.map((f) => {
                  const on = selF?.id === f.id,
                    drink = f.group === 'Drinks';
                  return (
                    <g
                      key={f.id}
                      className="cm-poi"
                      transform={`translate(${f.x},${f.y})`}
                      aria-label={`${t(f.name)}, ${t(f.group)}`}
                      {...click(() => pick({ type: 'f', id: f.id }))}
                    >
                      <title>{t(f.name)}</title>
                      <circle r="16" fill="transparent" />
                      <circle r={on ? 12 : 9.5} fill={on ? '#2B63D9' : navy} stroke="#fff" strokeWidth="2.5" />
                      {drink ? (
                        <path
                          d="M-3.5 -4h7l-1 8h-5zM-1 -4l1-3"
                          fill="none"
                          stroke="#fff"
                          strokeWidth="1.5"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                      ) : (
                        <text dy=".35em" textAnchor="middle" fontSize={on ? 12 : 10.5} fontWeight="800" fill="#fff">
                          {f.n}
                        </text>
                      )}
                      {on && (
                        <text
                          y="-19"
                          textAnchor="middle"
                          fontSize="10"
                          fontWeight="800"
                          fill={ink}
                          stroke={halo}
                          strokeWidth="3.5"
                          paintOrder="stroke"
                          strokeLinejoin="round"
                        >
                          {t(f.name)}
                        </text>
                      )}
                    </g>
                  );
                })}

              {/* live: buses waiting on campus, fanned out beside the entrance */}
              <g aria-label={tn(atCampus.length, '{n} bus at campus', '{n} buses at campus')}>
                {atCampus.slice(0, 5).map((tr, i) => (
                  <g
                    key={tr.id}
                    className="map-bus"
                    transform={`translate(${190 + i * 34},722)`}
                    aria-label={t('Bus {n}, {route}, at campus', { n: tr.bus.number, route: tr.route.name })}
                  >
                    <title>{`${t('Bus {n}', { n: tr.bus.number })} · ${tr.route.name} · ${tr.status === 'preparing' ? t('preparing to leave') : t('departs {time}', { time: fmtTime(tr.expected_departure) })}`}</title>
                    <circle className="bk-ring" r="14" fill="var(--white)" stroke="#2B63D9" strokeWidth="3.5" />
                    <g transform="translate(-7.5 -7.5) scale(.625)" style={{ color: '#2B63D9' }}>
                      <path
                        d="M5 17V8a3 3 0 013-3h8a3 3 0 013 3v9M5 13h14M8 20v-3M16 20v-3"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </g>
                    <text
                      y="26"
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight="700"
                      fill={ink}
                      stroke={halo}
                      strokeWidth="3"
                      paintOrder="stroke"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {tr.bus.number}
                    </text>
                  </g>
                ))}
                {atCampus.length > 5 && (
                  <text x={190 + 5 * 34 - 12} y="726" fontSize="11" fontWeight="800" fill={ink}>
                    +{atCampus.length - 5}
                  </text>
                )}
              </g>
            </svg>
            <div className="map-note">
              {t(
                'Schematic map, not to scale. Drag to pan when zoomed in. Buses shown next to the entrance are waiting at campus; the live position of buses on the road is on',
              )}{' '}
              <Link to="/student/track">{t('Track my bus')}</Link>.
            </div>
          </div>
        </div>

        <div className="stack">
          <div className="card stack" aria-live="polite">
            {!sel && (
              <>
                <div className="card-head">
                  <h2>{t('Select a place')}</h2>
                </div>
                <p className="muted">
                  {t('Tap a building or facility on the map, or search above, to see floors, rooms and what is there.')}
                </p>
              </>
            )}
            {selB && (
              <>
                <div className="card-head">
                  <h2>{t(selB.name)}</h2>
                  <button type="button" className="btn sm ghost" onClick={() => setSel(null)}>
                    {t('Clear')}
                  </button>
                </div>
                {selB.floors.length ? (
                  <ol className="cm-floors">
                    {[...selB.floors].reverse().map(([f, rooms]) => (
                      <li key={f} className={sel.floor === f ? 'on' : ''}>
                        <span className="cm-floor">{t('{f} floor', { f: t(f) })}</span>
                        <span>{t(rooms)}</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="muted">
                    {t('Floor and room details for this building are not listed on the official map yet.')}
                  </p>
                )}
              </>
            )}
            {selP && (
              <>
                <div className="card-head">
                  <h2>{t(selP.name)}</h2>
                  <button type="button" className="btn sm ghost" onClick={() => setSel(null)}>
                    {t('Clear')}
                  </button>
                </div>
                <p className="muted">
                  {t('Marked on the campus map.')}{' '}
                  {selP.kind === 'zone'
                    ? t('It is the hatched area between the R and S buildings.')
                    : t('Look for its icon on the map.')}
                </p>
              </>
            )}
            {selF && (
              <>
                <div className="card-head">
                  <h2>{t(selF.name)}</h2>
                  <button type="button" className="btn sm ghost" onClick={() => setSel(null)}>
                    {t('Clear')}
                  </button>
                </div>
                <p className="muted">
                  {t('{group} on campus', { group: t(selF.group) })}
                  {selF.n ? ` ${t('(number {n} on the map)', { n: selF.n })}` : ''}
                  {'. '}
                  {t('The pin shows its approximate area.')}
                </p>
              </>
            )}
          </div>

          <div className="card stack">
            <div className="card-head">
              <h2>{t('Buses at campus now')}</h2>
              <span className="small muted">{t('Updates every few seconds')}</span>
            </div>
            {live.loading && !live.data && <p className="muted">{t('Loading…')}</p>}
            {live.data && !atCampus.length && <p className="muted">{t('No buses are waiting at campus right now.')}</p>}
            <div className="campus-list" tabIndex={0} role="region" aria-label={t('Buses at campus now')}>
              {atCampus.map((tr) => (
                <div className="row between" key={tr.id}>
                  <div>
                    <b className="mono">{t('Bus {n}', { n: tr.bus.number })}</b>{' '}
                    <span className="small muted">
                      · {tr.route.code} {tr.route.name}
                    </span>
                  </div>
                  <TripStatusBadge trip={tr} />
                </div>
              ))}
            </div>
            {onRoad.length > 0 && (
              <p className="small muted">
                {t('{n} more on the road.', { n: onRoad.length })}{' '}
                <Link to="/student/track">{t('Track them live')}</Link>
              </p>
            )}
          </div>

          <div className="card stack">
            <div className="card-head">
              <h2>{t('Food & drinks')}</h2>
            </div>
            {['Restaurants', 'Drinks'].map((g) => (
              <div key={g}>
                <div className="small muted" style={{ fontWeight: 700, marginBottom: 6 }}>
                  {t(g)}
                </div>
                <div className="seg-chips">
                  {FOOD.filter((f) => f.group === g).map((f) => (
                    <button
                      type="button"
                      key={f.id}
                      className="chip"
                      aria-pressed={selF?.id === f.id}
                      onClick={() => pick({ type: 'f', id: f.id })}
                    >
                      {f.n ? `${f.n} · ` : ''}
                      {t(f.name)}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
