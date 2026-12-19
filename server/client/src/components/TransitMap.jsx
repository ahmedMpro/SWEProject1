import { useMemo, useState } from 'react';
import { routeColors, ago } from '../format';
import { t as tx } from '../i18n';
import GoogleTransitMap, { GOOGLE_KEY } from './GoogleTransitMap';
import OsmTransitMap from './OsmTransitMap';
import { clusterPoints, fanOut, placeLabels } from './mapCluster';
import { tilesFor, tileUrl } from './mapTiles';

const PAD = 56;
const CLUSTER_R = 22; // buses closer than this (map units) share one numbered marker; tap it to spread them out

/**
 * Dependency-free SVG map. Projects lat/lng to the viewport; draws route links (straight between
 * collection points, labelled as such), collection points, the campus and live buses.
 * props: campus, routes[{id,code,stops[]}], trips[{id,bus,route,position,status}], selectedTripId, highlightStopId, userLoc
 */
export default function TransitMap(props) {
  // Use Google Maps only when a key is configured. Otherwise use the free Leaflet/OpenStreetMap map.
  return GOOGLE_KEY ? <GoogleTransitMap {...props} /> : <OsmTransitMap {...props} />;
}

function SvgTransitMap({
  campus,
  routes = [],
  trips = [],
  selectedTripId,
  highlightStopId,
  onSelectTrip,
  onSelectStop,
  userLoc,
  routeFilter,
  height,
  selectedRouteId,
  wide,
  insetRight = 0,
  size,
}) {
  const W = size ? size[0] : wide ? 930 : 760,
    H = size ? size[1] : wide ? 600 : 520;
  const [spread, setSpread] = useState(null); // key (smallest trip id) of the bus cluster the user opened
  const colorOf = useMemo(() => routeColors(routes), [routes]);

  const shown = routes
    .filter((r) => (routeFilter ? r.id === routeFilter : r.active !== 0))
    .sort((a, b) => (a.id === selectedRouteId) - (b.id === selectedRouteId));
  const pts = [];
  if (campus) pts.push(campus);
  shown.forEach((r) => r.stops.forEach((s) => pts.push(s)));
  trips.forEach((t) => t.position && pts.push(t.position));
  if (userLoc) pts.push(userLoc);
  if (!pts.length) return <div className="empty">{tx('No map data yet.')}</div>;

  const lats = pts.map((p) => p.lat),
    lngs = pts.map((p) => p.lng);
  const minLat = Math.min(...lats),
    maxLat = Math.max(...lats),
    minLng = Math.min(...lngs),
    maxLng = Math.max(...lngs);
  const midLat = (minLat + maxLat) / 2;
  const kx = Math.cos((midLat * Math.PI) / 180);
  const spanX = Math.max((maxLng - minLng) * kx, 1e-4),
    spanY = Math.max(maxLat - minLat, 1e-4);
  const availW = W - PAD * 2 - insetRight;
  const scale = Math.min(availW / spanX, (H - PAD * 2) / spanY);
  const offX = PAD + (availW - spanX * scale) / 2,
    offY = (H - spanY * scale) / 2;
  const X = (lng) => offX + (lng - minLng) * kx * scale;
  const Y = (lat) => H - (offY + (lat - minLat) * scale);
  // Real street map: the tiles that cover everything the viewBox shows, placed with the same projection as the routes and buses.
  const lngAt = (x) => minLng + (x - offX) / (kx * scale);
  const latAt = (y) => minLat + (H - y - offY) / scale;
  const tiles = tilesFor({ minLng: lngAt(0), maxLng: lngAt(W), minLat: latAt(H), maxLat: latAt(0) }, kx * scale);

  const ink = 'var(--ink)',
    navy = 'var(--navy)',
    halo = 'var(--map-bg)',
    road = 'var(--road)',
    card = 'var(--white)';
  const withPos = trips.filter((t) => t.position);
  const parked = (t) =>
    campus && Math.hypot((t.position.lat - campus.lat) * 111000, (t.position.lng - campus.lng) * 96000) < 60;
  const drawn = withPos.filter((t) => !parked(t) || t.id === selectedTripId);
  const hiddenParked = withPos.length - drawn.length;
  const onSel = (t) => !selectedRouteId || t.route?.id === selectedRouteId;
  const pressKey = (fn) => (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fn();
    }
  };

  // Buses on top of each other become one numbered marker (the selected bus is always drawn on its own, so it never hides in a cluster).
  const loose = drawn
    .filter((t) => t.id !== selectedTripId)
    .map((t) => ({ id: t.id, x: X(t.position.lng), y: Y(t.position.lat), trip: t }));
  const clusters = clusterPoints(loose, CLUSTER_R);
  const single = clusters.filter((c) => c.items.length === 1 || c.key === spread);
  const grouped = clusters.filter((c) => c.items.length > 1 && c.key !== spread);
  const opened = clusters.find((c) => c.items.length > 1 && c.key === spread);
  const fan = opened ? new Map(fanOut(opened).map((p) => [p.id, p])) : new Map();
  const markers = [
    ...drawn
      .filter((t) => t.id === selectedTripId)
      .map((t) => ({ trip: t, x: X(t.position.lng), y: Y(t.position.lat) })),
    ...single.flatMap((c) =>
      c.items.map((i) => ({ trip: i.trip, x: fan.get(i.id)?.x ?? i.x, y: fan.get(i.id)?.y ?? i.y })),
    ),
  ];

  // Collection-point names that would print on top of each other are left out (the point stays, with its accessible name); the chosen stop wins.
  const labelOk = placeLabels(
    shown.flatMap((r) =>
      selectedRouteId && r.id !== selectedRouteId
        ? []
        : r.stops.map((s) => ({
            key: s.id,
            x: X(s.lng),
            y: Y(s.lat),
            text: s.name,
            priority: s.id === highlightStopId ? 2 : 0,
          })),
    ),
    campus ? [{ x: X(campus.lng) - 40, y: Y(campus.lat) - 16, w: 80, h: 50 }] : [],
  );
  const labelled = new Set();

  const busLabel = (t, sel) => {
    const p = t.position;
    return [
      tx('Bus {n}', { n: t.bus.number }),
      t.route?.name,
      p.fresh ? null : tx('GPS silent'),
      tx('updated {when}', { when: ago(p.age_sec) }),
      p.source === 'demo' ? tx('simulated') : null,
      sel ? tx('selected') : null,
    ]
      .filter(Boolean)
      .join(', ');
  };
  const busMarker = (t, x, y) => {
    // a parked bus that is selected is drawn beside the campus icon; the rest are counted in the badge above
    const dx = parked(t) ? 34 : 0;
    const sel = t.id === selectedTripId;
    const fresh = t.position.fresh;
    const c = fresh ? colorOf[t.route?.id] || '#2B63D9' : '#8A97AB';
    const act = onSelectTrip
      ? {
          tabIndex: 0,
          role: 'button',
          'aria-pressed': sel,
          onClick: () => onSelectTrip(t),
          onKeyDown: pressKey(() => onSelectTrip(t)),
        }
      : {};
    return (
      <g
        key={t.id}
        className="map-bus"
        style={{ transform: `translate(${x + dx}px, ${y}px)`, cursor: onSelectTrip ? 'pointer' : 'default' }}
        aria-label={busLabel(t, sel)}
        {...act}
      >
        <title>{`${tx('Bus {n}', { n: t.bus.number })} · ${t.route?.name}${fresh ? '' : ` · ${tx('GPS silent')}`}`}</title>
        {sel && <circle className="bk-sel" r="26" fill="none" stroke="#2B63D9" strokeWidth="3" />}
        <circle
          className="bk-ring"
          r={sel ? 18 : 15}
          fill={card}
          stroke={c}
          strokeWidth="3.5"
          strokeDasharray={t.position.source === 'demo' ? '4 3' : undefined}
        />
        <g
          transform={`translate(${sel ? -9 : -7.5} ${sel ? -9 : -7.5}) scale(${sel ? 0.75 : 0.625})`}
          style={{ color: c }}
        >
          <path
            d="M5 17V8a3 3 0 013-3h8a3 3 0 013 3v9M5 13h14M8 20v-3M16 20v-3"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
        {onSel(t) && (
          <text
            y={sel ? 32 : 29}
            textAnchor="middle"
            fontSize="11"
            fontWeight="700"
            fill={ink}
            stroke={halo}
            strokeWidth="3"
            paintOrder="stroke"
            fontFamily="IBM Plex Mono, monospace"
          >
            {t.bus.number}
          </text>
        )}
      </g>
    );
  };
  return (
    <div className="map-wrap">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio={wide ? 'xMidYMid slice' : undefined}
        role="group"
        aria-label={tx(
          'Map of routes, collection points and buses. Lines join collection points in order and are not road geometry.',
        )}
        style={height ? { height } : undefined}
      >
        <rect width={W} height={H} fill={halo} />
        <g aria-hidden="true">
          <g transform={`rotate(-14 ${W / 2} ${H / 2})`} stroke={road} strokeWidth="1.4" fill="none" opacity=".8">
            {Array.from({ length: 40 }, (_, i) => (
              <path key={`v${i}`} d={`M${-400 + i * 54} -500V1400`} />
            ))}
            {Array.from({ length: 40 }, (_, i) => (
              <path key={`h${i}`} d={`M-500 ${-400 + i * 48}H1500`} />
            ))}
          </g>
          <g stroke={road} strokeWidth="3" fill="none" strokeLinecap="round">
            <path d={`M-20 ${H * 0.55}C${W * 0.25} ${H * 0.5} ${W * 0.5} ${H * 0.68} ${W + 20} ${H * 0.6}`} />
            <path d={`M${W * 0.36} -20C${W * 0.4} ${H * 0.3} ${W * 0.32} ${H * 0.6} ${W * 0.42} ${H + 20}`} />
          </g>
          <path d={`M${W * 0.14} ${H * 0.6}q40-34 92-18t40 52q-30 36-86 28t-46-62z`} fill="var(--water)" />
          <path d={`M${W * 0.72} ${H * 0.78}q50-30 96 4t-4 66q-56 10-90-20t-2-50z`} fill="var(--water)" />
        </g>
        <g className="map-tiles" aria-hidden="true">
          {tiles.map((tl) => (
            <image
              key={`${tl.z}/${tl.x}/${tl.y}`}
              href={tileUrl(tl)}
              x={X(tl.lngW)}
              y={Y(tl.latN)}
              width={X(tl.lngE) - X(tl.lngW) + 0.6}
              height={Y(tl.latS) - Y(tl.latN) + 0.6}
              preserveAspectRatio="none"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
            />
          ))}
        </g>
        {shown.map((r) => {
          const line = [campus, ...r.stops, campus]
            .filter(Boolean)
            .map((p) => `${X(p.lng)},${Y(p.lat)}`)
            .join(' ');
          const dim = selectedRouteId
            ? r.id !== selectedRouteId
            : selectedTripId && !trips.find((t) => t.id === selectedTripId && t.route?.id === r.id);
          return (
            <g key={r.id} opacity={dim ? 0.3 : 1}>
              <polyline
                points={line}
                fill="none"
                stroke={road}
                strokeWidth={dim ? 7 : 10}
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity=".92"
              />
              <polyline
                points={line}
                fill="none"
                stroke={colorOf[r.id]}
                strokeWidth={dim ? 3 : 5}
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={dim ? '2 7' : undefined}
              />
            </g>
          );
        })}
        {shown.flatMap((r) =>
          r.stops.map((s, i) => {
            const hi = s.id === highlightStopId;
            const act = onSelectStop
              ? {
                  tabIndex: 0,
                  role: 'button',
                  'aria-pressed': hi,
                  onClick: () => onSelectStop(s, r),
                  onKeyDown: pressKey(() => onSelectStop(s, r)),
                }
              : {};
            const showLabel =
              (!selectedRouteId || r.id === selectedRouteId) &&
              labelOk.has(s.id) &&
              !labelled.has(s.id) &&
              labelled.add(s.id);
            return (
              <g
                key={`${r.id}-${s.id}`}
                className="map-stop"
                data-route={r.id}
                data-first={i === 0 ? '1' : undefined}
                transform={`translate(${X(s.lng)},${Y(s.lat)})`}
                style={{ cursor: onSelectStop ? 'pointer' : 'default' }}
                aria-label={tx('Collection point {name}, {route}, stop {n}', { name: s.name, route: r.name, n: i + 1 })}
                {...act}
              >
                <title>{tx('{name} · {route} · stop {n}', { name: s.name, route: r.name, n: i + 1 })}</title>
                <circle r="16" fill="transparent" />
                <circle
                  className="ring"
                  r={hi ? 10.5 : 7}
                  fill={hi ? '#8DB4F8' : card}
                  stroke={hi ? ink : colorOf[r.id]}
                  strokeWidth={hi ? 4 : 3}
                />
                {showLabel && (
                  <text
                    y={-14}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="700"
                    fill={ink}
                    stroke={halo}
                    strokeWidth="3"
                    paintOrder="stroke"
                    strokeLinejoin="round"
                  >
                    {s.name}
                  </text>
                )}
              </g>
            );
          }),
        )}
        {campus && (
          <g transform={`translate(${X(campus.lng)},${Y(campus.lat)})`}>
            <title>{campus.name}</title>
            <rect x="-14" y="-14" width="28" height="28" rx="8" fill={navy} />
            <path
              d="M-7 4v-8l7-4 7 4v8M-3 4V0h6v4"
              stroke="#fff"
              strokeWidth="1.8"
              fill="none"
              strokeLinejoin="round"
            />
            <text
              y="30"
              textAnchor="middle"
              fontSize="12"
              fontWeight="800"
              fill={ink}
              stroke={halo}
              strokeWidth="3"
              paintOrder="stroke"
              strokeLinejoin="round"
            >
              {campus.name}
            </text>
          </g>
        )}
        {userLoc && (
          <g transform={`translate(${X(userLoc.lng)},${Y(userLoc.lat)})`}>
            <title>{tx('You are here')}</title>
            <circle r="16" fill="#2B63D9" opacity=".2" />
            <circle r="7" fill="#2B63D9" stroke="#fff" strokeWidth="3" />
          </g>
        )}
        {campus && hiddenParked > 0 && (
          <g transform={`translate(${X(campus.lng) + 24},${Y(campus.lat) + 12})`} aria-hidden="true">
            <rect width="150" height="22" rx="11" fill={card} stroke="var(--border)" />
            <circle cx="12" cy="11" r="4" fill="#8A97AB" />
            <text x="23" y="15" fontSize="10.5" fontWeight="700" fill={ink}>
              {tx('Parked at campus · {n}', { n: hiddenParked })}
            </text>
          </g>
        )}
        {opened && (
          <g
            key="cluster-open"
            className="map-cluster"
            role="button"
            tabIndex={0}
            aria-expanded="true"
            style={{ transform: `translate(${opened.x}px, ${opened.y}px)`, cursor: 'pointer' }}
            aria-label={tx('Put these {n} buses back together', { n: opened.items.length })}
            onClick={() => setSpread(null)}
            onKeyDown={pressKey(() => setSpread(null))}
          >
            <title>{tx('Put these {n} buses back together', { n: opened.items.length })}</title>
            <circle r="9" fill={card} stroke={ink} strokeWidth="2.5" />
            <path d="M-4 -4L4 4M4 -4L-4 4" stroke={ink} strokeWidth="2" strokeLinecap="round" />
          </g>
        )}
        {markers.map((m) => busMarker(m.trip, m.x, m.y))}
        {grouped.map((c) => {
          const list = c.items.map((i) => i.trip.bus.number).join(', ');
          return (
            <g
              key={`cluster-${c.key}`}
              className="map-cluster"
              role="button"
              tabIndex={0}
              aria-expanded="false"
              style={{ transform: `translate(${c.x}px, ${c.y}px)`, cursor: 'pointer' }}
              aria-label={tx('{n} buses close together: {list}. Press to show them separately.', {
                n: c.items.length,
                list,
              })}
              onClick={() => setSpread(c.key)}
              onKeyDown={pressKey(() => setSpread(c.key))}
            >
              <title>
                {tx('{n} buses close together: {list}. Press to show them separately.', { n: c.items.length, list })}
              </title>
              <circle r="19" fill={card} stroke={ink} strokeWidth="3.5" />
              <text textAnchor="middle" dominantBaseline="central" fontSize="14" fontWeight="800" fill={ink}>
                {c.items.length}
              </text>
            </g>
          );
        })}
      </svg>
      <ul className="sr-only" aria-label={tx('Buses on the map')}>
        {withPos.map((t) => (
          <li key={t.id}>{busLabel(t, t.id === selectedTripId)}</li>
        ))}
      </ul>
      {tiles.length > 0 && (
        <div className="map-attrib">
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
            © OpenStreetMap
          </a>
        </div>
      )}
      <div className="legend">
        {shown.map((r) => (
          <span key={r.id}>
            <i style={{ background: colorOf[r.id] }} />
            {r.code} {r.name}
          </span>
        ))}
      </div>
      <div className="map-note">
        {tx(
          'Lines join collection points in order and are not road geometry. Bus markers show the last received position; grey means GPS is silent.',
        )}
      </div>
    </div>
  );
}
