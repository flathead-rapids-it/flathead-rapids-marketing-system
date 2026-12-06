-- Migration 004: who sent the file (name and the verified email, or a staff member's Microsoft account).
-- NULL for assets that arrived before tracking: the Library says "Unknown (before tracking)".
-- uploaded_by (the staff oid) stays as it was. Aurora DSQL: one column per statement, no defaults.
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS uploader_name TEXT;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS uploader_contact_kind TEXT;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS uploader_contact TEXT;
