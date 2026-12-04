// Registry JSON and map files are the source; the meas_* tables are a cache (design 5.1, plan review 8).
// Run at the start of account_daily. No SQL seed is needed to add a platform.
import { ADAPTERS, MAPS } from '../adapters/index.js';
import { DIMS, METRICS } from '../core/registry.js';
import type { Db } from './db.js';

const DISPLAY: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube' };

export async function syncRegistry(db: Db, env: NodeJS.ProcessEnv = process.env): Promise<{ metrics: number; dims: number; maps: number }> {
  for (const m of METRICS) {
    await db.query(
      `INSERT INTO meas_metric_def (metric,label,family,unit,dedup,additive,agg_time,agg_weight,value_kind,direction,definition,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (metric) DO UPDATE SET label=$2,family=$3,unit=$4,dedup=$5,additive=$6,agg_time=$7,agg_weight=$8,value_kind=$9,direction=$10,definition=$11,status=$12`,
      [m.metric, m.label, m.family, m.unit, m.dedup, m.additive, m.agg_time, m.agg_weight, m.value_kind, m.direction, m.definition, m.status]
    );
  }
  for (const d of DIMS) {
    await db.query(
      `INSERT INTO meas_dim_def (dim,label,domain,values_json) VALUES ($1,$2,$3,$4)
       ON CONFLICT (dim) DO UPDATE SET label=$2,domain=$3,values_json=$4`,
      [d.dim, d.label, d.domain, JSON.stringify(d.values_json)]
    );
  }
  let maps = 0;
  for (const [platform, rules] of Object.entries(MAPS)) {
    for (const r of rules) {
      await db.query(
        `INSERT INTO meas_metric_map (platform,object_type,native_name,valid_from,valid_to,canonical,dim_map,scale,quality,caveat,status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (platform,object_type,native_name,valid_from) DO UPDATE SET valid_to=$5,canonical=$6,dim_map=$7,scale=$8,quality=$9,caveat=$10,status=$11`,
        [platform, r.object_type, r.native_name, r.valid_from, r.valid_to ?? null, r.canonical, JSON.stringify(r.dim_map ?? {}), r.scale ?? 1, r.quality ?? 'exact', r.caveat ?? null, r.status ?? 'active']
      );
      maps++;
    }
  }
  // Platforms start OFF. Conflict does nothing, so a flip by the owner is never undone.
  for (const a of Object.values(ADAPTERS)) {
    await db.query(
      `INSERT INTO meas_platform (platform, side, display_name, adapter, enabled) VALUES ($1,$2,$3,$4,FALSE) ON CONFLICT (platform) DO NOTHING`,
      [a.platform, a.side, DISPLAY[a.platform] ?? a.platform, a.platform]
    );
  }
  // The two accounts we publish to. The credential is named, never stored.
  const ref = env.META_TOKEN_SECRET_NAME || null;
  for (const [platform, id] of [['facebook', env.META_PAGE_ID], ['instagram', env.META_IG_USER_ID]] as const) {
    if (!id) continue;
    await db.query(
      `INSERT INTO meas_account (platform, platform_account_id, display_name, credential_ref) VALUES ($1,$2,$3,$4)
       ON CONFLICT (platform, platform_account_id) DO NOTHING`,
      [platform, id, DISPLAY[platform], ref]
    );
  }
  return { metrics: METRICS.length, dims: DIMS.length, maps };
}
