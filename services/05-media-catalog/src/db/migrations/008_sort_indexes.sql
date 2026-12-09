-- Migration 008: indexes for the sorts of GET /library/search (Library DAM, design 3.2).
-- Each sort pages by (status, key, id), the same shape as the taken and added indexes in 003.
-- The name key is at most 200 characters (migration 006), under the 1 KiB index key limit.
-- Written for Aurora DSQL: one DDL statement per transaction, every index ASYNC (it builds in the background).
CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_status_size ON media_assets (status, size_bytes, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_status_name ON media_assets (status, name_sort, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_status_rating ON media_assets (status, rating, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_status_updated ON media_assets (status, updated_at, id);
