-- Migration 001: Create consent and rights management tables
-- Run this against the consent-rights service database

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Players (athletes / subjects of media)
CREATE TABLE IF NOT EXISTS players (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name      TEXT NOT NULL,
  last_name       TEXT NOT NULL,
  email           TEXT UNIQUE,
  phone           TEXT,
  date_of_birth   DATE,
  guardian_id     UUID REFERENCES players(id),  -- for minors
  metadata        JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Consent records (one per player per consent form version)
CREATE TABLE IF NOT EXISTS consent_records (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id       UUID NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  form_version    TEXT NOT NULL,
  granted         BOOLEAN NOT NULL,
  granted_at      TIMESTAMPTZ,
  expires_at      TIMESTAMPTZ,
  signed_by       UUID,                          -- user ID of staff who recorded it
  signature_url   TEXT,
  allowed_uses    TEXT[] NOT NULL DEFAULT '{}',  -- e.g. ['website', 'social', 'print']
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Links an asset (media file) to the players appearing in it
CREATE TABLE IF NOT EXISTS asset_consent_links (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id        UUID NOT NULL,
  player_id       UUID NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  consent_id      UUID REFERENCES consent_records(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (asset_id, player_id)
);

-- Short-term overrides (e.g. emergency use before consent is fully processed)
CREATE TABLE IF NOT EXISTS consent_overrides (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id        UUID NOT NULL,
  granted_by      UUID NOT NULL,               -- user ID
  reason          TEXT NOT NULL,
  expires_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Append-only audit log
CREATE TABLE IF NOT EXISTS consent_audit_log (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type     TEXT NOT NULL CHECK (entity_type IN ('player', 'consent_record', 'asset_link', 'override')),
  entity_id       UUID NOT NULL,
  action          TEXT NOT NULL,               -- 'created', 'updated', 'deleted', 'granted', 'revoked'
  actor_id        UUID,
  diff            JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Global consent configuration (single-row keyed by org / form version)
CREATE TABLE IF NOT EXISTS consent_config (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key             TEXT NOT NULL UNIQUE,        -- e.g. 'default_form_version'
  value           TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_consent_records_player_id ON consent_records(player_id);
CREATE INDEX idx_consent_records_expires_at ON consent_records(expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX idx_asset_consent_links_asset_id ON asset_consent_links(asset_id);
CREATE INDEX idx_asset_consent_links_player_id ON asset_consent_links(player_id);
CREATE INDEX idx_consent_audit_log_entity ON consent_audit_log(entity_type, entity_id);

CREATE OR REPLACE FUNCTION set_updated_at()
  RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE TRIGGER players_updated_at
  BEFORE UPDATE ON players FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER consent_records_updated_at
  BEFORE UPDATE ON consent_records FOR EACH ROW EXECUTE FUNCTION set_updated_at();
