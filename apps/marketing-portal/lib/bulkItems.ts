// Bulk actions on the posts of one objective (W-8). Pure rules first, so they test in node.
// Safety: nothing here approves or schedules a new time. A row saved as a test run is never turned into a real post here.
//   edit    drafts only: set channels, add text to the end of the caption
//   shift   moves times that are already scheduled; a test-run row is refused; the post page asks before it goes real
//   submit  draft -> waiting for approval, one by one, stops at the first failure
//   delete  drafts only (the screen asks for the typed count and holds the delete for the toast Undo)

import { shiftDate } from './duplicateObjective';
import { CAPTION_MAX, type Channel, type Item } from './objectives';
import { MIN_LEAD_MINUTES, fromDenverInput, toDenverInput } from './schedule';

/** One call sends at most this many posts. */
export const MAX_BULK = 50;
/** Largest date move in one go. */
export const MAX_SHIFT_DAYS = 60;

export type Failure = { id: string; reason: string };
export type SimpleRow = { channel: Channel; scheduled_at: string; state: string; dry_run: boolean };

/** Drafts are the only posts a bulk edit, submit or delete touches. */
export const isDraft = (i: Pick<Item, 'state'>) => i.state === 'draft';

export const splitDrafts = (items: Item[]) => ({ drafts: items.filter(isDraft), others: items.filter((i) => !isDraft(i)) });

/** The caption with `text` added on a new line, or null when it would pass the limit. Empty text is a no-op (null). */
export function addToCaption(caption: string, text: string): string | null {
  const add = text.trim();
  if (!add) return null;
  const next = caption.trim() ? `${caption.replace(/\s+$/, '')}\n${add}` : add;
  return next.length > CAPTION_MAX ? null : next;
}

export const STALE_REASON = 'someone else changed it after this list loaded. Reload and try again';

/** The PATCH body for a bulk edit. Carries the version the list showed, so the server answers 409 STALE instead of overwriting. */
export function bulkEditPatch(item: Pick<Item, 'caption' | 'updated_at'>, channels: Channel[], add: string): { channels?: Channel[]; caption?: string; expected_updated_at?: string } | null {
  const patch: { channels?: Channel[]; caption?: string; expected_updated_at?: string } = {};
  if (channels.length) patch.channels = channels;
  if (add) {
    const caption = addToCaption(item.caption, add);
    if (caption === null) return null;
    patch.caption = caption;
  }
  if (item.updated_at) patch.expected_updated_at = item.updated_at;
  return patch;
}

/** Whole days typed in the shift box. NaN-safe: anything else is null. */
export function parseShift(text: string): number | null {
  if (!/^[+-]?\d{1,2}$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n !== 0 && Math.abs(n) <= MAX_SHIFT_DAYS ? n : null;
}

export type ShiftPlan = { ok: true; times: Record<string, string>; dryRun: boolean } | { ok: false; reason: string };

/**
 * New times for one post, moved by whole days on the Denver clock (10:00 stays 10:00 across a clock change).
 * Only a post whose every active row is still waiting can move. The plan fails when
 * the rows disagree on test run or real, so no row can flip between the two. Each new time must be 5+ minutes away.
 */
export function planShift(rows: SimpleRow[], days: number, nowMs: number): ShiftPlan {
  const live = rows.filter((r) => r.state !== 'cancelled');
  if (!live.length) return { ok: false, reason: 'not scheduled' };
  if (live.some((r) => r.state !== 'scheduled')) return { ok: false, reason: 'already posting, posted or failed' };
  if (new Set(live.map((r) => r.dry_run)).size > 1) return { ok: false, reason: 'channels differ: some are a test run' };
  const times: Record<string, string> = {};
  for (const r of live) {
    const local = toDenverInput(Date.parse(r.scheduled_at));
    const ms = fromDenverInput(`${shiftDate(local.slice(0, 10), days)}${local.slice(10)}`);
    if (ms === null) return { ok: false, reason: 'that clock time does not exist on the new day' };
    if (ms < nowMs + MIN_LEAD_MINUTES * 60_000) return { ok: false, reason: `new time is less than ${MIN_LEAD_MINUTES} minutes away` };
    times[r.channel] = new Date(ms).toISOString();
  }
  return { ok: true, times, dryRun: live[0].dry_run };
}

export type BulkResult = { done: string[]; failed: Failure[] };

/** Runs one call per id, one after another. A failure is listed and the run goes on (edit, shift, delete). */
export async function runEach(ids: string[], call: (id: string) => Promise<void>, onProgress?: (n: number, total: number) => void): Promise<BulkResult> {
  const out: BulkResult = { done: [], failed: [] };
  for (const id of ids) {
    try {
      await call(id);
      out.done.push(id);
    } catch (e) {
      out.failed.push({ id, reason: e instanceof Error ? e.message : 'failed' });
    }
    onProgress?.(out.done.length + out.failed.length, ids.length);
  }
  return out;
}

export type SubmitAllResult = { done: string[]; failed: Failure | null; notDone: string[] };

/** Submit for approval one by one. The first failure ends the run: what is done stays done, the rest are listed as not done. */
export async function submitAll(ids: string[], call: (id: string) => Promise<void>): Promise<SubmitAllResult> {
  const out: SubmitAllResult = { done: [], failed: null, notDone: [] };
  for (let n = 0; n < ids.length; n++) {
    try {
      await call(ids[n]);
      out.done.push(ids[n]);
    } catch (e) {
      out.failed = { id: ids[n], reason: e instanceof Error ? e.message : 'failed' };
      out.notDone = ids.slice(n + 1);
      break;
    }
  }
  return out;
}

const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
const list = (f: Failure[], name: (id: string) => string) => f.map((x) => `${name(x.id)}: ${x.reason}`).join('; ');

/** One plain result line for edit, shift and delete. */
export function resultText(verb: string, r: BulkResult, name: (id: string) => string, skipped = 0, skipWhy = 'not a draft'): string {
  const parts = [`${verb}: ${n(r.done.length, 'post')}.`];
  if (skipped) parts.push(`${n(skipped, 'post')} skipped (${skipWhy}).`);
  if (r.failed.length) parts.push(`${n(r.failed.length, 'post')} failed: ${list(r.failed, name)}.`);
  return parts.join(' ');
}

/** The result line for Submit all. */
export function submitText(r: SubmitAllResult, name: (id: string) => string): string {
  const parts = [`Submitted: ${n(r.done.length, 'post')}.`];
  if (r.failed) parts.push(`Stopped at ${name(r.failed.id)}: ${r.failed.reason}.`);
  if (r.notDone.length) parts.push(`Not submitted: ${r.notDone.map(name).join(', ')}.`);
  return parts.join(' ');
}
