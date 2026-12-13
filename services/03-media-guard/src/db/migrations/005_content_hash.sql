-- Migration 005: SHA-256 of the file, kept for every upload including auto-rejected ones,
-- so a picture that was banned cannot come back (duplicate photo plan, PR 2).
-- NULL for files that arrived before this.
-- Aurora DSQL: one DDL statement each, async index.
ALTER TABLE moderation_results ADD COLUMN IF NOT EXISTS content_sha256 TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_moderation_results_content_sha256 ON moderation_results(content_sha256);
