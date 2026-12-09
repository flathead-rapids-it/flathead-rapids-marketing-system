-- Migration 010: saved views, a name plus the Library address-bar query string (Library DAM, design 3.3).
-- Loading a view sets the URL, so a view is also a link. Personal, or shared with the team.
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC index.
CREATE TABLE IF NOT EXISTS saved_views (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL,
  query      TEXT NOT NULL DEFAULT '',
  owner_oid  TEXT NOT NULL,
  owner_name TEXT,
  shared     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_saved_views_owner ON saved_views (owner_oid, id);
