-- Migration 006: star rating, pick/reject flag and the name sort key (Library DAM, design 3.6 and 3.2).
-- rating: 0 to 5. flag: NULL (none), 'pick' or 'reject'. The service checks both values.
-- name_sort: lowercase file name, at most 200 characters (DSQL sorts case-sensitively, an index key is limited to 1 KiB).
-- DSQL cannot add a column with a default, so old rows are NULL until scripts/backfill-asset-tags.mjs --step keys
-- sets rating = 0 and name_sort. New rows get both from the catalog Lambda. A NULL key breaks keyset paging
-- ((rating, id) < (...) is NULL), so D2 shows the rating and name sorts only when the backfill reports 0 NULLs.
-- Written for Aurora DSQL: one column per statement. The sort indexes come with D2 (migration 008).
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS rating INTEGER;

ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS flag TEXT;

ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS name_sort TEXT;
