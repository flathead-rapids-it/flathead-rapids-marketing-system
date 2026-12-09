-- Migration 006: each published row knows its campaign post (planner migration 005).
-- Legacy rule: a post that existed before has post id = campaign id. The column is nullable, so old callers
-- and old rows keep working. The backfill is one UPDATE on the rows that are still NULL, so running it twice
-- changes nothing. DSQL allows 3,000 changed rows per transaction (the table had 8 rows on 2026-12-09).
-- Never changes campaign_id or any other column. Safe to run twice.

ALTER TABLE published_posts ADD COLUMN IF NOT EXISTS post_id UUID;

UPDATE published_posts SET post_id = campaign_id WHERE post_id IS NULL;

CREATE INDEX ASYNC IF NOT EXISTS idx_published_posts_post_id ON published_posts(post_id);
