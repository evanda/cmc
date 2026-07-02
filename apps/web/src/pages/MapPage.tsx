import { useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { MapView } from './MapView';
import { useAuth } from '../auth/AuthProvider';
import { useAsset, useAssetCategories, useAssets, useAllWorkOrders, useBuildings, useFloors, useLocations, useOrgSettings, usePois } from '../lib/queries';
import { countOpenWosByBuilding } from '../lib/map-utils';
import {
  assetsToMapFeatures,
  buildingsToGeoJSON,
  floorsToGeoJSON,
  mergeAssetAndPoiFeatures,
  poisToGeoJSON,
} from '../lib/map-geojson';

export function MapPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const highlightAssetId = searchParams.get('asset') ?? undefined;
  const { data: highlightAsset } = useAsset(highlightAssetId ?? '');
  const highlightCoords: [number, number] | undefined =
    highlightAsset?.geometry_geojson
      ? [highlightAsset.geometry_geojson.coordinates[0], highlightAsset.geometry_geojson.coordinates[1]]
      : undefined;
  const { role } = useAuth();
  const canFileWorkOrder = role !== 'trustee' && role != null;
  const { data: org } = useOrgSettings();
  const { data: assets } = useAssets();
  const { data: categories } = useAssetCategories();
  const { data: buildings } = useBuildings();
  const { data: floors } = useFloors();
  const { data: locations } = useLocations();
  const { data: allWorkOrders } = useAllWorkOrders();
  const { data: pois } = usePois();

  const openWoCountByBuilding = useMemo(
    () => countOpenWosByBuilding(allWorkOrders ?? [], locations ?? []),
    [allWorkOrders, locations],
  );

  const buildingNameById = useMemo(
    () => new Map((buildings ?? []).map((b) => [b.id, b.name])),
    [buildings],
  );

  // Merge placed assets (source of truth for position) with any non-duplicate
  // POIs, preferring asset geometry so editing an asset's pin moves it on the map.
  const poisGeoJSON = useMemo(() => {
    const categoryNameById = new Map((categories ?? []).map((c) => [c.id, c.name]));
    const locationBuildingById = new Map(
      (locations ?? []).map((l) => [l.id, l.building_id]).filter((e): e is [string, string] => !!e[1]),
    );
    const assetFeatures = assetsToMapFeatures(
      assets ?? [],
      categoryNameById,
      buildingNameById,
      locationBuildingById,
    );
    return mergeAssetAndPoiFeatures(
      assetFeatures,
      pois ?? [],
      poisToGeoJSON(pois ?? [], buildingNameById),
    );
  }, [assets, categories, locations, pois, buildingNameById]);

  const buildingsGeoJSON = useMemo(
    () => buildingsToGeoJSON(buildings ?? []),
    [buildings],
  );

  const floorsGeoJSON = useMemo(
    () => floorsToGeoJSON(floors ?? []),
    [floors],
  );

  return (
    <div>
      <div className="mb-3">
        <h1 className="text-2xl font-semibold text-slate-800">Campus Map</h1>
        <p className="text-sm text-slate-500">
          {org?.facility_name ?? 'Campus'} — building footprints and placed equipment. Click a marker
          to open its asset, or click a building to see its open work orders.
        </p>
      </div>
      <MapView
        facility="midwaypca"
        assets={(assets ?? []).map((a) => ({ id: a.id, name: a.name }))}
        buildings={(buildings ?? []).map((b) => ({ id: b.id, name: b.name }))}
        openWoCountByBuilding={openWoCountByBuilding}
        onCreateWorkOrder={canFileWorkOrder ? (assetId) => navigate(`/work-orders?asset=${assetId}`) : undefined}
        highlightAssetId={highlightAssetId}
        highlightCoords={highlightCoords}
        poisGeoJSON={poisGeoJSON}
        buildingsGeoJSON={buildingsGeoJSON}
        floorsGeoJSON={floorsGeoJSON}
      />
    </div>
  );
}
