-- Migration 008: a second, independent tempo finder (Beat This!, analyzer version 3). We keep both numbers.
-- bpm (migration 007) stays the first finder's number. bpm_agree is true when the two match within 3 percent after
-- folding both into one octave, false when they do not, NULL when there is no second number (older rows, or the
-- second finder failed). Nullable columns, so old rows and old callers keep working. Safe to run twice.
-- DSQL: one change per statement.

ALTER TABLE music_catalog ADD COLUMN IF NOT EXISTS bpm_second NUMERIC(6,2);

ALTER TABLE music_catalog ADD COLUMN IF NOT EXISTS bpm_agree BOOLEAN;

ALTER TABLE music_catalog ADD COLUMN IF NOT EXISTS second_finder TEXT;
