import { describe, expect, it } from 'vitest';
import type { Asset, Floor, Location } from '@cmc/shared';
import {
  assetsToMapFeatures,
  buildMapMarkers,
  buildingsToGeoJSON,
  categoryToPoiType,
  floorImageOverlays,
  floorsToGeoJSON,
  locationsToMapFeatures,
} from './map-geojson';

const baseFloor = (over: Partial<Floor>): Floor =>
  ({
    id: 'f1',
    building_id: 'b1',
    name: 'Main',
    level: 1,
    floorplan_image_url: null,
    boundary_geojson: null,
    geo_corners_geojson: null,
    rotation_deg: null,
    created_at: '',
    updated_at: '',
    ...over,
  }) as unknown as Floor;

const quad = {
  type: 'Polygon' as const,
  // closed ring: 4 corners + repeated first point
  coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
};

describe('floorImageOverlays', () => {
  it('skips floors without a drawn floorplan image', () => {
    expect(floorImageOverlays([baseFloor({ geo_corners_geojson: quad as never })])).toEqual([]);
  });

  it('emits a 4-corner image overlay, dropping the closing ring point', () => {
    const out = floorImageOverlays([
      baseFloor({ floorplan_image_url: 'http://img/plan.png', geo_corners_geojson: quad as never }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].coordinates).toHaveLength(4);
    expect(out[0]).toMatchObject({ id: 'floorimg-f1', level: 1, url: 'http://img/plan.png' });
    expect(out[0].coordinates).toEqual([[0, 0], [1, 0], [1, 1], [0, 1]]);
  });

  it('skips a floor whose corners have fewer than 4 points', () => {
    const tri = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [0, 1]]] };
    expect(
      floorImageOverlays([
        baseFloor({ floorplan_image_url: 'http://img/x.png', geo_corners_geojson: tri as never }),
      ]),
    ).toEqual([]);
  });
});

describe('floorsToGeoJSON / buildingsToGeoJSON', () => {
  it('unwraps a geometry stored as a Feature and carries level/name', () => {
    const fc = floorsToGeoJSON([
      baseFloor({
        boundary_geojson: { type: 'Feature', geometry: quad, properties: {} } as never,
      }),
    ]);
    expect(fc?.features).toHaveLength(1);
    expect(fc?.features[0].properties).toMatchObject({ level: 1, name: 'Main' });
    expect(fc?.features[0].geometry.type).toBe('Polygon');
  });

  it('returns undefined when no building has a footprint', () => {
    expect(buildingsToGeoJSON([{ footprint_geojson: null } as never])).toBeUndefined();
  });
});

describe('categoryToPoiType', () => {
  it('maps known categories to POI types, else generic asset', () => {
    expect(categoryToPoiType('HVAC')).toBe('hvac');
    expect(categoryToPoiType('Network/IT')).toBe('network_hardware');
    expect(categoryToPoiType('Utility/Infrastructure')).toBe('shutoff');
    expect(categoryToPoiType('Roofing')).toBe('asset');
    expect(categoryToPoiType(null)).toBe('asset');
  });
});

const asset = (over: Partial<Asset>): Asset =>
  ({
    id: 'a1',
    name: 'AC1',
    category_id: 'cat-hvac',
    location_id: null,
    geometry_geojson: { type: 'Point', coordinates: [-84.5, 33.9] },
    level: 1,
    notes: null,
    deleted_at: null,
    ...over,
  }) as unknown as Asset;

const location = (over: Partial<Location>): Location =>
  ({
    id: 'l1',
    building_id: 'b1',
    floor_id: null,
    name: 'Sanctuary',
    type: 'area',
    geometry_geojson: { type: 'Point', coordinates: [1, 1] },
    level: 1,
    notes: 'by the pulpit',
    deleted_at: null,
    ...over,
  }) as unknown as Location;

describe('assetsToMapFeatures', () => {
  it('emits a feature per placed asset, typed by category, skipping unplaced', () => {
    const feats = assetsToMapFeatures(
      [asset({}), asset({ id: 'a2', name: 'Ladder', geometry_geojson: null as never })],
      new Map([['cat-hvac', 'HVAC']]),
      new Map(),
      new Map(),
    );
    expect(feats).toHaveLength(1);
    expect(feats[0].properties).toMatchObject({ linked_asset_id: 'a1', label: 'AC1', poi_type: 'hvac', level: 1 });
  });
});

describe('locationsToMapFeatures', () => {
  it('emits a feature per located place, carrying notes and type; skips unplaced', () => {
    const feats = locationsToMapFeatures(
      [location({}), location({ id: 'l2', name: 'Closet', geometry_geojson: null as never })],
      new Map([['b1', 'Church']]),
    );
    expect(feats).toHaveLength(1);
    expect(feats[0].properties).toMatchObject({
      location_id: 'l1',
      label: 'Sanctuary',
      poi_type: 'area',
      notes: 'by the pulpit',
      building: 'Church',
      linked_asset_id: null,
    });
  });

  it("defaults poi_type to 'place' when the location has no type", () => {
    const feats = locationsToMapFeatures([location({ type: null })], new Map());
    expect(feats[0].properties?.poi_type).toBe('place');
  });
});

describe('buildMapMarkers', () => {
  const catById = new Map([['cat-hvac', 'HVAC']]);
  it('concatenates placed assets and located places into one collection', () => {
    const assetFeatures = assetsToMapFeatures([asset({})], catById, new Map(), new Map());
    const locationFeatures = locationsToMapFeatures([location({})], new Map());
    const markers = buildMapMarkers(assetFeatures, locationFeatures);
    expect(markers?.features.map((f) => f.properties?.label).sort()).toEqual(['AC1', 'Sanctuary']);
  });

  it('returns undefined when there are no markers', () => {
    expect(buildMapMarkers([], [])).toBeUndefined();
  });
});
