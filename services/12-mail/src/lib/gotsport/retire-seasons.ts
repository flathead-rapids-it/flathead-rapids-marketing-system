// Old-style seasons ("2026-27", "2025-26": one season for Aug to Jul) are replaced by Spring / Fall seasons.
// Nothing is deleted. Once a re-file has moved every team and roster row out of one, the season is "retired":
// retired_at is set, lists hide it, and an audit row says who and why. A season that still has a team or a roster row stays.
import { writeAudit } from '../audit.js';
import type { Queryable } from '../db.js';

/** Returns the names of the seasons retired by this call. Safe to repeat. */
export async function retireEmptyLegacySeasons(q: Queryable, actor: string, dry = false): Promise<string[]> {
  const { rows } = await q.query(
    `SELECT s.id, s.name FROM seasons s
      WHERE s.retired_at IS NULL AND s.year IS NULL AND s.name <> 'Unknown'
        AND s.name LIKE '____-__'
        AND NOT EXISTS (SELECT 1 FROM teams t WHERE t.season_id = s.id)
        AND NOT EXISTS (SELECT 1 FROM roster_memberships m WHERE m.season_id = s.id)
      ORDER BY s.name`);
  if (!dry) {
    for (const s of rows) {
      await q.query(`UPDATE seasons SET retired_at = NOW(), updated_by = $2, updated_at = NOW() WHERE id = $1`, [s.id, actor]);
      await writeAudit(q, { entity: 'import', entity_id: s.id, person_id: null, action: 'update', actor,
        changes: { season_retired: [null, true], name: [s.name, s.name], reason: [null, 'replaced by Spring and Fall seasons; no teams or roster rows left'] } });
    }
  }
  return rows.map((s: any) => s.name as string);
}
