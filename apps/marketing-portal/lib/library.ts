// Library filters as plain data, turned into the API's query string.

import { hasAnyRole } from '@frys/web-auth';
import type { LibraryStats } from './api';

export type MediaType = '' | 'photo' | 'video' | 'document';

export type DateBy = 'taken' | 'added';

export type LibraryFilters = {
  mediaType: MediaType;
  /** Which date the range and the order use: when it was taken, or when it was uploaded. */
  dateBy: DateBy;
  /** Comma- or space-separated tags; any of them matches. */
  tags: string;
  /** YYYY-MM-DD from a date input, or ''. */
  from: string;
  /** YYYY-MM-DD, or ''. Inclusive: the whole day counts. */
  to: string;
  /** Admin only: show hidden (deleted) photos instead of the live ones. */
  hidden: boolean;
  /** Part of the uploader's name or email. */
  uploader: string;
  /**
   * Exact uploader, picked from the list. null = not filtered, '' = none on file (before tracking).
   * Name and email are separate, so "all from this email" sets only the email.
   */
  uploaderName: string | null;
  uploaderContact: string | null;
  /** Text in title, file name, description, uploader or a tag name. */
  q: string;
  /** '' follows the dates choice (taken or added). */
  sort: SortChoice;
  dir: 'asc' | 'desc';
  /** all: a photo needs every tag. any: one is enough. */
  tagMode: 'all' | 'any';
  /** Comma-separated tags a photo must not have. */
  notTags: string;
  /** Only photos with no tag at all. */
  noTags: boolean;
  /** 0 = off. Otherwise this many stars or more. */
  ratingMin: number;
  flag: '' | 'pick' | 'reject' | 'none';
  /** A collection id, or ''. */
  collection: string;
  /** has = photos that have hidden copies. hidden = the hidden copies themselves. '' = hidden copies are left out. */
  duplicates: '' | 'has' | 'hidden';
  /** Mail person ids: photos with a confirmed face of any of them (Faces page). Staff only. */
  people: string[];
};

export const SORT_CHOICES = ['', 'taken', 'added', 'edited', 'name', 'size', 'rating'] as const;
export type SortChoice = (typeof SORT_CHOICES)[number];

export const SORT_LABELS: Record<SortChoice, string> = { '': 'Date', taken: 'When taken', added: 'When uploaded', edited: 'Last edited', name: 'Name', size: 'File size', rating: 'Rating' };

