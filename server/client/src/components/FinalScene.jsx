/** Closing call-to-action backdrop: the skyline along the bottom of the navy card with a bus driving past. */
import { seededRandom as rng } from './seededRandom';

const SKYLINE = (() => {
  const r = rng(9),
    W = 1600,
    H = 200;
  let d = `M0 ${H - 31}H${W}`,
    x = -10;
  while (x < W) {
    const w = 50 + r() * 80,
      h = 40 + r() * 100,
      y = H - 32 - h,
      tt = r();
    d += `M${x} ${H - 32}V${y}h${w}V${H - 32}`;
    if (tt > 0.7) d += `M${x + w / 2} ${y}v-${10 + r() * 14}`;
    for (let yy = y + 12; yy < H - 52; yy += 22)
      for (let xx = x + 10; xx < x + w - 16; xx += 18) d += `M${xx} ${yy}h8v11h-8z`;
    x += w + 6 + r() * 14;
    if (r() < 0.35) {
      d += `M${x} ${H - 32}v-22M${x - 10} ${H - 54}a10 10 0 1 0 20 0 10 10 0 1 0-20 0`;
      x += 24;
    }
  }
  return d;
})();

export default function FinalScene() {
  return (
    <div className="fin-scene" aria-hidden="true">
      <svg viewBox="0 0 1600 200" preserveAspectRatio="xMidYMax slice" focusable="false">
        <path className="fin-ln" d={SKYLINE} />
        <rect className="fin-rd" x="0" y="168" width="1600" height="32" />
        <path className="fin-rl" d="M0 184H1600" />
      </svg>
      <div className="fin-bus">
        <svg viewBox="0 0 260 110" focusable="false">
          <rect x="6" y="14" width="244" height="74" rx="16" fill="#2B63D9" />
          <path d="M6 62h244v10a16 16 0 01-16 16H22A16 16 0 016 72z" fill="#0a1322" opacity=".85" />
          <rect x="6" y="56" width="244" height="4" fill="#8DB4F8" />
          {[0, 1, 2, 3, 4].map((i) => (
            <rect key={i} x={22 + i * 36} y="26" width="29" height="26" rx="5" fill="#CFE0FB" />
          ))}
          <path d="M214 26h22a10 10 0 0110 10v16h-32z" fill="#CFE0FB" />
          <rect x="244" y="66" width="8" height="8" rx="3" fill="#FFE9A8" />
          {[58, 196].map((cx) => (
            <g key={cx}>
              <circle cx={cx} cy="88" r="16" fill="#0a1322" stroke="#8DB4F8" strokeWidth="2" />
              <circle cx={cx} cy="88" r="6" fill="#8DB4F8" />
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}
