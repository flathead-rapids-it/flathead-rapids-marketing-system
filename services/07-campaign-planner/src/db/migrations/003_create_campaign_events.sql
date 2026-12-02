-- Migration 003: history of lifecycle steps (revised, withdrawn)
-- Written for Aurora DSQL: no foreign keys, triggers or functions, and every index is CREATE INDEX ASYNC.
-- campaign_approvals is not changed: DSQL cannot alter its CHECK list, so its action words stay
-- submitted | approved | rejected | post_attempted. New words go here. There is no CHECK on action,
-- so a later word needs no migration. GET /campaigns/:id/history reads both tables.
-- Each statement is safe to run twice.

CREATE TABLE IF NOT EXISTS campaign_events (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id      UUID NOT NULL,
  action           TEXT NOT NULL,
  actor            UUID NOT NULL,
  reason           TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_campaign_events_campaign_id ON campaign_events(campaign_id);
