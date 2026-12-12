// The Drafts view of /reels/: Reels that are not finished (picks saved in the maker, Reels still making, Reels that failed),
// as one list. Pure functions, so Jest covers them.

import type { ReelDraftSummary, ReelRenderSummary } from './api';
import type { ReelDraft, Step } from './reel-draft';
import { reelTitle } from './reel-library';

/** Same limit as Studio's delete: a render that has not moved for this long is stuck and may be deleted. */
export const STUCK_MS = 20 * 60_000;

export type DraftRow = {
  /** 'draft' = picks in the maker. 'render' = a Reel that is making, stuck or failed. */
  type: 'draft' | 'render';
  id: string;
  title: string;
  status: string;
  tone: 'wait' | 'bad' | 'grey' | 'good';
  /** Plain extra line: the error, or where the draft is kept. */
  note: string | null;
  cover: string | null;
  /** ms since 1970 of the last change. */
  at: number;
  href: string;
  /** Draft only: kept on the server, on this device, or both. */
  where?: 'server' | 'device' | 'both';
};

const STEP_WORDS: Record<Step, string> = {
  music: 'Picking music',
  media: 'Picking photos',
  timing: 'Setting the timing',
  render: 'Ready to make',
};

export const draftStatus = (step: string | null | undefined, madeId?: string | null): string =>
  madeId ? 'Made into a Reel' : STEP_WORDS[step as Step] ?? 'Draft';

/** The key a row has in the list and in a selection: the type is part of it, so a draft and a Reel never share one. */
export const rowKey = (r: Pick<DraftRow, 'type' | 'id'>) => `${r.type}:${r.id}`;

/** Server drafts plus the ones only on this device. A draft on both is one row, with the newer time. */
export function draftRows(server: ReelDraftSummary[], local: [string, ReelDraft][]): DraftRow[] {
  const out = new Map<string, DraftRow>();
  for (const s of server) {
    out.set(s.id, {
      type: 'draft', id: s.id, title: s.title?.trim() || `${s.photo_count ? `${s.photo_count} picks` : 'No picks yet'}`,
      status: draftStatus(s.step, s.made_id), tone: s.made_id ? 'good' : 'grey', note: null, cover: s.cover_url,
      at: Date.parse(s.updated_at) || 0, href: s.made_id ? `/reels/view/?id=${encodeURIComponent(s.made_id)}` : `/reels/new/?draft=${encodeURIComponent(s.id)}`, where: 'server',
    });
  }
  for (const [id, d] of local) {
    const have = out.get(id);
    if (have) {
      have.where = 'both';
      have.at = Math.max(have.at, d.savedAt);
      continue;
    }
    const first = d.pickedPhotos[0] ?? d.pickedVideo[0];
    out.set(id, {
      type: 'draft', id, title: d.title?.trim() || `${d.pickedPhotos.length + d.pickedVideo.length} picks`,
      status: draftStatus(d.step, d.madeId), tone: d.madeId ? 'good' : 'grey', note: 'Only on this device', cover: first?.thumb_url ?? null,
      at: d.savedAt, href: d.madeId ? `/reels/view/?id=${encodeURIComponent(d.madeId)}` : `/reels/new/?draft=${encodeURIComponent(id)}`, where: 'device',
    });
  }
  return [...out.values()];
}

/** Reels that are making, stuck or failed. Finished and hidden Reels are not here. */
export function renderRows(renders: ReelRenderSummary[], now = Date.now()): DraftRow[] {
  const out: DraftRow[] = [];
  for (const r of renders) {
    if (r.status === 'complete' || r.archived_at) continue;
    const at = Date.parse(r.created_at) || 0;
    const failed = r.status === 'failed';
    const stuck = !failed && now - at > STUCK_MS;
    out.push({
      type: 'render', id: r.id, title: reelTitle(r),
      status: failed ? 'Failed to make' : stuck ? 'Stuck while making' : 'Making now',
      tone: failed || stuck ? 'bad' : 'wait', note: failed ? r.error ?? null : null, cover: null, at, href: `/reels/view/?id=${encodeURIComponent(r.id)}`,
    });
  }
  return out;
}

/** Newest change first. */
export const sortRows = (rows: DraftRow[]): DraftRow[] => [...rows].sort((a, b) => b.at - a.at);

/** A Reel that is still making cannot be deleted until it is stuck (Studio answers 409). */
export const canDelete = (r: DraftRow): boolean => r.type === 'draft' || r.status !== 'Making now';

/** The sentence on the confirm sheet. */
export function deleteText(rows: DraftRow[]): string {
  if (rows.length === 1) {
    const r = rows[0];
    return r.type === 'draft'
      ? `Delete the draft "${r.title}"? Its picks are removed from every device. Photos stay in the Library.`
      : `Delete "${r.title}"? Its files are removed for good and cannot be brought back.`;
  }
  const drafts = rows.filter((r) => r.type === 'draft').length;
  const reels = rows.length - drafts;
  const parts = [drafts ? `${drafts} draft${drafts === 1 ? '' : 's'}` : '', reels ? `${reels} unfinished Reel${reels === 1 ? '' : 's'}` : ''].filter(Boolean);
  return `Delete ${parts.join(' and ')}? Draft picks are removed from every device. Reel files are removed for good. Photos stay in the Library.`;
}
