// people_audit_log: append only. Every change of a person, address, relationship or recipient link writes a row
// in the same transaction as the change.
import type { Queryable } from './db.js';

export type AuditEntity = 'person' | 'email' | 'person_email' | 'relationship' | 'player_recipient' | 'roster' | 'team' | 'merge' | 'import';
export type AuditAction = 'create' | 'update' | 'end' | 'reopen' | 'merge' | 'archive' | 'delete';

export async function writeAudit(
  q: Queryable,
  e: { entity: AuditEntity; entity_id: string; person_id: string | null; action: AuditAction; changes?: Record<string, unknown>; actor: string }
): Promise<void> {
  await q.query(
    `INSERT INTO people_audit_log (entity, entity_id, person_id, action, changes, actor) VALUES ($1, $2, $3, $4, $5, $6)`,
    [e.entity, e.entity_id, e.person_id, e.action, JSON.stringify(e.changes ?? {}), e.actor]
  );
}

/** { field: [old, new] } for the fields that really changed. */
export function diff(before: Record<string, any>, after: Record<string, unknown>): Record<string, [unknown, unknown]> {
  const out: Record<string, [unknown, unknown]> = {};
  for (const [k, v] of Object.entries(after)) {
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(v ?? null)) out[k] = [before[k] ?? null, v ?? null];
  }
  return out;
}
