-- Migration 004: beat grids of Meta preview tracks. Derived numbers only: no audio is stored.
-- The beat analyzer Lambda writes the 'ready' and 'failed' states (guarded by job_id).
CREATE TABLE IF NOT EXISTS audio_beat_grids (
  audio_id          TEXT PRIMARY KEY,
  status            TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
  analyzer_version  INTEGER NOT NULL,
  bpm               NUMERIC(6,2),
  confidence        NUMERIC(4,3),
  confidence_label  TEXT,
  grid              JSONB,                         -- beat-grid/1 (NULL while pending or failed)
  analyzed_to_ms    INTEGER,
  error             TEXT,
  job_id            UUID,
  requested_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  analyzed_at       TIMESTAMPTZ,
  expires_at        TIMESTAMPTZ,
  requested_by      TEXT
);

CREATE INDEX ASYNC IF NOT EXISTS idx_audio_beat_grids_expires ON audio_beat_grids(expires_at);
