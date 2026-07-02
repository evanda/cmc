import { describe, expect, it } from 'vitest';
import type { Floor } from '@cmc/shared';
import { buildingsToGeoJSON, floorImageOverlays, floorsToGeoJSON } from './map-geojson';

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
