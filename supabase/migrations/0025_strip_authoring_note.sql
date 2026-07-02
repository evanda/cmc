-- ───────────────────────────────────────────────────────────────────────────
-- 0025_strip_authoring_note.sql — remove a leaked authoring instruction from notes
--
-- The seed's example water-shutoff carried the note "… Reposition in geojson.io."
-- — an authoring instruction, not asset content. 0023/0024 folded POI notes into
-- assets/locations, so it surfaced in a record's description. Placement guidance
-- now lives in the asset edit UI (a hint by the map picker); strip the phrase from
-- stored notes and null out anything left empty.
-- ───────────────────────────────────────────────────────────────────────────

update public.assets
set notes = nullif(btrim(regexp_replace(notes, '\s*Reposition in geojson\.io\.', '', 'g')), '')
where notes like '%Reposition in geojson.io.%';

update public.locations
set notes = nullif(btrim(regexp_replace(notes, '\s*Reposition in geojson\.io\.', '', 'g')), '')
where notes like '%Reposition in geojson.io.%';
