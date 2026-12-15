// The month grid and day grouping for the Emails calendar. Pure, so it tests in node. Days are club days:
// a time is placed on the day it falls in the club's time zone (the Email setting `timezone`), not in UTC.

import { SEND_PAGE, type MailApi, type ReportRow, type Send, type SendStatus } from './mail-api';
import type { TotalsApi } from './mail-api-totals';

export const DEFAULT_ZONE = 'America/Denver';

/** A zone name the browser knows, else the default. */
export function validZone(z: string | null | undefined): string {
  if (!z) return DEFAULT_ZONE;
  try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return z; } catch { return DEFAULT_ZONE; }
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** `YYYY-MM` from the address, or null when it is missing or wrong. */
export const parseMonth = (v: string | null | undefined): string | null => (v && MONTH.test(v) ? v : null);
/** `YYYY-MM-DD` that is a real calendar day, or null. */
export function parseDay(v: string | null | undefined): string | null {
  if (!v || !DAY.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The club-zone day (`YYYY-MM-DD`) of a moment. */
export function dayKey(iso: string, zone: string): string {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${g('year')}-${g('month')}-${g('day')}`;
}
/** The club-zone month (`YYYY-MM`) of a moment. */
export const monthOf = (iso: string, zone: string): string => dayKey(iso, zone).slice(0, 7);

/** "9:00 AM" in the club zone. */
export const timeLabel = (iso: string, zone: string): string =>
  new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

/** "Dec 20, 9:00 AM MST": a date and time in the club zone, with the zone named. */
export const whenIn = (iso: string, zone: string): string =>
  new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(iso));

/** "Fri 20 Dec" for a `YYYY-MM-DD`. The day is read as a plain date, so no zone shifts it. */
export const dayLabel = (day: string): string =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${day}T00:00:00Z`));

/** "December 2026". */
export const monthTitle = (month: string): string =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${month}-01T00:00:00Z`));

/** The month `n` months from `month`. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
}

/** Today's club-zone month. */
export const thisMonth = (now: Date, zone: string): string => monthOf(now.toISOString(), zone);

export type Cell = { day: string; inMonth: boolean };

/** Weeks of 7 days, Sunday first, from the Sunday on or before the 1st to the Saturday on or after the last day. */
export function monthGrid(month: string): Cell[][] {
  const first = new Date(`${month}-01T00:00:00Z`);
  const next = new Date(`${shiftMonth(month, 1)}-01T00:00:00Z`);
  const start = new Date(first.getTime() - first.getUTCDay() * 86_400_000);
  const weeks: Cell[][] = [];
  let t = start.getTime();
  do {
    const week: Cell[] = [];
    for (let i = 0; i < 7; i++, t += 86_400_000) {
      const day = new Date(t).toISOString().slice(0, 10);
      week.push({ day, inMonth: day.startsWith(`${month}-`) });
    }
    weeks.push(week);
  } while (t < next.getTime());
  return weeks;
}

/**
 * The UTC days to ask the service for so every club day of the month is covered. The service reads UTC days; the club
 * zone is up to a day away from UTC, so the range is one day wider on each side. Callers drop what is not in the month.
 */
export function monthRange(month: string): { from: string; to: string } {
  const first = Date.parse(`${month}-01T00:00:00Z`);
  const last = Date.parse(`${shiftMonth(month, 1)}-01T00:00:00Z`) - 86_400_000;
  return { from: new Date(first - 86_400_000).toISOString().slice(0, 10), to: new Date(last + 86_400_000).toISOString().slice(0, 10) };
}

export type CalendarItem = { id: string; name: string; status: SendStatus; at: string };
type Dated = { id: string; name: string; status: SendStatus; scheduled_at: string | null; started_at: string | null };

/** The moment an email sits on in the calendar: scheduled and not started = its time; otherwise when it started. A draft has none. */
export function calendarItem(s: Dated): CalendarItem | null {
  const at = s.status === 'scheduled' ? s.scheduled_at : s.started_at ?? s.scheduled_at;
  if (s.status === 'draft' || !at) return null;
  return { id: s.id, name: s.name, status: s.status, at };
}

/** Items by club day, earliest first. The same email twice (a scheduled one that also started) counts once. */
export function byDay(items: CalendarItem[], zone: string): Map<string, CalendarItem[]> {
  const seen = new Set<string>();
  const out = new Map<string, CalendarItem[]>();
  for (const it of [...items].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))) {
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    const k = dayKey(it.at, zone);
    out.set(k, [...(out.get(k) ?? []), it]);
  }
  return out;
}

/** Tiles shown in a day cell before "+n more". */
export const TILES_PER_DAY = 3;

// ---- Loading (the calendar's data, and the Duplicate request) ----

const MAX_PAGES = 20;

/** Pages of `fetch(page)` until a short page. `full` is the page size. */
async function allPages<T>(fetch: (page: number) => Promise<T[]>, full: number): Promise<T[]> {
  const out: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = await fetch(page);
    out.push(...rows);
    if (rows.length < full) break;
  }
  return out;
}

/** Scheduled, starting, sending and paused emails: few, so all of them (design 3.3). */
export async function loadUpcoming(api: MailApi): Promise<Send[]> {
  const parts = await Promise.all(['scheduled', 'queued', 'sending', 'paused'].map((status) => allPages(async (page) => (await api.sends({ status, page })).data, SEND_PAGE)));
  return parts.flat();
}

/** Emails that started in a month (past and current), from the dated report list of PR 8a. */
export async function loadStarted(totals: TotalsApi, month: string): Promise<ReportRow[]> {
  const { from, to } = monthRange(month);
  return allPages(async (page) => (await totals.reportSendsInRange({ from, to, limit: 100, offset: page * 100 })).data, 100);
}

/**
 * The body of POST /sends that makes a copy: same type, purpose, sender, content and audience, named "Copy of X".
 * The audience goes by its source (group or segment) when it has one. `as_of` is left out, so the copy reads fresh.
 * No test time is copied (a new row starts empty).
 */
export function duplicateBody(s: Send): Record<string, unknown> {
  const a = s.audience;
  const aud = a.source?.group_id ? { group_id: a.source.group_id } : a.source?.segment_id ? { segment_id: a.source.segment_id } : { rule: a.rule };
  return {
    name: `Copy of ${s.name}`.slice(0, 160), type: s.type, sender_id: s.sender_id, content_version_id: s.content_version_id,
    audience: { ...aud, deliver_to: a.deliver_to }, ...(s.purpose ? { purpose: s.purpose } : {}),
  };
}
