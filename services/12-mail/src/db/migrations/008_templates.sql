-- Migration 008: senders, email layouts (templates) and message contents with immutable versions.
-- Mass email data model v3, sections 3.10 (senders) and 3.12 (message_contents, message_content_versions; email fields only).
-- Written for Aurora DSQL: one DDL statement per transaction, ASYNC indexes, no foreign keys (the service checks every id).
-- Numbers 003 to 007 belong to M2b, M4 and M5. Gaps are fine: files run in name order.

-- A From address. `kind` picks the SES configuration set (marketing or guaranteed) at send time.
CREATE TABLE IF NOT EXISTS mail_senders (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel             TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'sms')),
  kind                TEXT NOT NULL CHECK (kind IN ('marketing', 'guaranteed')),
  sender_ref          TEXT NOT NULL,                   -- email: the part before @. sms (later): the number or origination id
  from_address        TEXT NOT NULL,                   -- email: sender_ref@flatheadrapids.com
  display_name        TEXT NOT NULL,
  reply_to            TEXT,                            -- the shared mailbox, NULL = no Reply-To header
  registration_ref    TEXT,                            -- 10DLC campaign id (sms only)
  registration_status TEXT,
  active              BOOLEAN NOT NULL DEFAULT TRUE,
  created_by          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (channel, sender_ref)
);

INSERT INTO mail_senders (kind, sender_ref, from_address, display_name)
VALUES ('marketing', 'news', 'news@flatheadrapids.com', 'Flathead Rapids')
ON CONFLICT (channel, sender_ref) DO NOTHING;

INSERT INTO mail_senders (kind, sender_ref, from_address, display_name)
VALUES ('guaranteed', 'office', 'office@flatheadrapids.com', 'Flathead Rapids Club Office')
ON CONFLICT (channel, sender_ref) DO NOTHING;

-- An email layout. The MJML lives in mail_template_versions.
CREATE TABLE IF NOT EXISTS mail_templates (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('marketing', 'guaranteed')),
  starter_key     TEXT,                                -- set when it began as one of the starters
  archived        BOOLEAN NOT NULL DEFAULT FALSE,
  current_version INT NOT NULL DEFAULT 0,
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Immutable: a change is a new version. Only approved_by and approved_at are written later (a guaranteed layout
-- needs an admin's approval before any content may use it).
CREATE TABLE IF NOT EXISTS mail_template_versions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id   UUID NOT NULL,
  version       INT NOT NULL,
  mjml          TEXT NOT NULL,
  text_override TEXT,                                  -- hand-written plain text part, NULL = generated from the HTML
  note          TEXT,
  lint          JSONB NOT NULL DEFAULT '{}',    -- lint of the layout with sample content, at save time
  approved_by   TEXT,
  approved_at   TIMESTAMPTZ,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (template_id, version)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_template_versions_template ON mail_template_versions (template_id);

-- The thing staff write once. v1 fills only the email fields.
CREATE TABLE IF NOT EXISTS message_contents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT NOT NULL,
  archived        BOOLEAN NOT NULL DEFAULT FALSE,
  current_version INT NOT NULL DEFAULT 0,
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Immutable. sms_text, web_title and web_html stay NULL until SMS and hosted pages are built.
CREATE TABLE IF NOT EXISTS message_content_versions (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  content_id                UUID NOT NULL,
  version                   INT NOT NULL,
  subject                   TEXT NOT NULL,
  preheader                 TEXT NOT NULL,
  body                      JSONB NOT NULL,            -- { slots: {name: text}, images: [{src, width, height, bytes, format}] }
  sms_text                  TEXT,
  web_title                 TEXT,
  web_html                  TEXT,
  email_template_version_id UUID,
  lint                      JSONB NOT NULL DEFAULT '{}',
  created_by                TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (content_id, version)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_content_versions_content ON message_content_versions (content_id);
