-- Migration 013: merging two people (GotSport possible duplicates). Written for Aurora DSQL: one DDL statement per transaction,
-- ASYNC indexes, no foreign keys (the service checks every id).
--
-- Nothing is deleted. The losing person stays as a row with status 'merged' and merged_into_id (columns from migration 001).
-- Everything the merge moved is written down here, so a merge can be undone and a re-import can still recognise the losing
-- person's identity (name, gender, birth date) and match the survivor.
--   people_merges: one row per merge. `ops` lists every row the merge changed: table, row id, the old values (before) and the
--   new values (set). Undo puts the old values back. `summary` holds the counts the person saw on the confirm step.

CREATE TABLE IF NOT EXISTS people_merges (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  survivor_id      UUID NOT NULL,
  loser_id         UUID NOT NULL,
  suggestion_id    UUID,
  status           TEXT NOT NULL DEFAULT 'merged' CHECK (status IN ('merged', 'undone')),
  choices          JSONB NOT NULL DEFAULT '{}',    -- per-field answers for conflicts: { first_name: 'survivor' | 'other', ... }
  loser_first_name TEXT NOT NULL,                  -- the losing person's identity as it was, for matching a re-import
  loser_last_name  TEXT NOT NULL,
  loser_gender     TEXT,
  loser_birth_date DATE,
  summary          JSONB NOT NULL DEFAULT '{}',
  ops              JSONB NOT NULL DEFAULT '[]',    -- [{ table, id, kind, before: {col: old}, set: {col: new} }]
  merged_by        TEXT NOT NULL,
  merged_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  undone_by        TEXT,
  undone_at        TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_merges_survivor ON people_merges (survivor_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_merges_loser ON people_merges (loser_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_merges_lastname ON people_merges (loser_last_name);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_merges_at ON people_merges (merged_at);
