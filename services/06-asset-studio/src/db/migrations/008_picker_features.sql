-- Migration 008: image features the Reel photo picker needs (size, sharpness, light, colour, near-duplicate hash).
-- Written for Aurora DSQL: no foreign keys, no triggers, no arrays, one DDL statement per transaction, safe to run twice.
-- Filled by a local sharp job (services/06-asset-studio/src/picker-features.ts). No AWS call, no cost. No faces here.
CREATE TABLE IF NOT EXISTS asset_picker_features (
  asset_id     UUID PRIMARY KEY,
  width        INTEGER NOT NULL,
  height       INTEGER NOT NULL,
  sharpness    REAL NOT NULL,
  luma         REAL NOT NULL,
  contrast     REAL NOT NULL,
  hue_hist     JSONB NOT NULL,
  phash        BIGINT NOT NULL,
  computed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
