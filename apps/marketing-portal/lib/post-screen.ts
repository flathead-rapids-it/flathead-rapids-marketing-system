// The post screen (?item=): what state the post is in, what is left to do, and the one main action.
// Pure helpers (no network, no React) so they test in node. Screen: components/objective/ItemView.tsx.

import type { Item, ItemState } from './objectives';
import { checklistOf, type ChecklistPart } from './objectiveFlow';
import { sendReason } from './objectiveItems';

export type StageKey = 'draft' | 'in_review' | 'approved' | 'scheduled' | 'posting' | 'unknown' | 'posted' | 'failed' | 'rejected' | 'removed';
export type Tone = 'neutral' | 'ok' | 'wait' | 'bad';

/** The part of a schedule row the screen reads. */
export type RowLike = { state: string; dry_run?: boolean };

export type Stage = {
  key: StageKey;
  label: string;
  tone: Tone;
  /** One plain line: what happens next, or what to do. */
  next: string;
  /** A post that is going out cannot be changed, and nothing is offered. */
  locked: boolean;
};

export const POSTING_LOCKED = 'Posting. Cannot change now.';
/** Shown above the Edit button of an approved post. */
export const EDIT_APPROVED_LINE = 'Editing sends this post back to draft. Any schedule is cancelled, and it needs approval again.';

/**
 * The stage of the post. `rows` are its schedule rows (null when they could not be read: the stage then follows the post's own state).
 * A cancelled row counts for nothing. A test-run row that is done is not a post.
 */
export function postStage(
  item: Pick<Item, 'state' | 'objective_status'>,
  rows: RowLike[] | null,
  who: { isAdmin: boolean; canWrite: boolean },
): Stage {
  const closed = item.objective_status === 'ended' || item.objective_status === 'archived';
  const live = (rows ?? []).filter((r) => r.state !== 'cancelled');
  const s = (key: StageKey, label: string, tone: Tone, next: string, locked = false): Stage => ({ key, label, tone, next, locked });
  switch (item.state as ItemState) {
    case 'removed': return s('removed', 'Removed', 'neutral', 'This post was taken out of the objective.');
    case 'posted': return s('posted', 'Posted', 'ok', 'This post is live. Check how it did on the Results tab.');
    case 'rejected': return s('rejected', 'Rejected', 'bad', closed ? 'This post was rejected. The objective is closed.' : who.canWrite ? 'Fix what was asked, then send it again.' : 'This post was rejected.');
    case 'pending_approval': return s('in_review', 'In review', 'wait', who.isAdmin ? 'Approve it or reject it.' : 'An admin has to approve this. You can withdraw it.');
    case 'approved': {
      if (live.some((r) => r.state === 'unknown')) return s('unknown', 'Not sure it posted', 'bad', `${POSTING_LOCKED} Check the Facebook and Instagram pages before you try again.`, true);
      if (live.some((r) => r.state === 'firing')) return s('posting', 'Posting', 'wait', POSTING_LOCKED, true);
      if (live.some((r) => r.state === 'failed')) return s('failed', 'Failed', 'bad', 'A post did not go out. Open Publish to try again or pick a new time.');
      if (live.some((r) => r.state === 'scheduled')) return s('scheduled', 'Scheduled', 'ok', 'It posts by itself at the time shown in Publish.');
      return s('approved', 'Approved', 'ok', closed ? 'Approved. The objective is closed, so it cannot go out.' : who.canWrite ? 'Schedule it, or post it now.' : 'Approved. People who can edit schedule it.');
    }
    default: return s('draft', 'Draft', 'neutral', closed ? 'This objective is closed. Posts are view only.' : who.canWrite ? 'Fill in what is left, then send it for approval.' : 'A draft. People who can edit finish it.');
  }
}

export const TONE_CLASS: Record<Tone, string> = {
  neutral: 'bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100',
  ok: 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100',
  wait: 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100',
  bad: 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100',
};

export type Target = 'media' | 'caption' | 'channels' | 'publish';
export type ChecklistRow = ChecklistPart & { target: Target; reason: string };

/** The "what is left" rows: every part of the post with a tick, or the plain reason it is missing. Built on the same three reasons as the server's incompleteReasons. */
export function leftChecklist(p: Pick<Item, 'kind' | 'caption' | 'channels' | 'assets' | 'reel'>): ChecklistRow[] {
  const reel = p.kind === 'reel';
  const why: Record<ChecklistPart['key'], [Target, string]> = {
    photo: ['media', reel ? 'Choose a Reel. A Reel post needs a video.' : 'Choose a photo. A post needs a picture.'],
    caption: ['caption', 'Write a caption. It is the text people read.'],
    channel: ['channels', 'Pick Facebook or Instagram. A post needs a place to go.'],
  };
  return checklistOf(p).map((c) => ({ ...c, target: why[c.key][0], reason: why[c.key][1] }));
}

export const leftOf = (p: Parameters<typeof leftChecklist>[0]): ChecklistRow[] => leftChecklist(p).filter((r) => !r.ok);

/** The one main button of the screen. `step` calls the server; `go` only scrolls to a part of the page. */
export type Primary =
  | { kind: 'step'; step: 'submit' | 'approve' | 'revise'; label: string; busyLabel: string; disabled?: boolean; reason?: string | null }
  | { kind: 'go'; target: Target; label: string };

/** The main action for this stage and person, or null when nothing can be done (the stage line says why). */
export function primaryOf(item: Item, stage: Stage, who: { isAdmin: boolean; canWrite: boolean }): Primary | null {
  const closed = item.objective_status === 'ended' || item.objective_status === 'archived';
  if (!who.canWrite || closed || stage.locked) return null;
  switch (stage.key) {
    case 'draft': {
      const why = sendReason(item);
      return { kind: 'step', step: 'submit', label: 'Send for approval', busyLabel: 'Sending…', disabled: !!why, reason: why ? (why.endsWith('.') ? why : `${why}. See “What is left”.`) : null };
    }
    case 'in_review': return who.isAdmin ? { kind: 'step', step: 'approve', label: 'Approve', busyLabel: 'Approving…' } : null;
    case 'rejected': return { kind: 'step', step: 'revise', label: 'Back to draft', busyLabel: 'Working…' };
    case 'approved': return { kind: 'go', target: 'publish', label: 'Schedule or post' };
    case 'scheduled': return { kind: 'go', target: 'publish', label: 'See the schedule' };
    case 'failed': return { kind: 'go', target: 'publish', label: 'Fix and retry' };
    default: return null;
  }
}

/** The "Edit" button of an approved post is hidden while a post is going out. */
export const canEditApproved = (stage: Stage, actions: string[], canWrite: boolean): boolean => canWrite && stage.key !== 'posting' && stage.key !== 'unknown' && actions.includes('revise') && (stage.key === 'approved' || stage.key === 'scheduled' || stage.key === 'failed');

/** The ?item address of a post (the shared link). */
export const postLinkParams = (objectiveId: string, itemId: string) => ({ id: objectiveId, tab: 'posts', item: itemId });

/** The one line shown where a person who may only look would otherwise see a button that changes things. */
export const VIEW_ONLY_LINE = 'View only. People who can edit do this.';
