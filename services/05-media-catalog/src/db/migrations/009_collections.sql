-- Migration 009: collections, named hand-picked sets of photos (Library DAM, design 3.8).
-- A photo can be in many collections. Deleting a collection never deletes photos.
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC index, no foreign keys (the service checks links).
CREATE TABLE IF NOT EXISTS collections (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  cover_asset_id  UUID,
  created_by_oid  TEXT,
  created_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS collection_assets (
  collection_id UUID NOT NULL,
  asset_id      UUID NOT NULL,
  added_by      TEXT,
  added_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (collection_id, asset_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_collection_assets_asset ON collection_assets (asset_id, collection_id);
