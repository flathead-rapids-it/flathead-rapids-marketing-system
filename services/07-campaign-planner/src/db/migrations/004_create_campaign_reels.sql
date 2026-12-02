-- Migration 004: reel campaigns
-- Written for Aurora DSQL: no foreign keys, triggers or functions, and every index is CREATE INDEX ASYNC.
-- campaigns.post_kind is NULL or 'image' for a photo post and 'reel' for a Reel. There is no CHECK:
-- DSQL cannot alter a CHECK list later, so the code validates it. A reel campaign keeps its content in
-- campaign_reels (one row) instead of campaign_assets. Each statement is safe to run twice.

ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS post_kind TEXT;

CREATE TABLE IF NOT EXISTS campaign_reels (
  campaign_id        UUID PRIMARY KEY,
  render_id          UUID NOT NULL,                 -- Asset Studio reel_renders.id
  audio_id           TEXT,                          -- Meta audio id. NULL = no Meta music
  audio_title        TEXT,
  audio_artist       TEXT,
  audio_duration_ms  INTEGER,
  audio_volume       INTEGER,                       -- 1 to 100, set only with audio_id
  video_volume       INTEGER,                       -- 1 to 100, set only with audio_id
  share_to_feed      BOOLEAN NOT NULL DEFAULT TRUE,
  cover_ms           INTEGER,
  is_ai_generated    BOOLEAN NOT NULL DEFAULT FALSE,
  added_by           UUID NOT NULL,
  added_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
