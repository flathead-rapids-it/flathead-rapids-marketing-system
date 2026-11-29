-- Migration 001: Asset Studio variants.
-- Written for Aurora DSQL: no foreign keys, no serials, every index is CREATE INDEX ASYNC.
-- The service sets updated_at itself in every UPDATE. asset_id points at media_assets.id
-- (checked by the service, not by the database).

CREATE TABLE IF NOT EXISTS asset_variants (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id        UUID NOT NULL,
  platform        TEXT NOT NULL,
  preset          TEXT NOT NULL CHECK (preset IN ('facebook_feed', 'square', 'ig_portrait', 'story')),
  width           INTEGER NOT NULL,             -- output size
  height          INTEGER NOT NULL,
  crop_x          INTEGER NOT NULL,             -- crop window in source-image pixels (after EXIF rotation)
  crop_y          INTEGER NOT NULL,
  crop_w          INTEGER NOT NULL,
  crop_h          INTEGER NOT NULL,
  focus_source    TEXT NOT NULL DEFAULT 'auto' CHECK (focus_source IN ('auto', 'manual')),
  storage_key     TEXT NOT NULL,                -- S3 key in the library bucket, under variants/
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'complete', 'failed')),
  created_by      TEXT NOT NULL,                -- Entra oid of the caller
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_asset_variants_asset_id ON asset_variants(asset_id);
