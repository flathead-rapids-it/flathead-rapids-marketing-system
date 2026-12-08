-- Migration 007: what changed on a photo, who did it (Library DAM, design 3.9).
-- Append only: the service only inserts. diff holds the old and new values, so Undo can restore them.
-- actor_name is stored at write time because services must not read each other's tables.
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC index.
CREATE TABLE IF NOT EXISTS asset_activity (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id    UUID NOT NULL,
  actor_oid   TEXT,
  actor_name  TEXT,
  action      TEXT NOT NULL,
  diff        JSONB NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_asset_activity_asset ON asset_activity (asset_id, created_at, id);
