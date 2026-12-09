-- Migration 007: the Objective model (expand step). Nothing reads these tables yet; the old campaign tables stay.
-- An Objective (what the club wants to reach) holds KPIs and many media items (a Post, a Reel, later an Ad).
-- Written for Aurora DSQL: no foreign keys, triggers or functions, no CHECK lists (the code validates every
-- word list, because DSQL cannot alter a CHECK later), and every index is CREATE INDEX ASYNC.
-- One DDL statement per transaction is how the runner sends them. Each statement is safe to run twice.
-- The old tables (campaigns, campaign_*) are dropped by a later migration, after every reader has moved.

CREATE TABLE IF NOT EXISTS objectives (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT NOT NULL,
  objective_type  TEXT NOT NULL,                     -- awareness | signups | engagement | event | custom
  goal_statement  TEXT NOT NULL,                     -- "Drive signups for 2027 Spring competitive program assessments"
  start_date      DATE NOT NULL,
  end_date        DATE,                              -- NULL = ongoing
  status          TEXT NOT NULL DEFAULT 'draft',     -- draft | active | paused | ended | archived
  budget_total    NUMERIC,                           -- optional, for paid media later
  created_by      UUID NOT NULL,                     -- Entra oid
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS objective_kpis (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  objective_id  UUID NOT NULL,
  metric        TEXT NOT NULL,                       -- reach | views | likes | comments | shares | saves | link_clicks | signups
  label         TEXT NOT NULL,
  source        TEXT NOT NULL,                       -- meta_insights | signup_events
  target_value  NUMERIC,                             -- NULL = track only, no target
  target_by     DATE,                                -- NULL = no deadline
  period        TEXT NOT NULL DEFAULT 'objective',   -- objective (whole life) | week | month
  is_primary    BOOLEAN NOT NULL DEFAULT FALSE,
  position      INT NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS media_items (
  id               UUID PRIMARY KEY,
  objective_id     UUID NOT NULL,
  kind             TEXT NOT NULL,                    -- image | reel (carousel, story, ad later)
  channels         JSONB NOT NULL DEFAULT '[]',      -- list of 'facebook' / 'instagram'
  paid             BOOLEAN NOT NULL DEFAULT FALSE,   -- modelled only: the editor does not offer it yet
  caption          TEXT NOT NULL DEFAULT '',
  link_url         TEXT,                             -- the landing page; the tracked link is built from it
  state            TEXT NOT NULL DEFAULT 'draft',    -- draft | pending_approval | approved | rejected | posted
  position         INT NOT NULL DEFAULT 0,
  composed_by      TEXT,                             -- human | ai
  approved_by      UUID,
  rejected_reason  TEXT,
  created_by       UUID NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS media_item_assets (
  item_id           UUID NOT NULL,
  asset_variant_id  UUID NOT NULL,
  caption           TEXT,
  position          INT NOT NULL DEFAULT 0,
  added_by          UUID NOT NULL,
  added_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (item_id, asset_variant_id)
);

CREATE TABLE IF NOT EXISTS media_item_reels (
  item_id            UUID PRIMARY KEY,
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

-- One row per item and channel. Post now is a row for this moment, fired through the same claim as a timer.
CREATE TABLE IF NOT EXISTS media_item_schedules (
  item_id        UUID NOT NULL,
  channel        TEXT NOT NULL,
  objective_id   UUID NOT NULL,
  scheduled_at   TIMESTAMPTZ NOT NULL,
  state          TEXT NOT NULL DEFAULT 'scheduled',  -- scheduled | firing | done | failed | unknown | cancelled
  dry_run        BOOLEAN NOT NULL DEFAULT FALSE,
  scheduled_by   UUID NOT NULL,
  attempts       INT NOT NULL DEFAULT 0,
  reuse_key      BOOLEAN NOT NULL DEFAULT FALSE,
  fired_at       TIMESTAMPTZ,
  result         JSONB,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (item_id, channel)
);

-- Append-only history. item_id is NULL for a change to the objective itself.
CREATE TABLE IF NOT EXISTS media_item_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  objective_id  UUID NOT NULL,
  item_id       UUID,
  action        TEXT NOT NULL,
  actor         UUID NOT NULL,                       -- Entra oid, never a name
  reason        TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_objectives_status ON objectives(status);
CREATE INDEX ASYNC IF NOT EXISTS idx_objectives_created_at ON objectives(created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_objective_kpis_objective ON objective_kpis(objective_id, position);
CREATE INDEX ASYNC IF NOT EXISTS idx_media_items_objective ON media_items(objective_id, position);
CREATE INDEX ASYNC IF NOT EXISTS idx_media_item_schedules_state_time ON media_item_schedules(state, scheduled_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_media_item_schedules_objective ON media_item_schedules(objective_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_media_item_events_objective ON media_item_events(objective_id, created_at);
