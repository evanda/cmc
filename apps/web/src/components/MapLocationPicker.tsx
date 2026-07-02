import { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl, {
  type ExpressionSpecification,
  type Map as MlMap,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import { buildLevels, levelLabel, poiLevelFilter, resolveBasemapUrl, type Level } from '../lib/map-utils';
import type { FloorImageOverlay } from '../lib/map-geojson';

export type PlacedPoint = { lng: number; lat: number; level: number };

type FloorImage = FloorImageOverlay;

// Same POI palette as the campus MapView so placement context matches the viewer.
const POI_COLORS: Record<string, string> = {
  hvac: '#0d9488',
  shutoff: '#dc2626',
  network_hardware: '#2563eb',
  sound_system: '#7c3aed',
  fountain: '#0891b2',
  fire_extinguisher: '#ea580c',
  safety: '#f59e0b',
  security: '#6366f1',
  door_controller: '#8b5cf6',
  thermostat: '#10b981',
};

const numericLevel = (l: Level): number => (l === 'site' ? 0 : l);

/**
 * Rich map picker for placing an asset/POI. Unlike the bare-OSM LocationPicker,
 * this renders the same stitched-campus context as the Map page — satellite
 * basemap, building footprints, floor outlines, drawn floorplan overlays, and
 * existing POIs — with a level switcher (plan §5.2). The active floor drives
 * both what's shown and the level stamped on the placed pin.
 */
export function MapLocationPicker({
  value,
  onChange,
  center,
  facility = 'midwaypca',
  buildingsGeoJSON,
  floorsGeoJSON,
  poisGeoJSON,
  floorImages = [],
}: {
  value: PlacedPoint | null;
  onChange: (v: PlacedPoint | null) => void;
  /** [lng, lat] fallback center when no pin is placed yet. */
  center?: [number, number];
  facility?: string;
  buildingsGeoJSON?: GeoJSON.FeatureCollection;
  floorsGeoJSON?: GeoJSON.FeatureCollection;
  poisGeoJSON?: GeoJSON.FeatureCollection;
  floorImages?: FloorImage[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const [mapLoaded, setMapLoaded] = useState(false);
  const [level, setLevel] = useState<Level>(value ? value.level : 'site');

  // Discover selectable floors from the data itself (POIs, floor outlines, drawn
  // overlays), reactively — so late-arriving query data still populates the
  // switcher instead of being missed by a one-shot compute at map-load time.
  const levels = useMemo(() => {
    const poiLevels = (poisGeoJSON?.features ?? [])
      .map((f) => f.properties?.level)
      .filter((x): x is number => typeof x === 'number');
    const floorLevels = (floorsGeoJSON?.features ?? [])
      .map((f) => f.properties?.level)
      .filter((x): x is number => typeof x === 'number');
    const imgLevels = floorImages.map((f) => f.level);
    return buildLevels([...poiLevels, ...imgLevels], floorLevels);
  }, [poisGeoJSON, floorsGeoJSON, floorImages]);

  // Refs so the mount-only map-load closure always reads the latest values.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const levelRef = useRef<Level>(level);
  levelRef.current = level;
  const buildingsRef = useRef(buildingsGeoJSON);
  buildingsRef.current = buildingsGeoJSON;
  const floorsRef = useRef(floorsGeoJSON);
  floorsRef.current = floorsGeoJSON;
  const poisRef = useRef(poisGeoJSON);
  poisRef.current = poisGeoJSON;
  const floorImagesRef = useRef(floorImages);
  floorImagesRef.current = floorImages;
  const base = `${import.meta.env.BASE_URL}facilities/${facility}`;

  function placePin(lng: number, lat: number) {
    const map = mapRef.current;
    if (!map) return;
    if (!markerRef.current) {
      const m = new maplibregl.Marker({ draggable: true, color: '#0ea5e9' })
        .setLngLat([lng, lat])
        .addTo(map);
      m.on('dragend', () => {
        const p = m.getLngLat();
        onChangeRef.current({ lng: p.lng, lat: p.lat, level: numericLevel(levelRef.current) });
      });
      markerRef.current = m;
    } else {
      markerRef.current.setLngLat([lng, lat]);
    }
    onChangeRef.current({ lng, lat, level: numericLevel(levelRef.current) });
  }
  const placePinRef = useRef(placePin);
  placePinRef.current = placePin;

  useEffect(() => {
    if (!containerRef.current) return;
    const pmProtocol = new Protocol();
    maplibregl.addProtocol('pmtiles', pmProtocol.tile);
    const initialCenter: [number, number] = value
      ? [value.lng, value.lat]
      : (center ?? [-84.6879, 33.9441]);
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: {
        version: 8,
        sources: {},
        layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eaeef3' } }],
      },
      center: initialCenter,
      zoom: value ? 18 : 17,
      attributionControl: false,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

    map.on('load', async () => {
      const meta = await fetch(`${base}/meta.json`).then((r) => r.json()).catch(() => ({}));

      const basemap = resolveBasemapUrl(meta?.basemap_tiles, base);
      if (basemap) {
        map.addSource(
          'satellite',
          basemap.isPMTiles
            ? { type: 'raster', url: basemap.url, tileSize: 256, attribution: meta.basemap_attribution ?? '' }
            : {
                type: 'raster',
                tiles: [basemap.url],
                tileSize: 256,
                minzoom: meta.basemap_minzoom ?? 0,
                maxzoom: meta.basemap_maxzoom ?? 22,
                attribution: meta.basemap_attribution ?? '',
              },
        );
        map.addLayer({
          id: 'satellite',
          type: 'raster',
          source: 'satellite',
          paint: {
            'raster-saturation': -1,
            'raster-contrast': -0.15,
            'raster-brightness-min': 0.35,
            'raster-opacity': 0.35,
          },
        });
        map.addControl(new maplibregl.AttributionControl({ compact: true }));
      }

      const buildings = buildingsRef.current ?? { type: 'FeatureCollection', features: [] };
      map.addSource('buildings', { type: 'geojson', data: buildings });
      map.addLayer({
        id: 'building-fill',
        type: 'fill',
        source: 'buildings',
        paint: { 'fill-color': '#94a3b8', 'fill-opacity': 0.25 },
      });
      map.addLayer({
        id: 'building-line',
        type: 'line',
        source: 'buildings',
        paint: { 'line-color': '#475569', 'line-width': 2 },
      });

      const floors = floorsRef.current ?? { type: 'FeatureCollection', features: [] };
      map.addSource('floors', { type: 'geojson', data: floors });
      map.addLayer({
        id: 'floor-fill',
        type: 'fill',
        source: 'floors',
        paint: { 'fill-color': '#bfdbfe', 'fill-opacity': 0.25 },
        layout: { visibility: 'none' },
      });
      map.addLayer({
        id: 'floor-line',
        type: 'line',
        source: 'floors',
        paint: { 'line-color': '#3b82f6', 'line-width': 1.5, 'line-dasharray': [4, 2] },
        layout: { visibility: 'none' },
      });

      // Drawn floorplan raster overlays, one image source per floor that has one.
      for (const fi of floorImagesRef.current) {
        map.addSource(fi.id, { type: 'image', url: fi.url, coordinates: fi.coordinates });
        map.addLayer({
          id: fi.id,
          type: 'raster',
          source: fi.id,
          paint: { 'raster-opacity': 0.85 },
          layout: { visibility: 'none' },
        });
      }

      const pois = poisRef.current ?? { type: 'FeatureCollection', features: [] };
      map.addSource('pois', { type: 'geojson', data: pois });
      map.addLayer({
        id: 'poi',
        type: 'circle',
        source: 'pois',
        paint: {
          'circle-radius': 4,
          'circle-color': [
            'match',
            ['get', 'poi_type'],
            ...Object.entries(POI_COLORS).flat(),
            '#64748b',
          ] as unknown as ExpressionSpecification,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1,
          'circle-opacity': 0.7,
        },
      });

      if (value) placePinRef.current(value.lng, value.lat);

      // Click anywhere (that isn't the marker) drops/moves the pin.
      map.on('click', (e) => placePinRef.current(e.lngLat.lng, e.lngLat.lat));

      // Expose for the screenshot/interaction harness (mirrors MapView).
      if (import.meta.env.VITE_DEMO) {
        (window as unknown as { __cmcPickerMap?: MlMap }).__cmcPickerMap = map;
      }

      setMapLoaded(true);
    });

    return () => {
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
      maplibregl.removeProtocol('pmtiles');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]); // mount-only; refs carry live props into the load closure

  // Push updated data to sources when props arrive after the map has loaded.
  useEffect(() => {
    const map = mapRef.current;
    const src = map?.getSource('buildings');
    if (src && 'setData' in src)
      (src as { setData(d: GeoJSON.FeatureCollection): void }).setData(
        buildingsGeoJSON ?? { type: 'FeatureCollection', features: [] },
      );
  }, [buildingsGeoJSON]);

  useEffect(() => {
    const map = mapRef.current;
    const src = map?.getSource('floors');
    if (src && 'setData' in src)
      (src as { setData(d: GeoJSON.FeatureCollection): void }).setData(
        floorsGeoJSON ?? { type: 'FeatureCollection', features: [] },
      );
  }, [floorsGeoJSON]);

  useEffect(() => {
    const map = mapRef.current;
    const src = map?.getSource('pois');
    if (src && 'setData' in src)
      (src as { setData(d: GeoJSON.FeatureCollection): void }).setData(
        poisGeoJSON ?? { type: 'FeatureCollection', features: [] },
      );
  }, [poisGeoJSON]);

  // Apply the active level to POIs, floor outlines, and floorplan overlays.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || !map.getLayer('poi')) return;

    map.setFilter('poi', poiLevelFilter(level) as Parameters<typeof map.setFilter>[1]);

    const showFloor = level !== 'site';
    const lvFilter = showFloor ? (poiLevelFilter(level) as Parameters<typeof map.setFilter>[1]) : null;
    for (const id of ['floor-fill', 'floor-line']) {
      if (!map.getLayer(id)) continue;
      map.setLayoutProperty(id, 'visibility', showFloor ? 'visible' : 'none');
      if (lvFilter) map.setFilter(id, lvFilter);
    }

    for (const fi of floorImagesRef.current) {
      if (map.getLayer(fi.id))
        map.setLayoutProperty(fi.id, 'visibility', fi.level === level ? 'visible' : 'none');
    }
  }, [level, mapLoaded]);

  function handleLevel(l: Level) {
    setLevel(l);
    levelRef.current = l;
    // Keep the placed pin on the newly selected floor. Fall back to the current
    // value's coords when the marker hasn't been created yet (map still loading),
    // so the saved level always matches what the readout shows.
    const m = markerRef.current;
    if (m) {
      const p = m.getLngLat();
      onChangeRef.current({ lng: p.lng, lat: p.lat, level: numericLevel(l) });
    } else if (value) {
      onChangeRef.current({ lng: value.lng, lat: value.lat, level: numericLevel(l) });
    }
  }

  function handleClear() {
    markerRef.current?.remove();
    markerRef.current = null;
    onChangeRef.current(null);
  }

  return (
    <div className="space-y-1.5">
      <div className="relative h-64 w-full overflow-hidden rounded border border-slate-300">
        <div ref={containerRef} className="absolute inset-0" />
        {/* Level switcher (plan §5.2) */}
        <div className="absolute left-2 top-2 z-10 flex flex-col overflow-hidden rounded-md border border-slate-300 bg-white text-xs shadow">
          {(['site', ...levels] as Level[]).map((l) => (
            <button
              key={String(l)}
              type="button"
              onClick={() => handleLevel(l)}
              className={`px-2.5 py-1 ${
                level === l ? 'bg-slate-800 text-white' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {l === 'site' ? 'Site' : levelLabel(l as number)}
            </button>
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>
          {value
            ? `${value.lat.toFixed(6)}, ${value.lng.toFixed(6)} · ${
                level === 'site' ? 'Site' : `Floor ${levelLabel(level as number)}`
              }`
            : 'Click the map to place a pin'}
        </span>
        {value && (
          <button type="button" onClick={handleClear} className="text-red-500 hover:text-red-700">
            Clear pin
          </button>
        )}
      </div>
    </div>
  );
}
