-- Migration 001: Create users table
-- Written for Aurora DSQL: no arrays, triggers, functions or partial/GIN indexes,
-- and every index is CREATE INDEX ASYNC. Each statement is safe to run twice.

CREATE TABLE IF NOT EXISTS users (
  id           UUID PRIMARY KEY,            -- the Entra object ID (oid claim); same value in every service
  email        TEXT NOT NULL UNIQUE,        -- UNIQUE already gives us an index on email
  display_name TEXT NOT NULL,
  roles        JSONB NOT NULL DEFAULT '[]', -- list of text, e.g. ["admin"]; the service checks it before writing
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login   TIMESTAMPTZ
);
