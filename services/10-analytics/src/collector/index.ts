// What EventBridge Scheduler sends the collector: { "action": "tick" | "account_daily" | "discover" | "remap", "platform"?: "facebook" }.
import type { Db } from './db.js';
import { backfillMonth, type BackfillEvent } from './backfill.js';
import { buildDaily, REREAD_DAYS } from './daily.js';
import { discoverPlatforms, discoverPublished } from './discover.js';
import { remapPlatform } from './observations.js';
import { syncRegistry } from './sync.js';
import { runTick, type TickDeps } from './tick.js';

export type CollectorEvent = { action?: 'tick' | 'account_daily' | 'discover' | 'remap' | 'daily' | 'backfill'; days?: number; platform?: string; scope?: 'all' | 'stories' | 'posts' } & BackfillEvent;

/** The daily step never fails a tick or the daily run: its error is returned and the next run rebuilds the same rows. */
async function dailySafe(db: Db, now: Date) {
  try { return await buildDaily(db, now); } catch (err) { return { error: String((err as Error)?.message ?? err).slice(0, 200) }; }
}

export async function handleCollector(ev: CollectorEvent, d: TickDeps & { db: Db }): Promise<unknown> {
  const now = (d.now ?? (() => new Date()))();
  switch (ev.action ?? 'tick') {
    case 'tick': {
      const tick = await runTick(d);
      return { ...tick, daily: await dailySafe(d.db, now) };
    }
    case 'daily': {
      const days = ev.days ?? REREAD_DAYS;
      if (!Number.isInteger(days) || days < 1 || days > 400) throw new Error('daily needs days between 1 and 400');
      return buildDaily(d.db, now, days);
    }
    case 'account_daily': {
      // Registry cache, our own published posts (no Meta call), then every post on each ENABLED platform account (Meta GETs).
      const synced = await syncRegistry(d.db);
      const discovered = await discoverPublished(d.db, now);
      const platforms = await discoverPlatforms({ db: d.db, fetch: d.fetch, token: d.token, version: d.version }, now);
      await d.db.query(`INSERT INTO meas_run (kind, started_at, finished_at, objects, note) VALUES ('account_daily', $1, $1, $2, $3)`, [now, discovered, `registry ${synced.metrics} metrics, ${synced.maps} map rules`]);
      return { synced, discovered, platforms, daily: await dailySafe(d.db, now) };
    }
    case 'discover': {
      // Platform discovery alone (no registry sync). scope 'stories' (hourly) reads only the Instagram Stories edge, which
      // lives 24 hours; scope 'posts' (every 6 h) reads feed, Reels and Page posts; no scope reads all.
      const scope = ev.scope ?? 'all';
      if (!['all', 'stories', 'posts'].includes(scope)) throw new Error(`Unknown discover scope: ${String(scope)}`);
      return { platforms: await discoverPlatforms({ db: d.db, fetch: d.fetch, token: d.token, version: d.version }, now, scope) };
    }
    case 'backfill':
      // One month of one platform (see backfill.ts). Reads only. Not on any schedule: started by hand.
      return backfillMonth({ db: d.db, fetch: d.fetch, token: d.token, version: d.version, putRaw: d.putRaw, now: d.now }, ev);
    case 'remap': {
      const platform = ev.platform;
      if (!platform || !/^[a-z_]+$/.test(platform)) throw new Error('remap needs a platform');
      return remapPlatform(d.db, platform);
    }
    default:
      throw new Error(`Unknown action: ${String((ev as any).action)}`);
  }
}
