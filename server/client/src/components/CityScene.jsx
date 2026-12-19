import { useEffect, useMemo, useRef } from 'react';
import { t } from '../i18n';
import { seededRandom as rng } from './seededRandom';

/**
 * Line-art city for the landing hero: skyline, phones with mini routes, clouds, and a road that is the
 * transit line. A bus drives along it and stops at the route's collection points.
 * The skyline is generated once from a fixed seed, so it is identical on every load.
 */
const REDUCE = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function phone(px, py) {
  const P = [
    [24, 206],
    [52, 206],
    [80, 178],
    [80, 150],
    [104, 126],
  ].map(([x, y]) => [px + x, py + y]);
  const dd = P.map((q, k) => `${k ? 'L' : 'M'}${q[0]} ${q[1]}`).join('');
  return (
    `<rect x="${px}" y="${py}" width="140" height="250" rx="22"/><rect x="${px + 56}" y="${py + 10}" width="28" height="6" rx="3"/><rect x="${px + 50}" y="${py + 236}" width="40" height="4" rx="2"/>` +
    `<path d="M${px + 16} ${py + 60}h108M${px + 16} ${py + 92}h50M${px + 98} ${py + 92}h26M${px + 16} ${py + 224}h70M${px + 40} ${py + 60}v32M${px + 100} ${py + 140}v60" opacity=".55"/>` +
    `<g class="city-tl"><path d="${dd}"/>${P.slice(0, 4)
      .map((q) => `<circle cx="${q[0]}" cy="${q[1]}" r="4.5"/>`)
      .join('')}` +
    (REDUCE
      ? ''
      : `<circle class="city-mv" r="4"><animateMotion dur="7s" repeatCount="indefinite" path="${dd}"/></circle>`) +
    '</g>' +
    `<path class="city-pin" transform="translate(${P[4][0]} ${P[4][1]}) scale(.5)" d="M0 0c-22-26-30-40-30-58a30 30 0 1 1 60 0c0 18-8 32-30 58z"/>`
  );
}

function build(W, H, seed, maxH, full) {
  const r = rng(seed);
  let x = -10,
    d = `M0 ${H - 1}H${W}`,
    out = '',
    hall = null,
    clock = null;
  const lm = full
    ? [
        { t: 'hall', x: W * 0.3 },
        { t: 'clock', x: W * 0.66 },
      ]
    : [];
  if (full) {
    [0.1, 0.5, 0.9].forEach((f, i) => {
      out += phone(W * f - 70, H - 300 - (i === 1 ? 26 : 0));
    });
    [
      [40, 60, 130, 0],
      [60, 200, 150, -80],
      [34, 320, 170, -30],
    ].forEach((c) => {
      out += `<g class="city-cloud" style="--d:${c[2]}s;--dl:${c[3]}s"><path transform="translate(0 ${c[1]})" d="M10 34h86a16 16 0 000-32 22 22 0 00-42-6 16 16 0 00-30 8A15 15 0 0010 34z"/></g>`;
    });
  }
  while (x < W) {
    const w = 50 + r() * 80,
      h = 70 + r() * (maxH - 70),
      tt = r(),
      y = H - h;
    const l = lm.filter((q) => q.x >= x && q.x < x + w + 40)[0];
    if (l) {
      if (l.t === 'hall') {
        hall = x + 80;
        d += `M${x} ${H - 1}V${H - 110}H${x + 160}V${H - 1}M${x - 8} ${H - 110}L${x + 80} ${H - 160}L${x + 168} ${H - 110}`;
        for (let c = 14; c < 160; c += 22) d += `M${x + c} ${H - 100}V${H - 1}`;
        x += 180;
      } else {
        clock = x + 32;
        d += `M${x} ${H - 1}V${H - 250}L${x + 32} ${H - 310}L${x + 64} ${H - 250}V${H - 1}M${x + 48} ${H - 210}a16 16 0 1 0-32 0 16 16 0 1 0 32 0M${x + 32} ${H - 210}v-10M${x + 32} ${H - 210}l8 4M${x + 18} ${H - 150}h8v14h-8zM${x + 38} ${H - 150}h8v14h-8z`;
        x += 84;
      }
      lm.splice(lm.indexOf(l), 1);
      continue;
    }
    d += `M${x} ${H - 1}V${y}h${w}V${H - 1}`;
    if (tt > 0.7) d += `M${x + w / 2} ${y}v-${14 + r() * 18}`;
    else if (tt > 0.4) d += `M${x + 10} ${y}v-${22 + r() * 24}h${w - 20}v${22 + r() * 24}`;
    for (let yy = y + 14; yy < H - 26; yy += 24)
      for (let xx = x + 10; xx < x + w - 16; xx += 18) d += `M${xx} ${yy}h8v12h-8z`;
    x += w + 6 + r() * 14;
    if (r() < 0.4) {
      d += `M${x} ${H - 1}v-26M${x - 12} ${H - 38}a12 12 0 1 0 24 0 12 12 0 1 0-24 0`;
      x += 26;
    }
  }
  return { ln: `${out}<path d="${d}"/>`, hall, clock };
}

