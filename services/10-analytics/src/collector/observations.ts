// Layer 1 (native) and layer 3 (canonical) writes for one fetch. Keys use the schedule slot, so a rerun is skipped.
import { MAPS } from '../adapters/index.js';
import { mapObservations } from '../core/mapping.js';
import { METRICS } from '../core/registry.js';
import type { CanonicalObs, NativeObs } from '../core/types.js';
import { insertMany, type Db } from './db.js';

const NATIVE_COLS = ['object_id', 'native_name', 'dim_key', 'period', 'period_start', 'slot', 'fetched_at', 'value', 'availability', 'reason', 'api_version', 'run_id'];
const OBS_COLS = ['object_id', 'metric', 'dim_key', 'period', 'period_start', 'slot', 'fetched_at', 'value', 'availability', 'reason', 'currency', 'quality', 'age_s'];

export interface ObsTarget {
  objectId: string;
  platform: string;
  objectType: string;
  publishedAt: Date | null;
}

/** Canonical rows for native ones. A broken rule loses the canonical rows only; the native rows are kept. */
export function toCanonical(t: ObsTarget, native: NativeObs[], fetchedAt: Date): CanonicalObs[] {
  try {
    return mapObservations(native, MAPS[t.platform] ?? [], { objectType: t.objectType, day: fetchedAt.toISOString().slice(0, 10) }, METRICS).mapped;
  } catch (err) {
    console.error(JSON.stringify({ msg: 'mapping failed', platform: t.platform, error: (err as Error).message }));
    return [];
  }
}

const ageS = (t: ObsTarget, at: Date) => (t.publishedAt ? Math.max(0, Math.round((at.getTime() - t.publishedAt.getTime()) / 1000)) : null);

function canonicalRows(t: ObsTarget, c: CanonicalObs[], slot: number, at: Date): unknown[][] {
  // Two native names may map to one canonical key. The first wins, so the statement has no duplicate keys.
  const seen = new Set<string>();
  const out: unknown[][] = [];
  for (const o of c) {
    const key = [o.metric, o.dimKey, o.period, o.periodStart].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([t.objectId, o.metric, o.dimKey, o.period, o.periodStart, slot, at, o.value, o.availability, o.reason ?? null, o.currency ?? null, o.quality, ageS(t, at)]);
  }
  return out;
}

export async function writeFetch(
  db: Db,
  t: ObsTarget,
  r: { obs: NativeObs[]; curves?: { curve: string; points: [number, number][] }[] },
  slot: number,
  at: Date,
  runId: string
): Promise<void> {
  const seen = new Set<string>();
  const nativeRows = r.obs
    .filter((o) => {
      const k = [o.nativeName, o.dimKey, o.period, o.periodStart].join('|');
      return seen.has(k) ? false : (seen.add(k), true);
    })
    .map((o) => [t.objectId, o.nativeName, o.dimKey.slice(0, 200), o.period, o.periodStart, slot, at, o.value, o.availability, o.reason ?? null, o.apiVersion ?? null, runId]);
  await insertMany(db, 'meas_native_obs', NATIVE_COLS, nativeRows);
  await insertMany(db, 'meas_obs', OBS_COLS, canonicalRows(t, toCanonical(t, r.obs, at), slot, at));
  if (r.curves?.length) {
    await insertMany(db, 'meas_curve', ['object_id', 'curve', 'slot', 'fetched_at', 'points'], r.curves.map((c) => [t.objectId, c.curve, slot, at, JSON.stringify(c.points)]));
  }
}

/** Rewrites meas_obs from the stored native rows with the current map files. Never calls Meta. */
export async function remapPlatform(db: Db, platform: string, limitObjects = 500): Promise<{ objects: number; rows: number }> {
  const objs = await db.query('SELECT id, object_type, published_at FROM meas_object WHERE platform = $1 ORDER BY first_seen_at LIMIT $2', [platform, limitObjects]);
  let rows = 0;
  for (const o of objs.rows) {
    const nat = await db.query(
      `SELECT native_name, dim_key, period, period_start::text AS period_start, slot, fetched_at, value, availability, reason, api_version
       FROM meas_native_obs WHERE object_id = $1 ORDER BY slot`,
      [o.id]
    );
    const bySlot = new Map<number, { at: Date; obs: NativeObs[] }>();
    for (const n of nat.rows) {
      const s = bySlot.get(n.slot) ?? { at: new Date(n.fetched_at), obs: [] };
      s.obs.push({ nativeName: n.native_name, dimKey: n.dim_key, period: n.period, periodStart: n.period_start, value: n.value === null ? null : Number(n.value), availability: n.availability, reason: n.reason ?? undefined, apiVersion: n.api_version ?? undefined });
      bySlot.set(n.slot, s);
    }
    const t: ObsTarget = { objectId: o.id, platform, objectType: o.object_type, publishedAt: o.published_at ? new Date(o.published_at) : null };
    for (const [slot, s] of bySlot) {
      const out = canonicalRows(t, toCanonical(t, s.obs, s.at), slot, s.at);
      // The map may have changed: replace what is stored for this slot, so a rule turned off leaves no stale row.
      await db.query('DELETE FROM meas_obs WHERE object_id = $1 AND slot = $2', [o.id, slot]);
      await insertMany(db, 'meas_obs', OBS_COLS, out);
      rows += out.length;
    }
  }
  return { objects: objs.rows.length, rows };
}
