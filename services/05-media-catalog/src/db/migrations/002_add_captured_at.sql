-- Migration 002: when the photo or video was taken, read from the file (EXIF or
-- video header). NULL when the file does not say. created_at stays the upload time.
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS captured_at TIMESTAMPTZ;

CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_captured_at ON media_assets(captured_at);
