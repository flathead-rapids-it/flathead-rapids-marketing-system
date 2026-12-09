-- Migration 005: Posts inside a campaign (expand step). Nothing reads these tables yet.
-- Written for Aurora DSQL: no foreign keys, triggers or functions, no CHECK lists (the code validates kind,
-- channel and state, because DSQL cannot alter a CHECK later), and every index is CREATE INDEX ASYNC.
-- One DDL statement per transaction is how the runner sends them. Each statement is safe to run twice.
-- Rule used by migration 006: a legacy campaign becomes one post whose id equals the campaign id.

CREATE TABLE IF NOT EXISTS campaign_posts (
  id            UUID PRIMARY KEY,
  campaign_id   UUID NOT NULL,
  kind          TEXT NOT NULL,                       -- image | carousel | reel | story
  channels      JSONB NOT NULL DEFAULT '[]',         -- list of 'facebook' / 'instagram'
  caption       TEXT NOT NULL DEFAULT '',
  paid          BOOLEAN NOT NULL DEFAULT FALSE,
  paid_budget   NUMERIC,
  position      INT NOT NULL DEFAULT 0,
  state         TEXT NOT NULL DEFAULT 'draft',       -- draft | ready | posted. Approval stays on the campaign.
  composed_by   TEXT,                                -- human | ai
  created_by    UUID NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS campaign_post_assets (
  post_id           UUID NOT NULL,
  asset_variant_id  UUID NOT NULL,
  caption           TEXT,
  channels          JSONB NOT NULL DEFAULT '[]',
  position          INT NOT NULL DEFAULT 0,
  overlay           JSONB,                           -- reserved for stamps and text (later PRs)
  added_by          UUID NOT NULL,
  added_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, asset_variant_id)
);

CREATE TABLE IF NOT EXISTS campaign_post_reels (
  post_id            UUID PRIMARY KEY,
  render_id          UUID NOT NULL,
  audio_id           TEXT,
  audio_title        TEXT,
  audio_artist       TEXT,
  audio_duration_ms  INTEGER,
  audio_volume       INTEGER,
  video_volume       INTEGER,
  share_to_feed      BOOLEAN NOT NULL DEFAULT TRUE,
  cover_ms           INTEGER,
  is_ai_generated    BOOLEAN NOT NULL DEFAULT FALSE,
  added_by           UUID NOT NULL,
  added_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Same columns as campaign_schedules, keyed by (post, channel). DSQL cannot change a primary key in place.
CREATE TABLE IF NOT EXISTS campaign_post_schedules (
  post_id        UUID NOT NULL,
  channel        TEXT NOT NULL,
  campaign_id    UUID NOT NULL,
  scheduled_at   TIMESTAMPTZ NOT NULL,
  state          TEXT NOT NULL DEFAULT 'scheduled', -- scheduled | firing | done | failed | unknown | cancelled
  dry_run        BOOLEAN NOT NULL DEFAULT FALSE,
  scheduled_by   UUID NOT NULL,
  attempts       INT NOT NULL DEFAULT 0,
  reuse_key      BOOLEAN NOT NULL DEFAULT FALSE,
  fired_at       TIMESTAMPTZ,
  result         JSONB,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, channel)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_campaign_posts_campaign ON campaign_posts(campaign_id, position);
CREATE INDEX ASYNC IF NOT EXISTS idx_campaign_post_schedules_state_time ON campaign_post_schedules(state, scheduled_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_campaign_post_schedules_campaign ON campaign_post_schedules(campaign_id);
