-- Migration 002: remember where the file is and what it is.
-- The guard needs these to announce an approval, including a manual one made
-- long after the upload. Aurora DSQL: one column per statement, no defaults.

ALTER TABLE moderation_results ADD COLUMN IF NOT EXISTS storage_key TEXT;
ALTER TABLE moderation_results ADD COLUMN IF NOT EXISTS mime_type TEXT;
ALTER TABLE moderation_results ADD COLUMN IF NOT EXISTS size_bytes BIGINT;
