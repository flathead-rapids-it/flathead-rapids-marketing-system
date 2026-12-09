// The one place that writes tags (Library DAM, design 3.1).
// Every write normalizes the name first, so "Soccer" and "soccer" are one tag, then writes the
// asset_tags link and the JSON copy media_assets.tags in the same call.
// shortcut: two copies of tags (the JSON list is the read copy for Studio and the campaign picker).
// Remove the JSON copy once no service reads it.
// shortcut: no transaction (the db client runs one statement at a time). Every statement is safe to
// repeat, and the JSON copy is written last, so a failed call leaves links the next call completes.
import { db } from './db/client.js';

export const MAX_TAG_LENGTH = 60;
export const MAX_TAGS = 50;
export const TAG_KINDS = ['free', 'sport', 'season', 'event', 'place'] as const;

export class InvalidTagError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTagError';
  }
}

export interface Tag {
  id: string;
  name: string;
  label: string;
}

export interface NewTag {
  name: string;
  label: string;
}

/** Trimmed, single spaces. How the tag is shown. */
export function tagLabel(raw: unknown): string {
  if (typeof raw !== 'string') throw new InvalidTagError('A tag must be text');
  const label = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!label) throw new InvalidTagError('A tag cannot be empty');
  if (label.length > MAX_TAG_LENGTH) throw new InvalidTagError(`A tag can be at most ${MAX_TAG_LENGTH} characters`);
  return label;
}

/** Trimmed, lowercase, single spaces, at most 60 characters. The key that filters match. */
export const normalizeTagName = (raw: unknown): string => tagLabel(raw).toLowerCase();

/** Checks a list from a request. Drops duplicates (same normalized name), keeps order. */
export function normalizeTagList(raw: unknown, max = MAX_TAGS): NewTag[] {
  if (!Array.isArray(raw)) throw new InvalidTagError('tags must be a list');
  if (raw.length > max) throw new InvalidTagError(`tags can have at most ${max} items`);
  const out = new Map<string, NewTag>();
  for (const item of raw) {
    const label = tagLabel(item);
    const name = label.toLowerCase();
    if (!out.has(name)) out.set(name, { name, label });
  }
  return [...out.values()];
}

const marks = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(', ');

/**
 * Finds the tags by name and, when create is true, makes the ones that do not exist.
 * A tag that was merged into another is replaced by the one it was merged into.
 */
export async function resolveTags(wanted: NewTag[], opts: { create?: boolean; actor?: string } = {}): Promise<Tag[]> {
  if (!wanted.length) return [];
  const names = wanted.map((w) => w.name);
  const find = async () => (await db.query(`SELECT id, name, label, merged_into FROM tags WHERE name IN (${marks(names.length)})`, names)).rows;
  let rows = await find();
  const missing = wanted.filter((w) => !rows.some((r) => r.name === w.name));
  if (missing.length && opts.create !== false) {
    const params: unknown[] = [];
    const values = missing.map((m) => {
      params.push(m.name, m.label, opts.actor ?? null);
      return `($${params.length - 2}, $${params.length - 1}, $${params.length})`;
    });
    // Two people creating the same tag at once: the second insert does nothing and the find below sees it.
    await db.query(`INSERT INTO tags (name, label, created_by) VALUES ${values.join(', ')} ON CONFLICT (name) DO NOTHING`, params);
    rows = await find();
  }
  // Follow merges (a merge is flattened, so one hop is normal; three is a safe stop).
  for (let hop = 0; hop < 3 && rows.some((r) => r.merged_into); hop++) {
    const ids = rows.filter((r) => r.merged_into).map((r) => r.merged_into);
    const targets = (await db.query(`SELECT id, name, label, merged_into FROM tags WHERE id IN (${marks(ids.length)})`, ids)).rows;
    rows = rows.map((r) => (r.merged_into ? targets.find((t) => t.id === r.merged_into) ?? r : r));
  }
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => ({ id: r.id, name: r.name, label: r.label }));
}

export interface TagChange {
  add?: Tag[];
  remove?: Tag[];
  /** Remove every current tag that is not in `add`. Used by PATCH tags (replace the list). */
  replace?: boolean;
}

export interface TagResult {
  /** Names that really changed, so an activity row and an Undo hold only the truth. */
  added: string[];
  removed: string[];
  /** All tag names the asset has now. */
  tags: string[];
}

/**
 * Changes the tags of one photo and keeps the JSON copy equal to the links.
 * jsonTags is the photo's current JSON list. A photo that has no links yet (before the backfill) gets
 * them from that list first, so the first edit never wipes the tags it already had.
 */
