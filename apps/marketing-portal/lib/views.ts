// Saved views (U4): a view is a name plus the Library address-bar query string. No React here.
import { FILTER_PARAMS } from './library';
import type { SavedView } from './api';

export type LoadedView = {
  /** The query string to apply, with only params this page knows. */
  query: string;
  /** Param names that were left out, so the page can say so. */
  dropped: string[];
};

const KNOWN = new Set<string>(FILTER_PARAMS);

/**
 * What a saved query becomes when loaded. Params this page does not know (an old view, a newer page) are dropped,
 * and so is `hidden` for people who are not admins, so a shared link never shows hidden photos to a manager.
 * `asset` and `view` are not filters and are left out without being reported.
 */
export function sanitizeViewQuery(query: string, admin: boolean): LoadedView {
  const kept = new URLSearchParams();
  const dropped: string[] = [];
  for (const [k, v] of new URLSearchParams(query.replace(/^\?/, ''))) {
    if (k === 'asset' || k === 'view') continue;
    if (!KNOWN.has(k) || (k === 'hidden' && !admin)) {
      if (!dropped.includes(k)) dropped.push(k);
      continue;
    }
    kept.append(k, v);
  }
  return { query: kept.toString(), dropped };
}

/** The note shown after a view is loaded with some settings left out. Null when nothing was dropped. */
export const droppedNote = (dropped: string[]) =>
  dropped.length ? `This view had ${dropped.length} setting${dropped.length === 1 ? '' : 's'} this page does not use (${dropped.join(', ')}). They were left out.` : null;

/** A name for the chip: "Best goals" or "Best goals (shared by Pat)". */
export const viewLabel = (v: Pick<SavedView, 'name' | 'shared' | 'mine' | 'owner_name'>) => (v.shared && !v.mine ? `${v.name} (shared by ${v.owner_name || 'a teammate'})` : v.name);

/** Nothing to save when no filter, search or sort is set. */
export const canSaveView = (query: string) => query.trim().length > 0;

export const MAX_VIEW_NAME = 60;
