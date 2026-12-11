// Our own small music catalog (migration 007). Meta text fields and numbers we derived. No audio, no links.
// Rows are made only for tracks a person searched for or picked. Nothing here calls Meta.
import type { Queryable } from '../store.js';
import type { AudioTrack } from '../graph.js';

export const MOODS = ['calm', 'steady', 'upbeat', 'hype'] as const;
export const MAX_CATALOG_ROWS = 200;

const SUMMARY_COLS = `audio_id, title, artist, duration_ms, bpm, bpm_alt_double, bpm_alt_half, half_double_risk,
  bpm_second, bpm_agree, second_finder, bpm_person, bpm_checked_by, energy_mean, energy_p90, low_band_share, onset_density, mood_tag, mood_source,
  confidence, confidence_label, analyzer_version, analyzed_at, last_seen_at`;

/** Search results and picks: text only. A track Meta returns again is not gone. */
export async function upsertTracks(db: Queryable, tracks: Pick<AudioTrack, 'audio_id' | 'title' | 'artist' | 'duration_ms'>[]): Promise<void> {
  for (const t of tracks.slice(0, 100)) {
    await db.query(
      `INSERT INTO music_catalog (audio_id, title, artist, duration_ms) VALUES ($1, $2, $3, $4)
       ON CONFLICT (audio_id) DO UPDATE SET title = COALESCE(EXCLUDED.title, music_catalog.title),
         artist = COALESCE(EXCLUDED.artist, music_catalog.artist), duration_ms = COALESCE(EXCLUDED.duration_ms, music_catalog.duration_ms),
         last_seen_at = NOW(), gone_at = NULL`,
      [t.audio_id, t.title, t.artist, t.duration_ms]
    );
  }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pct = (v: unknown): number | null => { const n = num(v); return n === null ? null : Math.max(0, Math.min(100, Math.round(n))); };

/** From a ready beat grid. Tolerates a grid without mood_features (analyzer version 1). */
export async function upsertAnalysis(db: Queryable, audioId: string, grid: any, analyzerVersion: number): Promise<void> {
  const alt = (rel: string) => num((Array.isArray(grid?.bpm_alternates) ? grid.bpm_alternates : []).find((a: any) => a?.relation === rel)?.bpm);
  const mf = grid?.mood_features ?? {};
  const c = grid?.confidence ?? {};
  const sf = grid?.second_finder ?? {};
  await db.query(
    `INSERT INTO music_catalog (audio_id, duration_ms, bpm, bpm_alt_double, bpm_alt_half, half_double_risk, first_stable_beat_idx,
        energy_mean, energy_p90, low_band_share, onset_density, confidence, confidence_label, analyzer_version,
        bpm_second, bpm_agree, second_finder, analyzed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, NOW())
     ON CONFLICT (audio_id) DO UPDATE SET duration_ms = COALESCE(EXCLUDED.duration_ms, music_catalog.duration_ms),
        bpm = EXCLUDED.bpm, bpm_alt_double = EXCLUDED.bpm_alt_double, bpm_alt_half = EXCLUDED.bpm_alt_half,
        half_double_risk = EXCLUDED.half_double_risk, first_stable_beat_idx = EXCLUDED.first_stable_beat_idx,
        energy_mean = EXCLUDED.energy_mean, energy_p90 = EXCLUDED.energy_p90, low_band_share = EXCLUDED.low_band_share,
        onset_density = EXCLUDED.onset_density, confidence = EXCLUDED.confidence, confidence_label = EXCLUDED.confidence_label,
        analyzer_version = EXCLUDED.analyzer_version, bpm_second = EXCLUDED.bpm_second, bpm_agree = EXCLUDED.bpm_agree,
        second_finder = EXCLUDED.second_finder, analyzed_at = NOW(), last_seen_at = NOW()`,
    [audioId, num(grid?.duration_ms), num(grid?.bpm), alt('double'), alt('half'), typeof c.half_double_risk === 'boolean' ? c.half_double_risk : null,
      num(grid?.first_stable_beat_idx), pct(mf.energy_mean), pct(mf.energy_p90), pct(mf.low_band_share), num(mf.onset_density),
      num(c.overall), typeof c.label === 'string' ? c.label : null, analyzerVersion,
      num(sf.bpm), typeof sf.agree === 'boolean' ? sf.agree : null, typeof sf.name === 'string' ? sf.name.slice(0, 40) : null]
  );
}

export async function markGone(db: Queryable, audioId: string): Promise<void> {
  await db.query('UPDATE music_catalog SET gone_at = NOW() WHERE audio_id = $1', [audioId]);
}

export interface CatalogQuery { bpmMin?: number; bpmMax?: number; q?: string; analyzedOnly?: boolean; limit?: number }

/** Summary rows only (no beat times). The BPM filter uses the person's value when there is one. Rows Meta dropped are left out. */
export async function listCatalog(db: Queryable, f: CatalogQuery) {
  const where = ['gone_at IS NULL'];
  const p: unknown[] = [];
  const bpm = 'COALESCE(bpm_person, bpm)';
  if (f.bpmMin !== undefined) { p.push(f.bpmMin); where.push(`${bpm} >= $${p.length}`); }
  if (f.bpmMax !== undefined) { p.push(f.bpmMax); where.push(`${bpm} <= $${p.length}`); }
  if (f.q) { p.push(`%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`).toLowerCase()}%`); where.push(`(LOWER(COALESCE(title,'')) LIKE $${p.length} OR LOWER(COALESCE(artist,'')) LIKE $${p.length})`); }
  if (f.analyzedOnly) where.push('bpm IS NOT NULL');
  p.push(Math.min(f.limit ?? MAX_CATALOG_ROWS, MAX_CATALOG_ROWS));
  const { rows } = await db.query(
    `SELECT ${SUMMARY_COLS} FROM music_catalog WHERE ${where.join(' AND ')}
     ORDER BY confidence DESC NULLS LAST, last_seen_at DESC LIMIT $${p.length}`, p);
  return rows;
}

export interface PersonCheck { bpm?: number | null; mood?: string | null }

/** A person's tap-tempo BPM and mood. null clears. Returns the row or null when the track is not in the catalog. */
export async function setPersonCheck(db: Queryable, audioId: string, c: PersonCheck) {
  const sets: string[] = [];
  const p: unknown[] = [audioId];
  if (c.bpm !== undefined) { p.push(c.bpm); sets.push(`bpm_person = $${p.length}`, `bpm_checked_by = ${c.bpm === null ? 'NULL' : "'person'"}`); }
  if (c.mood !== undefined) { p.push(c.mood); sets.push(`mood_tag = $${p.length}`, `mood_source = ${c.mood === null ? 'NULL' : "'person'"}`); }
  if (!sets.length) return null;
  const { rows } = await db.query(`UPDATE music_catalog SET ${sets.join(', ')} WHERE audio_id = $1 RETURNING ${SUMMARY_COLS}`, p);
  return rows[0] ?? null;
}
