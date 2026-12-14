-- Migration 002: who is linked to which player, and which address gets mail about which player.
-- Mass email data model v3, sections 3.4 and 3.5.
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC indexes, no foreign keys (the service checks every id).
-- "Only one open row" cannot be a partial unique index in DSQL. The service checks it inside the transaction.

CREATE TABLE IF NOT EXISTS person_relationships (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id     UUID NOT NULL,
  contact_id    UUID NOT NULL,
  relation      TEXT NOT NULL CHECK (relation IN ('parent', 'step_parent', 'guardian', 'grandparent', 'sibling', 'other')),
  relation_note TEXT,
  started_on    DATE NOT NULL,
  ended_on      DATE,                              -- NULL = open
  end_reason    TEXT CHECK (end_reason IN ('changed', 'no_longer_involved', 'requested', 'data_fix', 'deceased', 'other')),
  set_by        TEXT,
  set_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_by      TEXT,
  ended_at      TIMESTAMPTZ,
  source        TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'csv', 'consent_match')),
  CHECK (player_id <> contact_id),
  UNIQUE (player_id, contact_id, relation, started_on)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_relationships_player ON person_relationships (player_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_relationships_contact ON person_relationships (contact_id);

-- relationship_id NULL means "the player's own address".
CREATE TABLE IF NOT EXISTS player_recipients (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id               UUID NOT NULL,
  person_contact_point_id UUID NOT NULL,
  relationship_id         UUID,
  started_on              DATE NOT NULL,
  ended_on                DATE,
  set_by                  TEXT,
  set_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_by                TEXT,
  ended_at                TIMESTAMPTZ,
  -- relationship_id is in the key (data model v3 had only player, address, date): one adult who is both parent and
  -- guardian of the player has two relationships and may use the same address for both, starting the same day.
  -- NULL (own address) rows are not covered by the key, the service checks them.
  UNIQUE (player_id, person_contact_point_id, relationship_id, started_on)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_recipients_player ON player_recipients (player_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_recipients_pcp ON player_recipients (person_contact_point_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_recipients_relationship ON player_recipients (relationship_id);
