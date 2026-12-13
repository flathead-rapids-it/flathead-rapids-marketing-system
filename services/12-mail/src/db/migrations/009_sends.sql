-- Migration 009: sends, one row per address (recipients), the players an address is about, the global kill switch, an audit log.
-- Mass email data model v3 (3.10) and design 3.2/8. Written for Aurora DSQL: one DDL statement per transaction,
-- ASYNC indexes, no foreign keys (the service checks every id), no counters on hot rows (counts are computed).
-- Numbers 006 (M4 imports) and 010 (M9 events) belong to other PRs. Gaps are fine: files run in name order.

-- A send. Status moves only forward through src/lib/send-state.ts:
--   draft -> queued -> sending -> sent;  queued|sending <-> paused;  draft|queued|sending|paused -> canceled.
-- (M7b adds `scheduled` between draft and queued: the CHECK already allows it.)
CREATE TABLE IF NOT EXISTS mail_sends (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                      TEXT NOT NULL,
  type                      TEXT NOT NULL CHECK (type IN ('marketing', 'guaranteed')),
  status                    TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'queued', 'sending', 'paused', 'sent', 'canceled', 'failed')),
  purpose                   TEXT,                       -- guaranteed only: why this must reach everyone (typed by the sender)
  sender_id                 UUID NOT NULL,
  -- Pinned when the send is created, so editing the content later never changes this mail.
  content_version_id        UUID NOT NULL,
  email_template_version_id UUID NOT NULL,
  subject                   TEXT NOT NULL,
  preheader                 TEXT NOT NULL,
  audience                  JSONB NOT NULL,             -- { deliver_to, rule, as_of?, type } exactly what the resolver is given
  channels                  JSONB NOT NULL DEFAULT '["email"]',
  recipient_count           INT,                        -- addresses to mail, written once when the audience is frozen
  frozen_at                 TIMESTAMPTZ,                -- the audience is copied into mail_recipients; never again
  scheduled_at              TIMESTAMPTZ,                -- M7b
  started_at                TIMESTAMPTZ,
  finished_at               TIMESTAMPTZ,
  test_sent_at              TIMESTAMPTZ,
  pause_reason              TEXT,
  paused_by                 TEXT,
  error                     TEXT,
  created_by                TEXT,
  updated_by                TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_sends_status ON mail_sends (status, scheduled_at);

-- One row per (send, channel, address). Skipped addresses are rows too (status skipped + skip_reason), so a report can add up.
-- status: pending -> sending -> sent (later delivered, bounced, complained from M9) | failed | unknown (M7b sweeper) | dry | skipped.
CREATE TABLE IF NOT EXISTS mail_recipients (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  send_id            UUID NOT NULL,
  channel            TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'sms')),
  address            TEXT NOT NULL,
  address_norm       TEXT NOT NULL,
  contact_point_id   UUID,
  greeting_person_id UUID,                              -- null = the template says "there"
  first_name         TEXT,
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'skipped', 'failed', 'unknown', 'dry')),
  skip_reason        TEXT,
  ses_message_id     TEXT,
  attempts           INT NOT NULL DEFAULT 0,
  enqueued_at        TIMESTAMPTZ,                       -- when the queue accepted it. NULL = not queued (or given back by a paused worker)
  sent_at            TIMESTAMPTZ,
  error              TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (send_id, channel, address_norm)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_recipients_send_status ON mail_recipients (send_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_recipients_message ON mail_recipients (ses_message_id);

-- Which players an address was mailed about (frozen with the recipient). Gives {{player_first_names}} and "who got mail about Joey".
CREATE TABLE IF NOT EXISTS mail_recipient_players (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id      UUID NOT NULL,
  send_id           UUID NOT NULL,
  player_id         UUID NOT NULL,
  player_first_name TEXT NOT NULL,
  link_id           UUID,                               -- player_recipients.id (null for a person's own address)
  person_id         UUID,                               -- the address owner who matched
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (recipient_id, player_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_recipient_players_send ON mail_recipient_players (send_id);

-- The global kill switch: one row, id 'global'. No row = not paused. The send gate reads it before EVERY message.
CREATE TABLE IF NOT EXISTS mail_send_control (
  id         TEXT PRIMARY KEY,
  paused     BOOLEAN NOT NULL DEFAULT FALSE,
  reason     TEXT,
  set_by     TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Append-only: who created, tested, started, paused, resumed or canceled which send, and every kill switch change.
CREATE TABLE IF NOT EXISTS mail_send_log (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  send_id    UUID,
  event      TEXT NOT NULL,
  detail     JSONB NOT NULL DEFAULT '{}',
  actor      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_send_log_send ON mail_send_log (send_id, created_at);
