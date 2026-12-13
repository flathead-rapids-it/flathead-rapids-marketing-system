-- Migration 004: SHA-256 of the uploaded bytes (duplicate photo check, PR 2 of the duplicate plan).
-- NULL for files that arrived before this. Filled when the upload is confirmed, read from S3 by the server, never sent by the browser.
-- duplicate_of_asset_id: set when the same bytes already exist as a Library photo. No second asset is made.
-- Aurora DSQL: one column per statement, no defaults, async index.
ALTER TABLE uploaded_files ADD COLUMN IF NOT EXISTS content_sha256 TEXT;

ALTER TABLE uploaded_files ADD COLUMN IF NOT EXISTS duplicate_of_asset_id UUID;

CREATE INDEX ASYNC IF NOT EXISTS idx_uploaded_files_content_sha256 ON uploaded_files(content_sha256);
