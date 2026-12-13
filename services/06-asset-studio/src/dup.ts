// Finds the near duplicates of a new photo and hides the worse copies. Never deletes anything.
// A hidden copy keeps its file, its tags and its place in old Reels. It only leaves the Library list, search and the Reel picker.
// "Undo" (Media Catalog) sets state = 'undone'; a photo with an undone row is never hidden again by this code.
import { randomUUID } from 'node:crypto';
import { loadSource } from './render.js';
import { greySignature, hamming, isCandidatePair, isNearDuplicate, keeperReason, meanAbsDiff, pickKeeper, type Copy } from './dup-cluster.js';
import type { Deps } from './routes/variants.js';

type DupDeps = Pick<Deps, 'db' | 's3' | 'bucket'>;

export interface PhotoRow extends Copy {
  storage_key: string;
  phash: string;
  content_sha256: string | null;
}

export interface HidePlan {
  keeperId: string;
  clusterId: string;
  losers: { id: string; kind: 'exact' | 'near'; reason: string; distance: number | null }[];
  /** Copies that used to be the keeper of hidden copies and now lose. Their hidden copies are pointed at the new keeper first. */
  formerKeepers: string[];
}

const SELECT_PHOTO = `SELECT m.id, m.storage_key, m.size_bytes, m.captured_at, m.created_at, m.content_sha256,
                             f.width, f.height, f.phash
                        FROM media_assets m JOIN asset_picker_features f ON f.asset_id = m.id`;

function toRow(r: Record<string, any>): PhotoRow {
  return {
    id: r.id,
    storage_key: r.storage_key,
    size_bytes: Number(r.size_bytes),
    captured_at: r.captured_at,
    created_at: r.created_at,
    content_sha256: r.content_sha256 ?? null,
    width: Number(r.width),
    height: Number(r.height),
    phash: String(r.phash),
  };
}

/**
 * Pure: who stays, who is hidden, and why. `group` holds the new photo and every visible photo that matched it.
 * `sameAs(keeper, copy)` says whether a copy matches the KEEPER itself. A copy that only matches another member
 * (A~B and A~C, but B and C differ: burst shots) is not hidden. Without it, every member counts as a match.
 */
export function planHide(
  group: PhotoRow[],
  hasHiddenCopies: Set<string>,
  clusterId: string,
  selfId: string,
  sameAs: (keeper: PhotoRow, copy: PhotoRow) => boolean = () => true
): HidePlan | null {
  if (group.length < 2) return null;
  const keeper = pickKeeper(group) as PhotoRow;
  const losers = group
    .filter((c) => c.id !== keeper.id && sameAs(keeper, c as PhotoRow))
    .map((c) => {
      const l = c as PhotoRow;
      const exact = !!l.content_sha256 && l.content_sha256 === keeper.content_sha256;
      return {
        id: c.id,
        kind: exact ? ('exact' as const) : ('near' as const),
        reason: exact ? 'same file, the copy uploaded first is kept' : keeperReason(keeper, c),
        distance: hamming(l.phash, keeper.phash),
      };
    });
  if (!losers.length) return null;
  return {
    keeperId: keeper.id,
    clusterId,
    losers,
    // The new photo is never a "former keeper". Only an older visible copy that had hidden copies of its own is.
    formerKeepers: losers.map((l) => l.id).filter((id) => id !== selfId && hasHiddenCopies.has(id)),
  };
}

/** Writes the plan. Order matters: hidden copies are pointed at the new keeper BEFORE the old keeper is hidden, so a crash never leaves a whole cluster invisible. */
export async function applyHide(d: Pick<DupDeps, 'db'>, plan: HidePlan): Promise<void> {
  for (const former of plan.formerKeepers) {
    await d.db.query(`UPDATE asset_dup_links SET keeper_id = $1, cluster_id = $2 WHERE keeper_id = $3`, [plan.keeperId, plan.clusterId, former]);
  }
  for (const l of plan.losers) {
    await d.db.query(
      `INSERT INTO asset_dup_links (asset_id, keeper_id, cluster_id, kind, state, reason, phash_distance)
       VALUES ($1, $2, $3, $4, 'hidden', $5, $6)
       ON CONFLICT (asset_id) DO NOTHING`,
      [l.id, plan.keeperId, plan.clusterId, l.kind, l.reason, l.distance]
    );
  }
}

