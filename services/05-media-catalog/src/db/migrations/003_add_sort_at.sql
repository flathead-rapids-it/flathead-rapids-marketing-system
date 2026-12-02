-- Migration 003: sort_at = COALESCE(captured_at, created_at), the Library's "taken" order.
-- The app sets it on every insert and whenever captured_at changes. Existing rows are filled by
-- scripts/backfill-sort-at.mjs (dry run by default), not here: DSQL allows 3,000 rows per transaction.
-- Library list paging is keyset on (sort_at, id) or (created_at, id), so each index starts with status.
-- Written for Aurora DSQL: one DDL statement per transaction, every index ASYNC.
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS sort_at TIMESTAMPTZ;

CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_status_sort_at ON media_assets(status, sort_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_status_created_id ON media_assets(status, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_status_type_sort_at ON media_assets(status, media_type, sort_at, id);
