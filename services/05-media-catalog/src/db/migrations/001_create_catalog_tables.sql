-- Migration 001: Create media catalog tables
-- Run this against the media-catalog service database

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS media_assets (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id         UUID NOT NULL UNIQUE,         -- original ID from media-ingest
  media_type      TEXT NOT NULL CHECK (media_type IN ('photo', 'video', 'document')),
  storage_key     TEXT NOT NULL,                -- S3 key in assets bucket
  original_name   TEXT NOT NULL,
  mime_type       TEXT NOT NULL,
  size_bytes      BIGINT NOT NULL,
  tags            TEXT[] NOT NULL DEFAULT '{}', -- auto-tags from Rekognition detectLabels
  title           TEXT,
  description     TEXT,
  uploaded_by     UUID,                         -- user_id; NULL for anonymous
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  metadata        JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS usage_records (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id        UUID NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
  used_by         UUID NOT NULL,                -- user ID
  context         TEXT NOT NULL,               -- e.g. 'campaign:abc', 'website:hero'
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- General event log (for catalog-level activity feed)
CREATE TABLE IF NOT EXISTS events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type      TEXT NOT NULL,
  source          TEXT NOT NULL,
  payload         JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_media_assets_file_id ON media_assets(file_id);
CREATE INDEX idx_media_assets_media_type ON media_assets(media_type);
CREATE INDEX idx_media_assets_status ON media_assets(status);
CREATE INDEX idx_media_assets_tags ON media_assets USING GIN(tags);
CREATE INDEX idx_usage_records_asset_id ON usage_records(asset_id);
CREATE INDEX idx_events_event_type ON events(event_type);
CREATE INDEX idx_events_created_at ON events(created_at);

CREATE OR REPLACE FUNCTION set_updated_at()
  RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE TRIGGER media_assets_updated_at
  BEFORE UPDATE ON media_assets FOR EACH ROW EXECUTE FUNCTION set_updated_at();
