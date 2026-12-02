-- Migration 004: Reel renders (a vertical MP4 made from a trimmed video or a photo slideshow).
-- Written for Aurora DSQL: no foreign keys, no serials, no arrays, every index is CREATE INDEX ASYNC.
-- The CHECK lists below cannot be changed later, so a new state means a new column or table.
-- spec (checked by the service): video {asset_id, start_ms, end_ms, crop:{x,y,w,h}};
--   slideshow {photos:[{variant_id, ms}], motion, fade_ms}. asset_id and variant_id point at
--   media_assets.id and asset_variants.id (checked by the service, not by the database).
-- The service sets updated_at itself in every UPDATE.

CREATE TABLE IF NOT EXISTS reel_renders (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          TEXT NOT NULL CHECK (kind IN ('video', 'slideshow')),
  spec          JSONB NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'complete', 'failed')),
  storage_key   TEXT,                 -- reels/<id>.mp4 in the library bucket, set when complete
  poster_key    TEXT,                 -- reels/<id>.jpg, null when no frame could be taken
  width         INTEGER,
  height        INTEGER,
  duration_ms   INTEGER,
  size_bytes    BIGINT,
  error         TEXT,                 -- plain sentence for the manager, set when failed
  created_by    TEXT NOT NULL,        -- Entra oid of the caller
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_reel_renders_created_by ON reel_renders(created_by);
