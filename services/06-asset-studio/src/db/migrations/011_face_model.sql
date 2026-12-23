-- Migration 011: face model, round 1 (see .review/face-recognition-design-v2.md).
-- Written for Aurora DSQL: no foreign keys, no triggers, no arrays, ASYNC indexes, one ADD COLUMN per ALTER,
-- plain nullable columns only (a NULL means "the old behaviour"). Safe to run twice.

-- Face group (dimension). A group is live when merged_into IS NULL (unchanged from migration 007).
-- link_version is bumped by every merge, split, attach and detach that touches the group: two staff doing that at
-- the same moment both write this row, so DSQL's write conflict makes the second one retry and see the first.
-- retire_after: when a merged-away or split-back group, and its crop, may be deleted for good (the undo window ends).
ALTER TABLE faces ADD COLUMN IF NOT EXISTS link_version INTEGER;
ALTER TABLE faces ADD COLUMN IF NOT EXISTS retire_after TIMESTAMPTZ;

-- Detection (fact). review_state: NULL or 'confirmed' = counts; 'pending' = joined a named group, waits for a person
-- (the Reel picker and the Library ignore pending ones). match_similarity: the best Rekognition similarity that put it in the group.
-- assigned_by: scan | merge | split | undo.
ALTER TABLE face_detections ADD COLUMN IF NOT EXISTS review_state TEXT;
ALTER TABLE face_detections ADD COLUMN IF NOT EXISTS match_similarity REAL;
ALTER TABLE face_detections ADD COLUMN IF NOT EXISTS assigned_by TEXT;
ALTER TABLE face_detections ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;

-- Scan state, one row per Library photo. status: scanning (has a lease) | queued | scanned | skipped | failed | budget_paused.
-- NULL status on an old row means scanned. claimed_at is the lease start; a lease older than the limit can be taken over.
-- attempts counts claims. last_error holds an error name only, never a Rekognition response.
ALTER TABLE face_scans ADD COLUMN IF NOT EXISTS status TEXT;
ALTER TABLE face_scans ADD COLUMN IF NOT EXISTS attempts INTEGER;
ALTER TABLE face_scans ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE face_scans ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE face_scans ADD COLUMN IF NOT EXISTS calls INTEGER;
ALTER TABLE face_scans ADD COLUMN IF NOT EXISTS last_error TEXT;