export async function changeAssetTags(
  assetId: string,
  change: TagChange,
  opts: { source: 'auto' | 'manual'; actor?: string; jsonTags?: unknown; syncJson?: boolean }
): Promise<TagResult> {
  const { rows: current } = await db.query(
    'SELECT a.tag_id, a.source, t.name FROM asset_tags a JOIN tags t ON t.id = a.tag_id WHERE a.asset_id = $1',
    [assetId]
  );
  let have = new Map<string, { source: string; name: string }>(current.map((r) => [r.tag_id, { source: r.source, name: r.name }]));

  const legacy = Array.isArray(opts.jsonTags) ? opts.jsonTags.filter((t): t is string => typeof t === 'string') : [];
  if (!have.size && legacy.length) {
    const seed = await resolveTags(normalizeTagList(legacy.slice(0, MAX_TAGS).map((t) => t.slice(0, MAX_TAG_LENGTH)).filter((t) => t.trim())), { actor: opts.actor });
    await insertLinks(assetId, seed, 'auto', opts.actor);
    have = new Map(seed.map((t) => [t.id, { source: 'auto', name: t.name }]));
  }

  const add = change.add ?? [];
  const keep = new Set(add.map((t) => t.id));
  const gone = change.replace ? [...have.keys()].filter((id) => !keep.has(id)) : (change.remove ?? []).map((t) => t.id).filter((id) => have.has(id));
  const fresh = add.filter((t) => !have.has(t.id));
  // A manual tag with the same name as an auto tag wins: the link becomes manual.
  const upgrade = opts.source === 'manual' ? add.filter((t) => have.get(t.id)?.source === 'auto') : [];

  await insertLinks(assetId, fresh, opts.source, opts.actor);
  if (upgrade.length) {
    await db.query(`UPDATE asset_tags SET source = 'manual' WHERE asset_id = $1 AND tag_id IN (${marks(upgrade.length, 2)})`, [assetId, ...upgrade.map((t) => t.id)]);
  }
  if (gone.length) {
    await db.query(`DELETE FROM asset_tags WHERE asset_id = $1 AND tag_id IN (${marks(gone.length, 2)})`, [assetId, ...gone]);
  }

  const removed = gone.map((id) => have.get(id)!.name);
  const added = fresh.map((t) => t.name);
  const tags = [...new Set([...[...have.entries()].filter(([id]) => !gone.includes(id)).map(([, v]) => v.name), ...added])].sort();
  if (opts.syncJson !== false && (added.length || removed.length || (!current.length && legacy.length))) {
    await db.query('UPDATE media_assets SET tags = $1::jsonb, updated_at = NOW() WHERE id = $2', [JSON.stringify(tags), assetId]);
  }
  return { added, removed, tags };
}

async function insertLinks(assetId: string, tags: Tag[], source: string, actor?: string): Promise<void> {
  if (!tags.length) return;
  const params: unknown[] = [assetId, source, actor ?? null];
  const values = tags.map((t) => {
    params.push(t.id);
    return `($1, $${params.length}, $2, $3)`;
  });
  await db.query(`INSERT INTO asset_tags (asset_id, tag_id, source, created_by) VALUES ${values.join(', ')} ON CONFLICT (asset_id, tag_id) DO NOTHING`, params);
}

/** Rekognition labels for a new photo. The JSON list was already written by the insert. Never throws: the photo is cataloged either way. */
export async function addAutoTags(assetId: string, names: string[]): Promise<void> {
  try {
    const tags = await resolveTags(normalizeTagList(names.filter((n) => n.trim()).slice(0, MAX_TAGS).map((n) => n.slice(0, MAX_TAG_LENGTH))));
    await changeAssetTags(assetId, { add: tags }, { source: 'auto', syncJson: false });
  } catch (err) {
    console.error('auto tag links failed', { assetId, err: String(err) });
  }
}

/**
 * Club tags for one photo (src/clubTags.ts). Writes through changeAssetTags, so the JSON copy stays equal to the links.
 * - Adds the derived club tags as auto, except any a person removed from this photo (asset_activity tag_removed).
 * - Retires auto links that are raw Rekognition labels or club tags no longer derived. A manual link is never touched.
 * - dryRun returns the change and writes nothing.
 * shortcut: one photo per call (3 reads, up to 2 writes). Fine for hundreds of photos; batch it for tens of thousands.
 */
export async function syncClubTags(
  assetId: string,
  derived: string[],
  opts: { jsonTags?: unknown; dryRun?: boolean; retire?: boolean } = {}
): Promise<{ add: string[]; retire: string[]; skipped_removed: string[] }> {
  const { rows: links } = await db.query(
    'SELECT a.tag_id, a.source, t.name FROM asset_tags a JOIN tags t ON t.id = a.tag_id WHERE a.asset_id = $1',
    [assetId]
  );
  const { rows: gone } = await db.query("SELECT diff FROM asset_activity WHERE asset_id = $1 AND action = 'tag_removed'", [assetId]);
  const removedByPerson = new Set<string>(gone.flatMap((r) => (Array.isArray(r.diff?.tags) ? r.diff.tags.map((n: unknown) => String(n).toLowerCase()) : [])));

  const have = new Set<string>(links.map((l) => l.name));
  const wanted = new Set(derived);
  const skipped_removed = derived.filter((n) => removedByPerson.has(n));
  const add = derived.filter((n) => !removedByPerson.has(n) && !have.has(n));
  // Only source 'auto' is retired. A club tag stays when it is still derived.
  const retireLinks = opts.retire === false ? [] : links.filter((l) => l.source === 'auto' && !wanted.has(l.name));
  const result = { add, retire: retireLinks.map((l) => l.name), skipped_removed };
  if (opts.dryRun || (!add.length && !retireLinks.length)) return result;

  const addTags = await resolveTags(normalizeTagList(add));
  await changeAssetTags(
    assetId,
    { add: addTags, remove: retireLinks.map((l) => ({ id: l.tag_id, name: l.name, label: l.name })) },
    { source: 'auto', jsonTags: opts.jsonTags }
  );
  return result;
}
