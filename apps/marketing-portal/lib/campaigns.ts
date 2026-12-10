// Campaign rules as plain functions, so they can be tested without a screen.

import { hasAnyRole } from '@frys/web-auth';
import { ApiError, type CampaignInput, type CampaignPatch, type ReelInput, type CampaignStatus, type Channel, type PostStatus } from './api';

/** Posting for real is opt-in. Every Post now panel starts here. */
export const DEFAULT_DRY_RUN = true;

export const REAL_POST_WARNING = 'This posts publicly on the club Facebook/Instagram.';

export type PostMode = 'practice' | 'live' | 'paused' | 'mixed';

/** One label per mode. Every chip, band and checkbox reads from here. */
export const MODE_LABEL: Record<PostMode, string> = {
  practice: 'PRACTICE: nothing is posted',
  live: 'LIVE: posts publicly',
  paused: 'PAUSED: nothing will post',
  mixed: 'MIXED: some live, some practice',
};

/** Mode of a set of posts or rows. Paused wins; no flags means practice (the default). */
export function modeOf(dryFlags: boolean[], paused = false): PostMode {
  if (paused) return 'paused';
  if (!dryFlags.length) return 'practice';
  const live = dryFlags.filter((d) => !d).length;
  return live === 0 ? 'practice' : live === dryFlags.length ? 'live' : 'mixed';
}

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

export type Action = 'submit' | 'edit' | 'delete' | 'approve' | 'reject' | 'post' | 'revise' | 'revise_approved' | 'withdraw' | 'duplicate';

/**
 * Which buttons a campaign shows. Approve, reject, post, revise, withdraw and duplicate need the decide role.
 * shortcut: Edit and Duplicate only know photo posts, so a Reel campaign has neither. Add them with a Reel-aware editor.
 */
export function actionsFor(status: CampaignStatus, decider: boolean, reel = false): Action[] {
  const all = allActions(status, decider);
  return reel ? all.filter((a) => a !== 'edit' && a !== 'duplicate') : all;
}

function allActions(status: CampaignStatus, decider: boolean): Action[] {
  if (status === 'draft') return decider ? ['submit', 'edit', 'delete', 'duplicate'] : ['submit'];
  if (!decider) return [];
  if (status === 'pending_approval') return ['approve', 'reject', 'withdraw', 'duplicate'];
  if (status === 'approved') return ['post', 'revise_approved', 'duplicate'];
  if (status === 'rejected') return ['revise', 'duplicate'];
  return ['duplicate'];
}

/** Plain words for a failed revise or withdraw. */
export function lifecycleErrorText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Something went wrong. Try again.';
  if (e.code === 'ALREADY_POSTED') return 'This campaign was already posted for real, so it cannot go back to draft. Use Duplicate to make a new one.';
  if (e.code === 'UNKNOWN_OUTCOME') return 'A post may have gone out, but we are not sure. Check the Facebook and Instagram pages first, then try again.';
  if (e.code === 'IN_PROGRESS') return 'A post is going out right now. Wait a minute, then try again.';
  if (e.status === 409) return 'The campaign changed while you were looking. Reload the page and try again.';
  if (e.status === 404) return 'This campaign was not found.';
  return e.message || 'Something went wrong. Try again.';
}

const HISTORY_LABEL: Record<string, string> = {
  submitted: 'Sent for approval',
  approved: 'Approved',
  rejected: 'Rejected',
  withdrawn: 'Pulled back to draft',
  revised: 'Reopened as a draft',
  post_attempted: 'Post tried',
};

export function historyLabel(action: string): string {
  return HISTORY_LABEL[action] ?? action.replace(/_/g, ' ');
}

/** "you" when the actor is the signed-in person, else "someone else". Ids are never shown. */
export function whoText(actor: string | null | undefined, myId: string | undefined): string {
  return actor && myId && actor === myId ? 'you' : 'someone else';
}

export type DuplicateImage = { variantId: string; caption?: string | null; channels?: Channel[] | null };

/** Minimal API surface the duplicate flow needs, so tests can fake it. */
type DuplicateApi = {
  createCampaign: (i: CampaignInput) => Promise<{ id: string }>;
  addCampaignAsset: (id: string, variantId: string, extra?: { caption?: string; channels?: Channel[] }) => Promise<unknown>;
};

/**
 * Makes a new draft from an old campaign: name + " copy", caption, channels, images.
 * An image that cannot be added (hidden or deleted in the Library, wrong shape) is skipped and counted.
 */
