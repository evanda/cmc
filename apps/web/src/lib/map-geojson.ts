// GeoJSON adapters: turn DB rows (buildings, floors, POIs) into the
// FeatureCollections the MapLibre components consume. Shared by the campus
// Map page (read-only viewer) and the asset MapLocationPicker (placement mode)
// so both render footprints/floors/POIs identically from one source of truth.

import type { Asset, Building, Floor, Poi } from '@cmc/shared';

/** Map an asset category name to a POI `poi_type` so placed assets reuse the
 * campus map's existing color/legend/filter machinery. Unknown → generic 'asset'. */
export function categoryToPoiType(categoryName: string | null | undefined): string {
  const c = (categoryName ?? '').toLowerCase();
  if (c.includes('hvac')) return 'hvac';
  if (c.includes('shutoff') || c.includes('utility') || c.includes('infrastructure')) return 'shutoff';
  if (c.includes('network') || c.includes('/it')) return 'network_hardware';
  if (c.includes('sound') || c.includes('/av')) return 'sound_system';
  if (c.includes('fountain') || c.includes('plumb')) return 'fountain';
  if (c.includes('door') || c.includes('access')) return 'door_controller';
  if (c.includes('fire')) return 'fire_extinguisher';
  if (c.includes('security') || c.includes('alarm')) return 'security';
  if (c.includes('safety')) return 'safety';
  return 'asset';
}

export function levelName(level: number): string {
  if (level === -1) return 'Basement';
  if (level === 0) return 'Ground';
  if (level === 1) return 'Main';
  if (level === 2) return 'Upper';
  return `Level ${level}`;
}

/** Extract a raw GeoJSON geometry, unwrapping a Feature if necessary.
 * Guards against footprint_geojson being stored as a Feature (old save bug). */
export function toGeometry(g: unknown): GeoJSON.Polygon | GeoJSON.MultiPolygon | null {
  if (!g || typeof g !== 'object') return null;
  const obj = g as Record<string, unknown>;
  if (obj['type'] === 'Feature') return toGeometry(obj['geometry']);
  if (obj['type'] === 'Polygon' || obj['type'] === 'MultiPolygon')
    return obj as unknown as GeoJSON.Polygon;
  return null;
}

export function floorsToGeoJSON(floors: Floor[]): GeoJSON.FeatureCollection | undefined {
  const features = floors.flatMap((f) => {
    const geom = toGeometry(f.boundary_geojson ?? f.geo_corners_geojson);
    if (!geom) return [];
    return [
      {
        type: 'Feature' as const,
        properties: { level: f.level, name: f.name, db_id: f.id },
        geometry: geom,
      },
    ];
  });
  return features.length > 0 ? { type: 'FeatureCollection', features } : undefined;
}

export function buildingsToGeoJSON(buildings: Building[]): GeoJSON.FeatureCollection | undefined {
  const features = buildings.flatMap((b) => {
    const geom = toGeometry(b.footprint_geojson);
    if (!geom) return [];
    return [
      {
        type: 'Feature' as const,
        properties: { name: b.name, db_id: b.id },
        geometry: geom,
      },
    ];
  });
  return features.length > 0 ? { type: 'FeatureCollection', features } : undefined;
}

export function poisToGeoJSON(
  pois: Poi[],
  buildingNameById: Map<string, string>,
): GeoJSON.FeatureCollection | undefined {
  if (pois.length === 0) return undefined;
  return {
    type: 'FeatureCollection',
    features: pois.map((p) => ({
      type: 'Feature',
      properties: {
        id: p.id,
        label: p.label,
        poi_type: p.poi_type,
        icon: p.icon,
        level: p.level,
        level_name: p.level != null ? levelName(p.level) : null,
        building: p.building_id ? (buildingNameById.get(p.building_id) ?? null) : null,
        notes: p.notes,
        linked_asset_id: p.linked_asset_id,
      },
      geometry: p.geometry_geojson,
    })),
  };
}

