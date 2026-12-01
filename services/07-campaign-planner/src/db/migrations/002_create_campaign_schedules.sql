-- Migration 002: scheduled posts, one row per campaign channel
-- Written for Aurora DSQL: no foreign keys, arrays, triggers or functions, and every index is
-- CREATE INDEX ASYNC. The service sets updated_at itself in every UPDATE.
-- A scheduled campaign stays 'approved'. The campaign becomes 'posted' when its last channel posts.
-- Each statement is safe to run twice.

CREATE TABLE IF NOT EXISTS campaign_schedules (
  campaign_id    UUID NOT NULL,
  channel        TEXT NOT NULL CHECK (channel IN ('facebook', 'instagram')),
  scheduled_at   TIMESTAMPTZ NOT NULL,            -- UTC. The portal shows America/Denver.
  -- scheduled -> firing -> done | failed | unknown.  cancelled = the user cancelled it.
  state          TEXT NOT NULL DEFAULT 'scheduled' CHECK (state IN ('scheduled', 'firing', 'done', 'failed', 'unknown', 'cancelled')),
  dry_run        BOOLEAN NOT NULL DEFAULT FALSE,  -- a dry-run schedule fires the dry-run path
  scheduled_by   UUID NOT NULL,                   -- Entra oid of the manager who set it
  attempts       INT NOT NULL DEFAULT 0,          -- part of the Publisher idempotency key
  reuse_key      BOOLEAN NOT NULL DEFAULT FALSE,  -- last outcome was unknown: retry with the same key
  fired_at       TIMESTAMPTZ,
  result         JSONB,                           -- the Publisher answer, or an error code and message
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, channel)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_campaign_schedules_state_time ON campaign_schedules(state, scheduled_at);

-- campaign_approvals is not changed: DSQL cannot alter its CHECK list, so schedule history lives here.
