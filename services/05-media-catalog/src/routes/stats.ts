import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';

// Library numbers for the stats bar. Same access as the list: managers and admins.
export const statsRouter = Router();

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

const TTL_MS = 30_000;
const MONTHS = 24;

export type Stats = {
  total: number;
  by_type: Record<string, number>;
  hidden: number;
  /** Photos hidden because a better copy of the same picture is in the Library. Not part of total. */
  duplicates_hidden: number;
  with_post_images: number;
  without_post_images: number;
  by_month: { month: string; count: number }[];
};

// One pass over media_assets, grouped. Hidden = soft-deleted and not purged (purged rows never show).
// Awaiting review is left out: the catalog DB role has no SELECT on moderation_results.
const SQL = `
  SELECT a.media_type,
         (a.status = 'deleted') AS hidden,
         EXISTS (SELECT 1 FROM asset_variants v WHERE v.asset_id = a.id) AS has_images,
         CASE WHEN COALESCE(a.captured_at, a.created_at) >= date_trunc('month', now()) - interval '${MONTHS - 1} months'
              THEN to_char(date_trunc('month', COALESCE(a.captured_at, a.created_at)), 'YYYY-MM') END AS month,
         EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = a.id AND dl.state = 'hidden') AS dup,
         COUNT(*) AS n
    FROM media_assets a
   WHERE a.status = 'active' OR (a.status = 'deleted' AND a.metadata->>'purged_at' IS NULL)
   GROUP BY 1, 2, 3, 4, 5`;

type Row = { media_type: string; hidden: boolean; dup?: boolean; has_images: boolean; month: string | null; n: string | number };

export function foldStats(rows: Row[]): Stats {
  const s: Stats = { total: 0, by_type: {}, hidden: 0, duplicates_hidden: 0, with_post_images: 0, without_post_images: 0, by_month: [] };
  const months = new Map<string, number>();
  for (const r of rows) {
    const n = Number(r.n);
    if (r.hidden) {
      s.hidden += n;
      continue;
    }
    if (r.dup) {
      s.duplicates_hidden += n;
      continue;
    }
    s.total += n;
    s.by_type[r.media_type] = (s.by_type[r.media_type] ?? 0) + n;
    if (r.has_images) s.with_post_images += n;
    else s.without_post_images += n;
    if (r.month) months.set(r.month, (months.get(r.month) ?? 0) + n);
  }
  s.by_month = [...months].sort(([a], [b]) => a.localeCompare(b)).map(([month, count]) => ({ month, count }));
  return s;
}

// shortcut: per-Lambda-instance cache, so numbers can lag by 30 s and differ between instances. Fine for a summary bar.
let cache: { at: number; stats: Stats } | null = null;
export const clearStatsCache = () => {
  cache = null;
};

statsRouter.get('/', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  try {
    if (!cache || Date.now() - cache.at > TTL_MS) {
      const { rows } = await db.query(SQL);
      cache = { at: Date.now(), stats: foldStats(rows) };
    }
    // Hidden photos are for admins only, as in the list.
    const admin = (req.user?.roles ?? []).includes('admin');
    const { hidden, ...rest } = cache.stats;
    res.json(admin ? { ...rest, hidden } : rest);
  } catch (e) {
    console.error('stats failed', e);
    res.status(500).json({ code: 'INTERNAL', message: 'Could not count the library' });
  }
});
