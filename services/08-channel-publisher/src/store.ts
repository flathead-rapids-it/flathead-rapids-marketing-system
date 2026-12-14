// All SQL for the publisher. Parameterised; column lists are fixed.
export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

export type PostStatus = 'pending' | 'published' | 'failed' | 'unknown' | 'dry_run' | 'deleted';

const POST_COLS =
  'id, campaign_id, post_id, channel, channel_post_id, asset_variant_ids, caption, status, attempted_by, published_at, created_at, error, permalink';

export interface NewPost {
  attemptId: string | null;
  campaignId: string;
  /** The campaign post. Equal to campaignId for a legacy (single-post) campaign. */
  postId: string;
  channel: string;
  variantIds: string[];
  caption: string;
  status: 'pending' | 'dry_run';
  attemptedBy: string;
}

/** Returns the new attempt id, or null when the key was already used (so: never post again). */
export async function createAttempt(
  db: Queryable,
  a: { key: string; campaignId: string; attemptedBy: string; targets: string[]; status?: 'pending' | 'done' }
): Promise<string | null> {
  const { rows } = await db.query(
    `INSERT INTO publish_attempts (idempotency_key, campaign_id, attempted_by, targets, status)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (idempotency_key) DO NOTHING
     RETURNING id`,
    [a.key, a.campaignId, a.attemptedBy, JSON.stringify(a.targets), a.status ?? 'pending']
  );
  return rows[0]?.id ?? null;
}

export async function finishAttempt(db: Queryable, id: string): Promise<void> {
  await db.query("UPDATE publish_attempts SET status = 'done', updated_at = NOW() WHERE id = $1", [id]);
}

export async function postsForKey(db: Queryable, key: string) {
  const { rows } = await db.query(
    `SELECT ${POST_COLS.split(', ').map((c) => `p.${c}`).join(', ')}
       FROM published_posts p JOIN publish_attempts a ON a.id = p.attempt_id
      WHERE a.idempotency_key = $1 ORDER BY p.created_at, p.channel`,
    [key]
  );
  return rows;
}

export async function insertPost(db: Queryable, p: NewPost) {
  const { rows } = await db.query(
    `INSERT INTO published_posts (attempt_id, campaign_id, post_id, channel, asset_variant_ids, caption, status, attempted_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${POST_COLS}`,
    [p.attemptId, p.campaignId, p.postId, p.channel, JSON.stringify(p.variantIds), p.caption, p.status, p.attemptedBy]
  );
  return rows[0];
}

export async function setPostResult(
  db: Queryable,
  id: string,
  r: { status: PostStatus; channelPostId?: string | null; error?: string | null; permalink?: string | null }
) {
  const { rows } = await db.query(
    `UPDATE published_posts
        SET status = $2, channel_post_id = COALESCE($3, channel_post_id), error = $4, permalink = COALESCE($5, permalink),
            published_at = CASE WHEN $2 = 'published' THEN NOW() ELSE published_at END,
            updated_at = NOW()
      WHERE id = $1 RETURNING ${POST_COLS}`,
    [id, r.status, r.channelPostId ?? null, r.error ?? null, r.permalink ?? null]
  );
  return rows[0];
}

/** Where the Facebook post of this post id stands: 'published' if any real row is published, else the newest real status, else null. */
export async function facebookState(db: Queryable, postId: string, attemptId?: string): Promise<PostStatus | null> {
  // The Facebook row of the same attempt decides when there is one: an old published row must not unlock a new attempt.
  if (attemptId) {
    const same = await db.query("SELECT status FROM published_posts WHERE attempt_id = $1 AND channel = 'facebook' AND status <> 'dry_run'", [attemptId]);
    if (same.rows[0]) return same.rows[0].status;
  }
  const { rows } = await db.query(
    "SELECT status FROM published_posts WHERE post_id = $1 AND channel = 'facebook' AND status <> 'dry_run' ORDER BY created_at DESC",
    [postId]
  );
  if (rows.some((r) => r.status === 'published')) return 'published';
  return rows[0]?.status ?? null;
}

export async function getPost(db: Queryable, id: string) {
  const { rows } = await db.query(`SELECT ${POST_COLS} FROM published_posts WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function listPosts(
  db: Queryable,
  f: { campaignId?: string; postId?: string; channel?: string; status?: string; limit: number; offset: number }
) {
  const where: string[] = [];
  const params: unknown[] = [];
  for (const [col, v] of [['campaign_id', f.campaignId], ['post_id', f.postId], ['channel', f.channel], ['status', f.status]] as const) {
    if (v) {
      params.push(v);
      where.push(`${col} = $${params.length}`);
    }
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await db.query(`SELECT COUNT(*) AS total FROM published_posts ${w}`, params);
  const { rows } = await db.query(
    `SELECT ${POST_COLS} FROM published_posts ${w} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, f.limit, f.offset]
  );
  return { data: rows, total: Number(total.rows[0]?.total ?? 0) };
}

export async function statusByChannel(db: Queryable, campaignId: string) {
  const { rows } = await db.query(
    `SELECT channel,
            COUNT(*) AS total_posts,
            COUNT(*) FILTER (WHERE status = 'published') AS published,
            COUNT(*) FILTER (WHERE status = 'failed') AS failed,
            COUNT(*) FILTER (WHERE status = 'pending') AS pending,
            COUNT(*) FILTER (WHERE status = 'unknown') AS unknown
       FROM published_posts WHERE campaign_id = $1 AND status <> 'dry_run' GROUP BY channel ORDER BY channel`,
    [campaignId]
  );
  return rows.map((r) => ({
    channel: r.channel,
    total_posts: Number(r.total_posts),
    published: Number(r.published),
    failed: Number(r.failed),
    pending: Number(r.pending),
    unknown: Number(r.unknown),
  }));
}
