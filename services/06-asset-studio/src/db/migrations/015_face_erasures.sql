-- Migration 015: one counts-only row for every "delete this person's face data". It holds no face data and no names:
-- person_id is Mail's people.id, which stays. It proves the erasure happened (and when, and by whom) without holding what was erased.
-- Written for Aurora DSQL (no foreign keys). Safe to run twice.
CREATE TABLE IF NOT EXISTS face_erasures (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id          UUID NOT NULL,
  groups             INTEGER NOT NULL,
  detections         INTEGER NOT NULL,
  rek_faces          INTEGER NOT NULL,
  requested_by       TEXT NOT NULL,
  requested_by_name  TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