/** Placed assets (those carrying their own point geometry) as map features,
 * shaped like POI features so the campus map can render them through the same
 * layer/click/level machinery. `poi_type` is derived from the asset category. */
export function assetsToMapFeatures(
  assets: Asset[],
  categoryNameById: Map<string, string>,
  buildingNameById: Map<string, string>,
  locationBuildingById: Map<string, string>,
): GeoJSON.Feature[] {
  return assets.flatMap((a) => {
    const geom = a.geometry_geojson as GeoJSON.Point | null;
    if (!geom?.coordinates) return [];
    const buildingId = a.location_id ? locationBuildingById.get(a.location_id) : undefined;
    return [
      {
        type: 'Feature' as const,
        properties: {
          id: a.id,
          label: a.name,
          poi_type: categoryToPoiType(a.category_id ? categoryNameById.get(a.category_id) : null),
          level: a.level,
          level_name: a.level != null ? levelName(a.level) : null,
          building: buildingId ? (buildingNameById.get(buildingId) ?? null) : null,
          notes: a.notes,
          linked_asset_id: a.id,
        },
        geometry: geom,
      },
    ];
  });
}

/**
 * Merge placed assets and POIs into one point collection, preferring asset
 * geometry: a POI that duplicates an asset (same `linked_asset_id`, or same
 * label as a placed asset's name) is dropped so the asset's own position wins.
 * Non-asset POIs (building/area/standalone utility markers) are kept.
 */
export function mergeAssetAndPoiFeatures(
  assetFeatures: GeoJSON.Feature[],
  pois: Poi[],
  poisAsFeatures: GeoJSON.FeatureCollection | undefined,
): GeoJSON.FeatureCollection | undefined {
  const placedAssetIds = new Set(
    assetFeatures.map((f) => f.properties?.linked_asset_id as string).filter(Boolean),
  );
  const placedAssetNames = new Set(
    assetFeatures.map((f) => String(f.properties?.label ?? '').toLowerCase()).filter(Boolean),
  );
  const poiById = new Map(pois.map((p) => [p.id, p]));
  const keptPoiFeatures = (poisAsFeatures?.features ?? []).filter((f) => {
    const p = poiById.get(f.properties?.id as string);
    const linkedId = p?.linked_asset_id ?? (f.properties?.linked_asset_id as string | null);
    if (linkedId && placedAssetIds.has(linkedId)) return false;
    const label = String(f.properties?.label ?? '').toLowerCase();
    if (label && placedAssetNames.has(label)) return false;
    return true;
  });
  const features = [...assetFeatures, ...keptPoiFeatures];
  return features.length > 0 ? { type: 'FeatureCollection', features } : undefined;
}

/** Floorplan raster overlays: DB floors that carry a drawn image + geo corners.
 * Returns the MapLibre `image`-source inputs (url + 4-corner quad) per level so a
 * map can place each drawing at its true position and toggle it by active level. */
type Quad = [[number, number], [number, number], [number, number], [number, number]];

export type FloorImageOverlay = { id: string; level: number; url: string; coordinates: Quad };

export function floorImageOverlays(floors: Floor[]): FloorImageOverlay[] {
  return floors.flatMap((f) => {
    if (!f.floorplan_image_url) return [];
    const geom = toGeometry(f.geo_corners_geojson);
    if (!geom || geom.type !== 'Polygon') return [];
    const ring = geom.coordinates[0] as [number, number][];
    // MapLibre image sources take exactly four corners (TL, TR, BR, BL). A closed
    // ring repeats the first point as a 5th; drop it so we hand over four.
    if (ring.length < 4) return [];
    const corners: Quad = [ring[0], ring[1], ring[2], ring[3]];
    return [{ id: `floorimg-${f.id}`, level: f.level, url: f.floorplan_image_url, coordinates: corners }];
  });
}
