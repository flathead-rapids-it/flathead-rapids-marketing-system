-- Migration 011: what SES tells us afterwards (delivery, bounce, complaint, delay, reject, and open / click if tracking is ever switched on).
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC indexes, no foreign keys, no counters on hot rows
-- (every number in a report is computed from these rows and from mail_recipients.status).
-- Append only. The events worker writes a row and its effects in ONE transaction, and `dedupe_key` is UNIQUE,
-- so a second delivery of the same SES event changes nothing.

CREATE TABLE IF NOT EXISTS mail_events (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  send_id        UUID,                                  -- null when the mail was not one of our sends (a test send, or an unknown message id)
  recipient_id   UUID,
  channel        TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'sms')),
  event_type     TEXT NOT NULL CHECK (event_type IN ('send', 'delivery', 'bounce', 'complaint', 'delivery_delay', 'reject', 'rendering_failure', 'open', 'click')),
  address_norm   TEXT,                                  -- the address the event is about (lower case)
  ses_message_id TEXT,
  dedupe_key     TEXT NOT NULL UNIQUE,
  occurred_at    TIMESTAMPTZ NOT NULL,
  detail         JSONB NOT NULL DEFAULT '{}',           -- bounce_type, sub_type, feedback type, link. Never an IP address or a user agent.
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_events_send ON mail_events (send_id, event_type);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_events_recipient ON mail_events (recipient_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_mail_events_address ON mail_events (address_norm, event_type, occurred_at);
