-- Migration 003: video playback copies.
-- Written for Aurora DSQL: no foreign keys, no triggers, no arrays, every index is CREATE INDEX ASYNC.
-- One row per video that has a playback/<asset_id>.mp4 file (index at the start, plays without
-- downloading it all) and, when one could be made, a posters/<asset_id>.jpg frame.
-- asset_id points at media_assets.id (checked by the service, not by the database).

CREATE TABLE IF NOT EXISTS asset_playback (
  asset_id      UUID PRIMARY KEY,
  playback_key  TEXT NOT NULL,        -- S3 key in the library bucket, under playback/
  poster_key    TEXT,                 -- S3 key under posters/, null when no frame could be taken
  action        TEXT NOT NULL,        -- 'remux' (copied, index moved) or 'reencode' (H.264 + AAC)
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