/** The cluster an existing copy already belongs to, so a new member joins it instead of starting another. */
async function clusterOf(d: Pick<DupDeps, 'db'>, ids: string[]): Promise<{ clusterId: string; withHidden: Set<string> }> {
  const withHidden = new Set<string>();
  let clusterId: string | null = null;
  for (const id of ids) {
    const { rows } = await d.db.query(`SELECT cluster_id FROM asset_dup_links WHERE keeper_id = $1 AND state = 'hidden' LIMIT 1`, [id]);
    if (rows[0]) {
      withHidden.add(id);
      clusterId ??= rows[0].cluster_id;
    }
  }
  return { clusterId: clusterId ?? randomUUID(), withHidden };
}

export type DedupeResult = 'skipped' | 'none' | 'hidden-other' | 'hidden-self';

/**
 * One new photo against the visible Library. Needs its picker features (run after tryFeaturePhoto).
 * shortcut: every visible photo is a candidate row (hash and shape are compared here, in memory). Fine to a few thousand photos.
 * Past that, add an index on the hash bands or look only at photos of the same week.
 */
export async function dedupePhoto(d: DupDeps, assetId: string): Promise<DedupeResult> {
  const { rows: me } = await d.db.query(`${SELECT_PHOTO} WHERE m.id = $1 AND m.status = 'active' AND m.media_type = 'photo'`, [assetId]);
  if (!me[0]) return 'skipped';
  const { rows: mine } = await d.db.query(`SELECT 1 FROM asset_dup_links WHERE asset_id = $1`, [assetId]);
  if (mine[0]) return 'skipped'; // hidden already, or a person brought it back: leave it alone
  const self = toRow(me[0]);

  const { rows } = await d.db.query(
    `${SELECT_PHOTO}
       LEFT JOIN asset_dup_links l ON l.asset_id = m.id
      WHERE m.media_type = 'photo' AND m.status = 'active' AND m.id <> $1 AND l.asset_id IS NULL`,
    [assetId]
  );
  const candidates = rows.map(toRow).filter((c) => isCandidatePair(self, c));
  if (!candidates.length) return 'none';

  const mySig = await greySignature((await loadSource(d.s3, d.bucket, self.storage_key)).data);
  const sigs = new Map<string, Awaited<ReturnType<typeof greySignature>>>([[self.id, mySig]]);
  const matches: PhotoRow[] = [];
  for (const c of candidates) {
    const sig = await greySignature((await loadSource(d.s3, d.bucket, c.storage_key)).data);
    sigs.set(c.id, sig);
    if (isNearDuplicate(meanAbsDiff(mySig, sig))) matches.push(c);
  }
  if (!matches.length) return 'none';

  const group = [self, ...matches];
  const { clusterId, withHidden } = await clusterOf(d, matches.map((m) => m.id));
  // Every hidden copy must match the keeper itself, not only the new photo.
  const sameAs = (k: PhotoRow, c: PhotoRow) =>
    (!!k.content_sha256 && k.content_sha256 === c.content_sha256) ||
    k.id === assetId ||
    c.id === assetId ||
    (isCandidatePair(k, c) && isNearDuplicate(meanAbsDiff(sigs.get(k.id)!, sigs.get(c.id)!)));
  const plan = planHide(group, withHidden, clusterId, assetId, sameAs);
  if (!plan) return 'none';
  await applyHide(d, plan);
  console.log('studio dedupe: hid copies', { keeper: plan.keeperId, hidden: plan.losers.map((l) => l.id), cluster: plan.clusterId });
  return plan.keeperId === assetId ? 'hidden-other' : 'hidden-self';
}

/** Same as dedupePhoto, but never throws: duplicate work must not fail the photo's other work. */
export async function tryDedupePhoto(d: DupDeps, assetId: string): Promise<void> {
  try {
    await dedupePhoto(d, assetId);
  } catch (err) {
    console.error('studio dedupe: failed', { assetId, err: String(err) });
  }
}
