-- Migration 005: a real tag table and a link table (Library DAM, design 3.1).
-- media_assets.tags (JSON list) stays as a read copy, written by src/tags.ts in the same call.
-- Existing tags are copied in by scripts/backfill-asset-tags.mjs (dry run by default), not here.
-- Written for Aurora DSQL: one DDL statement per transaction, every index ASYNC, no triggers,
-- no foreign keys (the service checks links), no counter column (a hot row would conflict).
CREATE TABLE IF NOT EXISTS tags (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL UNIQUE,
  label       TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'free',
  merged_into UUID,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS asset_tags (
  asset_id    UUID NOT NULL,
  tag_id      UUID NOT NULL,
  source      TEXT NOT NULL,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (asset_id, tag_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_asset_tags_tag ON asset_tags (tag_id, asset_id);
