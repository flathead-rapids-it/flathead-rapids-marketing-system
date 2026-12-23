-- Migration 014: "this looks like <person>" suggestions for face groups (round 2). A suggestion never attaches anything:
-- staff accept it (which attaches) or reject it (which is remembered, so the same pair is not suggested again).
-- Written for Aurora DSQL: no foreign keys, ASYNC indexes. Safe to run twice.
-- state: open | accepted | rejected. score: the best Rekognition similarity (80 to under 95) that made it.
-- person_id is the Mail service's people.id; Studio never reads the people table.
CREATE TABLE IF NOT EXISTS face_group_suggestion (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  face_id      UUID NOT NULL,
  person_id    UUID NOT NULL,
  score        REAL NOT NULL,
  state        TEXT NOT NULL DEFAULT 'open',
  computed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_by   TEXT,
  decided_at   TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_face_group_suggestion_face ON face_group_suggestion (face_id, state);
CREATE INDEX ASYNC IF NOT EXISTS idx_face_group_suggestion_person ON face_group_suggestion (person_id, state);
