-- Migration 014: a GotSport run can choose the season of each team itself.
-- Written for Aurora DSQL: one DDL statement per transaction, no ALTER COLUMN (so season_id stays NOT NULL).
--   season_mode NULL or 'one' : every row goes into gs_import_runs.season_id (the old behaviour, also the optional override).
--   season_mode 'infer'       : each team is filed in the season read from its name and age group (lib/gotsport/season-infer.ts).
--                               season_id then holds the nil id 00000000-0000-0000-0000-000000000000 and is not used.
ALTER TABLE gs_import_runs ADD COLUMN IF NOT EXISTS season_mode TEXT;
