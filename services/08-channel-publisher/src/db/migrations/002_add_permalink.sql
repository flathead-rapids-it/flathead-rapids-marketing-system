-- Migration 002: live link to each post (filled after a real publish; NULL for older rows).
ALTER TABLE published_posts ADD COLUMN IF NOT EXISTS permalink TEXT;
