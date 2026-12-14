-- Migration 003: seasons, teams (one row per team per season) and who was on which team, when, as what.
-- Mass email data model v3, sections 3.6, 3.7 and 3.8.
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC indexes, no foreign keys (the service checks every id).
-- "Only one open row" cannot be a partial unique index in DSQL. The service checks it inside the transaction.

CREATE TABLE IF NOT EXISTS seasons (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL UNIQUE,                 -- e.g. 2026-27 Fall
  starts_on  DATE NOT NULL,
  ends_on    DATE NOT NULL,                        -- seasons may overlap (fall and spring)
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_on >= starts_on)
);

CREATE TABLE IF NOT EXISTS teams (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id            UUID NOT NULL,
  name                 TEXT NOT NULL,              -- e.g. U12 Boys Blue
  age_group            TEXT,                       -- label picked by staff, not computed
  carried_from_team_id UUID,                       -- "this team continues that team", for reports only
  status               TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by           TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (season_id, name)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_teams_season ON teams (season_id);

CREATE TABLE IF NOT EXISTS roster_memberships (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id  UUID NOT NULL,                        -- copied from the team, never changes
  team_id    UUID NOT NULL,
  person_id  UUID NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('player', 'coach', 'assistant_coach', 'manager', 'other')),
  started_on DATE NOT NULL,
  ended_on   DATE,                                 -- NULL = still on the team
  set_by     TEXT,
  set_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_by   TEXT,
  ended_at   TIMESTAMPTZ,
  note       TEXT,                                 -- short, e.g. loan, guest
  CHECK (ended_on IS NULL OR ended_on >= started_on),
  UNIQUE (team_id, person_id, role, started_on)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_roster_team ON roster_memberships (team_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_roster_person ON roster_memberships (person_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_roster_season_role ON roster_memberships (season_id, role);
