import { useEffect, useMemo, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { routeColors } from '../format';
import { t as tx } from '../i18n';

/** A bus marker in its route's blue shade with the route code underneath, so each route has its own bus icon.
 *  A bus with no recent GPS fades out but keeps its route tag. */
const busIcon = (code, color, heading = 0, selected = false, fresh = true) =>
  L.divIcon({
    className: 'leaflet-live-bus',
    html: `<div style="position:relative;width:64px;height:56px;opacity:${fresh ? 1 : 0.5};display:flex;flex-direction:column;align-items:center">
    <div style="width:${selected ? 40 : 34}px;height:${selected ? 40 : 34}px;box-sizing:border-box;border-radius:50%;background:${color};border:3px solid #fff;box-shadow:0 3px 10px rgba(15,27,45,.35)${selected ? ',0 0 0 3px #0F1B2D' : ''};display:grid;place-items:center">
      <svg width="20" height="20" viewBox="0 0 24 24" style="transform:rotate(${Number(heading) || 0}deg);color:#fff" aria-hidden="true">
        <rect x="5" y="2.5" rx="3" width="14" height="18" fill="none" stroke="currentColor" stroke-width="2"/>
        <path d="M7 14h10M8 17.5h2M14 17.5h2M8 8h8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
      </svg>
    </div>
    <span style="margin-top:3px;padding:1px 6px;border-radius:9px;background:${color};color:#fff;font:700 10px/14px system-ui,sans-serif;white-space:nowrap;box-shadow:0 1px 4px rgba(15,27,45,.3)">${code}</span>
  </div>`,
    iconSize: [64, 56],
    iconAnchor: [32, 19],
    popupAnchor: [0, -20],
  });

const stopIcon = (highlight, color) =>
  L.divIcon({
    className: 'leaflet-stop-marker',
    html: `<div style="width:${highlight ? 22 : 18}px;height:${highlight ? 22 : 18}px;border-radius:50%;background:#fff;border:${highlight ? 5 : 3}px solid ${highlight ? '#8DB4F8' : color};box-shadow:0 2px 8px rgba(15,27,45,.24)"></div>`,
    iconSize: [highlight ? 22 : 18, highlight ? 22 : 18],
    iconAnchor: [highlight ? 11 : 9, highlight ? 11 : 9],
  });

export default function OsmTransitMap({
  campus,
  routes = [],
  trips = [],
  selectedTripId,
  highlightStopId,
  onSelectTrip,
  onSelectStop,
  userLoc,
  routeFilter,
  height = 520,
  selectedRouteId,
}) {
  const node = useRef(null);
  const map = useRef(null);
  const busMarkers = useRef(new Map());
  const detailMarkers = useRef([]);
  const routeLayers = useRef([]);

  const shown = useMemo(
    () => routes.filter((r) => (routeFilter ? r.id === routeFilter : r.active !== 0)),
    [routes, routeFilter],
  );
  const colorOf = useMemo(() => routeColors(shown), [shown]);

  useEffect(() => {
    if (!node.current || map.current) return;
    // No flag icon in the credit line: just "Leaflet | © OpenStreetMap contributors" (the OpenStreetMap credit is required and stays)
    map.current = L.map(node.current, { zoomControl: true, attributionControl: true }).setView(
      campus ? [campus.lat, campus.lng] : [30.0444, 31.2357],
      12,
    );
    map.current.attributionControl.setPrefix(
      '<a href="https://leafletjs.com" title="A JavaScript library for interactive maps">Leaflet</a>',
    );
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map.current);
    return () => {
      map.current?.remove();
      map.current = null;
      // The markers belonged to the map that was just removed (React StrictMode mounts, unmounts and remounts in dev).
      // Keeping them would make the next render think every bus is already drawn, so no bus would ever appear.
      busMarkers.current.clear();
      detailMarkers.current = [];
      routeLayers.current = [];
    };
  }, []);

  useEffect(() => {
    const liveMap = map.current;
    if (!liveMap) return;
    let cancelled = false;
    routeLayers.current.forEach((layer) => layer.remove());
    routeLayers.current = [];
    detailMarkers.current.forEach((marker) => marker.remove());
    detailMarkers.current = [];
    const bounds = [];
    if (campus) bounds.push([campus.lat, campus.lng]);

    shown.forEach((route) => {
      const points = [
        ...(campus ? [[campus.lat, campus.lng]] : []),
        ...(route.stops || []).map((stop) => [stop.lat, stop.lng]),
        ...(campus ? [[campus.lat, campus.lng]] : []),
      ];
      const selected = !selectedRouteId || route.id === selectedRouteId;
      if (points.length > 1) {
        const fallback = L.polyline(points, {
          color: colorOf[route.id] || '#2B63D9',
          weight: selected ? 5 : 3,
          opacity: selected ? 0.55 : 0.25,
          dashArray: '8 8',
        }).addTo(liveMap);
        routeLayers.current.push(fallback);

        const coords = points.map((point) => `${point[1]},${point[0]}`).join(';');
        fetch(`https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson`)
          .then((response) => (response.ok ? response.json() : null))
          .then((data) => {
            if (cancelled || data?.code !== 'Ok' || !data.routes?.[0]?.geometry?.coordinates?.length) return;
            fallback.remove();
            routeLayers.current = routeLayers.current.filter((layer) => layer !== fallback);
            const road = L.polyline(
              data.routes[0].geometry.coordinates.map(([lng, lat]) => [lat, lng]),
              { color: colorOf[route.id] || '#2B63D9', weight: selected ? 5 : 3, opacity: selected ? 1 : 0.35 },
            ).addTo(liveMap);
            routeLayers.current.push(road);
          })
          .catch(() => {});
      }

      (route.stops || []).forEach((stop) => {
        bounds.push([stop.lat, stop.lng]);
        const marker = L.marker([stop.lat, stop.lng], {
          icon: stopIcon(stop.id === highlightStopId, colorOf[route.id]),
        })
          .addTo(liveMap)
          .bindPopup(`<strong>${tx(stop.name)}</strong><br>${route.code} · ${tx(route.name)}`);
        marker.on('click', () => onSelectStop?.(stop, route));
        detailMarkers.current.push(marker);
      });
    });

    if (campus) {
      const marker = L.marker([campus.lat, campus.lng], {
        icon: L.divIcon({
          className: 'leaflet-campus-marker',
          html: '<div style="width:28px;height:28px;border-radius:8px;background:#0F1B2D;color:#fff;display:grid;place-items:center;font-size:15px;font-weight:800;box-shadow:0 2px 8px rgba(15,27,45,.25)">C</div>',
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        }),
      })
        .addTo(liveMap)
        .bindPopup(`<strong>${tx(campus.name)}</strong>`);
      detailMarkers.current.push(marker);
    }
    if (userLoc) {
      bounds.push([userLoc.lat, userLoc.lng]);
      const marker = L.circleMarker([userLoc.lat, userLoc.lng], {
        radius: 7,
        fillColor: '#2B63D9',
        fillOpacity: 1,
        color: '#fff',
        weight: 3,
      })
        .addTo(liveMap)
        .bindPopup(tx('You are here'));
      detailMarkers.current.push(marker);
    }
    if (bounds.length > 1) liveMap.fitBounds(bounds, { padding: [35, 35], maxZoom: 15 });
    return () => {
      cancelled = true;
    };
  }, [campus, shown, selectedRouteId, highlightStopId, onSelectStop, colorOf]);

  useEffect(() => {
    const liveMap = map.current;
    if (!liveMap) return;
    const seen = new Set();
    trips
      .filter((trip) => trip.position)
      .forEach((trip) => {
        const position = trip.position;
        // One marker per bus; fall back to the trip id so buses without an id never share (and fight over) one marker.
        const key = trip.bus?.id ?? trip.id;
        seen.add(key);
        const point = [Number(position.lat), Number(position.lng)];
        let marker = busMarkers.current.get(key);
        if (!marker) {
          marker = L.marker(point, {
            icon: busIcon(
              trip.route?.code || trip.bus.number,
              colorOf[trip.route?.id] || '#2B63D9',
              position.heading,
              trip.id === selectedTripId,
              position.fresh,
            ),
            riseOnHover: true,
          }).addTo(liveMap);
          marker.on('click', () => onSelectTrip?.(trip));
          busMarkers.current.set(key, marker);
        } else {
          if (marker.getLatLng().distanceTo(L.latLng(point)) > 1) {
            const start = marker.getLatLng();
            const started = performance.now();
            const animate = (now) => {
              const elapsed = Math.min(1, (now - started) / 650);
              const eased = 1 - (1 - elapsed) ** 2;
              marker.setLatLng([
                start.lat + (point[0] - start.lat) * eased,
                start.lng + (point[1] - start.lng) * eased,
              ]);
              if (elapsed < 1) requestAnimationFrame(animate);
            };
            requestAnimationFrame(animate);
          }
          marker.setIcon(
            busIcon(
              trip.route?.code || trip.bus.number,
              colorOf[trip.route?.id] || '#2B63D9',
              position.heading,
              trip.id === selectedTripId,
              position.fresh,
            ),
          );
        }
        const speed =
          position.speed_mps == null ? '' : `${tx('Speed')}: ${Math.round(position.speed_mps * 3.6)} km/h<br>`;
        const accuracy =
          position.accuracy_m == null ? '' : `${tx('GPS accuracy')}: ${Math.round(position.accuracy_m)} m<br>`;
        marker.bindPopup(
          `<strong>${tx('Bus {n}', { n: trip.bus.number })}</strong><br>${trip.route?.code || ''} · ${tx(trip.route?.name || '')}<br>${trip.driver?.name ? `${tx('Driver')}: ${tx(trip.driver.name)}<br>` : ''}${speed}${accuracy}${tx(position.fresh ? 'Live GPS' : 'GPS silent')}<br>${tx('updated {when}', { when: `${Math.round(position.age_sec || 0)} s` })}`,
        );
        if (trip.id === selectedTripId)
          liveMap.panInside(point, { paddingTopLeft: [30, 30], paddingBottomRight: [30, 30] });
      });
    busMarkers.current.forEach((marker, busId) => {
      if (!seen.has(busId)) {
        marker.remove();
        busMarkers.current.delete(busId);
      }
    });
  }, [trips, selectedTripId, colorOf, onSelectTrip]);

  if (!campus && shown.every((route) => !route.stops?.length) && trips.every((trip) => !trip.position)) {
    return <div className="empty">{tx('No map data yet.')}</div>;
  }

  return (
    <div className="map-wrap">
      <div
        ref={node}
        style={{
          width: '100%',
          height: typeof height === 'number' ? `${height}px` : height || '520px',
          borderRadius: 16,
          overflow: 'hidden',
          background: '#E6EBF2',
        }}
      />
      <div className="legend">
        {shown.map((route) => (
          <span key={route.id}>
            <i style={{ background: colorOf[route.id] }} />
            {route.code} {tx(route.name)}
          </span>
        ))}
      </div>
      <div className="map-note">
        {tx('Street map by OpenStreetMap. Road routes use OSRM; live markers show the latest accepted GPS fix.')}
      </div>
    </div>
  );
}