const SCENE = build(1600, 360, 11, 240, true);
const FOOT = build(1600, 200, 5, 150, false);
const SLOTS = [160, SCENE.hall || 520, 800, SCENE.clock || 1090, 1440];

/** Spread up to five collection points across the five station slots. */
function stationsFor(stops) {
  const list = (stops || []).filter((s) => s && s.name);
  if (!list.length) return [];
  const n = Math.min(5, list.length);
  return Array.from({ length: n }, (_, k) => ({
    x: SLOTS[n === 1 ? 2 : Math.round((k * 4) / (n - 1))],
    name: list[n === list.length ? k : Math.round((k * (list.length - 1)) / (n - 1))].name,
  }));
}

export function CityScene({ stops, busNo, code }) {
  const st = useMemo(() => stationsFor(stops), [stops]);
  const sig = st.map((s) => s.name).join('|');
  const wrap = useRef(null),
    bus = useRef(null),
    tag = useRef(null),
    t1 = useRef(null),
    t2 = useRef(null);
  const live = useRef({ st, busNo, reset: false });
  live.current.st = st;
  live.current.busNo = busNo;
  useEffect(() => {
    live.current.reset = true;
  }, [sig]);

  useEffect(() => {
    const g = bus.current,
      tg = tag.current,
      a = t1.current,
      b = t2.current;
    if (!g || !tg) return undefined;
    let c = -140,
      v = 0,
      i = 0,
      dwell = 0,
      last = 0,
      vis = true,
      raf = 0;
    const place = (tm) =>
      g.setAttribute('transform', `translate(${c - 117} ${308 + (v > 8 ? Math.sin(tm * 18) * 0.8 : 0)}) scale(.9)`);
    const show = (k) => {
      const { st: S, busNo: n } = live.current;
      a.textContent = S[k].name;
      b.textContent = n ? t('Bus {n} · boarding now', { n }) : t('Boarding now');
      tg.setAttribute('transform', `translate(${S[k].x} 252)`);
      tg.classList.add('on');
    };
    if (REDUCE) {
      const S = live.current.st;
      if (S.length) {
        c = S[Math.floor(S.length / 2)].x;
        show(Math.floor(S.length / 2));
      } else c = 800;
      place(0);
      return undefined;
    }
    const io =
      'IntersectionObserver' in window
        ? new IntersectionObserver((e) => {
            vis = e[0].isIntersecting;
          })
        : null;
    if (io && wrap.current) io.observe(wrap.current);
    const frame = (ms) => {
      const dt = Math.min(0.05, (ms - last) / 1000);
      last = ms;
      const S = live.current.st;
      if (live.current.reset) {
        live.current.reset = false;
        c = -140;
        v = 0;
        i = 0;
        dwell = 0;
        tg.classList.remove('on');
      }
      if (vis) {
        if (dwell > 0) {
          dwell -= dt;
          v = 0;
          if (dwell <= 0) tg.classList.remove('on');
        } else {
          const tgt = i < S.length ? S[i].x : 1800,
            dist = tgt - c;
          const want = Math.min(130, Math.sqrt(2 * 60 * Math.max(0, dist)) + 6);
          v = Math.min(want, v + 80 * dt);
          c += v * dt;
          if (i < S.length && c >= tgt - 1.5) {
            c = tgt;
            v = 0;
            dwell = 2.8;
            show(i);
            i++;
          } else if (i >= S.length && c >= 1800) {
            c = -140;
            i = 0;
            v = 0;
          }
        }
        place(ms / 1000);
        g.classList.toggle('stopped', dwell > 0);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      if (io) io.disconnect();
    };
  }, []);

  return (
    <div className="city" ref={wrap} aria-hidden="true">
      <svg className="city-svg" viewBox="0 0 1600 420" preserveAspectRatio="xMidYMax slice" focusable="false">
        <g className="city-ln" dangerouslySetInnerHTML={{ __html: SCENE.ln }} />
        <rect className="city-rd" x="0" y="360" width="1600" height="60" />
        <g className="city-tl">
          <path className="city-rt" d="M0 384H1600" />
          {st.map((s) => (
            <circle key={s.name} cx={s.x} cy="384" r="8" />
          ))}
        </g>
        {st.map((s) => (
          <text key={s.name} className="city-stn" x={s.x} y="414" textAnchor="middle">
            {s.name}
          </text>
        ))}
        <g ref={bus} className="city-bus" transform="translate(-300 308) scale(.9)">
          <ellipse cx="130" cy="106" rx="120" ry="4" fill="#000" opacity=".16" />
          <rect x="6" y="14" width="244" height="74" rx="16" fill="var(--brand)" />
          <path d="M6 62h244v10a16 16 0 01-16 16H22A16 16 0 016 72z" fill="#0F1B2D" opacity=".85" />
          <rect x="6" y="56" width="244" height="4" fill="#8DB4F8" />
          {[0, 1, 2, 3, 4].map((k) => (
            <rect key={k} x={22 + k * 36} y="26" width="29" height="26" rx="5" fill="#CFE0FB" />
          ))}
          <path d="M214 26h22a10 10 0 0110 10v16h-32z" fill="#CFE0FB" />
          <rect x="200" y="16" width="36" height="8" rx="3" fill="#0F1B2D" />
          <text
            x="218"
            y="22.5"
            fontSize="7"
            fontWeight="700"
            fill="#8DB4F8"
            textAnchor="middle"
            fontFamily="IBM Plex Mono, monospace"
          >
            {code || 'R1'}
          </text>
          <rect x="244" y="66" width="8" height="8" rx="3" fill="#FFE9A8" />
          {[58, 196].map((cx) => (
            <g key={cx}>
              <circle cx={cx} cy="88" r="19" fill="var(--canvas)" />
              <circle cx={cx} cy="88" r="16" fill="#0F1B2D" stroke="#8DB4F8" strokeWidth="2" />
              <g className="city-spin">
                <circle cx={cx} cy="88" r="7" fill="#8DB4F8" />
                <path d={`M${cx - 5} 88h10M${cx} 83v10`} stroke="#0F1B2D" strokeWidth="2" />
              </g>
            </g>
          ))}
        </g>
        <g ref={tag} className="city-tag">
          <rect x="-96" y="0" width="192" height="42" rx="10" />
          <path d="M-7 42L0 51L7 42z" />
          <text ref={t1} className="t1" x="0" y="18" textAnchor="middle" />
          <text ref={t2} className="t2" x="0" y="34" textAnchor="middle" />
        </g>
      </svg>
    </div>
  );
}

/** The same skyline as a thin strip above the footer. */
export function FootSky() {
  return (
    <div className="city-foot" aria-hidden="true">
      <svg className="city-svg" viewBox="0 0 1600 200" preserveAspectRatio="xMidYMax slice" focusable="false">
        <g className="city-ln" dangerouslySetInnerHTML={{ __html: FOOT.ln }} />
      </svg>
    </div>
  );
}
