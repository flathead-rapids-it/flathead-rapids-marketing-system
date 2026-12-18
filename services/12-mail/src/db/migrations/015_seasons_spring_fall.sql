-- Migration 015: a season is one calendar year plus a term (Spring or Fall): "2027 Spring", "2026 Fall".
-- The seasons table is the season dimension: id is the surrogate key, name stays unique, starts_on / ends_on are its dates.
--   year        calendar year (NULL for the "Unknown" season)
--   term        'Spring' or 'Fall' (NULL for "Unknown")
--   retired_at  set when an old-style season ("2026-27") has been emptied by a re-file; it is hidden from lists, never deleted
-- Written for Aurora DSQL: one statement per transaction, schema and data changes in separate statements.
ALTER TABLE seasons ADD COLUMN IF NOT EXISTS year INT;
ALTER TABLE seasons ADD COLUMN IF NOT EXISTS term TEXT;
ALTER TABLE seasons ADD COLUMN IF NOT EXISTS retired_at TIMESTAMPTZ;
UPDATE seasons SET year = CAST(substr(name, 1, 4) AS INT), term = 'Spring' WHERE year IS NULL AND name LIKE '____ Spring';
UPDATE seasons SET year = CAST(substr(name, 1, 4) AS INT), term = 'Fall' WHERE year IS NULL AND name LIKE '____ Fall';
