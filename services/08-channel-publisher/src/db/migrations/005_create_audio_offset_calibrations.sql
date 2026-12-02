-- Migration 005: measured start offset of Instagram's track against the preview file.
-- The current global offset is the latest row with status 'accepted' (0 when none).
CREATE TABLE IF NOT EXISTS audio_offset_calibrations (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  offset_ms     INTEGER NOT NULL CHECK (offset_ms BETWEEN -2000 AND 30000),
  av_error_ms   INTEGER,
  method        TEXT NOT NULL CHECK (method IN ('screen_recording', 'ear_countdown', 'manual')),
  audio_id      TEXT,
  ig_media_id   TEXT,
  status        TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'accepted', 'rejected')),
  notes         TEXT,
  measured_by   TEXT NOT NULL,
  measured_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
