-- Migration 012: person link with dated history, "not the same" pairs, and the operation log behind multi-level undo.
-- Written for Aurora DSQL (no foreign keys, no arrays, ASYNC indexes). Safe to run twice.

-- Which person a face group is attached to, with dates (type 2 history). Open link: valid_to IS NULL. A group has
-- at most one open link: the service checks it, with the faces.link_version bump as the lock. person_id is
-- the Mail service's people.id, never copied or changed here (reads follow people.merged_into_id).
CREATE TABLE IF NOT EXISTS face_group_person (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  face_id         UUID NOT NULL,
  person_id       UUID NOT NULL,
  valid_from      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  valid_to        TIMESTAMPTZ,
  linked_by       TEXT NOT NULL,
  linked_by_name  TEXT,
  ended_by        TEXT,
  end_reason      TEXT,
  op_id           UUID
);

-- Two groups staff said are different people. The pair is stored with face_a < face_b (as text), so it is one row.
CREATE TABLE IF NOT EXISTS face_not_same (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  face_a      UUID NOT NULL,
  face_b      UUID NOT NULL,
  op_id       UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per operation (merge, split, attach, detach, undo). It is written BEFORE anything it changes, as 'applying',
-- and flipped to 'applied' in its last transaction. A crash leaves 'applying', which recoverOps finishes.
-- status: applying | applied | undone | refused. of_op: for an undo, the op it reverses.
-- detection_ids: the detections that moved (an op above 20,000 is refused). before: what undo needs.
-- final_at: set when the undo window ends. skipped: detections that were gone at undo time (their photo was purged).
CREATE TABLE IF NOT EXISTS face_ops (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind           TEXT NOT NULL,
  status         TEXT NOT NULL,
  person_id      UUID,
  detection_ids  JSONB NOT NULL DEFAULT '[]'::jsonb,
  before         JSONB NOT NULL DEFAULT '{}'::jsonb,
  of_op          UUID,
  actor_oid      TEXT NOT NULL,
  actor_name     TEXT,
  skipped        INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  done_at        TIMESTAMPTZ,
  undone_at      TIMESTAMPTZ,
  undone_by      TEXT,
  final_at       TIMESTAMPTZ
);

-- Which groups an operation touched, one row per group (so "did a later op touch this group?" is one indexed read).
-- role: from | into | new | group. The table only grows.
CREATE TABLE IF NOT EXISTS face_op_groups (
  op_id       UUID NOT NULL,
  face_id     UUID NOT NULL,
  role        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (op_id, face_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_face_group_person_face ON face_group_person (face_id, valid_to);
CREATE INDEX ASYNC IF NOT EXISTS idx_face_group_person_person ON face_group_person (person_id, valid_to);
CREATE INDEX ASYNC IF NOT EXISTS idx_face_not_same_a ON face_not_same (face_a);
CREATE INDEX ASYNC IF NOT EXISTS idx_face_not_same_b ON face_not_same (face_b);
CREATE INDEX ASYNC IF NOT EXISTS idx_face_ops_created ON face_ops (created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_face_ops_status ON face_ops (status, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_face_op_groups_face ON face_op_groups (face_id, created_at);