export async function duplicateCampaign(
  api: DuplicateApi,
  source: { name: string; caption: string | null; targets: Channel[] | null },
  images: DuplicateImage[],
  today = new Date()
): Promise<{ id: string; added: number; skipped: number }> {
  const created = await api.createCampaign(
    buildCampaignInput({ name: `${source.name} copy`, caption: source.caption ?? '', targets: source.targets ?? [] }, today)
  );
  let added = 0;
  let skipped = 0;
  for (const img of images) {
    try {
      const extra: { caption?: string; channels?: Channel[] } = {};
      if (img.caption) extra.caption = img.caption;
      if (img.channels?.length) extra.channels = img.channels;
      await api.addCampaignAsset(created.id, img.variantId, extra);
      added++;
    } catch {
      skipped++;
    }
  }
  return { id: created.id, added, skipped };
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

// ---- Reel campaigns ----

export type ReelCardState = 'processing' | 'ready' | 'failed';

export const REEL_CARD_LABEL: Record<ReelCardState, string> = {
  processing: 'Making the Reel…',
  ready: 'Ready',
  failed: 'Failed',
};

/** Asset Studio render status to the card state. Anything unknown counts as still processing. */
export function reelCardState(renderStatus: string | null | undefined): ReelCardState {
  if (renderStatus === 'complete') return 'ready';
  if (renderStatus === 'failed') return 'failed';
  return 'processing';
}

/** The render is checked again this often while it is processing. */
export const RENDER_POLL_MS = 5_000;
/** A post or schedule row of a Reel is checked again this often while Meta is processing it. */
export const POST_POLL_MS = 15_000;

export const isReelCampaign = (c: { post_kind?: string | null } | null | undefined): boolean => c?.post_kind === 'reel';

/** The Reel limits the API checks again (3 to 90 s, 1080x1920). */
export const REEL_MIN_MS = 3_000;
export const REEL_MAX_MS = 90_000;

/** Why a finished render cannot be attached, in words. Null when it can. */
export function attachProblem(r: { status: string; width: number | null; height: number | null; duration_ms: number | null; error?: string | null } | null): string | null {
  if (!r) return 'Enter the Reel id.';
  const state = reelCardState(r.status);
  if (state === 'processing') return 'This Reel is still being made. Wait until it says Ready.';
  if (state === 'failed') return r.error || 'This Reel could not be made. Make it again.';
  if (r.duration_ms === null || r.duration_ms < REEL_MIN_MS || r.duration_ms > REEL_MAX_MS) return 'A Reel must be 3 to 90 seconds long.';
  if (r.width !== 1080 || r.height !== 1920) return 'A Reel must be 1080 by 1920 (tall).';
  return null;
}

/** 83000 -> "1:23" */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms < 0) return '';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Only a UUID can be a Reel id. Stops junk before it goes into a URL. */
export const isRenderId = (t: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t.trim());

/** Same defaults as a photo post, plus post_kind reel. */
export function buildReelCampaignInput(f: { name: string; caption: string; targets: Channel[] }, today = new Date()): CampaignInput {
  return { ...buildCampaignInput(f, today), post_kind: 'reel' };
}

/** What stops a reel draft from being created, in words. Null when it is fine. */
export function reelCreateProblem(f: { name: string; caption: string; targets: Channel[]; renderId: string; render: Parameters<typeof attachProblem>[0] }): string | null {
  if (!f.name.trim()) return 'Give the campaign a name.';
  if (f.caption.length > CAPTION_MAX) return `The caption is over ${CAPTION_MAX} characters.`;
  if (f.targets.length === 0) return 'Choose Facebook, Instagram or both.';
  if (!isRenderId(f.renderId)) return 'Enter the Reel id.';
  return attachProblem(f.render);
}

/** The body of PUT /campaigns/:id/reel. The track is kept when the reel is swapped. */
export function buildReelInput(renderId: string, keep?: Pick<ReelInput, 'audio_id' | 'audio_title' | 'audio_artist' | 'audio_duration_ms' | 'audio_volume' | 'video_volume'> | null): ReelInput {
  return { render_id: renderId.trim(), ...(keep?.audio_id ? keep : {}) };
}

/** Plain notes about sound. Music plays on Instagram only; Facebook posts the video with no music track. */
export function reelNotes(targets: Channel[] | null | undefined, reel: { audio_id?: string | null; audio_title?: string | null; audio_artist?: string | null } | null): string[] {
  const t = targets ?? [];
  const notes: string[] = [];
  const track = reel?.audio_id ? [reel.audio_title, reel.audio_artist].filter(Boolean).join(' by ') || 'the chosen track' : null;
  if (track) {
    if (t.includes('instagram')) notes.push(`Instagram: music plays (${track}).`);
    if (t.includes('facebook')) notes.push('Facebook: silent. Facebook Reels cannot take music from here, so it posts the video with its own sound only.');
    if (!t.includes('instagram')) notes.push('The music is only used on Instagram. It is not used for Facebook.');
  } else if (t.includes('facebook') || t.includes('instagram')) {
    notes.push('No music chosen. It posts the video with its own sound.');
  }
  return notes;
}

/** Wording for a schedule row. A Reel that is firing is being made at Meta, not just "posting". */
export function scheduleRowState(row: { state: string; channel: Channel; result?: { reel_job?: unknown } | null }, reel: boolean, fallback: string): string {
  if (reel && row.state === 'firing') return `Processing at ${row.channel === 'facebook' ? 'Facebook' : 'Instagram'}`;
  return fallback;
}

/** True when a Reel schedule row still needs refreshing. */
export const reelRowsBusy = (rows: { state: string }[], reel: boolean) => reel && rows.some((r) => r.state === 'firing');

/** What a failed campaign load means for the page: 404 is "not found", 401/403 is "no access", anything else is a plain error. */
export function loadErrorKind(e: unknown): 'not_found' | 'forbidden' | null {
  if (!(e instanceof ApiError)) return null;
  if (e.status === 404) return 'not_found';
  if (e.status === 403) return 'forbidden';
  return null;
}

/**
 * The campaigns of a GET /campaigns/v1/campaigns answer. An answer without a `data` list is an error,
 * so the page shows it with Try again instead of crashing or looking like an empty list.
 */
export function campaignListOf<T>(body: unknown): T[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new ApiError('The campaign list came back in a shape this page does not know. Try again.', 0, 'BAD_SHAPE');
  return data as T[];
}

/** The line above the list: loading, a count, or a plain "none yet" so an empty list is never just blank. */
export function campaignCountText(loading: boolean, count: number): string {
  if (loading) return 'Loading…';
  if (count === 0) return 'No campaigns yet.';
  return `${count} campaign${count === 1 ? '' : 's'}`;
}
