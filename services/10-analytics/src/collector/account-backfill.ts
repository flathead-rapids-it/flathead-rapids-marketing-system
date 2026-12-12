// One-off: fills the account numbers of the days before today through the collector's own code path (event { action: 'account_backfill', platform, days }).
// GET only, a handful of calls (Instagram 6 + 6 for today's read, Facebook 4 + 4). Idempotent: every row uses one fixed slot, so a second run hits the keys and writes nothing new.
// Follower history exists only where Meta gives it (Facebook page_follows). Instagram has no past totals, so its followers start the day the daily read first ran.
import { facebookHistory, instagramReachHistory } from '../adapters/account-history.js';
import { accountRange } from './account-range.js';
import { createGraph, type FetchFn } from '../adapters/graph.js';
import { ADAPTERS } from '../adapters/index.js';
import { buildDaily } from './daily.js';
import type { Db } from './db.js';
import { writeFetch } from './observations.js';

/** The slot of every backfilled row. Daily reads use the stage (0, 1, 2 ...), so this never collides with them. */
export const ACCOUNT_BACKFILL_SLOT = 900_000;
export const ACCOUNT_BACKFILL_STOP_PCT = 40;

export interface AccountBackfillEvent { platform?: string; days?: number; from?: string; to?: string; dry_run?: boolean; max_calls?: number }
export interface AccountBackfillDeps { db: Db; fetch: FetchFn; token: string | undefined; version: string; now?: () => Date }

export async function accountBackfill(d: AccountBackfillDeps, ev: AccountBackfillEvent) {
  const now = (d.now ?? (() => new Date()))();
  const platform = ev.platform ?? '';
  if (!['facebook', 'instagram'].includes(platform)) throw new Error('account_backfill needs platform facebook or instagram');
  const days = ev.days ?? 28;
  if (!Number.isInteger(days) || days < 7 || days > 28) throw new Error('account_backfill needs days between 7 and 28');
  if (!d.token) throw new Error('no Meta token');
  const acc = (await d.db.query(
    `SELECT o.id, o.account_id, o.platform_object_id, s.blocked_until FROM meas_object o
       JOIN meas_account a ON a.id = o.account_id JOIN meas_platform p ON p.platform = o.platform LEFT JOIN meas_adapter_state s ON s.account_id = a.id
      WHERE o.platform = $1 AND o.object_type = 'account' AND p.enabled = TRUE AND a.status = 'active' LIMIT 1`, [platform])).rows[0];
  if (!acc) throw new Error(`${platform} has no account object yet (run account_daily first)`);
  if (acc.blocked_until && new Date(acc.blocked_until) > now) return { platform, status: 'blocked', until: new Date(acc.blocked_until).toISOString() };

  if (ev.from || ev.to) return accountRange(d, ev, acc, now);

  const runId: string = (await d.db.query(`INSERT INTO meas_run (kind, started_at) VALUES ('account_backfill', $1) RETURNING id`, [now])).rows[0].id;
  const g = createGraph({ fetch: d.fetch, systemToken: d.token, version: d.version });
  const raw: unknown[] = [];
  const adapter = ADAPTERS[platform];
  let status: 'done' | 'stopped' = 'done';
  let note = '';
  let rows = 0;
  try {
    const token = await g.pageToken(process.env.META_PAGE_ID ?? '');
    const obs = platform === 'instagram'
      ? await instagramReachHistory(acc.platform_object_id, token, g, now, days, raw)
      : await facebookHistory(acc.platform_object_id, token, g, now, days, raw);
    if (g.usagePct >= ACCOUNT_BACKFILL_STOP_PCT) note = `usage ${g.usagePct}% reached the ${ACCOUNT_BACKFILL_STOP_PCT}% limit; `;
    const target = { objectId: acc.id, platform, objectType: 'account', publishedAt: null };
    await writeFetch(d.db, target, { obs }, ACCOUNT_BACKFILL_SLOT, now, runId);
    rows = obs.length;
    // Today's read through the adapter's own account read (followers now, the reach windows, the Instagram split), so the page does not wait for the daily schedule.
    if (g.usagePct < ACCOUNT_BACKFILL_STOP_PCT) {
      const today = await adapter.fetchObject({ id: acc.id, platformObjectId: acc.platform_object_id, objectType: 'account', publishedAt: null, fetchStage: 0 }, g);
      await writeFetch(d.db, target, today, ACCOUNT_BACKFILL_SLOT + 1, now, runId);
      rows += today.obs.length;
    }
  } catch (err) {
    status = 'stopped';
    const c = adapter.classify(err);
    note = `${c.kind}: ${String((err as Error)?.message ?? err).slice(0, 200)}`;
    if (c.kind === 'auth') await d.db.query(`UPDATE meas_account SET status = 'needs_auth', updated_at = $2 WHERE id = $1`, [acc.account_id, now]);
    if (c.kind === 'rate') {
      await d.db.query(
        `INSERT INTO meas_adapter_state (account_id, blocked_until, updated_at) VALUES ($1,$2,$3) ON CONFLICT (account_id) DO UPDATE SET blocked_until = $2, updated_at = $3`,
        [acc.account_id, new Date(now.getTime() + Math.max(c.retryAfterS ?? 0, 3600) * 1000), now]);
    }
  }
  // shortcut: rebuilds the account's last 40 days of daily rows; fine for 2 accounts, revisit if backfills go past 28 days.
  const daily = rows ? await buildDaily(d.db, now, 40, [acc.id]) : null;
  await d.db.query('UPDATE meas_run SET finished_at = $2, calls = $3, objects = 1, errors = $4, note = $5 WHERE id = $1',
    [runId, new Date(), g.calls, status === 'stopped' ? 1 : 0, `${platform} account ${status}, ${rows} rows, usage app ${g.appCallPct}% buc ${g.bucCallPct}%${note ? `, ${note}` : ''}`.slice(0, 500)]);
  return { platform, status, calls: g.calls, rows, usage: { app_call_pct: g.appCallPct, buc_call_pct: g.bucCallPct }, ...(note ? { note } : {}), daily };
}
