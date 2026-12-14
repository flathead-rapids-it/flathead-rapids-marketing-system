-- Migration 001: people, contact points (email now, phone later), who owns which contact point, and the audit log.
-- Mass email data model v3, sections 3.1, 3.2, 3.3 and 3.9.
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC indexes, no foreign keys (the service checks every id).
-- Opt-out and suppression are NOT here: they attach to the address and arrive in a later migration (mail_suppressions).
-- No age rules anywhere: birth_year is optional and only picks age-group audiences later.

CREATE TABLE IF NOT EXISTS people (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name        TEXT NOT NULL,
  last_name         TEXT NOT NULL,
  aka               JSONB NOT NULL DEFAULT '[]',   -- list of text: former names, for search
  birth_year        INT,                           -- year only, never a full date
  is_player         BOOLEAN NOT NULL DEFAULT false,
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'archived', 'deceased', 'merged')),
  merged_into_id    UUID,
  channel_mode      TEXT NOT NULL DEFAULT 'all' CHECK (channel_mode IN ('all', 'best')),
  consent_player_id UUID,                          -- set by a person on a match screen, never automatic
  source            TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'csv', 'upload_suggest', 'consent_match')),
  notes             TEXT,
  created_by        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by        TEXT,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_name ON people (last_name, first_name);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_player ON people (is_player, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_birth_year ON people (birth_year);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_merged_into ON people (merged_into_id);

-- One row per distinct channel and address. A family address is ONE row here and two rows in person_contact_points.
CREATE TABLE IF NOT EXISTS contact_points (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel         TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  address         TEXT NOT NULL,                   -- as first entered
  address_norm    TEXT NOT NULL,                   -- email: trimmed and lower-cased. sms: E.164
  line_type       TEXT,                            -- sms only, filled by a lookup later
  tz              TEXT,                            -- sms only
  verified_at     TIMESTAMPTZ,
  verified_method TEXT CHECK (verified_method IN ('staff', 'link_click', 'upload_code', 'import_attested', 'sms_code')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (channel, address_norm)
);

CREATE TABLE IF NOT EXISTS person_contact_points (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id        UUID NOT NULL,
  contact_point_id UUID NOT NULL,
  label            TEXT NOT NULL DEFAULT 'personal' CHECK (label IN ('personal', 'work', 'school', 'home', 'mobile', 'other')),
  priority         INT NOT NULL DEFAULT 100,
  is_primary       BOOLEAN NOT NULL DEFAULT false, -- at most one per person (the service checks)
  added_by         TEXT,
  added_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  removed_at       TIMESTAMPTZ,
  removed_by       TEXT,
  removed_reason   TEXT CHECK (removed_reason IN ('changed', 'not_theirs', 'requested', 'bounced', 'data_fix')),
  UNIQUE (person_id, contact_point_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_pcp_person ON person_contact_points (person_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_pcp_contact_point ON person_contact_points (contact_point_id);

-- Insert only for the database role (like consent_audit_log): no UPDATE, no DELETE.
CREATE TABLE IF NOT EXISTS people_audit_log (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity    TEXT NOT NULL CHECK (entity IN ('person', 'email', 'person_email', 'relationship', 'player_recipient', 'roster', 'team', 'merge', 'import')),
  entity_id UUID NOT NULL,
  person_id UUID,                                  -- the person it is about. For a link, the player.
  action    TEXT NOT NULL CHECK (action IN ('create', 'update', 'end', 'reopen', 'merge', 'archive', 'delete')),
  changes   JSONB NOT NULL DEFAULT '{}',           -- { "field": [old, new] }
  actor     TEXT NOT NULL,                         -- staff id (Entra oid), import:<id>, or system
  at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_audit_person ON people_audit_log (person_id, at);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_audit_entity ON people_audit_log (entity, entity_id);
