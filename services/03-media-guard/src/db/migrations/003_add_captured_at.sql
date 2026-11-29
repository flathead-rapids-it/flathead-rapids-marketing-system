-- Migration 003: when the photo or video was taken, read from the file (EXIF or
-- video header). NULL when the file does not say. Shown to reviewers.
ALTER TABLE moderation_results ADD COLUMN IF NOT EXISTS captured_at TIMESTAMPTZ;
