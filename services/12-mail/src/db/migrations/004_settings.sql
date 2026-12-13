-- Migration 004: mail settings, one row per key. Only keys listed in src/lib/settings.ts can be written.
-- A key with no row has its default. The send mode is NOT here: it comes from the MAIL_SEND_MODE environment variable.

CREATE TABLE IF NOT EXISTS mail_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
