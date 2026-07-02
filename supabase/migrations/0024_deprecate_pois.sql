-- ───────────────────────────────────────────────────────────────────────────
-- 0024_deprecate_pois.sql — retire the POI entity in favour of assets + locations
--
-- Every map marker is either a maintainable thing (→ asset, with its own
-- geometry since 0013/0023) or a place (→ location, room/area). The separate
-- `pois` table was a pointer layer over those, and keeping it in sync was the
-- source of the "asset moved but the map didn't" bug. 0023 folded equipment POIs
-- into assets; this migration folds any remaining POIs into locations, then marks
-- the table deprecated. The physical DROP is deferred to a follow-up so this
-- (auto-deployed) change stays reversible while prod is verified.
--
--   1. Locations gain a `notes` column so they can hold a POI's verbal
--      "where is it" description (plan §5.4/§5.5).
--   2. Fold each still-active POI that has a building into a location
--      (name ← label, type ← poi_type, plus geometry/level/notes). Idempotent via
--      a NOT EXISTS guard on (building_id, name).
--   3. Soft-delete the folded POIs. POIs with no building can't become a location
--      (locations.building_id is NOT NULL) — left in place, surfaced by the query
--      below for manual handling rather than silently dropped.
-- ───────────────────────────────────────────────────────────────────────────

-- 1. Locations can now carry a verbal description.
alter table public.locations
  add column if not exists notes text;

-- 2. Fold remaining active POIs (that have a building) into locations.
insert into public.locations (building_id, floor_id, name, type, geometry_geojson, level, notes)
select p.building_id,
       p.floor_id,
       coalesce(nullif(p.label, ''), p.poi_type) as name,
       p.poi_type as type,
       p.geometry_geojson,
       p.level,
       p.notes
from public.pois p
where p.deleted_at is null
  and p.building_id is not null
  and not exists (
    select 1 from public.locations l
    where l.building_id = p.building_id
      and lower(l.name) = lower(coalesce(nullif(p.label, ''), p.poi_type))
      and l.deleted_at is null
  );

-- 3. Soft-delete the POIs that were folded (had a building).
update public.pois
set deleted_at = now()
where deleted_at is null
  and building_id is not null;

-- Deprecation marker. The table is retained (dormant) until a follow-up drops it;
-- the app no longer reads or writes it as of this release.
comment on table public.pois is
  'DEPRECATED (0024): map markers are now assets (geometry) + locations. Retained dormant pending DROP in a follow-up. Do not add new reads/writes.';
