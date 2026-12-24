-- Migration 001 (ads manager): accounts, plans, plan history, what exists at each platform, and the job list.
-- Written for Aurora DSQL: no foreign keys, triggers or functions, no CHECK lists (the code validates every
-- status and kind, because DSQL cannot alter a CHECK later), and every index is CREATE INDEX ASYNC.
-- One DDL statement per transaction is how the runner sends them. Each statement is safe to run twice.
-- Money is whole US cents (BIGINT), the same unit as packages/ads-core (amount_cents, max_total_cents).
-- Nothing reads or writes these tables until the executor slices land. All flags start off (migration 002).

-- One row per ad account at a platform. credential_ref is the Secrets Manager NAME, never a secret.
-- env separates sandbox from production: the code refuses to mix them (design review 4.8).
CREATE TABLE IF NOT EXISTS ad_accounts (
  id                   UUID PRIMARY KEY,
  platform             TEXT NOT NULL,
  platform_account_id  TEXT NOT NULL,
  env                  TEXT NOT NULL DEFAULT 'sandbox',   -- sandbox | production
  display_name         TEXT NOT NULL DEFAULT '',
  currency             TEXT NOT NULL DEFAULT 'USD',
  timezone             TEXT NOT NULL DEFAULT 'UTC',
  credential_ref       TEXT,
  status               TEXT NOT NULL DEFAULT 'needs_auth', -- active | needs_auth | disabled
  daily_cap_cents      BIGINT,
  monthly_cap_cents    BIGINT,
  created_by           UUID NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One plan per platform. A cross-platform campaign shares plan_group_id (ads review 2.11).
-- status: draft | pending_approval | approved | creating | created_paused | live_requested | live | paused
--         | ended | failed | failed_audit | killed
-- creative is plain JSON: the shape lives in packages/ads-core (AdPlan.creative), not in the database.
-- special_ad_categories is NOT NULL: an empty list '[]' means none, and it must be set on purpose.
CREATE TABLE IF NOT EXISTS ad_plans (
  id                       UUID PRIMARY KEY,
  plan_group_id            UUID,
  objective_id             UUID,
  media_item_id            UUID,
  platform                 TEXT NOT NULL,
  channels                 JSONB NOT NULL DEFAULT '[]',
  placements               JSONB NOT NULL DEFAULT '[]',
  account_id               UUID NOT NULL,
  name                     TEXT NOT NULL,
  status                   TEXT NOT NULL DEFAULT 'draft',
  objective_type           TEXT NOT NULL,
  geo                      JSONB NOT NULL,
  audience_presence        TEXT,
  special_ad_categories    JSONB NOT NULL DEFAULT '[]',
  owner_ack_international  BOOLEAN NOT NULL DEFAULT FALSE,
  approved_resolution_hash TEXT,
  schedule                 JSONB NOT NULL,
  budget                   JSONB NOT NULL,
  max_total_cents          BIGINT NOT NULL,
  creative                 JSONB NOT NULL DEFAULT '{}',
  version                  INTEGER NOT NULL DEFAULT 1,
  approved_by              UUID,
  approved_at              TIMESTAMPTZ,
  went_live_by             UUID,
  went_live_at             TIMESTAMPTZ,
  last_error               TEXT,
  created_by               UUID NOT NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Append-only: the database role has no UPDATE or DELETE here.
CREATE TABLE IF NOT EXISTS ad_plan_versions (
  plan_id     UUID NOT NULL,
  version     INTEGER NOT NULL,
  snapshot    JSONB NOT NULL,
  changed_by  TEXT NOT NULL,
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (plan_id, version)
);

-- What exists at the platform. One row is written right after EACH platform sub-call (review 2.8), so a crash
-- leaves a trail. ref_type: campaign | group | ad | creative. state is what we last saw (paused | active | deleted ...).
CREATE TABLE IF NOT EXISTS ad_platform_refs (
  id           UUID PRIMARY KEY,
  plan_id      UUID NOT NULL,
  platform     TEXT NOT NULL,
  ref_type     TEXT NOT NULL,
  platform_id  TEXT NOT NULL,
  unit_key     TEXT,
  name         TEXT,
  state        TEXT NOT NULL DEFAULT 'paused',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Work for the executor. idempotency_key is unique, so a repeat request cannot queue a second job.
-- job_type and state are free text checked by the code.
CREATE TABLE IF NOT EXISTS ad_jobs (
  id               UUID PRIMARY KEY,
  plan_id          UUID NOT NULL,
  job_type         TEXT NOT NULL,
  state            TEXT NOT NULL DEFAULT 'queued',
  idempotency_key  TEXT NOT NULL,
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_run_at      TIMESTAMPTZ,
  payload          JSONB NOT NULL DEFAULT '{}',
  last_error       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_ad_accounts_platform_acct ON ad_accounts (platform, platform_account_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_ad_plans_status ON ad_plans (status, platform);
CREATE INDEX ASYNC IF NOT EXISTS idx_ad_plans_group ON ad_plans (plan_group_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_ad_plans_objective ON ad_plans (objective_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_ad_platform_refs_plan ON ad_platform_refs (plan_id);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_ad_platform_refs_platform_id ON ad_platform_refs (platform, ref_type, platform_id);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_ad_jobs_idem ON ad_jobs (idempotency_key);
CREATE INDEX ASYNC IF NOT EXISTS idx_ad_jobs_due ON ad_jobs (state, next_run_at);
