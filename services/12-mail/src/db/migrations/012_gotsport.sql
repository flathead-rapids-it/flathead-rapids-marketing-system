-- Migration 012: GotSport CSV import (players, coaches, teams).
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC indexes, no foreign keys (the service checks every id).
--
-- Star schema (Kimball), mapped onto the tables that already exist:
--   dimensions   people (person, surrogate key id; natural key = name + gender + birth_date), teams (team, surrogate key id;
--                natural key = gotsport_team_id within a season), seasons, contact_points (conformed: one row per address)
--   facts        roster_memberships (person x team x role, dated), person_relationships (player x guardian, dated)
--   history      gs_team_versions = slowly changing dimension type 2 for team attributes (valid_from, valid_to)
--                gs_person_ids    = bridge from a GotSport id to a person (many GotSport ids may point at one person)
--   audit        gs_import_runs (one row per uploaded file), gs_import_rows (one row per CSV line and what happened to it)
--   review       gs_dup_suggestions = possible duplicates a person decides on. Never merged by the import.
-- Health data (allergies, medical, insurance, physician, emergency contacts) is NOT read or stored.

-- Full birth date. Optional. birth_year stays and is filled from it.
ALTER TABLE people ADD COLUMN IF NOT EXISTS birth_date DATE;

CREATE INDEX ASYNC IF NOT EXISTS idx_people_birth_date ON people (birth_date);

ALTER TABLE teams ADD COLUMN IF NOT EXISTS gotsport_team_id TEXT;

ALTER TABLE teams ADD COLUMN IF NOT EXISTS gotsoccer_team_id TEXT;

ALTER TABLE teams ADD COLUMN IF NOT EXISTS gender TEXT;

ALTER TABLE teams ADD COLUMN IF NOT EXISTS level TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_teams_gotsport ON teams (gotsport_team_id);

-- Who made a roster row. NULL = staff by hand. 'gotsport' = the import (only these are ever closed by the import).
ALTER TABLE roster_memberships ADD COLUMN IF NOT EXISTS source TEXT;

CREATE TABLE IF NOT EXISTS gs_import_runs (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind           TEXT NOT NULL CHECK (kind IN ('players', 'coaches', 'teams')),
  filename       TEXT,
  file_sha256    TEXT NOT NULL,
  season_id      UUID NOT NULL,
  status         TEXT NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded', 'previewing', 'previewed', 'applying', 'applied', 'failed')),
  row_count      INT NOT NULL,                     -- people or teams after lines of the same person are joined
  file_notes     JSONB NOT NULL DEFAULT '{}',      -- lines in the file, lines joined, columns ignored
  preview_counts JSONB,
  preview_hash   TEXT,
  applied_counts JSONB NOT NULL DEFAULT '{}',
  last_error     TEXT,
  lease_until    TIMESTAMPTZ,
  uploaded_by    TEXT NOT NULL,
  uploaded_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  previewed_at   TIMESTAMPTZ,
  applied_by     TEXT,
  applied_at     TIMESTAMPTZ,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_gs_runs_uploaded ON gs_import_runs (uploaded_at);

CREATE TABLE IF NOT EXISTS gs_import_rows (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id     UUID NOT NULL,
  row_no     INT NOT NULL,
  ref        TEXT,                                 -- the GotSport id of the row (player id or team id)
  label      TEXT,                                 -- name shown in the screen (staff only)
  data       JSONB NOT NULL,                       -- only the columns the import uses
  errors     JSONB NOT NULL DEFAULT '[]',
  warnings   JSONB NOT NULL DEFAULT '[]',
  preview    JSONB,                                -- { outcome, counts, warnings } from the dry run
  result     JSONB,                                -- { outcome, counts, warnings } from apply
  person_id  UUID,
  UNIQUE (run_id, row_no)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_gs_rows_run ON gs_import_rows (run_id, row_no);

CREATE TABLE IF NOT EXISTS gs_person_ids (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       TEXT NOT NULL CHECK (kind IN ('player', 'coach')),
  ext_id     TEXT NOT NULL,
  person_id  UUID NOT NULL,
  run_id     UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (kind, ext_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_gs_person_ids_person ON gs_person_ids (person_id);

CREATE TABLE IF NOT EXISTS gs_team_versions (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id    UUID NOT NULL,
  attrs      JSONB NOT NULL,                       -- name, age, gender, level, gotsoccer id as the file said
  valid_from DATE NOT NULL,
  valid_to   DATE,                                 -- NULL = current
  run_id     UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_gs_team_versions_team ON gs_team_versions (team_id);

CREATE TABLE IF NOT EXISTS gs_dup_suggestions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person_a    UUID NOT NULL,                       -- the person that was already known
  person_b    UUID,                                -- the person the import made or matched. NULL: a row was held (blank date or gender)
  reason      TEXT NOT NULL CHECK (reason IN ('name_typo', 'same_name_other_birth_date', 'same_birth_date_other_gender', 'same_name_blank_field', 'contact_name_variant')),
  run_id      UUID NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'merged')),
  decided_by  TEXT,
  decided_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_gs_dup_status ON gs_dup_suggestions (status, created_at);
