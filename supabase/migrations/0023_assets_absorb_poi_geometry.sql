-- ───────────────────────────────────────────────────────────────────────────
-- 0023_assets_absorb_poi_geometry.sql — consolidate map position onto assets
--
-- The asset editor now places an asset directly (writes assets.geometry_geojson
-- + assets.level), and the campus map prefers that asset geometry. Previously a
-- fixed asset's map marker lived in a separate `pois` row (seeded in 0020 with
-- linked_asset_id = NULL, matched to its asset only by label). Those POI rows are
-- now redundant: editing the asset's pin would never move the POI marker.
--
-- This migration folds each equipment POI into its asset, then retires the POI:
--   1. Backfill geometry + level onto assets that are still unplaced, from the
--      matching POI (by linked_asset_id, else case-insensitive label = name).
--      Assets that already carry geometry keep it — asset geometry always wins.
--   2. Preserve the POI's location-hint notes (plan §5.5, "where's the shutoff")
--      by appending them to the asset's notes when not already present.
--   3. Soft-delete the POIs that correspond to an asset (redundant now). This is
--      reversible (set deleted_at = null) and leaves non-asset POIs untouched.
--
-- Idempotent: re-running matches nothing (absorbed assets are placed; consumed
-- POIs are soft-deleted). On a fresh install with no assets yet, it's a no-op and
-- the seeded POIs simply remain until assets are added.
-- ───────────────────────────────────────────────────────────────────────────

-- 1. Backfill position onto unplaced assets from their matching POI.
update public.assets a
set geometry_geojson = m.poi_geom,
    level            = coalesce(a.level, m.poi_level)
from (
  select distinct on (a.id)
    a.id as asset_id, p.geometry_geojson as poi_geom, p.level as poi_level
  from public.assets a
  join public.pois p
    on (p.linked_asset_id = a.id or lower(p.label) = lower(a.name))
  where a.deleted_at is null
    and p.deleted_at is null
    and a.geometry_geojson is null
  order by a.id, p.created_at
) m
where a.id = m.asset_id;

-- 2. Preserve the POI's location-hint notes on the asset (append if new).
update public.assets a
set notes = case
    when a.notes is null or a.notes = ''   then m.poi_notes
    when position(m.poi_notes in a.notes) > 0 then a.notes
    else a.notes || E'\n\n' || m.poi_notes
  end
from (
  select distinct on (a.id) a.id as asset_id, p.notes as poi_notes
  from public.assets a
  join public.pois p
    on (p.linked_asset_id = a.id or lower(p.label) = lower(a.name))
  where a.deleted_at is null
    and p.deleted_at is null
    and p.notes is not null and p.notes <> ''
  order by a.id, p.created_at
) m
where a.id = m.asset_id;

-- 3. Retire the now-redundant POIs (soft delete; reversible).
update public.pois p
set deleted_at = now()
from public.assets a
where p.deleted_at is null
  and a.deleted_at is null
  and (p.linked_asset_id = a.id or lower(p.label) = lower(a.name));
