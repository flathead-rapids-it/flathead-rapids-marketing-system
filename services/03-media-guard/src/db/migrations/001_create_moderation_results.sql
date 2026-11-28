-- Migration 001: Create moderation_results table
-- Run this against the media-guard service database

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS moderation_results (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id         UUID NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'approved', 'rejected', 'manual_review')),
  -- Rekognition scores (0-100); NULL until automated check runs
  score_explicit  NUMERIC(5, 2),
  score_violence  NUMERIC(5, 2),
  score_hate      NUMERIC(5, 2),
  -- Manual review fields
  reviewed_by     UUID,                        -- user ID of reviewer
  review_note     TEXT,
  reviewed_at     TIMESTAMPTZ,
  -- Timestamps
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_moderation_results_file_id ON moderation_results(file_id);
CREATE INDEX idx_moderation_results_status ON moderation_results(status);

-- Auto-update updated_at
CREATE OR REPLACE FUNCTION set_updated_at()
  RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE TRIGGER moderation_results_updated_at
  BEFORE UPDATE ON moderation_results
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
