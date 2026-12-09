'use client';

import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { getGeoHashBounds } from '@/lib/geohash';

export interface MapMarkerPoint {
  id: string;
  lat: number;
  lng: number;
  kind: 'victim' | 'sos' | 'responder' | 'aed' | 'obd' | 'self';
  title: string;
  subtitle?: string;
  popupLink?: { href: string; label: string };
}

export interface LiveIncidentMapProps {
  center: { lat: number; lng: number } | null;
  zoom?: number;
  markers: MapMarkerPoint[];
  boundsMarkers?: MapMarkerPoint[];
  geohashCells?: string[];
  radiusCircle?: { lat: number; lng: number; radiusMeters: number } | null;
  routeLine?: Array<[number, number]> | null;
  routeLineDashed?: boolean;
  heightClassName?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getSafeExternalUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function createClinicalMarkerIcon(kind: MapMarkerPoint['kind']): L.DivIcon {
  const palette: Record<MapMarkerPoint['kind'], { bg: string; ring: string; label: string }> = {
    victim: { bg: '#EF4444', ring: 'rgba(239,68,68,0.35)', label: 'SOS' },
    sos: { bg: '#EF4444', ring: 'rgba(239,68,68,0.35)', label: 'SOS' },
    responder: { bg: '#10B981', ring: 'rgba(16,185,129,0.35)', label: 'MD' },
    aed: { bg: '#06B6D4', ring: 'rgba(6,182,212,0.35)', label: 'AED' },
    obd: { bg: '#F59E0B', ring: 'rgba(245,158,11,0.35)', label: 'OBD' },
    self: { bg: '#3B82F6', ring: 'rgba(59,130,246,0.35)', label: 'YOU' },
  };
  const cfg = palette[kind];

  return L.divIcon({
    className: 'pulseguard-map-pin',
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    html: `<div class="${kind === 'sos' ? 'leaflet-sos-pulse' : ''}" style="width:34px;height:34px;border-radius:9999px;background:${cfg.ring};display:flex;align-items:center;justify-content:center;">
      <div style="width:24px;height:24px;border-radius:9999px;background:${cfg.bg};border:2px solid #05080F;color:#fff;font-size:8px;font-weight:800;font-family:monospace;display:flex;align-items:center;justify-content:center;box-shadow:0 0 10px ${cfg.bg};">${cfg.label}</div>
    </div>`,
  });
}

function buildPopupHtml(m: MapMarkerPoint): string {
  const safeHref = m.popupLink ? getSafeExternalUrl(m.popupLink.href) : null;
  return `<div style="font-family:system-ui,sans-serif;min-width:160px;">
          <div style="font-weight:700;font-size:13px;color:#0F172A;">${escapeHtml(m.title)}</div>
          ${m.subtitle ? `<div style="font-size:11px;color:#334155;margin-top:3px;">${escapeHtml(m.subtitle)}</div>` : ''}
          <div style="font-family:monospace;font-size:11px;color:#475569;margin-top:4px;">${m.lat.toFixed(5)}, ${m.lng.toFixed(5)}</div>
          ${
            m.popupLink && safeHref
              ? `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:6px;color:#0369A1;font-size:11px;font-weight:600;">${escapeHtml(m.popupLink.label)}</a>`
              : ''
          }
        </div>`;
}

export default function LiveIncidentMap({
  center,
  zoom = 14,
  markers,
  boundsMarkers,
  geohashCells = [],
  radiusCircle = null,
  routeLine = null,
  routeLineDashed = false,
  heightClassName = 'h-[380px]',
}: LiveIncidentMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const overlayGroupRef = useRef<L.LayerGroup | null>(null);
  const markerGroupRef = useRef<L.LayerGroup | null>(null);
  const markerLayersRef = useRef(
    new Map<string, { marker: L.Marker; kind: MapMarkerPoint['kind']; popupHtml: string }>()
  );
  const lastBoundsKeyRef = useRef<string | null>(null);
  const centerRef = useRef(center);
  const hasCenter = center !== null;

  useEffect(() => {
    centerRef.current = center;
  }, [center]);

  useEffect(() => {
    const container = containerRef.current;
    const initialCenter = centerRef.current;
    if (!container || !initialCenter) return;

    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
    }

    const map = L.map(container, {
      center: [initialCenter.lat, initialCenter.lng],
      zoom,
      zoomControl: true,
      attributionControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const markerLayers = markerLayersRef.current;
    mapRef.current = map;
    overlayGroupRef.current = L.layerGroup().addTo(map);
    markerGroupRef.current = L.layerGroup().addTo(map);
    markerLayers.clear();
    lastBoundsKeyRef.current = null;

    return () => {
      map.remove();
      mapRef.current = null;
      overlayGroupRef.current = null;
      markerGroupRef.current = null;
      markerLayers.clear();
    };
  }, [hasCenter, zoom]);

  // Overlays (GeoHash cells, radius ring, route) live in their own layer group, so
  // redrawing them never touches markers or their open popups. `hasCenter` and `zoom`
  // are listed because the map (and its groups) is rebuilt when they change.
  useEffect(() => {
    const group = overlayGroupRef.current;
    if (!group) return;
    group.clearLayers();

    // Render GeoHash bounding cells
    for (const hash of geohashCells) {
      try {
        const b = getGeoHashBounds(hash);
        L.rectangle(
          [
            [b.minLat, b.minLng],
            [b.maxLat, b.maxLng],
          ],
          {
            color: '#06B6D4',
            weight: 1,
            dashArray: '4 4',
            fillColor: '#06B6D4',
            fillOpacity: 0.08,
          }
        )
          .bindTooltip(`GeoHash: ${hash}`, { sticky: true })
          .addTo(group);
      } catch {
        // skip invalid geohash
      }
    }

    // Render 2km responder radius ring if provided
    if (radiusCircle) {
      L.circle([radiusCircle.lat, radiusCircle.lng], {
        radius: radiusCircle.radiusMeters,
        color: '#10B981',
        weight: 1.5,
        dashArray: '6 4',
        fillColor: '#10B981',
        fillOpacity: 0.05,
      }).addTo(group);
    }

    // Render active dispatch path
    if (routeLine && routeLine.length >= 2) {
      L.polyline(routeLine, {
        color: '#3B82F6',
        weight: 5,
        opacity: 0.9,
        dashArray: routeLineDashed ? '8 8' : undefined,
      }).addTo(group);
    }
  }, [hasCenter, zoom, geohashCells, radiusCircle, routeLine, routeLineDashed]);

  // Markers are diffed by id: moved markers are repositioned and only added/removed
  // ones change, so a popup the user opened survives the periodic data refresh.
  useEffect(() => {
    const group = markerGroupRef.current;
    if (!group) return;
    const existing = markerLayersRef.current;
    const seen = new Set<string>();

    for (const m of markers) {
      if (!Number.isFinite(m.lat) || !Number.isFinite(m.lng)) continue;
      let key = m.id;
      for (let n = 1; seen.has(key); n++) key = `${m.id}#${n}`;
      seen.add(key);

