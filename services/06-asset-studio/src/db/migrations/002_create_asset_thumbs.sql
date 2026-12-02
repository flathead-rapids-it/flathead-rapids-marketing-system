-- Migration 002: library grid thumbnails.
-- Written for Aurora DSQL: no foreign keys, no triggers, no arrays, every index is CREATE INDEX ASYNC.
-- One row per photo that has a thumbs/<asset_id>.jpg file. asset_id points at media_assets.id
-- (checked by the service, not by the database). The primary key is the only index needed.

CREATE TABLE IF NOT EXISTS asset_thumbs (
  asset_id     UUID PRIMARY KEY,
  storage_key  TEXT NOT NULL,                -- S3 key in the library bucket, under thumbs/
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
