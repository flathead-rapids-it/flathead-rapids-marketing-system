-- Migration 006 (ads manager): one-time `state` values for the Amazon Ads authorization grant (Settings > Credentials).
-- Insert-only on purpose (the credentials role cannot UPDATE or DELETE ad tables). key is kind + ':' + sha256(state):
--   'i:<hash>' the state was issued to user_id until expires_at.
--   'u:<hash>' the state was used. The PRIMARY KEY makes the second insert fail, so a state works once even with two
--              callbacks at the same moment. Never the state itself, never a code or a token.
-- Rows are tiny and not removed; shortcut: add a clean-up job if the table ever matters (one admin click per row).
-- Safe to run twice. Aurora DSQL: one DDL statement. Apply BEFORE deploying the credentials Lambda (the deploy workflow skips when migrations change).
CREATE TABLE IF NOT EXISTS ad_oauth_state (
  key        TEXT PRIMARY KEY,
  channel    TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
