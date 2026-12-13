-- Migration 011: SHA-256 of the original file (duplicate photo plan, PR 2).
-- NULL until set: new assets get it when they are created, old ones from scripts/backfill-duplicates.mjs.
-- Aurora DSQL: one DDL statement each, async index.
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS content_sha256 TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_media_assets_content_sha256 ON media_assets(content_sha256);
