-- Migration 010: physical (postal) addresses of a person. For club records only: nothing here is read by the audience
-- resolver, the send pipeline or any worker, so a postal address can never change who gets an email.
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC indexes, no foreign keys (the service checks person_id).
-- History works like person_contact_points: a row is closed with removed_at, never deleted. Edits go to people_audit_log.
-- (Phone numbers need no table: they are contact_points rows with channel 'sms', see data model v3 section 3.2.)

CREATE TABLE IF NOT EXISTS person_postal_addresses (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id      UUID NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'home' CHECK (kind IN ('home', 'mailing', 'other')),
  line1          TEXT NOT NULL,
  line2          TEXT,
  city           TEXT NOT NULL,
  region         TEXT,                             -- US: two letter state code
  postal_code    TEXT,                             -- US: 12345 or 12345-6789
  country        TEXT NOT NULL DEFAULT 'US',       -- ISO 3166-1 alpha-2, upper case
  created_by     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by     TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  removed_at     TIMESTAMPTZ,
  removed_by     TEXT,
  removed_reason TEXT CHECK (removed_reason IN ('changed', 'not_theirs', 'requested', 'data_fix'))
);

CREATE INDEX ASYNC IF NOT EXISTS idx_postal_person ON person_postal_addresses (person_id);

-- Gender, optional (NULL = not recorded). Checked in code against female, male
-- (DSQL cannot add a CHECK with ADD COLUMN). A club record only: no audience, send or suppression code reads it.
ALTER TABLE people ADD COLUMN IF NOT EXISTS gender TEXT;
