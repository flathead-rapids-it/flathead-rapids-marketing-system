// Campaign rules as plain functions, so they can be tested without a screen.

import { hasAnyRole } from '@frys/web-auth';
import { ApiError, type CampaignInput, type CampaignPatch, type CampaignStatus, type Channel, type PostStatus } from './api';

/** Posting for real is opt-in. Every Post now panel starts here. */
export const DEFAULT_DRY_RUN = true;

export const REAL_POST_WARNING = 'This posts publicly on the club Facebook/Instagram.';

/** Approve, reject and post are for marketing managers and admins. The API checks again. */
export function canDecide(account: Parameters<typeof hasAnyRole>[0]): boolean {
  return hasAnyRole(account, ['marketing_manager']);
}

/** Creating a campaign is manager and admin only (the API returns 403 otherwise). Same rule on every screen size. */
export const canCreateCampaign = canDecide;

export const STATUS_LABEL: Record<CampaignStatus, string> = {
  draft: 'Draft',
  pending_approval: 'Waiting for approval',
  approved: 'Approved',
  rejected: 'Rejected',
  posted: 'Posted',
  active: 'Active',
  paused: 'Paused',
  complete: 'Complete',
};

export const POST_STATUS_LABEL: Record<PostStatus, string> = {
  pending: 'Sending',
  published: 'Published',
  failed: 'Failed',
  unknown: 'Unknown (check Meta)',
  dry_run: 'Practice run',
  deleted: 'Deleted',
};

export type Action = 'submit' | 'edit' | 'delete' | 'approve' | 'reject' | 'post';

/** Which buttons a campaign shows. Approve, reject and post need the decide role. */
export function actionsFor(status: CampaignStatus, decider: boolean): Action[] {
  // A rejected campaign is a dead end for now: the API refuses submit, edit and delete on it.
  if (status === 'draft') return decider ? ['submit', 'edit', 'delete'] : ['submit'];
  if (status === 'pending_approval') return decider ? ['approve', 'reject'] : [];
  if (status === 'approved') return decider ? ['post'] : [];
  return [];
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The planner needs fields this screen does not ask for (objective, goal, dates).
 * Free social posts get plain defaults: awareness, 30 days from today, goal "reach".
 */
export function buildCampaignInput(f: { name: string; caption: string; targets: Channel[] }, today = new Date()): CampaignInput {
  const end = new Date(today);
  end.setUTCDate(end.getUTCDate() + 30);
  return {
    name: f.name.trim(),
    caption: f.caption.trim(),
    targets: f.targets,
    objective: 'awareness',
    media_type: 'free',
    flight_start: iso(today),
    flight_end: iso(end),
    goal_metric: 'reach',
    goal_value: 1,
  };
}

export const CAPTION_MAX = 2200;

/** What stops a draft from being created, in words. Null when it is fine. */
export function createProblem(f: { name: string; caption: string; targets: Channel[]; variantCount: number }): string | null {
  if (!f.name.trim()) return 'Give the campaign a name.';
  if (f.caption.length > CAPTION_MAX) return `The caption is over ${CAPTION_MAX} characters.`;
  if (f.targets.length === 0) return 'Choose Facebook, Instagram or both.';
  if (f.variantCount === 0) return 'Pick at least one post image.';
  return null;
}

/** The fields the Edit screen changes. Dates and goals stay as they are. */
export function buildCampaignPatch(f: { name: string; caption: string; targets: Channel[] }): CampaignPatch {
  return { name: f.name.trim(), caption: f.caption.trim(), targets: f.targets };
}

/** What stops an edit from being saved, in words. Null when it is fine. Images are changed one by one, so they are not checked here. */
export function editProblem(f: { name: string; caption: string; targets: Channel[] }): string | null {
  if (!f.name.trim()) return 'Give the campaign a name.';
  if (f.caption.length > CAPTION_MAX) return `The caption is over ${CAPTION_MAX} characters.`;
  if (f.targets.length === 0) return 'Choose Facebook, Instagram or both.';
  return null;
}

/** Plain words for a failed edit, image change or delete. The API message is kept when it already reads well (for example the Instagram ratio 422). */
export function editErrorText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Something went wrong. Try again.';
  if (e.status === 409) return 'This campaign is no longer a draft, so it cannot be changed. Reload the page.';
  if (e.status === 404) return 'This campaign was not found. It may already be deleted.';
  return e.message || 'Something went wrong. Try again.';
}
