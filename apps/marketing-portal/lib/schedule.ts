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
