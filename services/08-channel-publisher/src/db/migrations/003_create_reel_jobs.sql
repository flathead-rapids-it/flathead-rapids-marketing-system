-- Migration 003: Reel jobs (a Reel is processed by Meta for minutes, so the publish is asynchronous).
-- Aurora DSQL: no foreign keys, CHECK lists cannot be altered later, indexes are ASYNC.
-- published_posts.status stays 'pending' while a job runs, so its closed CHECK list is untouched.
CREATE TABLE IF NOT EXISTS reel_jobs (
  post_id        UUID PRIMARY KEY,                 -- published_posts.id
  attempt_id     UUID NOT NULL,
  channel        TEXT NOT NULL,                    -- facebook | instagram
  phase          TEXT NOT NULL,                    -- container | processing | publishing | done | failed | unknown (validated in code)
  container_id   TEXT,                             -- Instagram container id, or Facebook video_id
  polls          INTEGER NOT NULL DEFAULT 0,
  next_poll_at   TIMESTAMPTZ,
  audio_config   JSONB,
  last_status    TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_reel_jobs_phase ON reel_jobs(phase, next_poll_at);
