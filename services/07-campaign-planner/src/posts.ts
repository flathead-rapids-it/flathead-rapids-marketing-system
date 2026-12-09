// Posts inside a campaign (migration 005). Legacy rule: a campaign made before posts existed has ONE post whose
// id equals the campaign id. Its content still lives in campaign_assets / campaign_reels (the legacy routes write
// there) and is mirrored into the posts tables after every legacy write (dual write). Posts with another id live
// only in the posts tables and are written by routes/posts.ts.
// POSTS_READ_V2 chooses where the legacy post is READ from: off = the legacy tables (today's truth), on = the posts tables.
import type { Db } from '@frys/db';

type Q = Pick<Db, 'query'>;

export const POST_KINDS = ['image', 'reel'] as const; // only these can be posted today
export const MAX_POSTS_PER_CAMPAIGN = 10;

export const readV2 = (env: NodeJS.ProcessEnv = process.env): boolean => env.POSTS_READ_V2 === 'true';

/** A post's state follows its campaign for the legacy post (approval is per campaign); other posts keep their own. */
export const stateFromCampaign = (status: string): 'draft' | 'ready' | 'posted' =>
  status === 'posted' ? 'posted' : status === 'approved' ? 'ready' : 'draft';

export const POST_COLS = `id, campaign_id, kind, channels, caption, paid, paid_budget::float8 AS paid_budget, position, state, composed_by, created_by, created_at, updated_at`;
export const POST_ASSET_COLS = 'post_id, asset_variant_id, caption, channels, position, overlay, added_by, added_at';
export const POST_REEL_COLS = `post_id, render_id, audio_id, audio_title, audio_artist, audio_duration_ms,
  audio_volume, video_volume, share_to_feed, cover_ms, is_ai_generated, added_by, added_at`;

/**
 * Copies one legacy campaign into the posts tables: the post row, its assets and its reel. Idempotent. It only
 * writes posts tables and never touches the legacy rows. Best effort: a failure is logged and the legacy write stands,
 * because the legacy tables are the truth while POSTS_READ_V2 is off (scripts/check-posts-backfill.mjs finds drift).
 */
export async function mirrorLegacyPost(db: Q, campaignId: string): Promise<boolean> {
  try {
    const c = (await db.query('SELECT id, status, post_kind, caption, targets, created_by, created_at FROM campaigns WHERE id = $1', [campaignId])).rows[0];
    if (!c) {
      await db.query('DELETE FROM campaign_post_assets WHERE post_id = $1', [campaignId]);
      await db.query('DELETE FROM campaign_post_reels WHERE post_id = $1', [campaignId]);
      await db.query('DELETE FROM campaign_posts WHERE id = $1', [campaignId]);
      return true;
    }
    await db.query(
      `INSERT INTO campaign_posts (id, campaign_id, kind, channels, caption, position, state, composed_by, created_by, created_at)
       VALUES ($1, $1, $2, $3, $4, 0, $5, 'human', $6, $7)
       ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, channels = EXCLUDED.channels, caption = EXCLUDED.caption, state = EXCLUDED.state, updated_at = NOW()`,
      [c.id, c.post_kind ?? 'image', JSON.stringify(c.targets ?? []), c.caption, stateFromCampaign(c.status), c.created_by, c.created_at]
    );
    await db.query(
      `DELETE FROM campaign_post_assets WHERE post_id = $1 AND asset_variant_id NOT IN (SELECT asset_variant_id FROM campaign_assets WHERE campaign_id = $1)`,
      [c.id]
    );
    await db.query(
      `INSERT INTO campaign_post_assets (post_id, asset_variant_id, caption, channels, position, added_by, added_at)
       SELECT campaign_id, asset_variant_id, caption, channels, 0, added_by, added_at FROM campaign_assets WHERE campaign_id = $1
       ON CONFLICT (post_id, asset_variant_id) DO UPDATE SET caption = EXCLUDED.caption, channels = EXCLUDED.channels`,
      [c.id]
    );
    await db.query('DELETE FROM campaign_post_reels WHERE post_id = $1 AND NOT EXISTS (SELECT 1 FROM campaign_reels WHERE campaign_id = $1)', [c.id]);
    await db.query(
      `INSERT INTO campaign_post_reels (post_id, render_id, audio_id, audio_title, audio_artist, audio_duration_ms, audio_volume, video_volume, share_to_feed, cover_ms, is_ai_generated, added_by, added_at)
       SELECT campaign_id, render_id, audio_id, audio_title, audio_artist, audio_duration_ms, audio_volume, video_volume, share_to_feed, cover_ms, is_ai_generated, added_by, added_at
         FROM campaign_reels WHERE campaign_id = $1
       ON CONFLICT (post_id) DO UPDATE SET render_id = EXCLUDED.render_id, audio_id = EXCLUDED.audio_id, audio_title = EXCLUDED.audio_title,
         audio_artist = EXCLUDED.audio_artist, audio_duration_ms = EXCLUDED.audio_duration_ms, audio_volume = EXCLUDED.audio_volume,
         video_volume = EXCLUDED.video_volume, share_to_feed = EXCLUDED.share_to_feed, cover_ms = EXCLUDED.cover_ms,
         is_ai_generated = EXCLUDED.is_ai_generated, added_by = EXCLUDED.added_by, added_at = EXCLUDED.added_at`,
      [c.id]
    );
    return true;
  } catch (err) {
    console.error('campaign-planner posts mirror failed', { campaign: campaignId, err: String((err as Error)?.message ?? err) });
    return false;
  }
}

