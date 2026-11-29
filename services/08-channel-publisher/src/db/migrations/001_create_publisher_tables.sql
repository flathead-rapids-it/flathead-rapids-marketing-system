-- Migration 001: Channel Publisher history
-- Written for Aurora DSQL: no foreign keys, arrays or triggers, and every index is
-- CREATE INDEX ASYNC. The service sets updated_at itself in every UPDATE.
-- Each statement is safe to run twice.

-- One row per real publish request. The unique key is what stops a double post:
-- the row is written BEFORE Meta is called, and a repeated key cannot insert again.
CREATE TABLE IF NOT EXISTS publish_attempts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key  TEXT NOT NULL UNIQUE,
  campaign_id      UUID NOT NULL,
  attempted_by     TEXT NOT NULL,                -- Entra oid of the caller
  targets          JSONB NOT NULL DEFAULT '[]',
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per channel per request (and per dry run).
-- 'unknown' means Meta did not answer; it is never retried automatically.
CREATE TABLE IF NOT EXISTS published_posts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id        UUID,                         -- NULL for dry runs
  campaign_id       UUID NOT NULL,
  channel           TEXT NOT NULL CHECK (channel IN ('facebook', 'instagram')),
  channel_post_id   TEXT,
  asset_variant_ids JSONB NOT NULL DEFAULT '[]',
  caption           TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('pending', 'published', 'failed', 'unknown', 'dry_run', 'deleted')),
  attempted_by      TEXT NOT NULL,
  published_at      TIMESTAMPTZ,
  error             TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_published_posts_campaign_id ON published_posts(campaign_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_published_posts_attempt_id ON published_posts(attempt_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_published_posts_created_at ON published_posts(created_at);
