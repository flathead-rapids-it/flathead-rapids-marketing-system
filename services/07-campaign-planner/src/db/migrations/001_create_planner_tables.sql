-- Migration 001: Campaign Planner tables
-- Written for Aurora DSQL: no foreign keys, arrays, triggers or functions, and every index is
-- CREATE INDEX ASYNC. The service sets updated_at itself in every UPDATE.
-- Each statement is safe to run twice.

CREATE TABLE IF NOT EXISTS campaigns (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name             TEXT NOT NULL,
  objective        TEXT NOT NULL CHECK (objective IN ('competitive_registration', 'rec_registration', 'tournament_indoor', 'tournament_outdoor', 'donation', 'awareness')),
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'posted')),
  media_type       TEXT NOT NULL CHECK (media_type IN ('free', 'paid', 'both')),
  budget_total     NUMERIC,
  budget_spent     NUMERIC NOT NULL DEFAULT 0,
  flight_start     DATE NOT NULL,
  flight_end       DATE NOT NULL,
  target_audience  JSONB NOT NULL DEFAULT '{}',
  goal_metric      TEXT NOT NULL,
  goal_value       NUMERIC NOT NULL,
  caption          TEXT NOT NULL DEFAULT '',
  targets          JSONB NOT NULL DEFAULT '[]',   -- list of 'facebook' / 'instagram'
  created_by       UUID NOT NULL,                 -- Entra oid
  approved_by      UUID,                          -- Entra oid, from the token
  rejected_reason  TEXT,
  -- Post-now bookkeeping. publish_attempts is the number of the current attempt; it is part of
  -- the Publisher idempotency key. publish_state: in_flight | failed | unknown (NULL = never tried).
  publish_attempts INT NOT NULL DEFAULT 0,
  publish_state    TEXT,
  publish_started_at TIMESTAMPTZ,
  publish_result   JSONB,                         -- the Publisher response (post ids and status)
  posted_at        TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS campaign_assets (
  campaign_id      UUID NOT NULL,
  asset_variant_id UUID NOT NULL,                 -- an Asset Studio variant
  caption          TEXT,                          -- optional per-asset caption
  channels         JSONB NOT NULL DEFAULT '[]',   -- optional per-asset target channels
  added_by         UUID NOT NULL,
  added_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, asset_variant_id)
);

-- Append-only audit trail of who did what to a campaign.
CREATE TABLE IF NOT EXISTS campaign_approvals (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id      UUID NOT NULL,
  action           TEXT NOT NULL CHECK (action IN ('submitted', 'approved', 'rejected', 'post_attempted')),
  actor            UUID NOT NULL,
  reason           TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_campaigns_status ON campaigns(status);
CREATE INDEX ASYNC IF NOT EXISTS idx_campaigns_created_by ON campaigns(created_by);
CREATE INDEX ASYNC IF NOT EXISTS idx_campaigns_created_at ON campaigns(created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_campaign_approvals_campaign_id ON campaign_approvals(campaign_id);
