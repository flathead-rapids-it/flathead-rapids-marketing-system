// Selection and bulk helpers for the Library (U3). No React here.
import type { BulkRequest, BulkResult } from './api';
import { parseTags } from './library';

/** The API takes 100 photos per request. */
export const CHUNK = 100;
/** One action never reaches more than this many photos (design 3.7). */
export const MAX_SELECT = 500;
/** How long the Undo button stays on screen. */
export const UNDO_MS = 10_000;

export const chunk = <T,>(items: T[], size = CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/** The ids between two photos in the list, both included (shift-click, and "select from here"). Empty when either is missing. */
export function rangeIds(ids: string[], a: string, b: string): string[] {
  const i = ids.indexOf(a);
  const j = ids.indexOf(b);
  if (i < 0 || j < 0) return [];
  return ids.slice(Math.min(i, j), Math.max(i, j) + 1);
}

/** The ids to add so the selection holds `want`, never past MAX_SELECT. Returns what is added and whether some were left out. */
export function addable(have: ReadonlySet<string>, want: string[]): { add: string[]; cut: boolean } {
  const add: string[] = [];
  let cut = false;
  for (const id of want) {
    if (have.has(id)) continue;
    if (have.size + add.length >= MAX_SELECT) {
      cut = true;
      break;
    }
    add.push(id);
  }
  return { add, cut };
}

/** Tags typed into the bulk box: commas between tags, at most 20. */
export const bulkTags = (text: string) => parseTags(text).slice(0, 20);

export type BulkOutcome = {
  /** Photos that were changed (or already had the value). */
  ok: number;
  failed: { id: string; code: string }[];
  /** Ready-made requests that put the old values back. */
  undo: BulkRequest[];
  /** True when a stop or an error ended the run before every chunk was sent. */
  stopped: boolean;
  /** The reason, when an error ended it. */
  error?: string;
  /** Photos that were never sent. */
  unsent: number;
};

/**
 * Sends the ids in chunks of 100, one after another. `call` sends one chunk. `shouldStop` is checked between chunks
 * (the Stop button). A chunk that throws ends the run: what was done stays done and is reported with the Undo requests so far.
 */
export async function runChunks(
  ids: string[],
  call: (ids: string[]) => Promise<BulkResult>,
  opts: { shouldStop?: () => boolean; onProgress?: (done: number, total: number) => void } = {}
): Promise<BulkOutcome> {
  const out: BulkOutcome = { ok: 0, failed: [], undo: [], stopped: false, unsent: 0 };
  let sent = 0;
  for (const part of chunk(ids)) {
    if (opts.shouldStop?.()) {
      out.stopped = true;
      break;
    }
    try {
      const r = await call(part);
      out.ok += r.ok.length;
      out.failed.push(...r.failed);
      out.undo.push(...(r.undo ?? []));
    } catch (e) {
      out.stopped = true;
      out.error = e instanceof Error ? e.message : 'The request failed.';
      break;
    }
    sent += part.length;
    opts.onProgress?.(sent, ids.length);
  }
  out.unsent = ids.length - sent;
  return out;
}

const WHY: Record<string, string> = {
  ASSET_IN_USE: 'in a campaign that is waiting, approved or scheduled',
  NOT_FOUND: 'not found (already deleted?)',
  ERROR: 'could not be saved',
  ACTIVITY_FAILED: 'changed, but the history row was not saved',
};

/** One plain sentence for the result line. */
export function outcomeText(verb: string, o: BulkOutcome): string {
  const parts = [`${verb}: ${o.ok} photo${o.ok === 1 ? '' : 's'}.`];
  const byCode = new Map<string, number>();
  for (const f of o.failed) byCode.set(f.code, (byCode.get(f.code) ?? 0) + 1);
  for (const [code, n] of byCode) parts.push(`${n} ${WHY[code] ?? code}.`);
  if (o.error) parts.push(`Stopped: ${o.error}`);
  else if (o.stopped) parts.push('Stopped.');
  if (o.unsent) parts.push(`${o.unsent} not sent.`);
  return parts.join(' ');
}

/** The count the person must type before a bulk hide turns on. */
export const hideWord = (n: number) => String(n);
export const hideAllowed = (typed: string, n: number) => typed.trim() === hideWord(n);

/** Why some bulk-bar actions are off, in plain words, or null when all are on. The bar shows it instead of hiding buttons. */
export function whyDisabled({ busy, count, canHide }: { busy: boolean; count: number; canHide: boolean }): string | null {
  if (busy) return 'Working… the buttons come back when this is done.';
  if (!count) return 'Tap photos to pick them. The actions turn on when one or more are picked.';
  if (!canHide) return 'Delete needs the Marketing Manager role.';
  return null;
}
