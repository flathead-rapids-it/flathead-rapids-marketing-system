// Append-only history of what changed on a photo (asset_activity, migration 007).
// The service only inserts. diff holds the old and new values so Undo can restore them.
import { db } from './db/client.js';

export type ActivityAction =
  | 'tag_added'
  | 'tag_removed'
  | 'rating'
  | 'flag'
  | 'title'
  | 'description'
  | 'metadata'
  | 'hidden'
  | 'restored'
  | 'purged'
  | 'collection_added'
  | 'collection_removed'
  | 'duplicate_undone'
  | 'duplicate_hidden_again';

export interface Actor {
  oid: string;
  name?: string;
}

export interface ActivityEntry {
  assetId: string;
  action: ActivityAction;
  diff: Record<string, unknown>;
}

export const actorOf = (req: any): Actor => ({ oid: String(req.user?.oid ?? ''), name: String(req.user?.name ?? '') });

/** One INSERT for all rows. A bulk call of 100 photos writes 100 rows, far under the 3,000-row limit. */
export async function logActivity(actor: Actor, entries: ActivityEntry[]): Promise<void> {
  if (!entries.length) return;
  const params: unknown[] = [];
  const values = entries.map((e) => {
    params.push(e.assetId, actor.oid || null, actor.name || null, e.action, JSON.stringify(e.diff));
    const n = params.length;
    return `($${n - 4}, $${n - 3}, $${n - 2}, $${n - 1}, $${n}::jsonb)`;
  });
  await db.query(`INSERT INTO asset_activity (asset_id, actor_oid, actor_name, action, diff) VALUES ${values.join(', ')}`, params);
}
