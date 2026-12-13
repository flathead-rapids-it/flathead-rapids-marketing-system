-- Migration 007: opt-out and suppression, kept on the ADDRESS (mass email data model v3, section 6).
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC indexes, no foreign keys (the service checks every id).
-- Needs only migration 001 (contact_points). It does not need the sends tables: send_id is a plain optional UUID.
-- No person-level hold, no age rules. A shared address has one row here and it blocks mail for everyone who owns it.

CREATE TABLE IF NOT EXISTS mail_suppressions (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel          TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'sms')),
  address_norm     TEXT NOT NULL,
  contact_point_id UUID,
  -- marketing: stops marketing mail. all: stops every mail (a hard bounce, or staff chose "all").
  scope            TEXT NOT NULL CHECK (scope IN ('marketing', 'all')),
  -- link and one_click come from the recipient. bounce and complaint come from SES. staff comes from a person in the portal.
  source           TEXT NOT NULL CHECK (source IN ('link', 'one_click', 'staff', 'bounce', 'complaint')),
  reason_code      TEXT NOT NULL CHECK (reason_code IN ('too_many', 'not_relevant', 'child_left', 'never_signed_up', 'other', 'prefer_not_to_say', 'not_asked')),
  reason_text      TEXT,
  send_id          UUID,                           -- the mail the person came from, when the token named one. Display only.
  set_by           TEXT,                           -- Entra object id for staff, empty for the recipient and for SES
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (channel, address_norm, scope)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_suppressions_cp ON mail_suppressions (contact_point_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_suppressions_created ON mail_suppressions (created_at);

-- Append-only history. A removed row is gone from mail_suppressions but stays here.
CREATE TABLE IF NOT EXISTS mail_contact_events (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_point_id UUID NOT NULL,
  channel          TEXT NOT NULL DEFAULT 'email',
  event            TEXT NOT NULL CHECK (event IN ('opt_out', 'opt_in', 'staff_added', 'staff_removed', 'bounce', 'complaint')),
  scope            TEXT CHECK (scope IN ('marketing', 'all')),
  source           TEXT CHECK (source IN ('link', 'one_click', 'staff', 'bounce', 'complaint')),
  reason_code      TEXT,
  send_id          UUID,
  person_id        UUID,                           -- filled when staff act from a person's page
  actor            TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_contact_events_cp ON mail_contact_events (contact_point_id, created_at);
