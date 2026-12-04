// What EventBridge Scheduler sends the collector: { "action": "tick" | "account_daily" | "remap", "platform"?: "facebook" }.
import type { Db } from './db.js';
import { discoverPublished } from './discover.js';
import { remapPlatform } from './observations.js';
import { syncRegistry } from './sync.js';
import { runTick, type TickDeps } from './tick.js';

export type CollectorEvent = { action?: 'tick' | 'account_daily' | 'remap'; platform?: string };

export async function handleCollector(ev: CollectorEvent, d: TickDeps & { db: Db }): Promise<unknown> {
  const now = (d.now ?? (() => new Date()))();
  switch (ev.action ?? 'tick') {
    case 'tick':
      return runTick(d);
    case 'account_daily': {
      // No Meta call: sync the registry cache and make new posts measurable. Rollups arrive with M3.
      const synced = await syncRegistry(d.db);
      const discovered = await discoverPublished(d.db, now);
      await d.db.query(`INSERT INTO meas_run (kind, started_at, finished_at, objects, note) VALUES ('account_daily', $1, $1, $2, $3)`, [now, discovered, `registry ${synced.metrics} metrics, ${synced.maps} map rules`]);
      return { synced, discovered };
    }
    case 'remap': {
      const platform = ev.platform;
      if (!platform || !/^[a-z_]+$/.test(platform)) throw new Error('remap needs a platform');
      return remapPlatform(d.db, platform);
    }
    default:
      throw new Error(`Unknown action: ${String((ev as any).action)}`);
  }
}
