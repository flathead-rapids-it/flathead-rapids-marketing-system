// Opaque paging cursor for GET /assets: base64url of {v, m, t, id}.
// m = sort mode (taken or added), t = the sort time exactly as the database printed it
// (microseconds; a JS Date would round to milliseconds and skip or repeat rows), id = last row id.
export type Sort = 'taken' | 'added';
export type Cursor = { m: Sort; t: string; id: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 2026-11-29 10:00:00.123456+00 or 2026-11-29T10:00:00Z
const TIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;

export const encodeCursor = (c: Cursor): string => Buffer.from(JSON.stringify({ v: 1, ...c })).toString('base64url');

/** Returns null for anything that is not a cursor this code made. The caller answers 400. */
export function decodeCursor(raw: string): Cursor | null {
  try {
    const o = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (o?.v !== 1 || (o.m !== 'taken' && o.m !== 'added')) return null;
    if (typeof o.t !== 'string' || !TIME_RE.test(o.t) || typeof o.id !== 'string' || !UUID_RE.test(o.id)) return null;
    return { m: o.m, t: o.t, id: o.id };
  } catch {
    return null;
  }
}
