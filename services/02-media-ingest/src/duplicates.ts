// Same bytes, seen before? Looked up by SHA-256 when an upload is confirmed.
// Nothing here deletes or changes anything. The caller decides what to do with the answer.

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

export type SameBytes =
  /** A Library photo has these exact bytes. assetId is the copy that stays visible (the keeper when this one is hidden). */
  | { kind: 'asset'; assetId: string }
  /** Another upload with these bytes is waiting in Moderation. */
  | { kind: 'pending' }
  /** These bytes were rejected before. The picture must not come back. */
  | { kind: 'banned' };

/**
 * Order matters. An active Library photo wins over an old rejection, because someone approved
 * it after that. Photos that were deleted from the Library never match: a person may want one back.
 */
export async function findSameBytes(db: Db, sha256: string): Promise<SameBytes | null> {
  const { rows: assets } = await db.query(
    `SELECT a.id, d.keeper_id
       FROM media_assets a
       LEFT JOIN asset_dup_links d ON d.asset_id = a.id AND d.state = 'hidden'
      WHERE a.content_sha256 = $1 AND a.status = 'active'
      LIMIT 1`,
    [sha256]
  );
  if (assets[0]) return { kind: 'asset', assetId: assets[0].keeper_id ?? assets[0].id };

  const { rows: seen } = await db.query(
    `SELECT status FROM moderation_results WHERE content_sha256 = $1 AND status IN ('manual_review', 'rejected')`,
    [sha256]
  );
  if (seen.some((r) => r.status === 'manual_review')) return { kind: 'pending' };
  if (seen.some((r) => r.status === 'rejected')) return { kind: 'banned' };
  return null;
}
