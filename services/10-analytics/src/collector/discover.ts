// Finds posts we published and makes them measurable objects. Reads published_posts (SELECT only); no Publisher event
// (plan review finding 2). No Meta call: this runs even while a platform is disabled.
import { ADAPTERS } from '../adapters/index.js';
import type { DiscoverScope } from '../adapters/types.js';
import { createGraph, type FetchFn } from '../adapters/graph.js';
import type { Db } from './db.js';
import { insertMany } from './db.js';

const FIRST_FETCH_AFTER_H = 1;

/**
 * Links every measured object of ours to its campaign post: organic_of -> 'post' (campaign_posts.id). A row with no
 * post_id (older than publisher migration 006) uses the campaign id, because a legacy post id equals its campaign id.
 * The old 'campaign' and 'published_post' links stay. Idempotent: the link key ignores repeats. Returns rows added.
 */
export async function linkPostIds(db: Db): Promise<number> {
  const r = await db.query(
    `INSERT INTO meas_link (object_id, link_type, target_kind, target_id, source)
     SELECT o.id, 'organic_of', 'post', COALESCE(p.post_id, p.campaign_id)::text, 'publisher'
       FROM published_posts p JOIN meas_object o ON o.platform = p.channel AND o.platform_object_id = p.channel_post_id
      WHERE p.status = 'published' AND p.channel_post_id IS NOT NULL
     ON CONFLICT DO NOTHING`
  );
  return r.rowCount ?? 0;
}

/**
 * Links a measured object to what we published. Always the published_post. When the post is a media item of an objective
 * (published_posts.post_id is a media_items.id), also organic_of -> 'objective' (the objective id, published_posts.campaign_id)
 * and organic_of -> 'item' (the item id). A row from the old campaigns gets no campaign link: those campaigns are gone.
 */
export async function linkPublished(db: Db, objectId: string, p: { id: unknown; campaign_id: unknown; post_id?: unknown }, source: string): Promise<void> {
  const rows: unknown[][] = [[objectId, 'organic_of', 'published_post', String(p.id), source]];
  if (p.post_id && (await db.query('SELECT 1 FROM media_items WHERE id = $1', [p.post_id])).rows.length) {
    rows.push([objectId, 'organic_of', 'objective', String(p.campaign_id), source], [objectId, 'organic_of', 'item', String(p.post_id), source]);
  }
  await insertMany(db, 'meas_link', ['object_id', 'link_type', 'target_kind', 'target_id', 'source'], rows);
}

/** Repairs the objective and item links of objects made before they existed. Idempotent. Returns rows added. */
export async function linkItems(db: Db): Promise<number> {
  let n = 0;
  for (const [kind, col] of [['objective', 'p.campaign_id'], ['item', 'p.post_id']] as const) {
    const r = await db.query(
      `INSERT INTO meas_link (object_id, link_type, target_kind, target_id, source)
       SELECT o.id, 'organic_of', '${kind}', ${col}::text, 'publisher'
         FROM published_posts p
         JOIN media_items i ON i.id = p.post_id
         JOIN meas_object o ON o.platform = p.channel AND o.platform_object_id = p.channel_post_id
        WHERE p.status = 'published' AND p.channel_post_id IS NOT NULL
       ON CONFLICT DO NOTHING`
    );
    n += r.rowCount ?? 0;
  }
  return n;
}

async function accountsByPlatform(db: Db): Promise<Map<string, string>> {
  const accounts = await db.query(`SELECT id, platform FROM meas_account WHERE platform IN ('facebook','instagram') AND status <> 'disabled'`);
  // shortcut: one account per platform (our Page and our Instagram account). Pick by account when a second one exists.
  return new Map<string, string>(accounts.rows.map((a) => [a.platform, a.id]));
}

/**
 * Makes the measured object of one published post, and links it to its objective and item. Idempotent: an object that
 * already exists is only linked. No Meta call. The first insight fetch is due one hour after publishing, because Meta
 * may send the first numbers late. Returns true when a new object was made.
 */
async function registerPost(db: Db, accountId: string, p: any, now: Date): Promise<boolean> {
  const published = new Date(p.published_at);
  const first = new Date(Math.max(published.getTime() + FIRST_FETCH_AFTER_H * 3_600_000, now.getTime()));
  const ins = await db.query(
    `INSERT INTO meas_object (account_id, platform, platform_object_id, object_type, permalink, published_at, attrs, next_fetch_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (platform, platform_object_id) DO NOTHING RETURNING id`,
    [accountId, p.channel, p.channel_post_id, p.is_reel ? 'short_video' : 'image', p.permalink ?? null, published, JSON.stringify({ source: 'publisher', post_id: p.id }), first]
  );
  const made = ins.rows[0]?.id as string | undefined;
  const id = made ?? (await db.query('SELECT id FROM meas_object WHERE platform = $1 AND platform_object_id = $2', [p.channel, p.channel_post_id])).rows[0]?.id;
  if (!id) return false;
  await linkPublished(db, id, p, 'publisher');
  return !!made;
}