export const NO_FILTERS: LibraryFilters = {
  mediaType: '',
  dateBy: 'taken',
  tags: '',
  from: '',
  to: '',
  hidden: false,
  uploader: '',
  uploaderName: null,
  uploaderContact: null,
  q: '',
  sort: '',
  dir: 'desc',
  tagMode: 'all',
  notTags: '',
  noTags: false,
  ratingMin: 0,
  flag: '',
  collection: '',
  duplicates: '',
  people: [],
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PAGE_SIZE = 48;

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

/** Adds one day to YYYY-MM-DD (UTC), so "to" includes the whole day. */
function nextDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Commas separate tags, so a tag such as "spring 2026" stays one tag. */
export function parseTags(raw: string): string[] {
  return [...new Set(raw.split(',').map((t) => t.replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean))];
}

/** The sort the API gets: an empty choice follows the dates setting. */
export const effectiveSort = (f: LibraryFilters): Exclude<SortChoice, ''> => f.sort || (f.dateBy === 'added' ? 'added' : 'taken');

/** Query string for GET /catalog/v1/library/search. `cursor` is the next_cursor of the page before. */
export function toSearchQuery(f: LibraryFilters, cursor?: string | null): string {
  const q = new URLSearchParams();
  if (f.q.trim()) q.set('q', f.q.trim());
  if (f.mediaType) q.set('media_type', f.mediaType);
  q.set('date_by', f.dateBy);
  if (f.hidden) q.set('status', 'deleted');
  const tags = parseTags(f.tags);
  if (tags.length) {
    q.set('tags', tags.join(','));
    q.set('tag_mode', f.tagMode);
  }
  const not = parseTags(f.notTags);
  if (not.length) q.set('not_tags', not.join(','));
  if (f.noTags && !tags.length) q.set('no_tags', '1');
  if (f.ratingMin > 0) q.set('rating_min', String(f.ratingMin));
  if (f.flag) q.set('flag', f.flag);
  if (f.uploader.trim()) q.set('uploader', f.uploader.trim());
  if (f.uploaderName !== null) q.set('uploader_name', f.uploaderName);
  if (f.uploaderContact !== null) q.set('uploader_contact', f.uploaderContact);
  if (UUID.test(f.collection)) q.set('collection', f.collection);
  if (f.people.length) q.set('person', f.people.join(','));
  if (f.duplicates && !f.hidden) q.set('duplicates', f.duplicates);
  if (isDay(f.from)) q.set('date_from', f.from);
  if (isDay(f.to)) q.set('date_to', nextDay(f.to));
  q.set('sort', effectiveSort(f));
  q.set('dir', f.dir);
  q.set('limit', String(PAGE_SIZE));
  if (cursor) q.set('cursor', cursor);
  return q.toString();
}

/** `cursor` is the next_cursor of the page before; leave it out for the first page. */
export function toQuery(f: LibraryFilters, cursor?: string | null): string {
  const q = new URLSearchParams();
  if (f.mediaType) q.set('media_type', f.mediaType);
  q.set('date_by', f.dateBy);
  if (f.hidden) q.set('status', 'deleted');
  const tags = parseTags(f.tags);
  if (tags.length) q.set('tags', tags.join(','));
  if (f.uploader.trim()) q.set('uploader', f.uploader.trim());
  if (isDay(f.from)) q.set('date_from', f.from);
  if (isDay(f.to)) q.set('date_to', nextDay(f.to));
  q.set('limit', String(PAGE_SIZE));
  if (cursor) q.set('cursor', cursor);
  return q.toString();
}

/** Adds a page to the list, skipping any photo already shown, so a card never repeats. */
export function appendUnique<T extends { id: string }>(have: T[], page: T[]): T[] {
  const seen = new Set(have.map((a) => a.id));
  return [...have, ...page.filter((a) => !seen.has(a.id))];
}

/** "Sep 12, 2026, 2:30 PM" in the viewer's time zone, or the fallback. */
export function formatWhen(iso: string | null | undefined, fallback = 'Unknown'): string {
  if (!iso) return fallback;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? fallback : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** "2.4 MB" style sizes. */
export function formatSize(bytes: string | number | null | undefined): string {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  return `${v < 10 && u > 0 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}

export const UNKNOWN_UPLOADER = 'Unknown (before tracking)';

/** Who sent a file, for people: "Name (contact)". Files from before tracking have no uploader, and nothing is guessed. */
export function uploaderLabel(u: { uploader_name?: string | null; uploader_contact?: string | null } | null | undefined): string {
  const name = u?.uploader_name?.trim();
  const contact = u?.uploader_contact?.trim();
  if (name && contact) return `${name} (${contact})`;
  return name || contact || UNKNOWN_UPLOADER;
}

type Account = Parameters<typeof hasAnyRole>[0];

/** Delete (hide) is for managers and admins. The API checks again. */
export const canHidePhoto = (account: Account) => hasAnyRole(account, ['marketing_manager']);

/** The Hidden list, Restore and Delete forever are for admins only. The API checks again. */
export const canManageHidden = (account: Account) => hasAnyRole(account, ['admin']);

export const hideConfirmText = (name: string) =>
  `Delete "${name}"? It disappears from the Library and from the photo picker. An admin can bring it back.`;

/** The word an admin must type before Delete forever turns on. Exact, capitals included. */
export const PURGE_WORD = 'DELETE';
export const purgeAllowed = (typed: string) => typed.trim() === PURGE_WORD;

/** The stats bar: label and number per cell. A missing stats object gives dashes, so the bar keeps its size. */
export function statsCells(stats: LibraryStats | null, admin: boolean): { label: string; value: string }[] {
  const n = (v: number | undefined) => (v === undefined ? '—' : v.toLocaleString('en-US'));
  const cells = [
    { label: 'Total', value: n(stats?.total) },
    { label: 'Photos', value: n(stats ? (stats.by_type.photo ?? 0) : undefined) },
    { label: 'Videos', value: n(stats ? (stats.by_type.video ?? 0) : undefined) },
    { label: 'No post images', value: n(stats?.without_post_images) },
  ];
  if (admin) cells.splice(3, 0, { label: 'Hidden', value: n(stats?.hidden) });
  return cells;
}

/** The picture for a grid card: the small thumbnail when there is one, else the full file. */
export const gridUrl = (a: { thumb_url?: string | null; view_url: string | null }) => a.thumb_url || a.view_url;

/**
 * How a video loads. Only a playback copy (index at the start) is safe to preload: it reads a little
 * at the start. An original phone .mov keeps its index at the end, so preloading it would pull the tail.
 */
export const videoPreload = (playbackReady?: boolean): 'metadata' | 'none' => (playbackReady ? 'metadata' : 'none');

// An empty value would be dropped from the address, so "none on file" is written as this word.
const NONE = '(none)';
const fromParam = (v: string | null): string | null => (v === null || !v.trim() ? null : v === NONE ? '' : v);

/** An uploader the picker can offer. name and contact are '' on photos from before tracking. */
export type UploaderOption = { name: string; contact: string; count: number };

/** Words for a picked uploader, for the chip and the closed picker. */
export function pickedUploaderLabel(name: string | null, contact: string | null): string {
  if (name === '' && contact === '') return UNKNOWN_UPLOADER;
  if (name === null) return `All from ${contact}`;
  if (contact === null) return `All named ${name}`;
  return uploaderLabel({ uploader_name: name, uploader_contact: contact });
}

/**
 * The picker's rows for what was typed: name OR email contains it, any case. Each (name, contact) pair stays its own row.
 * When one email has several names, an "All from this email" row is added after them.
 */
export type UploaderRow = { key: string; name: string | null; contact: string | null; count: number; primary: string; secondary: string };
export function uploaderRows(all: UploaderOption[], typed: string): UploaderRow[] {
  const t = typed.trim().toLowerCase();
  const hit = all.filter((u) => !t || u.name.toLowerCase().includes(t) || u.contact.toLowerCase().includes(t) || (!u.name && !u.contact && 'unknown before tracking'.includes(t)));
  const rows: UploaderRow[] = [];
  const emailsShown = new Set<string>();
  for (const u of hit) {
    const unknown = !u.name && !u.contact;
    rows.push({ key: `p:${u.name}\u0000${u.contact}`, name: u.name, contact: u.contact, count: u.count, primary: unknown ? UNKNOWN_UPLOADER : u.name || u.contact, secondary: unknown || !u.name ? '' : u.contact });
    if (u.contact) emailsShown.add(u.contact);
  }
  for (const c of emailsShown) {
    const named = all.filter((u) => u.contact === c);
    if (named.length < 2) continue;
    const at = rows.reduce((last, r, i) => (r.contact === c ? i : last), -1);
    rows.splice(at + 1, 0, { key: `e:${c}`, name: null, contact: c, count: named.reduce((n, u) => n + u.count, 0), primary: `All uploads from ${c}`, secondary: `${named.length} names` });
  }
  return rows;
}

// ---- Filters in the address bar (/library/?type=photo&tags=goal&asset=<id>) ----

/** Param names, shared with the other pages' pattern. `asset` is the open item and is not a filter. */
export const FILTER_PARAMS = ['type', 'tags', 'by', 'by_name', 'by_contact', 'from', 'to', 'hidden', 'dates', 'q', 'sort', 'dir', 'tagmode', 'not', 'notags', 'rating', 'flag', 'collection', 'dupes', 'person'] as const;

/** Filters as query params. Defaults are left out, so a clean Library has a clean URL. */
export function filtersToParams(f: LibraryFilters): Record<(typeof FILTER_PARAMS)[number], string | null> {
  return {
    type: f.mediaType || null,
    tags: f.tags.trim() || null,
    by: f.uploader.trim() || null,
    by_name: f.uploaderName === null ? null : f.uploaderName || NONE,
    by_contact: f.uploaderContact === null ? null : f.uploaderContact || NONE,
    from: isDay(f.from) ? f.from : null,
    to: isDay(f.to) ? f.to : null,
    hidden: f.hidden ? '1' : null,
    dates: f.dateBy === 'added' ? 'added' : null,
    q: f.q.trim() || null,
    sort: f.sort || null,
    dir: f.dir === 'asc' ? 'asc' : null,
    tagmode: f.tagMode === 'any' ? 'any' : null,
    not: f.notTags.trim() || null,
    notags: f.noTags ? '1' : null,
    rating: f.ratingMin > 0 ? String(f.ratingMin) : null,
    flag: f.flag || null,
    collection: UUID.test(f.collection) ? f.collection : null,
    dupes: f.duplicates || null,
    person: f.people.length ? f.people.join(',') : null,
  };
}

/** ?person=<id>,<id>: only ids, at most 20, no repeats. Anything else is dropped. */
export const peopleFromParam = (v: string | null): string[] => [...new Set((v ?? '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => UUID.test(x)))].slice(0, 20);

/** The reverse. Unknown or malformed values fall back to the default. `hidden` needs an admin, so it is dropped otherwise. */
export function filtersFromSearch(search: string, admin = true): LibraryFilters {
  const q = new URLSearchParams(search);
  const type = q.get('type');
  const from = q.get('from') ?? '';
  const to = q.get('to') ?? '';
  const ratingMin = Number(q.get('rating'));
  const flag = q.get('flag');
  return {
    mediaType: type === 'photo' || type === 'video' || type === 'document' ? type : '',
    dateBy: q.get('dates') === 'added' ? 'added' : 'taken',
    tags: q.get('tags') ?? '',
    from: isDay(from) ? from : '',
    to: isDay(to) ? to : '',
    hidden: admin && q.get('hidden') === '1',
    uploader: q.get('by') ?? '',
    uploaderName: fromParam(q.get('by_name')),
    uploaderContact: fromParam(q.get('by_contact')),
    q: (q.get('q') ?? '').slice(0, 100),
    sort: (SORT_CHOICES as readonly string[]).includes(q.get('sort') ?? '') ? ((q.get('sort') ?? '') as SortChoice) : '',
    dir: q.get('dir') === 'asc' ? 'asc' : 'desc',
    tagMode: q.get('tagmode') === 'any' ? 'any' : 'all',
    notTags: q.get('not') ?? '',
    noTags: q.get('notags') === '1',
    ratingMin: ratingMin >= 1 && ratingMin <= 5 ? ratingMin : 0,
    flag: flag === 'pick' || flag === 'reject' || flag === 'none' ? flag : '',
    collection: UUID.test(q.get('collection') ?? '') ? (q.get('collection') as string) : '',
    duplicates: q.get('dupes') === 'has' || q.get('dupes') === 'hidden' ? (q.get('dupes') as 'has' | 'hidden') : '',
    people: peopleFromParam(q.get('person')),
  };
}

export type FilterChip = { key: keyof LibraryFilters; label: string };

/** One chip per filter that is not at its default, for the phone summary row. `dateBy` is not a chip: it only changes what the dates mean. */
export function filterChips(f: LibraryFilters): FilterChip[] {
  const chips: FilterChip[] = [];
  if (f.mediaType) chips.push({ key: 'mediaType', label: { photo: 'Photos', video: 'Videos', document: 'Documents' }[f.mediaType] });
  if (parseTags(f.tags).length) chips.push({ key: 'tags', label: `Tags: ${parseTags(f.tags).join(', ')}` });
  if (f.uploader.trim()) chips.push({ key: 'uploader', label: `By ${f.uploader.trim()}` });
  if (f.uploaderName !== null || f.uploaderContact !== null) chips.push({ key: 'uploaderName', label: `By ${pickedUploaderLabel(f.uploaderName, f.uploaderContact)}` });
  if (isDay(f.from)) chips.push({ key: 'from', label: `From ${f.from}` });
  if (isDay(f.to)) chips.push({ key: 'to', label: `To ${f.to}` });
  if (f.hidden) chips.push({ key: 'hidden', label: 'Hidden' });
  if (f.q.trim()) chips.push({ key: 'q', label: `Search: ${f.q.trim()}` });
  if (parseTags(f.notTags).length) chips.push({ key: 'notTags', label: `Without: ${parseTags(f.notTags).join(', ')}` });
  if (f.noTags) chips.push({ key: 'noTags', label: 'No tags' });
  if (f.ratingMin > 0) chips.push({ key: 'ratingMin', label: `${f.ratingMin}+ stars` });
  if (f.flag) chips.push({ key: 'flag', label: { pick: 'Picked', reject: 'Rejected', none: 'Not flagged' }[f.flag] });
  if (f.collection) chips.push({ key: 'collection', label: 'In a collection' });
  if (f.people.length) chips.push({ key: 'people', label: f.people.length === 1 ? 'Photos of a person' : `Photos of ${f.people.length} people` });
  if (f.duplicates) chips.push({ key: 'duplicates', label: f.duplicates === 'has' ? 'Has duplicates' : 'Hidden duplicates' });
  return chips;
}

/** The filters with one chip's filter put back to its default. */
export const withoutFilter = (f: LibraryFilters, key: keyof LibraryFilters): LibraryFilters =>
  key === 'uploaderName' ? { ...f, uploaderName: null, uploaderContact: null } : { ...f, [key]: NO_FILTERS[key] };
