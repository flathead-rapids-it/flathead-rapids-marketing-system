// Posts inside a campaign, as plain functions so they can be tested without a screen.
// (lib/posts.ts is the post HISTORY, so this file has its own name.)
import type { CampaignPost, CampaignPostPatch, Channel, PostKind, PostState } from './api';

export const POST_KIND_LABEL: Record<PostKind, string> = { image: 'Photo post', reel: 'Reel' };
export const POST_STATE_LABEL: Record<PostState, string> = { draft: 'Draft', ready: 'Ready', posted: 'Posted' };
const CHANNEL_NAME: Record<Channel, string> = { facebook: 'Facebook', instagram: 'Instagram' };
export const MAX_POSTS = 10;
export const CAPTION_MAX = 2200;

export const channelsText = (channels: Channel[]): string => (channels.length ? channels.map((c) => CHANNEL_NAME[c]).join(' and ') : 'No channel yet');

/** Extra posts are changed only on a draft campaign, by a manager or admin. The API checks again. */
export const canEditPosts = (campaignStatus: string, decider: boolean): boolean => decider && campaignStatus === 'draft';

/** What an extra post still lacks before the campaign can be submitted. Same words as the API. */
export function missingForSubmit(p: Pick<CampaignPost, 'kind' | 'caption' | 'channels' | 'assets' | 'reel'>): string[] {
  const missing: string[] = [];
  if (p.kind === 'reel' ? !p.reel : p.assets.length < 1) missing.push(p.kind === 'reel' ? 'a Reel' : 'a photo');
  if (!p.caption.trim()) missing.push('a caption');
  if (!p.channels.length) missing.push('a channel');
  return missing;
}

/** One line for a post card: kind, channels and what is missing. */
export function postSummary(p: CampaignPost): string {
  const missing = missingForSubmit(p);
  return `${POST_KIND_LABEL[p.kind]} · ${channelsText(p.channels)}${missing.length ? ` · needs ${missing.join(', ')}` : ''}`;
}

/** The part of the caption shown on a card. */
export const captionSnippet = (caption: string, max = 90): string => {
  const t = caption.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
};

/** Returns a message when the form is not ready to send, else null. */
export function newPostProblem(input: { kind: PostKind | ''; channels: Channel[]; caption: string }): string | null {
  if (!input.kind) return 'Choose the kind of post.';
  if (input.caption.length > CAPTION_MAX) return `The caption is longer than ${CAPTION_MAX} characters.`;
  if (!input.channels.length) return 'Choose Facebook, Instagram, or both.';
  return null;
}

/** Only the fields that changed, so a save does not overwrite what another tab just set. */
export function patchFor(post: Pick<CampaignPost, 'caption' | 'channels'>, next: { caption: string; channels: Channel[] }): CampaignPostPatch {
  const patch: CampaignPostPatch = {};
  if (next.caption !== post.caption) patch.caption = next.caption;
  const same = next.channels.length === post.channels.length && next.channels.every((c) => post.channels.includes(c));
  if (!same) patch.channels = next.channels;
  return patch;
}

/** The post to show for ?post=<id>. 'none' = no param, 'missing' = the id is not in this campaign. */
export function selectPost(posts: CampaignPost[], param: string | null): CampaignPost | 'none' | 'missing' {
  if (!param) return 'none';
  return posts.find((p) => p.id.toLowerCase() === param.toLowerCase()) ?? 'missing';
}

/** Words for an error from the posts API. */
export function postErrorText(e: unknown, fallback: string): string {
  const code = (e as { code?: string })?.code;
  if (code === 'LIMIT') return `A campaign holds at most ${MAX_POSTS} posts.`;
  if (code === 'LEGACY_POST') return "This post is the campaign itself. Change it in the campaign's own screen.";
  if (code === 'INVALID_STATE') return 'Posts can only change while the campaign is a draft.';
  return e instanceof Error && e.message ? e.message : fallback;
}
