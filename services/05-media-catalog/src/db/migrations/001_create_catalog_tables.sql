-- Migration 001: Create media catalog tables
-- Written for Aurora DSQL: no arrays, triggers, functions or GIN indexes, and every index is
-- CREATE INDEX ASYNC. The service sets updated_at itself in every UPDATE.
-- Each statement is safe to run twice.

CREATE TABLE IF NOT EXISTS media_assets (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id         UUID NOT NULL UNIQUE,         -- original ID from media-ingest
  media_type      TEXT NOT NULL CHECK (media_type IN ('photo', 'video', 'document')),
  storage_key     TEXT NOT NULL,                -- S3 key in assets bucket
  original_name   TEXT NOT NULL,
  mime_type       TEXT NOT NULL,
  size_bytes      BIGINT NOT NULL,
  tags            JSONB NOT NULL DEFAULT '[]',  -- list of text; auto-tags from Rekognition plus manual ones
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

-- file_id is already UNIQUE, which gives us its index.
CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_media_type ON media_assets(media_type);
CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_status ON media_assets(status);
CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_created_at ON media_assets(created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_usage_records_asset_id ON usage_records(asset_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_events_event_type ON events(event_type);
CREATE INDEX ASYNC IF NOT EXISTS idx_events_created_at ON events(created_at);
