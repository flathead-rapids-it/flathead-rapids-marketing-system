// Pure helpers for the Reel on a post: what the card says, why a post cannot change, how a refused attach reads, and the Undo body.

import type { ItemReel, ItemState, ObjectiveStatus } from './objectives';

/** How long Undo stays on screen after a swap or a remove. */
export const UNDO_MS = 8_000;

export type AttachedState = 'ready' | 'making' | 'failed' | 'missing' | 'unknown';

/** The state of the attached Reel for the card. An older server sends none: then it is unknown (not "ready"). */
export function attachedState(reel: Pick<ItemReel, 'state' | 'missing'> | null | undefined): AttachedState {
  if (!reel) return 'unknown';
  if (reel.missing || reel.state === 'missing') return 'missing';
  return reel.state ?? 'unknown';
}

export const ATTACHED_LABEL: Record<AttachedState, string> = {
  ready: 'Ready',
  making: 'Being made',
  failed: 'Failed to make',
  missing: 'This Reel is gone',
  unknown: '',
};

/** Why the Reel cannot be changed, or null when it can (a draft of an open objective). Plain words, one line. */
export function reelLockedReason(state: ItemState, objectiveStatus: ObjectiveStatus): string | null {
  if (objectiveStatus === 'ended' || objectiveStatus === 'archived') return `This objective is ${objectiveStatus}, so the Reel cannot change.`;
  switch (state) {
    case 'draft': return null;
    case 'pending_approval': return 'This post is waiting for approval. Withdraw it to change the Reel.';
    case 'approved': return 'This post is approved. Choose “Edit (needs new approval)” to change the Reel.';
    case 'rejected': return 'This post was rejected. Choose “Back to draft” to change the Reel.';
    case 'posted': return 'Posting. The Reel cannot change now.';
    default: return 'The Reel cannot change now.';
  }
}

/**
 * Why the Schedule and Post now boxes are switched off, or undefined when they can be used. `actions` is itemActions().
 * A removed post shows nothing (the caller skips the boxes). A Reel that is gone or failed blocks even an approved post.
 */
export function publishReason(item: { state: ItemState; kind: 'image' | 'reel'; reel: ItemReel | null; objective_status: ObjectiveStatus }, actions: string[]): string | undefined {
  if (item.state === 'removed') return undefined;
  if (item.kind === 'reel' && item.reel) {
    const s = attachedState(item.reel);
    if (s === 'missing') return 'This Reel is gone. Choose another Reel first.';
    if (s === 'failed') return 'This Reel failed to make. Choose another Reel first.';
  }
  if (actions.includes('schedule') || actions.includes('post')) return undefined;
  if (item.objective_status === 'ended' || item.objective_status === 'archived') return `This objective is ${item.objective_status}.`;
  switch (item.state) {
    case 'draft': return item.kind === 'reel' && !item.reel ? 'Add a Reel first. Then send the post for approval.' : 'Send the post for approval first. Only an approved post can go out.';
    case 'pending_approval': return 'Waiting for approval.';
    case 'rejected': return 'This post was rejected. Choose “Back to draft” to change it.';
    case 'posted': return 'Already posted.';
    default: return undefined;
  }
}

/** What one refused attach, swap or remove means for the screen. */
export type AttachProblem =
  | { kind: 'stale' }
  /** The server asks once: repeat the call with confirm. */
  | { kind: 'confirm'; text: string }
  | { kind: 'text'; text: string };

const CONFIRM_TEXT: Record<string, string> = {
  REEL_HIDDEN: 'This Reel is hidden from the library. It still posts fine. Use it anyway?',
  REEL_DUPLICATE_IN_OBJECTIVE: 'Another post of this objective already has this Reel. Use it again?',
};

const PLAIN_TEXT: Record<string, string> = {
  REEL_NOT_READY: 'This Reel is still being made. Try again when it is ready.',
  REEL_FAILED: 'This Reel failed to make. Pick another, or make it again.',
  REEL_MISSING: 'This Reel does not exist any more. Pick another.',
  INVALID_STATE: 'This post changed and its Reel can no longer change. Reload the post.',
};

export function attachProblem(e: unknown): AttachProblem {
  const code = (e as { code?: string } | null)?.code;
  const status = (e as { status?: number } | null)?.status;
  if (status === 409 && code === 'STALE') return { kind: 'stale' };
  if (code && CONFIRM_TEXT[code]) return { kind: 'confirm', text: CONFIRM_TEXT[code] };
  if (code && PLAIN_TEXT[code]) return { kind: 'text', text: PLAIN_TEXT[code] };
  const m = (e as { message?: string } | null)?.message;
  return { kind: 'text', text: typeof m === 'string' && m ? m : 'That did not work. Try again.' };
}

/**
 * The PUT .../reel body that puts a removed or replaced Reel row back exactly: the same Reel, track, volumes, cover and flags.
 * shortcut: a row saved with no track gets the Reel's own track back (the server copies it when none is sent); upgrade when the API can say "no music".
 */
export function restoreBody(reel: ItemReel, expectedUpdatedAt?: string): Record<string, unknown> {
  const body: Record<string, unknown> = { render_id: reel.render_id, share_to_feed: reel.share_to_feed, is_ai_generated: reel.is_ai_generated };
  if (reel.cover_ms !== null && reel.cover_ms !== undefined) body.cover_ms = reel.cover_ms;
  if (reel.audio_id) {
    body.audio_id = reel.audio_id;
    body.audio_title = reel.audio_title;
    body.audio_artist = reel.audio_artist;
    if (reel.audio_duration_ms) body.audio_duration_ms = reel.audio_duration_ms;
    if (reel.audio_volume !== null && reel.audio_volume !== undefined) body.audio_volume = reel.audio_volume;
    if (reel.video_volume !== null && reel.video_volume !== undefined) body.video_volume = reel.video_volume;
  }
  if (expectedUpdatedAt) body.expected_updated_at = expectedUpdatedAt;
  return body;
}

/** The body for choosing a new Reel: only the Reel. The server copies the Reel's own music, so the post's music resets. */
export const chooseBody = (renderId: string, expectedUpdatedAt?: string): Record<string, unknown> => ({ render_id: renderId, ...(expectedUpdatedAt ? { expected_updated_at: expectedUpdatedAt } : {}) });

export const SWAP_NOTE = 'The post’s music settings reset to the new Reel’s music.';

/** A line above "Use this Reel" in the picker. Not blocking. */
export function pickWarning(used: number | null | undefined, hasReel: boolean): string | null {
  const parts: string[] = [];
  if (used && used > 0) parts.push(used === 1 ? 'This Reel is already in 1 post.' : `This Reel is already in ${used} posts.`);
  if (hasReel) parts.push(SWAP_NOTE);
  return parts.length ? parts.join(' ') : null;
}
