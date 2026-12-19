// Scheduled posts, as plain functions so they can be tested without a screen.
// People type times in America/Denver. The API gets exact moments (UTC) and stores UTC.

import type { Channel } from './api';

export const TIME_ZONE = 'America/Denver';
/** Same as the API: a post must be at least this far ahead. */
export const MIN_LEAD_MINUTES = 5;

export type ScheduleState = 'scheduled' | 'firing' | 'done' | 'failed' | 'unknown' | 'cancelled';

export type ScheduleRow = {
  campaign_id: string;
  /** Set for a row of an extra post. */
  post_id?: string;
  channel: Channel;
  scheduled_at: string;
  state: ScheduleState;
  dry_run: boolean;
  result?: { message?: string; reel_job?: unknown } | null;
};

export const STATE_LABEL: Record<ScheduleState, string> = {
  scheduled: 'Scheduled',
  firing: 'Posting now',
  done: 'Done',
  failed: 'Failed',
  unknown: 'Unknown (check Meta)',
  cancelled: 'Cancelled',
};

const CHANNEL_LABEL: Record<Channel, string> = { facebook: 'Facebook', instagram: 'Instagram' };
export const channelLabel = (c: Channel) => CHANNEL_LABEL[c];

const pad = (n: number) => String(n).padStart(2, '0');

/** Wall-clock parts of an instant in Denver. */
function denverParts(ms: number) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { y: get('year'), mo: get('month'), d: get('day'), h: get('hour'), mi: get('minute') };
}