/** Removes the posts of a campaign that was deleted (a draft only). Extra posts go too. Posts tables only. */
export async function dropPostsOf(db: Q, campaignId: string): Promise<void> {
  try {
    await db.query('DELETE FROM campaign_post_assets WHERE post_id IN (SELECT id FROM campaign_posts WHERE campaign_id = $1)', [campaignId]);
    await db.query('DELETE FROM campaign_post_reels WHERE post_id IN (SELECT id FROM campaign_posts WHERE campaign_id = $1)', [campaignId]);
    await db.query('DELETE FROM campaign_post_schedules WHERE campaign_id = $1', [campaignId]);
    await db.query('DELETE FROM campaign_posts WHERE campaign_id = $1', [campaignId]);
  } catch (err) {
    console.error('campaign-planner posts drop failed', { campaign: campaignId, err: String((err as Error)?.message ?? err) });
  }
}

export interface PostView {
  id: string;
  campaign_id: string;
  /** True for the post that is the campaign itself (id = campaign id). Edit it with the campaign routes. */
  legacy: boolean;
  kind: string;
  channels: string[];
  caption: string;
  paid: boolean;
  paid_budget: number | null;
  position: number;
  state: string;
  composed_by: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  assets: any[];
  reel: any | null;
}

const shape = (p: any, campaignStatus: string, assets: any[], reel: any | null): PostView => {
  const legacy = p.id === p.campaign_id;
  return {
    id: p.id,
    campaign_id: p.campaign_id,
    legacy,
    kind: p.kind,
    channels: Array.isArray(p.channels) ? p.channels : [],
    caption: p.caption ?? '',
    paid: !!p.paid,
    paid_budget: p.paid_budget ?? null,
    position: p.position ?? 0,
    state: legacy ? stateFromCampaign(campaignStatus) : p.state,
    composed_by: p.composed_by ?? null,
    created_by: p.created_by,
    created_at: p.created_at,
    updated_at: p.updated_at,
    // The legacy post has no per-photo overlay or position, so v2 reads must not add them (same shape as v1).
    assets: legacy ? assets.map(({ overlay: _o, position: _p, ...rest }) => rest) : assets,
    reel,
  };
};

/**
 * Every post of a campaign, oldest position first. The legacy post comes from the legacy tables unless POSTS_READ_V2 is on.
 * Posts with another id always come from the posts tables. Pass postId to get one.
 */
export async function readPosts(db: Q, campaign: { id: string; status: string }, opts: { v2?: boolean; postId?: string } = {}): Promise<PostView[]> {
  const v2 = opts.v2 ?? readV2();
  const out: PostView[] = [];
  const only = opts.postId;

  if (!v2 && (!only || only === campaign.id)) {
    const c = (await db.query('SELECT id, post_kind, caption, targets, media_type, budget_total::float8 AS budget_total, created_by, created_at, updated_at FROM campaigns WHERE id = $1', [campaign.id])).rows[0];
    if (c) {
      const assets = (await db.query('SELECT campaign_id AS post_id, asset_variant_id, caption, channels, added_by, added_at FROM campaign_assets WHERE campaign_id = $1 ORDER BY added_at', [c.id])).rows;
      const reel = (await db.query(`SELECT campaign_id AS post_id, render_id, audio_id, audio_title, audio_artist, audio_duration_ms, audio_volume, video_volume, share_to_feed, cover_ms, is_ai_generated, added_by, added_at FROM campaign_reels WHERE campaign_id = $1`, [c.id])).rows[0] ?? null;
      out.push(shape({ id: c.id, campaign_id: c.id, kind: c.post_kind ?? 'image', channels: c.targets, caption: c.caption, paid: false, paid_budget: null, position: 0, composed_by: 'human', created_by: c.created_by, created_at: c.created_at, updated_at: c.updated_at }, campaign.status, assets, reel));
    }
  }

  const params: unknown[] = [campaign.id];
  let where = 'campaign_id = $1';
  if (!v2) where += ' AND id <> campaign_id';
  if (only) where += ` AND id = $${params.push(only)}`;
  const posts = (await db.query(`SELECT ${POST_COLS} FROM campaign_posts WHERE ${where} ORDER BY position, created_at, id`, params)).rows;
  for (const p of posts) {
    const assets = (await db.query(`SELECT ${POST_ASSET_COLS} FROM campaign_post_assets WHERE post_id = $1 ORDER BY position, added_at`, [p.id])).rows;
    const reel = (await db.query(`SELECT ${POST_REEL_COLS} FROM campaign_post_reels WHERE post_id = $1`, [p.id])).rows[0] ?? null;
    out.push(shape(p, campaign.status, assets, reel));
  }
  return out.sort((a, b) => a.position - b.position || (a.created_at < b.created_at ? -1 : 1));
}

/** What an extra post still lacks before its campaign can be submitted. Empty = complete. */
export function incompleteReasons(p: Pick<PostView, 'kind' | 'caption' | 'channels' | 'assets' | 'reel'>): string[] {
  const missing: string[] = [];
  if (p.kind === 'reel' ? !p.reel : p.assets.length < 1) missing.push(p.kind === 'reel' ? 'a reel' : 'a photo');
  if (!p.caption.trim()) missing.push('a caption');
  if (!p.channels.length) missing.push('a channel');
  return missing;
}
