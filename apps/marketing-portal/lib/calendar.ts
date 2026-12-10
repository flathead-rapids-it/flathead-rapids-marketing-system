// Calendar maths and filters, all in Denver time (the club's clock). Pure, so it tests in node.
// A day is a 'YYYY-MM-DD' key. Midnight of a day is found with Intl, so a day is 23 or 25 hours long on a DST change
// and no code here adds 24 h to an instant.
// shortcut: weeks start on Sunday and the rows are not conditional (no If-None-Match); add both when someone asks.

export const TZ = 'America/Denver';
export type CalView = 'week' | 'month';
export type CalChannel = 'facebook' | 'instagram';

/** One schedule row as GET /campaigns/v1/objectives/calendar returns it. */
export interface CalRow {
  item_id: string;
  channel: string;
  objective_id: string;
  objective_name: string;
  kind: string;
  caption_start: string | null;
  item_state: string;
  photo_variant_id: string | null;
  scheduled_at: string;
  state: string;
  dry_run: boolean;
  fired_at?: string | null;
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const fmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function wall(ms: number) {
  const p: Record<string, number> = {};
  for (const x of fmt.formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return p;
}

/** Denver offset from UTC at an instant, in ms (negative for Denver). */
function offsetAt(ms: number): number {
  const w = wall(ms);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(ms / 1000) * 1000;
}

/** The Denver day of an instant. A bad date gives null. */
export function dayKey(iso: string | Date): string | null {
  const ms = typeof iso === 'string' ? Date.parse(iso) : iso.getTime();
  if (Number.isNaN(ms)) return null;
  const w = wall(ms);
  return `${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}

export const isDayKey = (s: string | null | undefined): s is string => {
  const m = s ? DAY_RE.exec(s) : null;
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};

const utcDay = (key: string) => { const m = DAY_RE.exec(key)!; return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); };
const keyOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

/** Calendar-day arithmetic on keys. Not affected by DST. */
export const addDays = (key: string, n: number): string => { const d = utcDay(key); d.setUTCDate(d.getUTCDate() + n); return keyOf(d); };
export const addMonths = (key: string, n: number): string => { const d = utcDay(key); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return keyOf(d); };
/** 0 = Sunday. */
export const weekday = (key: string): number => utcDay(key).getUTCDay();
export const weekStart = (key: string): string => addDays(key, -weekday(key));
export const monthStart = (key: string): string => `${key.slice(0, 7)}-01`;

/** The UTC instant of 00:00 Denver on a day, as an ISO string. */
export function dayStartIso(key: string): string {
  const d = utcDay(key).getTime();
  let t = d - offsetAt(d);
  t = d - offsetAt(t); // second pass: the offset at the answer, which settles days that start on a DST change
  return new Date(t).toISOString();
}

/** Today in Denver. */
export const todayKey = (now: Date = new Date()): string => dayKey(now) as string;

/** The days a view shows. Week: 7. Month: whole weeks from the one holding the 1st to the one holding the last day. */
export function viewDays(view: CalView, anchor: string): string[] {
  const first = view === 'week' ? weekStart(anchor) : weekStart(monthStart(anchor));
  const lastDay = view === 'week' ? addDays(first, 6) : addDays(addMonths(anchor, 1), -1);
  const count = (view === 'week' ? 7 : (Date.parse(lastDay) - Date.parse(first)) / 86_400_000 + 1 + (6 - weekday(lastDay)));
  return Array.from({ length: count }, (_, i) => addDays(first, i));
}

/** from (included) and to (not included) for the API. A month grid is at most 42 days, under the API cap of 62. */
export function rangeFor(view: CalView, anchor: string): { from: string; to: string; days: string[] } {
  const days = viewDays(view, anchor);
  return { from: dayStartIso(days[0]), to: dayStartIso(addDays(days[days.length - 1], 1)), days };
}

/** Previous (-1) or next (+1) week or month. A month steps from its 1st so the 31st never skips a month. */
export const shift = (view: CalView, anchor: string, dir: -1 | 1): string => (view === 'week' ? addDays(anchor, 7 * dir) : addMonths(anchor, dir));

export const parseView = (v: string | null): CalView => (v === 'month' ? 'month' : 'week');
export const parseDay = (v: string | null, now?: Date): string => (isDayKey(v) ? v : todayKey(now));
export const parseChannel = (v: string | null): CalChannel | null => (v === 'facebook' || v === 'instagram' ? v : null);
export type CalMode = 'live' | 'practice';
export const parseMode = (v: string | null): CalMode | null => (v === 'live' || v === 'practice' ? v : null);

export interface CalFilters { objective: string | null; channel: CalChannel | null; mode: CalMode | null }

/** The objective filter goes to the server. Channel and mode are applied here. */
export function applyFilters(rows: CalRow[], f: Pick<CalFilters, 'channel' | 'mode'>): CalRow[] {
  return rows.filter((r) => (!f.channel || r.channel === f.channel) && (!f.mode || (f.mode === 'practice') === r.dry_run));
}

/** Rows by Denver day, each day in time order. Days with no rows are absent. */
export function groupByDay(rows: CalRow[]): Map<string, CalRow[]> {
  const out = new Map<string, CalRow[]>();
  for (const r of [...rows].sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at) || a.item_id.localeCompare(b.item_id) || a.channel.localeCompare(b.channel))) {
    const k = dayKey(r.scheduled_at);
    if (k) out.set(k, [...(out.get(k) ?? []), r]);
  }
  return out;
}

const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
export const timeText = (iso: string): string => (Number.isNaN(Date.parse(iso)) ? '' : timeFmt.format(new Date(iso)));

const titleFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
const monthFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
export const dayTitle = (key: string): string => titleFmt.format(utcDay(key));
export const rangeTitle = (view: CalView, anchor: string): string => {
  if (view === 'month') return monthFmt.format(utcDay(anchor));
  const days = viewDays('week', anchor);
  return `${dayTitle(days[0])} to ${dayTitle(days[6])}`;
};

/** The words for a row's state. A scheduled row says nothing extra. */
export const ROW_STATE_LABEL: Record<string, string> = { scheduled: 'Scheduled', firing: 'Posting now', done: 'Done', failed: 'Failed', unknown: 'Check on Meta' };

/** Where a chip opens the post: the objective page with the post open. */
export const postLink = (r: Pick<CalRow, 'objective_id' | 'item_id'>): string =>
  `/objectives/?id=${encodeURIComponent(r.objective_id)}&tab=posts&item=${encodeURIComponent(r.item_id)}`;
