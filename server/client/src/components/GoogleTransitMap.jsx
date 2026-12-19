import { useEffect, useMemo, useRef, useState } from 'react';
import { routeColors } from '../format';
import { t as tx, getLang } from '../i18n';

export const GOOGLE_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;

// Palette taken from styles.css so the Google map matches the site.
const INK = '#0F1B2D',
  BRAND = '#2B63D9',
  WATER = '#BCD3F4',
  LAND = '#E6EBF2',
  MUTED = '#8A97AB';
const MAP_STYLE = [
  { elementType: 'geometry', stylers: [{ color: LAND }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#33415A' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: LAND }, { weight: 3 }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ visibility: 'on' }, { color: '#D8E4F2' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#D3DCE8' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#FFFFFF' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#D3DCE8' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#FFFFFF' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#4A586D' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: WATER }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: INK }] },
];

let loader;
function loadGoogle() {
  if (window.google?.maps) return Promise.resolve(window.google.maps);
  if (!loader) {
    loader = new Promise((resolve, reject) => {
      window.__gmapsReady = () => resolve(window.google.maps);
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${GOOGLE_KEY}&v=weekly&language=${getLang()}&callback=__gmapsReady`;
      s.async = true;
      s.onerror = () => {
        loader = null;
        reject(new Error(tx('Google Maps failed to load')));
      };
      document.head.appendChild(s);
    });
  }
  return loader;
}

const campusIcon = (maps) => ({
  url:
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="-16 -16 32 32"><rect x="-14" y="-14" width="28" height="28" rx="8" fill="${INK}"/><path d="M-7 4v-8l7-4 7 4v8M-3 4V0h6v4" stroke="#fff" stroke-width="1.8" fill="none" stroke-linejoin="round"/></svg>`,
    ),
  scaledSize: new maps.Size(32, 32),
  anchor: new maps.Point(16, 16),
});

/** Google Maps version of TransitMap. Same props, styled with the site palette. */
export default function GoogleTransitMap({
  campus,
  routes = [],
  trips = [],
  selectedTripId,
  highlightStopId,
  onSelectTrip,
  onSelectStop,
  userLoc,
  routeFilter,
  selectedRouteId,
  height,
}) {
  const el = useRef(null);
  const mapRef = useRef(null);
  const overlays = useRef([]);
  const fitKey = useRef('');
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState(null);

  const colorOf = useMemo(() => routeColors(routes), [routes]);
  const shown = useMemo(
    () => routes.filter((r) => (routeFilter ? r.id === routeFilter : r.active !== 0)),
    [routes, routeFilter],
  );

  useEffect(() => {
    let dead = false;
    loadGoogle()
      .then((maps) => {
        if (dead || !el.current) return;
        mapRef.current = new maps.Map(el.current, {
          center: campus ? { lat: campus.lat, lng: campus.lng } : { lat: 0, lng: 0 },
          zoom: 15,
          styles: MAP_STYLE,
          disableDefaultUI: true,
          zoomControl: true,
          clickableIcons: false,
          gestureHandling: 'cooperative',
        });
        setReady(true);
      })
      .catch((e) => !dead && setErr(e.message));
    return () => {
      dead = true;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ready) return;
    const maps = window.google.maps,
      map = mapRef.current;
    overlays.current.forEach((o) => o.setMap(null));
    overlays.current = [];
    const add = (o) => {
      overlays.current.push(o);
      return o;
    };
    const bounds = new maps.LatLngBounds();
    const ll = (p) => ({ lat: p.lat, lng: p.lng });

    shown.forEach((r) => {
      const path = [campus, ...r.stops, campus].filter(Boolean).map(ll);
      const dim = selectedRouteId
        ? r.id !== selectedRouteId
        : selectedTripId && !trips.find((t) => t.id === selectedTripId && t.route?.id === r.id);
      add(
        new maps.Polyline({
          map,
          path,
          strokeColor: '#fff',
          strokeOpacity: dim ? 0.4 : 0.92,
          strokeWeight: dim ? 7 : 10,
          zIndex: 1,
        }),
      );
      add(
        new maps.Polyline({
          map,
          path,
          strokeColor: colorOf[r.id],
          strokeOpacity: dim ? 0.35 : 1,
          strokeWeight: dim ? 3 : 5,
          zIndex: 2,
        }),
      );
      r.stops.forEach((s, i) => {
        bounds.extend(ll(s));
        const hi = s.id === highlightStopId;
        const m = add(
          new maps.Marker({
            map,
            position: ll(s),
            title: tx('{name} · {route} · stop {n}', { name: s.name, route: r.name, n: i + 1 }),
            zIndex: hi ? 6 : 5,
            icon: {
              path: maps.SymbolPath.CIRCLE,
              scale: hi ? 10 : 7,
              fillColor: hi ? '#8DB4F8' : '#fff',
              fillOpacity: 1,
              strokeColor: hi ? INK : colorOf[r.id],
              strokeWeight: hi ? 4 : 3,
            },
            label: { text: s.name, color: INK, fontSize: '11px', fontWeight: '700', className: 'gmap-label' },
          }),
        );
        if (onSelectStop) m.addListener('click', () => onSelectStop(s, r));
      });
    });

    if (campus) {
      bounds.extend(ll(campus));
      add(new maps.Marker({ map, position: ll(campus), title: campus.name, icon: campusIcon(maps), zIndex: 7 }));
    }
    if (userLoc) {
      bounds.extend(ll(userLoc));
      add(
        new maps.Marker({
          map,
          position: ll(userLoc),
          title: tx('You are here'),
          zIndex: 8,
          icon: {
            path: maps.SymbolPath.CIRCLE,
            scale: 7,
            fillColor: BRAND,
            fillOpacity: 1,
            strokeColor: '#fff',
            strokeWeight: 3,
          },
        }),
      );
    }
    trips
      .filter((t) => t.position)
      .forEach((t) => {
        bounds.extend(ll(t.position));
        const sel = t.id === selectedTripId,
          fresh = t.position.fresh;
        const c = fresh ? colorOf[t.route?.id] || BRAND : MUTED;
        const m = add(
          new maps.Marker({
            map,
            position: ll(t.position),
            title: `${tx('Bus {n}', { n: t.bus.number })} · ${t.route?.name}${fresh ? '' : ` · ${tx('GPS silent')}`}`,
            zIndex: sel ? 10 : 9,
            icon: {
              path: maps.SymbolPath.CIRCLE,
              scale: sel ? 14 : 12,
              fillColor: '#fff',
              fillOpacity: 1,
              strokeColor: c,
              strokeWeight: 4,
            },
            label: {
              text: String(t.bus.number),
              color: INK,
              fontSize: '10px',
              fontWeight: '700',
              fontFamily: 'IBM Plex Mono, monospace',
            },
          }),
        );
        if (onSelectTrip) m.addListener('click', () => onSelectTrip(t));
      });

    // refit only when the set of routes/campus changes, not on every live bus update
    const key = `${campus?.lat},${campus?.lng}|${shown.map((r) => r.id).join()}`;
    if (key !== fitKey.current && !bounds.isEmpty()) {
      fitKey.current = key;
      map.fitBounds(bounds, 56);
    }
  }, [
    ready,
    campus,
    shown,
    trips,
    selectedTripId,
    selectedRouteId,
    highlightStopId,
    userLoc,
    colorOf,
    onSelectTrip,
    onSelectStop,
  ]);

  if (err)
    return (
      <div className="empty">
        {err}. {tx('Check VITE_GOOGLE_MAPS_API_KEY.')}
      </div>
    );
  return (
    <div className="map-wrap">
      <div ref={el} style={{ width: '100%', height: height || 520 }} />
      <div className="legend">
        {shown.map((r) => (
          <span key={r.id}>
            <i style={{ background: colorOf[r.id] }} />
            {r.code} {r.name}
          </span>
        ))}
      </div>
    </div>
  );
}
