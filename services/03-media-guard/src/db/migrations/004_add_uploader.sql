-- Migration 004: who sent the file (name and the verified email, or a staff member's Microsoft account).
-- NULL for files that arrived before tracking: the screens say "Unknown (before tracking)".
-- Aurora DSQL: one column per statement, no defaults.
ALTER TABLE moderation_results ADD COLUMN IF NOT EXISTS uploader_name TEXT;
ALTER TABLE moderation_results ADD COLUMN IF NOT EXISTS uploader_contact_kind TEXT;
ALTER TABLE moderation_results ADD COLUMN IF NOT EXISTS uploader_contact TEXT;
