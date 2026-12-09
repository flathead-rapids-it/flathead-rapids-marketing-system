-- Migration 008: the contract step. The old campaign tables are replaced by the Objective model (migration 007).
-- Run it ONLY after every reader has moved (catalog, studio and analytics read media_items and objectives) and after the
-- owner has used the new screens. The old rows were exported first with scripts/export-objective-legacy.mjs. published_posts
-- (publisher) is NOT touched: its rows stay as history.
-- Each statement is its own transaction on Aurora DSQL, and a missing table is a no-op, so running this twice is safe.
-- There is no undo except the export: run scripts/check-objective-model.mjs --expect-old gone afterwards.

DROP TABLE IF EXISTS campaign_post_schedules;
DROP TABLE IF EXISTS campaign_post_reels;
DROP TABLE IF EXISTS campaign_post_assets;
DROP TABLE IF EXISTS campaign_posts;
DROP TABLE IF EXISTS campaign_schedules;
DROP TABLE IF EXISTS campaign_reels;
DROP TABLE IF EXISTS campaign_events;
DROP TABLE IF EXISTS campaign_approvals;
DROP TABLE IF EXISTS campaign_assets;
DROP TABLE IF EXISTS campaigns;
