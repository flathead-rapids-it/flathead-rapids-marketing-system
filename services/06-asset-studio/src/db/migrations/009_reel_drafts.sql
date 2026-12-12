-- Migration 009: Reel drafts kept on the server, so the Reel maker's picks show up on every phone and computer.
-- Written for Aurora DSQL: no foreign keys, no serials, every index is CREATE INDEX ASYNC.
-- id is the 8-character ?draft= ID the maker makes (letters and digits). state is the maker's draft as JSON (the portal's ReelDraft).
-- The service sets updated_at itself in every write.

CREATE TABLE IF NOT EXISTS reel_drafts (
  id          TEXT PRIMARY KEY,
  state       JSONB NOT NULL,
  title       TEXT,
  step        TEXT,
  photo_count INTEGER,
  cover_asset_id UUID,               -- first picked photo (or video), for the small picture in the Drafts list
  made_id     UUID,                  -- the Reel made from this draft, once there is one
  created_by  TEXT NOT NULL,         -- Entra oid of the caller
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_reel_drafts_updated_at ON reel_drafts(updated_at);
