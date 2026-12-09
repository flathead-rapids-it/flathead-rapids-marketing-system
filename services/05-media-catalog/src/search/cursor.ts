// Paging cursor for GET /library/search: base64url of {v: 2, s, d, k, id}.
// Not the cursor of GET /assets (src/cursor.ts, v: 1). The two never accept each other's cursors,
// so an old portal tab that still pages /assets keeps working while this one ships.
// k = the sort key of the last row as the database printed it (microsecond times, exact text, numbers).
export type SortName = 'taken' | 'added' | 'edited' | 'name' | 'size' | 'rating';
export type Dir = 'asc' | 'desc';
export type SortSpec = { col: string; type: 'timestamptz' | 'text' | 'bigint' | 'integer'; key: RegExp };

const TIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
const INT_RE = /^-?\d{1,18}$/;
const TEXT_RE = /^[\s\S]{0,300}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Column names come from this fixed table, never from the request text.
export const SORTS: Record<SortName, SortSpec> = {
  taken: { col: 'sort_at', type: 'timestamptz', key: TIME_RE },
  added: { col: 'created_at', type: 'timestamptz', key: TIME_RE },
  edited: { col: 'updated_at', type: 'timestamptz', key: TIME_RE },
  name: { col: 'name_sort', type: 'text', key: TEXT_RE },
  size: { col: 'size_bytes', type: 'bigint', key: INT_RE },
  rating: { col: 'rating', type: 'integer', key: INT_RE },
};

export type SearchCursor = { s: SortName; d: Dir; k: string; id: string };

export const encodeSearchCursor = (c: SearchCursor): string => Buffer.from(JSON.stringify({ v: 2, ...c })).toString('base64url');

/** Returns null for anything this code did not make (including a v1 cursor). The caller answers 400. */
export function decodeSearchCursor(raw: string): SearchCursor | null {
  try {
    const o = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (o?.v !== 2 || !(o.s in SORTS) || (o.d !== 'asc' && o.d !== 'desc')) return null;
    if (typeof o.k !== 'string' || !SORTS[o.s as SortName].key.test(o.k)) return null;
    if (typeof o.id !== 'string' || !UUID_RE.test(o.id)) return null;
    return { s: o.s, d: o.d, k: o.k, id: o.id };
  } catch {
    return null;
  }
}
