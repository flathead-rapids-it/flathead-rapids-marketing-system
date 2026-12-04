// Finds posts we published and makes them measurable objects. Reads published_posts (SELECT only); no Publisher event
// (plan review finding 2). No Meta call: this runs even while a platform is disabled.
import type { Db } from './db.js';
import { insertMany } from './db.js';

const FIRST_FETCH_AFTER_H = 1;

export async function discoverPublished(db: Db, now: Date): Promise<number> {
  const accounts = await db.query(`SELECT id, platform FROM meas_account WHERE platform IN ('facebook','instagram') AND status <> 'disabled'`);
  // shortcut: one account per platform (our Page and our Instagram account). Pick by account when a second one exists.
  const accountOf = new Map<string, string>(accounts.rows.map((a) => [a.platform, a.id]));
  const posts = await db.query(
    `SELECT p.id, p.channel, p.channel_post_id, p.campaign_id, p.permalink,
            COALESCE(p.published_at, p.created_at) AS published_at,
            EXISTS (SELECT 1 FROM campaign_reels r WHERE r.campaign_id = p.campaign_id) AS is_reel
     FROM published_posts p
     WHERE p.status = 'published' AND p.channel_post_id IS NOT NULL AND p.created_at > $1
       AND NOT EXISTS (SELECT 1 FROM meas_object o WHERE o.platform = p.channel AND o.platform_object_id = p.channel_post_id)
     ORDER BY p.created_at LIMIT 200`,
    [new Date(now.getTime() - 90 * 86_400_000)]
  );
  let made = 0;
  for (const p of posts.rows) {
    const accountId = accountOf.get(p.channel);
    if (!accountId) continue;
    const published = new Date(p.published_at);
    const first = new Date(Math.max(published.getTime() + FIRST_FETCH_AFTER_H * 3_600_000, now.getTime()));
    const ins = await db.query(
      `INSERT INTO meas_object (account_id, platform, platform_object_id, object_type, permalink, published_at, attrs, next_fetch_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (platform, platform_object_id) DO NOTHING RETURNING id`,
      [accountId, p.channel, p.channel_post_id, p.is_reel ? 'short_video' : 'image', p.permalink ?? null, published, JSON.stringify({ source: 'publisher', post_id: p.id }), first]
    );
    const id = ins.rows[0]?.id;
    if (!id) continue;
    await insertMany(db, 'meas_link', ['object_id', 'link_type', 'target_kind', 'target_id', 'source'], [
      [id, 'organic_of', 'campaign', String(p.campaign_id), 'publisher'],
      [id, 'organic_of', 'published_post', String(p.id), 'publisher'],
    ]);
    made++;
  }
  return made;
}
