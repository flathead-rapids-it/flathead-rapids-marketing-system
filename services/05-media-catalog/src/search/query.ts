// Turns the query string of GET /library/search and /library/facets into one WHERE clause.
// Every value goes in as a parameter. Column names come from fixed tables, never from the request.
import { resolveTags, normalizeTagName, InvalidTagError } from '../tags.js';
import { SORTS, type Dir, type SortName } from './cursor.js';
import { UUID_RE } from '../shared.js';
import { hasHiddenCopies, isHiddenDuplicate, notHiddenDuplicate } from '../duplicates.js';

export const MAX_LIMIT = 100;
export const MAX_Q = 100;
const MAX_FILTER_TAGS = 20;
/** Person ids in one filter. A person can be known by several ids (People merges), and the portal sends them all. */
const MAX_PEOPLE = 100;

export interface Filters {
  q?: string;
  media_type?: string;
  tags: string[];
  tag_mode: 'all' | 'any';
  not_tags: string[];
  no_tags: boolean;
  rating_min?: number;
  flag?: 'pick' | 'reject' | 'none';
  uploader?: string;
  /** Photos with a confirmed face of any of these people (Mail person ids). Staff only; set from ?person=<id>,<id>. */
  people: string[];
  /** Exact match. undefined = not filtered, '' = the photo has none (before tracking). */
  uploader_name?: string;
  uploader_contact?: string;
  collection?: string;
  /** has = photos that have hidden copies under them. hidden = the hidden copies themselves (to find them and bring one back). Default: hidden copies are left out. */
  duplicates?: 'has' | 'hidden';
  from?: string;
  to?: string;
  date_by: 'added' | 'taken';
  hidden: boolean;
  sort: SortName;
  dir: Dir;
  limit: number;
}

export type Parsed = { ok: true; filters: Filters } | { ok: false; message: string };

const one = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
// Present but empty means "none" (a photo from before tracking), so it is kept as ''.
const exact = (v: unknown): string | undefined => (typeof v === 'string' ? v.trim() : undefined);
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** ?person=<id>,<id> (or repeated). null = something is not an id, or there are more than 100. */
const personIds = (raw: unknown): string[] | null => {
  const list = (Array.isArray(raw) ? raw : [raw]).flatMap((v) => (typeof v === 'string' ? v.split(',') : [])).map((x) => x.trim()).filter(Boolean);
  if (list.length > MAX_PEOPLE || !list.every((x) => UUID.test(x))) return null;
  return [...new Set(list.map((x) => x.toLowerCase()))];
};

// Tags are separated by commas only, so a tag such as "spring 2026" stays one tag.
const tagNames = (raw: unknown): string[] => {
  const s = one(raw);
  if (!s) return [];
  const names = s.split(',').map((t) => t.trim()).filter(Boolean).map(normalizeTagName);
  return [...new Set(names)];
};

export function parseSearch(query: Record<string, unknown>): Parsed {
  const bad = (message: string): Parsed => ({ ok: false, message });
  const sort = (one(query.sort) ?? 'added') as SortName;
  if (!(sort in SORTS)) return bad(`sort must be one of ${Object.keys(SORTS).join(', ')}`);
  const dir = one(query.dir) ?? 'desc';
  if (dir !== 'asc' && dir !== 'desc') return bad('dir must be asc or desc');
  const tag_mode = one(query.tag_mode) ?? 'all';
  if (tag_mode !== 'all' && tag_mode !== 'any') return bad('tag_mode must be all or any');
  const date_by = one(query.date_by) ?? 'added';
  if (date_by !== 'added' && date_by !== 'taken') return bad('date_by must be added or taken');
  const flag = one(query.flag);
  if (flag !== undefined && flag !== 'pick' && flag !== 'reject' && flag !== 'none') return bad('flag must be pick, reject or none');
  let rating_min: number | undefined;
  if (one(query.rating_min) !== undefined) {
    rating_min = Number(one(query.rating_min));
    if (!Number.isInteger(rating_min) || rating_min < 0 || rating_min > 5) return bad('rating_min must be 0 to 5');
  }
  const q = one(query.q);
  if (q && q.length > MAX_Q) return bad(`q can be at most ${MAX_Q} characters`);
  const from = one(query.date_from);
  const to = one(query.date_to);
  for (const [name, value] of [['date_from', from], ['date_to', to]] as const) {
    if (value && Number.isNaN(Date.parse(value))) return bad(`${name} must be a date`);
  }
  let tags: string[];
  let not_tags: string[];
  try {
    tags = tagNames(query.tags);
    not_tags = tagNames(query.not_tags);
  } catch (err) {
    if (err instanceof InvalidTagError) return bad(err.message);
    throw err;
  }
  if (tags.length > MAX_FILTER_TAGS || not_tags.length > MAX_FILTER_TAGS) return bad(`at most ${MAX_FILTER_TAGS} tags per filter`);
  const collection = one(query.collection);
  if (collection && !UUID_RE.test(collection)) return bad('collection must be a collection id');
  const duplicates = one(query.duplicates);
  if (duplicates !== undefined && duplicates !== 'has' && duplicates !== 'hidden') return bad('duplicates must be has or hidden');
  const no_tags = one(query.no_tags) === '1';
  if (no_tags && tags.length) return bad('no_tags cannot be combined with tags');
  const people = personIds(query.person);
  if (people === null) return bad('person must be person ids, at most 100');
  const limit = Math.min(Math.max(parseInt(String(query.limit ?? ''), 10) || 50, 1), MAX_LIMIT);
  return {
    ok: true,
    filters: {
      q,
      media_type: one(query.media_type),
      tags,
      tag_mode,
      not_tags,
      no_tags,
      rating_min,
      flag,
      uploader: one(query.uploader),
      people,
      uploader_name: exact(query.uploader_name),
      uploader_contact: exact(query.uploader_contact),
      collection,
      duplicates: duplicates as Filters['duplicates'],
      from,
      to,
      date_by,
      hidden: query.status === 'deleted',
      sort,
      dir,
      limit,
    },
  };
}

