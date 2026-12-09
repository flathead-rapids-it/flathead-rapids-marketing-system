// READ ONLY. Compares each legacy planner table with its posts copy (migration 006): row counts and a
// per-row md5 of the copied fields. Legacy post id = campaign id, so rows pair up by key.
// "extra" rows (in the new table only) are fine after P4, because new posts are written there too.
// ok = nothing is missing and nothing differs.

const j = (c) => `COALESCE(${c}::text, '~')`;
const row = (cols) => `md5(${cols.map(j).join(" || '|' || ")})`;

export const PAIRS = [
  {
    name: 'posts',
    legacy: `SELECT id::text AS k, ${row(['id', "COALESCE(post_kind, 'image')", 'targets', 'caption', 'created_by'])} AS h FROM campaigns`,
    next: `SELECT id::text AS k, ${row(['id', 'kind', 'channels', 'caption', 'created_by'])} AS h FROM campaign_posts WHERE id = campaign_id`,
  },
  {
    name: 'assets',
    legacy: `SELECT campaign_id::text || '/' || asset_variant_id::text AS k, ${row(['campaign_id', 'asset_variant_id', 'caption', 'channels', 'added_by'])} AS h FROM campaign_assets`,
    next: `SELECT post_id::text || '/' || asset_variant_id::text AS k, ${row(['post_id', 'asset_variant_id', 'caption', 'channels', 'added_by'])} AS h FROM campaign_post_assets WHERE post_id IN (SELECT id FROM campaigns)`,
  },
  {
    name: 'reels',
    legacy: `SELECT campaign_id::text AS k, ${row(['campaign_id', 'render_id', 'audio_id', 'audio_title', 'audio_artist', 'audio_duration_ms', 'audio_volume', 'video_volume', 'share_to_feed', 'cover_ms', 'is_ai_generated', 'added_by'])} AS h FROM campaign_reels`,
    next: `SELECT post_id::text AS k, ${row(['post_id', 'render_id', 'audio_id', 'audio_title', 'audio_artist', 'audio_duration_ms', 'audio_volume', 'video_volume', 'share_to_feed', 'cover_ms', 'is_ai_generated', 'added_by'])} AS h FROM campaign_post_reels WHERE post_id IN (SELECT id FROM campaigns)`,
  },
  {
    // The campaign's own schedule stays in campaign_schedules (that is the table that fires). The copy made by
    // migration 006 is a snapshot and is not kept in sync, so it is reported but never fails the check.
    name: 'schedules',
    informational: true,
    legacy: `SELECT campaign_id::text || '/' || channel AS k, ${row(['campaign_id', 'channel', 'scheduled_at', 'state', 'dry_run', 'scheduled_by', 'attempts', 'reuse_key'])} AS h FROM campaign_schedules`,
    next: `SELECT post_id::text || '/' || channel AS k, ${row(['campaign_id', 'channel', 'scheduled_at', 'state', 'dry_run', 'scheduled_by', 'attempts', 'reuse_key'])} AS h FROM campaign_post_schedules WHERE post_id IN (SELECT id FROM campaigns)`,
  },
];

/** Returns { ok, tables: { name: { legacy, copied, missing, differ, examples } } }. Runs only SELECTs. */
export async function checkPostsBackfill({ db, exampleLimit = 10 }) {
  const tables = {};
  let ok = true;
  for (const p of PAIRS) {
    const [a, b] = [await db.query(p.legacy), await db.query(p.next)];
    const copy = new Map(b.rows.map((r) => [r.k, r.h]));
    const missing = [];
    const differ = [];
    for (const r of a.rows) {
      if (!copy.has(r.k)) missing.push(r.k);
      else if (copy.get(r.k) !== r.h) differ.push(r.k);
    }
    tables[p.name] = {
      legacy: a.rows.length,
      copied: a.rows.length - missing.length,
      missing: missing.length,
      differ: differ.length,
      examples: [...missing.map((k) => `missing ${k}`), ...differ.map((k) => `differ ${k}`)].slice(0, exampleLimit),
    };
    if (p.informational) tables[p.name].informational = true;
    else if (missing.length || differ.length) ok = false;
  }
  return { ok, tables };
}
