-- Migration 002: one-time codes that prove an uploader owns an email or phone number.
-- Written for Aurora DSQL: every index is CREATE INDEX ASYNC, no partial indexes, no foreign keys.
-- The code itself is never stored, only a keyed hash. ip_hash is a keyed hash, not the address.

CREATE TABLE IF NOT EXISTS contact_verifications (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        TEXT NOT NULL CHECK (kind IN ('email', 'phone')),
  contact     TEXT NOT NULL,                  -- lower-case email, or phone in E.164
  code_hash   TEXT NOT NULL,
  ip_hash     TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  used        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contact_verifications_contact ON contact_verifications(contact);
CREATE INDEX ASYNC IF NOT EXISTS idx_contact_verifications_ip_hash ON contact_verifications(ip_hash);
