-- Migration 006: copy every legacy campaign into the posts tables (backfill step).
-- Data only, no schema change. Old rows are never changed or deleted. Legacy post id = campaign id.
-- Every statement is INSERT ... ON CONFLICT DO NOTHING, so running it twice adds nothing.
-- DSQL allows 3,000 changed rows per transaction and each statement here is one transaction, so the
-- campaign tables must stay under that. Check with: node scripts/check-posts-backfill.mjs --dsql <endpoint>

INSERT INTO campaign_posts (id, campaign_id, kind, channels, caption, paid, paid_budget, position, state, composed_by, created_by, created_at, updated_at)
SELECT c.id, c.id, COALESCE(c.post_kind, 'image'), c.targets, c.caption, FALSE, NULL, 0,
       CASE c.status WHEN 'posted' THEN 'posted' WHEN 'approved' THEN 'ready' ELSE 'draft' END,
       'human', c.created_by, c.created_at, c.updated_at
FROM campaigns c
ON CONFLICT (id) DO NOTHING;

INSERT INTO campaign_post_assets (post_id, asset_variant_id, caption, channels, position, overlay, added_by, added_at)
SELECT a.campaign_id, a.asset_variant_id, a.caption, a.channels, 0, NULL, a.added_by, a.added_at
FROM campaign_assets a
ON CONFLICT (post_id, asset_variant_id) DO NOTHING;

INSERT INTO campaign_post_reels (post_id, render_id, audio_id, audio_title, audio_artist, audio_duration_ms, audio_volume, video_volume, share_to_feed, cover_ms, is_ai_generated, added_by, added_at)
SELECT r.campaign_id, r.render_id, r.audio_id, r.audio_title, r.audio_artist, r.audio_duration_ms, r.audio_volume, r.video_volume, r.share_to_feed, r.cover_ms, r.is_ai_generated, r.added_by, r.added_at
FROM campaign_reels r
ON CONFLICT (post_id) DO NOTHING;

INSERT INTO campaign_post_schedules (post_id, channel, campaign_id, scheduled_at, state, dry_run, scheduled_by, attempts, reuse_key, fired_at, result, created_at, updated_at)
SELECT s.campaign_id, s.channel, s.campaign_id, s.scheduled_at, s.state, s.dry_run, s.scheduled_by, s.attempts, s.reuse_key, s.fired_at, s.result, s.created_at, s.updated_at
FROM campaign_schedules s
ON CONFLICT (post_id, channel) DO NOTHING;