export interface Where {
  conditions: string[];
  params: (string | number)[];
  /** True when a tag filter can match nothing (an unknown tag in "all" mode). No query is needed. */
  empty: boolean;
}

const marks = (n: number, from: number) => Array.from({ length: n }, (_, i) => `$${from + i}`).join(', ');

/** Resolves tag names to ids (following merges), then builds the conditions. Does not touch sort or cursor. */
export async function buildWhere(f: Filters, opts: { skipTags?: boolean } = {}): Promise<Where> {
  // Hidden photos (soft-deleted, not yet purged) are for admins only. The route checks the role. Purged rows never show.
  const conditions: string[] = f.hidden ? ["status = 'deleted'", "metadata->>'purged_at' IS NULL"] : ["status = 'active'"];
  const params: (string | number)[] = [];
  // Hidden duplicates stay out of every list, search and count, unless that is exactly what is asked for.
  if (!f.hidden) conditions.push(f.duplicates === 'hidden' ? isHiddenDuplicate() : notHiddenDuplicate());
  if (f.duplicates === 'has' && !f.hidden) conditions.push(hasHiddenCopies());
  const add = (v: string | number) => `$${params.push(v)}`;

  if (f.media_type) conditions.push(`media_type = ${add(f.media_type)}`);
  if (f.q) {
    const text = add(`%${escapeLike(f.q)}%`);
    // Tag names are matched by prefix, through the tag table.
    const prefix = add(`${escapeLike(f.q.toLowerCase())}%`);
    conditions.push(
      `(title ILIKE ${text} OR original_name ILIKE ${text} OR description ILIKE ${text} OR uploader_name ILIKE ${text} OR uploader_contact ILIKE ${text}` +
        ` OR id IN (SELECT asset_id FROM asset_tags WHERE tag_id IN (SELECT id FROM tags WHERE name LIKE ${prefix})))`
    );
  }
  if (f.uploader) {
    const p = add(`%${escapeLike(f.uploader)}%`);
    conditions.push(`(uploader_name ILIKE ${p} OR uploader_contact ILIKE ${p})`);
  }
  // Exact pair: the same email with two names, or the same name with two emails, are different uploaders.
  for (const [col, v] of [['uploader_name', f.uploader_name], ['uploader_contact', f.uploader_contact]] as const) {
    if (v === undefined) continue;
    conditions.push(v === '' ? `COALESCE(${col}, '') = ''` : `${col} = ${add(v)}`);
  }
  // People: a photo that has a CONFIRMED face of any of these people (a face waiting for a check does not count).
  if (f.people.length) {
    const first = params.length + 1;
    params.push(...f.people);
    conditions.push(
      `id IN (SELECT d.asset_id FROM face_detections d JOIN face_group_person l ON l.face_id = d.face_id AND l.valid_to IS NULL` +
        ` WHERE l.person_id IN (${marks(f.people.length, first)}) AND (d.review_state IS NULL OR d.review_state = 'confirmed'))`
    );
  }
  if (f.collection) conditions.push(`id IN (SELECT asset_id FROM collection_assets WHERE collection_id = ${add(f.collection)})`);
  const dateCol = f.date_by === 'taken' ? 'captured_at' : 'created_at';
  if (f.from) conditions.push(`${dateCol} >= ${add(new Date(f.from).toISOString())}`);
  if (f.to) conditions.push(`${dateCol} < ${add(new Date(f.to).toISOString())}`);
  if (f.rating_min !== undefined) conditions.push(`rating >= ${add(f.rating_min)}`);
  if (f.flag === 'none') conditions.push('flag IS NULL');
  else if (f.flag) conditions.push(`flag = ${add(f.flag)}`);

  if (opts.skipTags) return { conditions, params, empty: false };

  if (f.no_tags) conditions.push('NOT EXISTS (SELECT 1 FROM asset_tags x WHERE x.asset_id = media_assets.id)');
  if (f.tags.length) {
    const found = await resolveTags(f.tags.map((name) => ({ name, label: name })), { create: false });
    const ids = [...new Set(found.map((t) => t.id))];
    // "all": one unknown tag means no photo has every tag. "any": unknown tags are ignored.
    if (!ids.length || (f.tag_mode === 'all' && found.length < f.tags.length)) return { conditions, params, empty: true };
    const first = params.length + 1;
    params.push(...ids);
    conditions.push(
      f.tag_mode === 'all'
        ? `id IN (SELECT asset_id FROM asset_tags WHERE tag_id IN (${marks(ids.length, first)}) GROUP BY asset_id HAVING COUNT(*) = ${add(ids.length)})`
        : `id IN (SELECT asset_id FROM asset_tags WHERE tag_id IN (${marks(ids.length, first)}))`
    );
  }
  if (f.not_tags.length) {
    const found = await resolveTags(f.not_tags.map((name) => ({ name, label: name })), { create: false });
    const ids = [...new Set(found.map((t) => t.id))];
    if (ids.length) {
      const first = params.length + 1;
      params.push(...ids);
      // NOT EXISTS, never NOT IN: a NULL in a NOT IN list makes it match nothing.
      conditions.push(`NOT EXISTS (SELECT 1 FROM asset_tags x WHERE x.asset_id = media_assets.id AND x.tag_id IN (${marks(ids.length, first)}))`);
    }
  }
  return { conditions, params, empty: false };
}
