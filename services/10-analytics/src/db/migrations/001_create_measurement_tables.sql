-- Migration 001 (services/10-analytics): measurement core.
-- Written for Aurora DSQL: no foreign keys, arrays or triggers, every index is CREATE INDEX ASYNC.
-- Each statement is safe to run twice. The service sets updated_at itself.
-- Observation keys use the schedule slot, not fetched_at, so writing a slot twice (INSERT ... ON CONFLICT DO NOTHING) cannot double count.

-- One row per platform. Adding TikTok or YouTube is an INSERT, not DDL.
CREATE TABLE IF NOT EXISTS meas_platform (
  platform      TEXT PRIMARY KEY,               -- facebook, instagram, youtube, tiktok, linkedin, x, pinterest,
                                                -- threads, snapchat, email, sms, meta_ads, google_ads, tiktok_ads,
                                                -- amazon_ads, ttd, ...
  side          TEXT NOT NULL,                  -- organic | paid | messaging (validated in code)
  display_name  TEXT NOT NULL,
  adapter       TEXT NOT NULL,                  -- adapter id in code
  enabled       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- An organic account (Page, IG account, channel, list) or an ad account.
CREATE TABLE IF NOT EXISTS meas_account (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform            TEXT NOT NULL,
  platform_account_id TEXT NOT NULL,            -- Page id, IG user id, channel id, ad account id
  display_name        TEXT,
  currency            TEXT,                     -- ISO 4217, paid accounts
  timezone            TEXT,                     -- the account's own day boundary, if the platform has one
  credential_ref      TEXT,                     -- Secrets Manager name or ARN. Never the secret.
  status              TEXT NOT NULL DEFAULT 'active',   -- active | needs_auth | disabled
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (platform, platform_account_id)
);

-- Everything measurable: accounts' content (post, reel, video, short, story, thread, pin, email, sms),
-- the account itself ('account'), and the paid tree ('paid_campaign', 'paid_group', 'paid_ad', 'paid_flight').
CREATE TABLE IF NOT EXISTS meas_object (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL,
  platform           TEXT NOT NULL,             -- repeated so queries need no join
  platform_object_id TEXT NOT NULL,
  object_type        TEXT NOT NULL,             -- validated in code: post, image, carousel, video, short_video,
                                                -- story, thread, pin, email, sms, account, paid_campaign,
                                                -- paid_group, paid_ad, paid_flight
  parent_id          UUID,                      -- paid tree and carousel children; NULL otherwise
  title              TEXT,
  permalink          TEXT,
  duration_s         NUMERIC,                   -- video length, for watch-percent
  published_at       TIMESTAMPTZ,               -- organic publish time, or ad start
  ended_at           TIMESTAMPTZ,
  attrs              JSONB NOT NULL DEFAULT '{}', -- platform extras: status, objective, budget, bid strategy, flights
  status             TEXT NOT NULL DEFAULT 'active',  -- active | gone | stalled | ended
  next_fetch_at      TIMESTAMPTZ,               -- the collector's work queue
  fetch_stage        INTEGER NOT NULL DEFAULT 0,
  fail_count         INTEGER NOT NULL DEFAULT 0,
  last_error         TEXT,
  last_fetched_at    TIMESTAMPTZ,
  settled_at         TIMESTAMPTZ,               -- set when the platform's settling time has passed
  first_seen_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (platform, platform_object_id)
);
CREATE INDEX ASYNC IF NOT EXISTS idx_meas_object_due ON meas_object(status, next_fetch_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_meas_object_account ON meas_object(account_id, object_type);
CREATE INDEX ASYNC IF NOT EXISTS idx_meas_object_parent ON meas_object(parent_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_meas_object_published ON meas_object(published_at);

-- Links from a measured object to what we made. This is how organic and paid roll up under one campaign.
CREATE TABLE IF NOT EXISTS meas_link (
  object_id    UUID NOT NULL,
  link_type    TEXT NOT NULL,        -- organic_of | paid_for | promotes | uses_asset | utm
  target_kind  TEXT NOT NULL,        -- campaign | published_post | reel_render | asset_variant | meas_object | utm
  target_id    TEXT NOT NULL,        -- our UUID as text, or the UTM campaign code
  source       TEXT NOT NULL,        -- publisher | adapter | utm_match | manual
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (object_id, link_type, target_kind, target_id)
);
CREATE INDEX ASYNC IF NOT EXISTS idx_meas_link_target ON meas_link(target_kind, target_id);

-- Canonical registry (rows come from JSON files in the repo; see 5.1).
CREATE TABLE IF NOT EXISTS meas_metric_def (
  metric        TEXT PRIMARY KEY,
  label         TEXT NOT NULL,
  family        TEXT NOT NULL,        -- exposure | engagement | growth | video | delivery | cost | conversion
  unit          TEXT NOT NULL,        -- count | seconds | ratio | currency | curve
  dedup         TEXT NOT NULL,        -- total | unique | derived
  additive      BOOLEAN NOT NULL,
  agg_time      TEXT NOT NULL,        -- sum | last | avg_w
  agg_weight    TEXT,                 -- metric used as weight for avg_w
  value_kind    TEXT NOT NULL,        -- counter | gauge | rate | curve
  direction     TEXT NOT NULL DEFAULT 'up',   -- up | down | neutral (colors the delta chip)
  definition    TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active'
);
CREATE TABLE IF NOT EXISTS meas_dim_def (
  dim           TEXT PRIMARY KEY,
  label         TEXT NOT NULL,
  domain        TEXT NOT NULL,        -- open | closed
  values_json   JSONB NOT NULL DEFAULT '[]'
);

-- Native name -> canonical name, per platform and object type.
CREATE TABLE IF NOT EXISTS meas_metric_map (
  platform       TEXT NOT NULL,
  object_type    TEXT NOT NULL,       -- '*' = every type
  native_name    TEXT NOT NULL,
  valid_from     DATE NOT NULL,       -- mapping version; deprecations close a row with valid_to
  valid_to       DATE,
  canonical      TEXT,                -- NULL = stored natively, not shown as a canonical metric
  dim_map        JSONB NOT NULL DEFAULT '{}',   -- e.g. {"reaction_type":"$key"} or {"attr_window":"14d"}
  scale          NUMERIC NOT NULL DEFAULT 1,    -- native -> canonical unit (minutes 60, millis 0.001, micros 0.000001)
  native_unit    TEXT,
  native_dedup   TEXT,                -- total | unique
  native_period  TEXT,                -- lifetime | day | rolling_28d ...
  native_threshold_s NUMERIC,         -- view threshold if the native metric has one
  quality        TEXT NOT NULL DEFAULT 'exact',  -- exact | close | proxy
  caveat         TEXT,
  status         TEXT NOT NULL DEFAULT 'active', -- active | probe (unit unverified, hidden) | deprecated
  PRIMARY KEY (platform, object_type, native_name, valid_from)
);

-- Layer 1: what the API returned. Append-only.
CREATE TABLE IF NOT EXISTS meas_native_obs (
  object_id     UUID NOT NULL,
  native_name   TEXT NOT NULL,
  dim_key       TEXT NOT NULL DEFAULT '',        -- 'reaction_type=love' ; '' = the total
  period        TEXT NOT NULL,                   -- lifetime | day | rolling_28d
  period_start  DATE NOT NULL,                   -- 1970-01-01 for lifetime
  slot          INTEGER NOT NULL,                -- schedule slot (fetch_stage). A rerun of the same slot hits the key and is skipped
  fetched_at    TIMESTAMPTZ NOT NULL,
  value         NUMERIC,                         -- NULL unless availability = ok
  availability  TEXT NOT NULL,                   -- ok | na | pending | restricted | error
  reason        TEXT,                            -- e.g. 'empty_response', 'error 10', 'under_100_followers'
  api_version   TEXT,
  run_id        UUID,
  PRIMARY KEY (object_id, native_name, dim_key, period, period_start, slot)
);

-- Layer 3: canonical. Same key shape, canonical name, plus currency.
CREATE TABLE IF NOT EXISTS meas_obs (
  object_id     UUID NOT NULL,
  metric        TEXT NOT NULL,
  dim_key       TEXT NOT NULL DEFAULT '',
  period        TEXT NOT NULL,
  period_start  DATE NOT NULL,
  slot          INTEGER NOT NULL,                -- schedule slot (fetch_stage). A rerun of the same slot hits the key and is skipped
  fetched_at    TIMESTAMPTZ NOT NULL,
  value         NUMERIC,
  availability  TEXT NOT NULL,
  reason        TEXT,
  currency      TEXT,                            -- set only for unit = currency
  quality       TEXT NOT NULL DEFAULT 'exact',
  age_s         INTEGER,                         -- seconds since publish (organic) for stage charts
  PRIMARY KEY (object_id, metric, dim_key, period, period_start, slot)
);
CREATE INDEX ASYNC IF NOT EXISTS idx_meas_obs_metric ON meas_obs(metric, period_start);

-- Curves (retention, audience watch ratio): one row per object per fetch.
CREATE TABLE IF NOT EXISTS meas_curve (
  object_id   UUID NOT NULL,
  curve       TEXT NOT NULL,          -- retention | audience_watch_ratio
  slot        INTEGER NOT NULL,
  fetched_at  TIMESTAMPTZ NOT NULL,
  points      JSONB NOT NULL,         -- [[pos_pct, value], ...]
  PRIMARY KEY (object_id, curve, slot)
);

-- Daily values per object: native daily rows, or the difference of two lifetime snapshots.
-- Day boundary is America/Denver unless the platform gives its own day.
CREATE TABLE IF NOT EXISTS meas_obs_daily (
  object_id    UUID NOT NULL,
  metric       TEXT NOT NULL,
  dim_key      TEXT NOT NULL DEFAULT '',
  day          DATE NOT NULL,
  value        NUMERIC,
  availability TEXT NOT NULL,
  currency     TEXT,
  basis        TEXT NOT NULL,         -- native_day | snapshot_diff
  PRIMARY KEY (object_id, metric, dim_key, day)
);

-- Rollups the dashboard reads. Sentinel '' means "all". Unique metrics are not rolled up across objects.
CREATE TABLE IF NOT EXISTS meas_rollup_daily (
  day          DATE NOT NULL,
  platform     TEXT NOT NULL,         -- '' = all
  side         TEXT NOT NULL,         -- organic | paid | messaging
  campaign_id  TEXT NOT NULL,         -- our campaigns.id, '' = all, 'unlinked' = no campaign
  object_type  TEXT NOT NULL,         -- '' = all
  metric       TEXT NOT NULL,
  dim_key      TEXT NOT NULL DEFAULT '',
  value_sum    NUMERIC,             -- NULL when n_ok = 0
  n_ok         INTEGER NOT NULL,
  n_na         INTEGER NOT NULL,
  n_pending    INTEGER NOT NULL,
  currency     TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (day, platform, side, campaign_id, object_type, metric, dim_key, currency)
);

-- Per account/adapter: rate-limit memory and health.
CREATE TABLE IF NOT EXISTS meas_adapter_state (
  account_id      UUID PRIMARY KEY,
  window_start    TIMESTAMPTZ,
  calls_in_window INTEGER NOT NULL DEFAULT 0,
  usage_json      JSONB,                  -- last rate-limit header, as returned
  blocked_until   TIMESTAMPTZ,
  last_ok_at      TIMESTAMPTZ,
  last_error      TEXT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per collector run, for the freshness banner and debugging.
CREATE TABLE IF NOT EXISTS meas_run (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         TEXT NOT NULL,             -- tick | account_daily | rollup | remap | discover
  started_at   TIMESTAMPTZ NOT NULL,
  finished_at  TIMESTAMPTZ,
  calls        INTEGER NOT NULL DEFAULT 0,
  objects      INTEGER NOT NULL DEFAULT 0,
  errors       INTEGER NOT NULL DEFAULT 0,
  note         TEXT
);
