// EXTENSION POINT (M2b): the `roster` column (`season/team:role[:start_date]` joined by `;`).
//
// M4 does not depend on any M2b file or table. Until M2b has landed, a roster cell is read, kept in mail_import_rows and
// reported as a warning ("ignored"), and nothing is written. When M2b merges, replace `rosterSupported` and
// `planRoster` (and add a phase to apply.ts that creates the membership rows, with change rows of entity 'roster' so
// undo can close them). Needed then:
//   - a migration or CHECK change for mail_import_changes.entity (add 'roster_membership'),
//   - the preview's "create team?" lines, which a person confirms before apply,
//   - the same rules as every other column: additive only, idempotent, preview changes nothing.
import type { ParsedRow } from './rows.js';

export const rosterSupported = (): boolean => false;

export interface RosterNote { code: string; message: string }

/** What the plan says about a roster cell. Today: one warning. */
export function planRoster(row: ParsedRow): RosterNote | null {
  if (!row.roster) return null;
  return { code: 'ROSTER_NOT_ENABLED', message: 'roster is read but not applied yet (seasons and teams arrive with M2b). Nothing was written for it.' };
}
