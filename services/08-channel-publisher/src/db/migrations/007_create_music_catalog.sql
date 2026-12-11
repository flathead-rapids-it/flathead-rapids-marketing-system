-- Migration 007: our own small music catalog. Meta's text fields (title, artist, duration) and numbers we
-- derived from a preview. No audio, no download link, no cover art. Rows are made only for tracks a person
-- searched for or picked; nothing crawls Meta. The 90-day audio_beat_grids table stays the beat-grid cache.
CREATE TABLE IF NOT EXISTS music_catalog (
  audio_id              TEXT PRIMARY KEY,           -- Meta audio_id, digits only
  title                 TEXT,
  artist                TEXT,
  duration_ms           INTEGER,
  bpm                   NUMERIC(6,2),               -- as found by the analyzer
  bpm_alt_double        NUMERIC(6,2),
  bpm_alt_half          NUMERIC(6,2),
  half_double_risk      BOOLEAN,
  bpm_person            NUMERIC(6,2),               -- a person's tap-tempo value; wins over bpm when set
  bpm_checked_by        TEXT,                       -- NULL or 'person'
  first_stable_beat_idx INTEGER,
  energy_mean           SMALLINT,                   -- 0-100 absolute loudness of the preview
  energy_p90            SMALLINT,
  low_band_share        SMALLINT,                   -- 0-100 bass share
  onset_density         NUMERIC(5,2),               -- onsets per second
  mood_tag              TEXT,                       -- set by a person only; the rule runs in the portal
  mood_source           TEXT,                       -- 'person'
  confidence            NUMERIC(4,3),
  confidence_label      TEXT,
  analyzer_version      INTEGER,
  analyzed_at           TIMESTAMPTZ,
  last_seen_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  gone_at               TIMESTAMPTZ                 -- Meta no longer has the track: never offered
);

CREATE INDEX ASYNC IF NOT EXISTS idx_music_catalog_bpm ON music_catalog(bpm);
