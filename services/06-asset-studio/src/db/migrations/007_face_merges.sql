-- Migration 007: merge faces (fix a wrong grouping) and an audit trail.
-- Written for Aurora DSQL: no foreign keys, no triggers, no arrays, ASYNC indexes, one DDL statement per transaction.
-- Safe to run twice.

-- A face that was merged into another keeps its row (and its picture) so the last merge can be undone.
-- merged_into is NULL for a live face. While it is set, the face has no detections and is not listed.
ALTER TABLE faces ADD COLUMN IF NOT EXISTS merged_into UUID;

-- One row per merge: who folded which face into which, when, and exactly which detections moved (so Undo moves only those).
-- No names of children, only the staff member's id and display name.
CREATE TABLE IF NOT EXISTS face_merges (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merged_from    UUID NOT NULL,
  merged_into    UUID NOT NULL,
  detection_ids  JSONB NOT NULL,
  merged_by      TEXT NOT NULL,
  merged_by_name TEXT,
  merged_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  undone_at      TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_face_merges_at ON face_merges (merged_at);
