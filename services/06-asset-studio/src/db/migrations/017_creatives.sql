-- Migration 017: creative masters and variants (ad creatives, slice V1).
-- A master is the one thing a person edits. A variant is one file or text set for one ad slot (a slot id from @frys/ad-specs).
-- Written for Aurora DSQL: no foreign keys, no CHECK lists, no serials, every index is CREATE INDEX ASYNC. Safe to run twice.
-- Words (kind, status, consent_state, slot_id...) are checked in code, not here.
--
-- Two version numbers, so a copy edit does not re-render video:
--   media_version  goes up when pixels change (source, focal box, overlays, logo, audio, assets). Files are stored per media_version.
--   copy_version   goes up when only the words change. Variants are re-checked, not re-rendered.
-- A Reel master stores the Reel it came from (source.reel_render_id) and source_version (a stamp of that Reel's spec when it was
-- linked). It does NOT copy the photo list: asset_ids stays NULL for a Reel, and the check reads the Reel's spec when it runs.
-- consent_state is 'unknown' until a check has said 'clear' or 'blocked'. Anything other than 'clear' blocks every variant
-- (blocked_reason consent_unknown or consent_blocked), so a down consent service never lets a file through.

CREATE TABLE IF NOT EXISTS creative_masters (
  id              UUID PRIMARY KEY,
  objective_id    UUID,                       -- planner objective (checked in code, no FK)
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL,              -- video | image | carousel
  media_version   INTEGER NOT NULL DEFAULT 1,
  copy_version    INTEGER NOT NULL DEFAULT 1,
  source          JSONB NOT NULL,             -- {kind:'reel', reel_render_id, clean_render_id?} | {kind:'clip', asset_id, start_ms, end_ms} | {kind:'photo', asset_id} | {kind:'photos', asset_ids}
  source_version  TEXT,                       -- Reel masters: stamp of the Reel spec the master was linked at
  focal           JSONB,                      -- {box:{x,y,w,h} fractions 0..1, source:'faces'|'labels'|'manual'|'default'}
  logo_asset_id   UUID,
  overlays        JSONB NOT NULL DEFAULT '[]'::jsonb,
  copy            JSONB NOT NULL DEFAULT '{}'::jsonb,
  audio_policy    TEXT NOT NULL DEFAULT 'none',   -- none | owned
  audio_asset_id  UUID,
  asset_ids       JSONB,                      -- Library assets in the master (NULL for a Reel: read from the Reel spec)
  ai_generated_assets BOOLEAN NOT NULL DEFAULT FALSE,
  consent_state   TEXT NOT NULL DEFAULT 'unknown',  -- unknown | clear | blocked
  consent_verified_at TIMESTAMPTZ,
  status          TEXT NOT NULL DEFAULT 'draft',    -- draft | ready | archived
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_creative_masters_objective ON creative_masters(objective_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_creative_masters_updated_at ON creative_masters(updated_at);

CREATE TABLE IF NOT EXISTS creative_variants (
  id              UUID PRIMARY KEY,
  master_id       UUID NOT NULL,
  media_version   INTEGER NOT NULL,           -- the master's media_version this row was made for
  copy_version    INTEGER NOT NULL,           -- the master's copy_version the words were chosen at
  slot_id         TEXT NOT NULL,              -- 'meta.ig_reels.video', 'google.dg.image_4x5', ...
  spec_version    TEXT NOT NULL,              -- @frys/ad-specs SPEC_VERSION
  spec_hash       TEXT NOT NULL,              -- the slot's rule hash; a changed rule is a new row, the old row is marked stale
  status          TEXT NOT NULL DEFAULT 'pending',  -- pending | rendering | rendered | valid | valid_unverified | invalid | blocked | needs_upload | failed
  blocked_reason  TEXT,                       -- consent_unknown | consent_blocked | copy_too_long | too_short | ...
  stale_reason    TEXT,                       -- NULL = current. spec_changed | media_changed | copy_changed
  render_tier     TEXT,                       -- derive | source
  profile         TEXT,                       -- std30 | amazon2997 | silent
  storage_key     TEXT,                       -- creatives/<master>/v<media_version>/<slot>-<W>x<H>-<hash8>.<ext>; written by a later slice
  poster_key      TEXT,
  width           INTEGER,
  height          INTEGER,
  duration_ms     INTEGER,
  size_bytes      BIGINT,
  copy_used       JSONB,
  crop            JSONB,
  checks          JSONB NOT NULL DEFAULT '[]'::jsonb,
  platform_refs   JSONB NOT NULL DEFAULT '{}'::jsonb,
  error           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per master, media version, slot and rule set. spec_hash is in the key, so a changed rule never reuses a row.
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_creative_variants_key ON creative_variants(master_id, media_version, slot_id, spec_hash);
CREATE INDEX ASYNC IF NOT EXISTS idx_creative_variants_master ON creative_variants(master_id);