/** An instant as the text a datetime-local box holds, in Denver: 2026-12-05T10:00 */
export function toDenverInput(ms: number): string {
  const p = denverParts(ms);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

/**
 * Denver wall-clock text (2026-12-05T10:00) to an instant in ms. Null for junk, and for a time that
 * does not exist (the hour skipped when the clocks go forward).
 */
export function fromDenverInput(text: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(text);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const asIfUtc = Date.UTC(y, mo - 1, d, h, mi);
  // Denver is UTC-7 or UTC-6. Try both and keep the one that reads back as the same wall-clock time.
  for (const offsetHours of [7, 6]) {
    const ms = asIfUtc + offsetHours * 3_600_000;
    if (toDenverInput(ms) === text) return ms;
  }
  return null;
}

/** "Sat, Dec 5, 10:00 AM MST" */
export function formatDenver(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(new Date(iso));
}

/** A starting time for the box: the next whole hour that is at least an hour away. */
export function defaultInput(nowMs: number): string {
  return toDenverInput(Math.ceil((nowMs + 3_600_000) / 3_600_000) * 3_600_000);
}

export type ScheduleForm = {
  channels: Channel[];
  same: boolean;
  shared: string;
  perChannel: Partial<Record<Channel, string>>;
};

export type ScheduleCheck = { ok: true; times: Record<string, string> } | { ok: false; error: string };

/** Checks the form. On success, `times` holds a UTC time (ISO text) for every channel. */
export function checkSchedule(form: ScheduleForm, nowMs: number): ScheduleCheck {
  const times: Record<string, string> = {};
  for (const channel of form.channels) {
    const text = form.same ? form.shared : form.perChannel[channel] ?? '';
    const where = form.same ? 'The time' : `The ${channelLabel(channel)} time`;
    if (!text) return { ok: false, error: `${where} is not set.` };
    const ms = fromDenverInput(text);
    if (ms === null) return { ok: false, error: `${where} is not a real time. Pick another.` };
    if (ms < nowMs + MIN_LEAD_MINUTES * 60_000) return { ok: false, error: `${where} must be at least ${MIN_LEAD_MINUTES} minutes from now.` };
    times[channel] = new Date(ms).toISOString();
  }
  if (!form.channels.length) return { ok: false, error: 'This campaign has no channel to post to.' };
  return { ok: true, times };
}

/** Rows that still mean something to the user (a cancelled one is gone). */
export const activeRows = (rows: ScheduleRow[]) => rows.filter((r) => r.state !== 'cancelled');

/** True when the rows can be changed or cancelled: something is waiting or needs another try. */
export const canChange = (rows: ScheduleRow[]) => activeRows(rows).some((r) => ['scheduled', 'failed', 'unknown'].includes(r.state));

/** Cancel is for waiting or failed rows. An unknown one is never cancelled: the post may be live. */
export const canCancel = (rows: ScheduleRow[]) => activeRows(rows).some((r) => ['scheduled', 'failed'].includes(r.state));

/** True when the form's "same time" box should start ticked for existing rows. */
export const sameTimes = (rows: ScheduleRow[]) => new Set(activeRows(rows).map((r) => r.scheduled_at)).size <= 1;

// ---- Publish section (P6) -------------------------------------------------------------------

/** Row of GET /objectives/calendar: one post on one channel, any objective. It has no Reel id. */
export type CalendarRow = {
  item_id: string;
  objective_id: string;
  objective_name: string;
  kind: 'image' | 'reel';
  caption_start: string | null;
  channel: Channel;
  scheduled_at: string;
  state: ScheduleState;
  dry_run: boolean;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The planner answers at most 62 days. Ask for 60. */
export const CALENDAR_DAYS = 60;
/** "Next free slot" looks inside these Denver hours (start of the hour), so it never picks the middle of the night. */
export const SLOT_FIRST_HOUR = 8;
export const SLOT_LAST_HOUR = 19;
const SLOT_GAP_MS = HOUR;

/** The calendar window for the form: now to 60 days ahead, as ISO text. */
export const calendarWindow = (nowMs: number) => ({ from: new Date(nowMs).toISOString(), to: new Date(nowMs + CALENDAR_DAYS * DAY).toISOString() });

const dayText = (y: number, mo: number, d: number) => {
  const t = new Date(Date.UTC(y, mo - 1, d));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
};

/** The Denver calendar day (2026-12-05) of an instant. */
export function denverDay(ms: number): string {
  const p = denverParts(ms);
  return dayText(p.y, p.mo, p.d);
}

/** First and last-plus-one moment of a Denver day. A day is 23 or 25 hours long when the clocks change. */
export function dayBounds(day: string): { from: number; to: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const next = dayText(Number(m[1]), Number(m[2]), Number(m[3]) + 1);
  const from = fromDenverInput(`${day}T00:00`);
  const to = fromDenverInput(`${next}T00:00`);
  return from === null || to === null ? null : { from, to };
}

/** Tomorrow 9:00 in Denver, as the box text. 09:00 never falls in the skipped hour, so this is always a real time. */
export function tomorrowNine(nowMs: number): string {
  const p = denverParts(nowMs);
  return `${dayText(p.y, p.mo, p.d + 1)}T09:00`;
}

/**
 * The next whole hour in Denver working hours (8:00 to 19:00 starts) that is at least an hour away and
 * has no other post within an hour of it. `busy` holds the other posts' times (ms). Null when 14 days are full.
 */
export function nextFreeSlot(nowMs: number, busy: number[]): string | null {
  const start = Math.ceil((nowMs + HOUR) / HOUR) * HOUR;
  for (let k = 0; k < 14 * 24; k++) {
    const t = start + k * HOUR;
    const h = denverParts(t).h;
    if (h < SLOT_FIRST_HOUR || h > SLOT_LAST_HOUR) continue;
    if (busy.every((b) => Math.abs(b - t) >= SLOT_GAP_MS)) return toDenverInput(t);
  }
  return null;
}

/** Calendar rows that take a time slot (waiting, posting or posted). Failed and cancelled ones do not. */
const holdsTime = (r: Pick<CalendarRow, 'state'>) => r.state === 'scheduled' || r.state === 'firing' || r.state === 'done';

/** Other posts on the same Denver day as `text` (a box value), earliest first. */
export function alsoThatDay(rows: CalendarRow[], selfItemId: string, text: string): CalendarRow[] {
  const b = dayBounds(text.slice(0, 10));
  if (!b) return [];
  return rows
    .filter((r) => r.item_id !== selfItemId && holdsTime(r))
    .filter((r) => { const t = Date.parse(r.scheduled_at); return t >= b.from && t < b.to; })
    .sort((a, c) => Date.parse(a.scheduled_at) - Date.parse(c.scheduled_at));
}

/** Times (ms) of every other post, for nextFreeSlot. */
export const busyTimes = (rows: CalendarRow[], selfItemId: string): number[] =>
  rows.filter((r) => r.item_id !== selfItemId && holdsTime(r)).map((r) => Date.parse(r.scheduled_at));

/** Rows of other posts that use the same Reel. The calendar has no Reel id, so the caller passes the post ids it found. */
export const sameReelRows = (rows: CalendarRow[], selfItemId: string, sameReelItemIds: string[]): CalendarRow[] =>
  rows.filter((r) => r.item_id !== selfItemId && sameReelItemIds.includes(r.item_id) && holdsTime(r));

/** The time boxes of the form and the mode. Mode is here so a test can show a time pick leaves it alone. */
export type TimeForm = { dryRun: boolean; shared: string; per: Partial<Record<Channel, string>> };

/** A quick pick sets the time for every channel. It NEVER touches the mode: practice stays practice, live stays live. */
export function pickTime(form: TimeForm, text: string, channels: Channel[]): TimeForm {
  return { ...form, shared: text, per: Object.fromEntries(channels.map((c) => [c, text])) };
}

/** True while a Reel is still being made at Meta. Polling runs only then, and stops when every row has settled. */
export const shouldPoll = (kind: 'image' | 'reel', rows: Pick<ScheduleRow, 'state'>[]): boolean => kind === 'reel' && rows.some((r) => r.state === 'firing');

/** Only a definite failure can be tried again. An unknown one may be live already. */
export const canRetry = (r: Pick<ScheduleRow, 'state'>): boolean => r.state === 'failed';

/** The live link of a posted row: https only, and only for a real post. */
export function rowLinks(r: Pick<ScheduleRow, 'state' | 'dry_run' | 'result'>): string[] {
  if (r.state !== 'done' || r.dry_run) return [];
  const posts = (r.result as { posts?: { status?: string; permalink?: string | null }[] } | null | undefined)?.posts;
  if (!Array.isArray(posts)) return [];
  const out: string[] = [];
  for (const p of posts) {
    if (p?.status !== 'published' || !p.permalink) continue;
    try { if (new URL(p.permalink).protocol === 'https:') out.push(p.permalink); } catch { /* not a link */ }
  }
  return out;
}

const SHORT: Record<ScheduleState, string> = { scheduled: 'scheduled', firing: 'posting', done: 'posted', failed: 'failed', unknown: 'not known', cancelled: 'cancelled' };

/** One line when the channels ended differently ("Facebook: posted. Instagram: failed."). Empty when they agree. */
export function partialLine(rows: ScheduleRow[]): string {
  const list = activeRows(rows);
  if (list.length < 2 || new Set(list.map((r) => r.state)).size < 2) return '';
  return list.map((r) => `${channelLabel(r.channel)}: ${r.state === 'done' && r.dry_run ? 'practice done' : SHORT[r.state]}.`).join(' ');
}

/** What a failed row says. Always ends by saying nothing went out, because a definite failure means that. */
export function failureText(r: Pick<ScheduleRow, 'result'>): string {
  const m = (r.result?.message ?? '').trim();
  if (!m) return 'It did not go out. Nothing was posted.';
  return /nothing was posted/i.test(m) ? m : `${m} Nothing was posted.`;
}

/** The one sentence Post now shows after a click. The rows themselves are shown once, in Schedule. While a row is firing the post is not done. */
export function postNowLine(dryRun: boolean, rows: Pick<ScheduleRow, 'state'>[]): string {
  if (rows.some((r) => r.state === 'firing')) return dryRun ? 'Posting (practice). Nothing is posted for real.' : 'Posting. The result shows in Schedule when it is done.';
  return dryRun ? 'Practice run done. Nothing was posted.' : 'Sent. The result is in Schedule and in Post history.';
}