      const popupHtml = buildPopupHtml(m);
      const current = existing.get(key);
      if (current) {
        const position = current.marker.getLatLng();
        if (position.lat !== m.lat || position.lng !== m.lng) {
          current.marker.setLatLng([m.lat, m.lng]);
        }
        if (current.kind !== m.kind) {
          current.marker.setIcon(createClinicalMarkerIcon(m.kind));
          current.kind = m.kind;
        }
        if (current.popupHtml !== popupHtml) {
          current.marker.setPopupContent(popupHtml);
          current.popupHtml = popupHtml;
        }
      } else {
        const marker = L.marker([m.lat, m.lng], {
          icon: createClinicalMarkerIcon(m.kind),
        });
        marker.bindPopup(popupHtml);
        marker.addTo(group);
        existing.set(key, { marker, kind: m.kind, popupHtml });
      }
    }

    for (const [key, entry] of existing) {
      if (!seen.has(key)) {
        entry.marker.remove();
        existing.delete(key);
      }
    }
  }, [hasCenter, zoom, markers]);

  useEffect(() => {
    const map = mapRef.current;
    const centerLat = center?.lat;
    const centerLng = center?.lng;
    if (!map || centerLat === undefined || centerLng === undefined) return;

    const latLngs: Array<[number, number]> = [];
    const boundsSource = boundsMarkers ?? markers;
    const pointKeys = new Set<string>();
    for (const marker of boundsSource) {
      if (Number.isFinite(marker.lat) && Number.isFinite(marker.lng)) {
        const pointKey = `${marker.lat.toFixed(6)},${marker.lng.toFixed(6)}`;
        if (!pointKeys.has(pointKey)) {
          pointKeys.add(pointKey);
          latLngs.push([marker.lat, marker.lng]);
        }
      }
    }

    const boundsKey =
      latLngs.length > 0
        ? latLngs.map(([lat, lng]) => `${lat.toFixed(6)},${lng.toFixed(6)}`).sort().join('|')
        : `center:${centerLat.toFixed(6)},${centerLng.toFixed(6)}`;
    if (boundsKey !== lastBoundsKeyRef.current) {
      if (latLngs.length >= 2) {
        map.fitBounds(L.latLngBounds(latLngs), { padding: [38, 38], maxZoom: 16 });
      } else if (latLngs.length === 1) {
        map.setView(latLngs[0], zoom);
      } else {
        map.setView([centerLat, centerLng], zoom);
      }
      lastBoundsKeyRef.current = boundsKey;
    }
  }, [center?.lat, center?.lng, zoom, markers, boundsMarkers]);

  return (
    <div
      className={`relative w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-950 ${heightClassName}`}
    >
      {center ? (
        <div ref={containerRef} className="h-full w-full" />
      ) : (
        <div className="flex h-full items-center justify-center px-4 text-center text-xs text-slate-500">
          Waiting for live location data.
        </div>
      )}
    </div>
  );
}
