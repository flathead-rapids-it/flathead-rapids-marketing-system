-- Migration 005: Reel library fields (a title, the music, the photo count, and a hide flag).
-- Written for Aurora DSQL: additive only, no defaults, no constraints. Each statement is safe to run twice.
-- DSQL allows one ADD COLUMN per ALTER TABLE. Old rows keep NULL in all of them.
-- archived_at set = hidden from the library list by the portal (the row and files stay).

ALTER TABLE reel_renders ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE reel_renders ADD COLUMN IF NOT EXISTS audio_id TEXT;
ALTER TABLE reel_renders ADD COLUMN IF NOT EXISTS audio_title TEXT;
ALTER TABLE reel_renders ADD COLUMN IF NOT EXISTS audio_artist TEXT;
ALTER TABLE reel_renders ADD COLUMN IF NOT EXISTS photo_count INTEGER;
ALTER TABLE reel_renders ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
