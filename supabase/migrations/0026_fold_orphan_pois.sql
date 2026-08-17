-- ───────────────────────────────────────────────────────────────────────────
-- 0026_fold_orphan_pois.sql — fold building-less POI stragglers into locations
--
-- 0024 folded every active POI that had a building_id into a location, but
-- locations.building_id is NOT NULL, so POIs with building_id IS NULL were left
-- dormant in `pois` (evanda/cmc#74) — blocking the table DROP (evanda/cmc#73).
--
-- These stragglers have no building of their own, but they do carry a real
-- lng/lat point (geometry_geojson). This migration attaches each one to its
-- nearest building — the centroid of that building's footprint_geojson polygon
-- — then folds it into a location exactly as 0024 did, appending a note that
-- flags the attachment as automatic so it's easy to spot and re-home in the UI
-- if the nearest building turns out to be wrong. Placement here is a
-- navigational aid, not a survey (plan §5.3) — nearest-centroid is "good
-- enough."
--
-- A straggler is left untouched (for manual handling) only if no building has
-- a usable Polygon footprint to measure against — nothing to compute a
-- "nearest" from. On a fresh install, or a deployment with no building-less
-- POIs, this is a no-op.
-- ───────────────────────────────────────────────────────────────────────────

do $$
begin
  create temporary table _poi_nearest_building on commit drop as
  with poi_geom as (
    select p.id as poi_id,
           (p.geometry_geojson->'coordinates'->>0)::numeric as lng,
           (p.geometry_geojson->'coordinates'->>1)::numeric as lat
    from public.pois p
    where p.deleted_at is null
      and p.building_id is null
  ),
  building_centroid as (
    select b.id as building_id,
           (
             select avg((pt->>0)::numeric)
             from jsonb_array_elements(b.footprint_geojson->'coordinates'->0) as pt
           ) as lng,
           (
             select avg((pt->>1)::numeric)
             from jsonb_array_elements(b.footprint_geojson->'coordinates'->0) as pt
           ) as lat
    from public.buildings b
    where b.deleted_at is null
      and b.footprint_geojson->>'type' = 'Polygon'
  )
  select distinct on (pg.poi_id)
    pg.poi_id, bc.building_id
  from poi_geom pg
  join building_centroid bc on bc.lng is not null and bc.lat is not null
  where pg.lng is not null and pg.lat is not null
  order by pg.poi_id, ((pg.lng - bc.lng) ^ 2 + (pg.lat - bc.lat) ^ 2);

  -- Fold each resolved straggler into a location on its nearest building
  -- (idempotent via the same NOT EXISTS guard 0024 uses).
  insert into public.locations (building_id, floor_id, name, type, geometry_geojson, level, notes)
  select n.building_id,
         p.floor_id,
         coalesce(nullif(p.label, ''), p.poi_type) as name,
         p.poi_type as type,
         p.geometry_geojson,
         p.level,
         concat_ws(
           E'\n\n',
           nullif(p.notes, ''),
           'Auto-attached to nearest building by 0026 (source POI had no building_id) — verify placement.'
         ) as notes
  from _poi_nearest_building n
  join public.pois p on p.id = n.poi_id
  where not exists (
    select 1 from public.locations l
    where l.building_id = n.building_id
      and lower(l.name) = lower(coalesce(nullif(p.label, ''), p.poi_type))
      and l.deleted_at is null
  );

  -- Soft-delete the POIs that were folded.
  update public.pois p
  set deleted_at = now()
  from _poi_nearest_building n
  where p.id = n.poi_id;
end $$;