const POST_COLUMNS = `p.id, p.channel, p.channel_post_id, p.campaign_id, p.post_id, p.permalink,
            COALESCE(p.published_at, p.created_at) AS published_at,
            EXISTS (SELECT 1 FROM media_items i WHERE i.id = p.post_id AND i.kind = 'reel') AS is_reel`;

/** Registers one published post at once (called by the Publisher when a post goes live). Safe to repeat. Returns what happened. */
export async function registerPublishedPost(db: Db, publishedPostId: string, now: Date): Promise<'registered' | 'not_published' | 'no_account'> {
  const r = await db.query(
    `SELECT ${POST_COLUMNS} FROM published_posts p WHERE p.id = $1 AND p.status = 'published' AND p.channel_post_id IS NOT NULL`,
    [publishedPostId]
  );
  const p = r.rows[0];
  if (!p) return 'not_published';
  const accountId = (await accountsByPlatform(db)).get(p.channel);
  if (!accountId) return 'no_account';
  await registerPost(db, accountId, p, now);
  return 'registered';
}

/** Our own posts with no object yet (the last 90 days, 200 at a time): makes and links them. The tick runs it as a safety net. */
export async function discoverPublished(db: Db, now: Date): Promise<number> {
  const accountOf = await accountsByPlatform(db);
  const posts = await db.query(
    `SELECT ${POST_COLUMNS}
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
    if (await registerPost(db, accountId, p, now)) made++;
  }
  await linkPostIds(db); // also repairs objects made before this link existed
  await linkItems(db);
  return made;
}

// ---- every post on the account, whoever made it (M6) ------------------------------------------------------------
const DAY = 86_400_000;
const INCREMENTAL_DAYS = 7;

export interface PlatformDiscoverDeps { db: Db; fetch: FetchFn; token: string | undefined; version: string; env?: NodeJS.ProcessEnv }
export interface PlatformDiscoverResult { found: number; created: number; linked: number; error?: string; calls?: number; usage?: { app_call_pct: number; buc_call_pct: number; stop_pct: number } }
const STORY_DAYS = 2; // a Story lives 24 hours

/** Longest backfill window: 2025-01-01 is about 700 days back; Meta keeps insights for 2 years. */
export const MAX_BACKFILL_DAYS = 800;

/** Backfill window in days: MEASURE_BACKFILL_DAYS, default 90, between 1 and 800. */
export function backfillDays(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.MEASURE_BACKFILL_DAYS);
  return Number.isInteger(n) && n >= 1 && n <= MAX_BACKFILL_DAYS ? n : 90;
}

/**
 * For each enabled platform account, lists the posts on the platform and makes a measurable object for each one we
 * do not have. First successful run per platform reads the backfill window; later runs read the last 7 days (late
 * edits and missed days). Idempotent: the (platform, object id) key and the link key ignore repeats.
 * A post whose id matches published_posts.channel_post_id is linked (organic_of) to its campaign and post;
 * every other post stays without a campaign link and shows as "not made in this system" (attrs.source = 'platform').
 * Makes Meta calls, so it does nothing for a platform that is disabled.
 */
export async function discoverPlatforms(d: PlatformDiscoverDeps, now: Date, scope: DiscoverScope = 'all'): Promise<Record<string, PlatformDiscoverResult>> {
  const result: Record<string, PlatformDiscoverResult> = {};
  const accounts = await d.db.query(
    `SELECT a.id, a.platform, a.platform_account_id, s.blocked_until
     FROM meas_account a
     JOIN meas_platform p ON p.platform = a.platform
     LEFT JOIN meas_adapter_state s ON s.account_id = a.id
     WHERE p.enabled = TRUE AND a.status = 'active'`
  );
  for (const acc of accounts.rows) {
    const adapter = ADAPTERS[acc.platform];
    if (!adapter?.discover || !d.token) continue;
    if (acc.blocked_until && new Date(acc.blocked_until) > now) continue;
    if (scope === 'stories' && acc.platform !== 'instagram') continue; // only Instagram has Stories
    const stories = scope === 'stories';
    const first = !stories && !(await d.db.query(`SELECT 1 FROM meas_run WHERE kind = 'discover' AND errors = 0 AND note LIKE $1 LIMIT 1`, [`${acc.platform}:%`])).rows.length;
    const days = stories ? STORY_DAYS : first ? backfillDays(d.env) : INCREMENTAL_DAYS;
    // The account itself is measured too (whole-account reach, once a day). No Meta call here; the tick reads it.
    if (!stories) {
      await d.db.query(
        `INSERT INTO meas_object (account_id, platform, platform_object_id, object_type, title, published_at, attrs, next_fetch_at)
         VALUES ($1,$2,$3,'account',$4,$5,$6,$5) ON CONFLICT (platform, platform_object_id) DO NOTHING`,
        [acc.id, acc.platform, acc.platform_account_id, `${acc.platform} account`, now, JSON.stringify({ source: 'account' })]
      );
    }
    const g = createGraph({ fetch: d.fetch, systemToken: d.token, version: d.version });
    const res: PlatformDiscoverResult = { found: 0, created: 0, linked: 0 };
    result[acc.platform] = res;
    try {
      const found = await adapter.discover(
        { platformAccountId: acc.platform_account_id },
        new Date(now.getTime() - days * DAY),
        g,
        scope
      );
      res.found = found.length;
      for (const o of found) {
        const published = o.publishedAt ?? now;
        const first1 = new Date(Math.max(published.getTime() + 3_600_000, now.getTime()));
        const ins = await d.db.query(
          `INSERT INTO meas_object (account_id, platform, platform_object_id, object_type, title, permalink, duration_s, published_at, attrs, next_fetch_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (platform, platform_object_id) DO NOTHING RETURNING id`,
          [acc.id, acc.platform, o.platformObjectId, o.objectType, o.title ?? null, o.permalink ?? null, o.durationS ?? null, o.publishedAt, JSON.stringify(o.attrs ?? { source: 'platform' }), first1]
        );
        if (ins.rows[0]) res.created++;
        else if (o.permalink) {
          // An object made earlier (for example by M2 from our own post) may have no link yet: fill it in, never overwrite one.
          await d.db.query(`UPDATE meas_object SET permalink = $3, updated_at = $4 WHERE platform = $1 AND platform_object_id = $2 AND permalink IS NULL`, [acc.platform, o.platformObjectId, o.permalink, now]);
        }
        const mine = await d.db.query(
          `SELECT id, campaign_id, post_id FROM published_posts WHERE channel = $1 AND channel_post_id = $2 AND status = 'published' LIMIT 1`,
          [acc.platform, o.platformObjectId]
        );
        const post = mine.rows[0];
        if (!post) continue;
        const objectId = ins.rows[0]?.id ?? (await d.db.query('SELECT id FROM meas_object WHERE platform = $1 AND platform_object_id = $2', [acc.platform, o.platformObjectId])).rows[0]?.id;
        if (!objectId) continue;
        await linkPublished(d.db, objectId, post, 'adapter');
        res.linked++;
      }
    } catch (err) {
      const c = adapter.classify(err);
      res.error = String((err as Error)?.message ?? err).slice(0, 300);
      if (c.kind === 'auth') await d.db.query(`UPDATE meas_account SET status = 'needs_auth', updated_at = $2 WHERE id = $1`, [acc.id, now]);
      if (c.kind === 'rate') {
        await d.db.query(
          `INSERT INTO meas_adapter_state (account_id, blocked_until, updated_at) VALUES ($1,$2,$3)
           ON CONFLICT (account_id) DO UPDATE SET blocked_until = $2, updated_at = $3`,
          [acc.id, new Date(now.getTime() + (c.retryAfterS ?? 3600) * 1000), now]
        );
      }
    }
    // Real usage from Meta's headers, logged so the limits can be tuned (the 60 percent stop is unchanged).
    res.calls = g.calls;
    res.usage = { app_call_pct: g.appCallPct, buc_call_pct: g.bucCallPct, stop_pct: g.usagePct };
    await d.db.query(
      `INSERT INTO meas_run (kind, started_at, finished_at, calls, objects, errors, note) VALUES ('discover', $1, $1, $2, $3, $4, $5)`,
      [now, g.calls, res.created, res.error ? 1 : 0, `${acc.platform}${stories ? ' stories' : ''}: found ${res.found}, new ${res.created}, linked ${res.linked}, window ${days} d, usage app ${g.appCallPct}% buc ${g.bucCallPct}%${res.error ? `, error: ${res.error}` : ''}`.slice(0, 500)]
    );
  }
  await linkPostIds(d.db);
  await linkItems(d.db);
  return result;
}
