// Talks to the API. Every call needs a signed-in team member's token.

import type { ScheduleRow } from './schedule';
import { recordApiFailure } from './feedbackLog';
import type { FeedbackDetail, FeedbackRow, FeedbackStatus } from './feedback';
import type { Baselines } from './kpiHelp';
import type { Audience, BestTimes, Breakdown, CampaignView, Curves, Freshness, ObjectView, Overview, ReachPerPost, Series, Top, Trend } from './measure';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string
  ) {
    super(message);
  }
}

export type ModerationItem = {
  id: string;
  file_id: string;
  status: 'pending' | 'approved' | 'rejected' | 'manual_review';
  score_explicit: string | number | null;
  score_violence: string | number | null;
  score_hate: string | number | null;
  mime_type: string | null;
  size_bytes: string | number | null;
  created_at: string;
  /** When it was taken, from the file. Null when the file does not say. */
  captured_at: string | null;
  preview_url: string | null;
  /** For an unscreened file, why the AI check was skipped. */
  review_note?: string | null;
  /** Who sent it. Null for files from before tracking. */
  uploader_name?: string | null;
  uploader_contact_kind?: 'email' | 'phone' | null;
  uploader_contact?: string | null;
};

export type Asset = {
  id: string;
  media_type: 'photo' | 'video' | 'document';
  mime_type: string;
  size_bytes: string | number;
  original_name: string;
  title: string | null;
  description: string | null;
  tags: string[];
  uploaded_by: string | null;
  /** Who sent it. Null for files from before tracking. */
  uploader_name?: string | null;
  uploader_contact_kind?: 'email' | 'phone' | null;
  uploader_contact?: string | null;
  created_at: string;
  /** When it was taken, from the file. Null when the file does not say. */
  captured_at: string | null;
  view_url: string | null;
  /** Small grid copy (400 px wide). Null until Asset Studio has made one. */
  thumb_url?: string | null;
  /** Videos only. A still frame of the playback copy. */
  poster_url?: string | null;
  /** Videos only. True when view_url is the playback copy (index at the start). */
  playback_ready?: boolean;
  /** 0 to 5. Null on rows the backfill has not reached. */
  rating?: number | null;
  /** pick or reject, null when not flagged. */
  flag?: 'pick' | 'reject' | null;
  updated_at?: string;
  /** Library list and one photo: how many worse copies of this picture are hidden under it. */
  dup_copies?: number;
  /** Hidden plus brought-back copies. The Duplicates panel shows while this is above 0. */
  dup_total?: number;
  /** Set when this photo is a hidden copy: the id of the photo that stays visible. */
  dup_of?: string | null;
  /** State of the link above: hidden = out of the Library, undone = a person brought it back. */
  dup_state?: 'hidden' | 'undone' | null;
};

/** One copy in GET /assets/:id/duplicates. state: hidden = out of the Library, undone = a person brought it back. */
export type DuplicateCopy = { id: string; kind: 'exact' | 'near'; state: 'hidden' | 'undone'; reason: string; name: string; size_bytes: number; captured_at: string | null; created_at: string; thumb_url: string | null };
export type DuplicatesInfo = { hidden_copies: DuplicateCopy[]; hidden_under: DuplicateCopy | null };

// ---- Library DAM (services/05-media-catalog: /library, /tags, /collections, /views, /assets/bulk) ----

/** GET /catalog/v1/library/facets. tags is null whenever a filter is set. */
export type LibraryFacets = {
  total: number;
  by_type: Record<string, number>;
  by_rating: Record<string, number>;
  by_flag: Record<string, number>;
  tags: { name: string; label: string; count: number }[] | null;
  /** The name and rating sorts need a value on every photo. False until the backfill is done. */
  sorts_ready: { name: boolean; rating: boolean };
};

export type LibraryTag = { id: string; name: string; label: string; kind: string; count?: number };

export type Collection = {
  id: string;
  name: string;
  description: string;
  cover_asset_id: string | null;
  created_by_oid: string | null;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
  count: number;
};

export type SavedView = {
  id: string;
  name: string;
  /** The Library address-bar query string, without the ?. */
  query: string;
  owner_oid: string;
  owner_name: string | null;
  shared: boolean;
  /** True for your own views. */
  mine: boolean;
  created_at: string;
  updated_at: string;
};

export type BulkAction = 'add_tags' | 'remove_tags' | 'set_rating' | 'set_flag' | 'hide';
export type BulkRequest = { action: BulkAction; ids: string[]; tags?: string[]; rating?: number; flag?: 'pick' | 'reject' | null };
/** Per-photo answer of POST /assets/bulk. undo holds ready-made requests that put the old values back. */
export type BulkResult = { ok: string[]; failed: { id: string; code: string }[]; undo?: BulkRequest[] };

/** One row of GET /catalog/v1/assets/:id/activity. diff holds the old and new values. */
export type ActivityRow = { id: string; actor_name: string | null; action: string; diff: Record<string, unknown>; created_at: string };

export type ConsentLink = { id: string; asset_id: string; player_id: string; consent_id: string | null };
export type ConsentRecord = { id: string; player_id: string; granted: boolean; granted_at: string | null; expires_at: string | null };

/** Answer of the collection add and remove calls. */
export type CollectionAssetResult = { ok: string[]; failed: { id: string; code: string }[] };

/** PATCH /catalog/v1/assets/:id. Only the fields you send change. */
export type AssetPatch = { title?: string; description?: string; tags?: string[]; rating?: number; flag?: 'pick' | 'reject' | null };

/** GET /catalog/v1/assets/stats. `hidden` comes back for admins only. */
export type LibraryStats = {
  total: number;
  by_type: Record<string, number>;
  hidden?: number;
  /** Worse copies hidden because a better one is in the Library. Not part of total. */
  duplicates_hidden?: number;
  with_post_images: number;
  without_post_images: number;
  by_month: { month: string; count: number }[];
};

/** GET /ingest/v1/settings/verification. source is "default" until an admin changes it. */
export type VerificationSetting = {
  required: boolean;
  source: 'setting' | 'default';
  updated_at: string | null;
  updated_by_name: string | null;
};

// ---- Settings > Users and roles (services/01-identity: /roles). Admin only. ----
export type RoleName = 'admin' | 'marketing_manager' | 'volunteer';
export type RoleAssignment = {
  /** The Entra assignment id. */
  id: string;
  principal_id: string;
  principal_type: 'User' | 'Group' | 'ServicePrincipal';
  name: string;
  upn: string | null;
  /** An outside person (contractor). */
  guest?: boolean;
  /** Null for "default access" or a role this app no longer has. */
  role: RoleName | null;
  created_at: string | null;
};
export type RolesStatus = { connected: boolean; write_enabled: boolean; missing: string[]; mode: 'federated' | 'secret' | null };
export type FoundUser = { id: string; name: string; upn: string | null; guest?: boolean };
export type RoleAuditRow = {
  id: string;
  actor_name: string | null;
  action: 'set' | 'remove';
  target_id: string;
  target_name: string | null;
  target_upn: string | null;
  role: RoleName | null;
  previous_role: string | null;
  outcome: 'done' | 'failed';
  detail: string | null;
  created_at: string;
};

export type Page<T> = { data: T[]; total: number };

/** Library list: no total. next_cursor is null on the last page. */
export type CursorPage<T> = { data: T[]; next_cursor: string | null };

// ---- Asset Studio (services/06-asset-studio) ----

/** POST /studio/v1/reels/pick. Suggests photos for a mood; a person approves the set. Holds no face data. */
export type PickMoodName = 'hype' | 'joyful' | 'calm';
export type PhotoSuggestion = { asset_id: string; role: 'hero' | 'normal'; score: number; shot: 'action' | 'group' | 'smile' | 'close' | 'other'; reasons: string[]; name: string | null; thumb_url: string | null };
export type PhotoSuggestions = { mood: PickMoodName; count: number; picks: PhotoSuggestion[]; pool_size: number; dropped: Record<string, number>; warnings: string[]; seed: number };

export type FaceSummary = { face_id: string; created_at: string; photo_count: number; thumb_url: string | null };
export type PhotoFace = { face_id: string; bbox: { left: number; top: number; width: number; height: number }; thumb_url: string | null };
/** `merged_into` is set (and nothing else but face_id) when this ID was merged into another face: open that one instead. */
export type FaceDetail = {
  face_id: string;
  merged_into?: string;
  created_at: string;
  thumb_url: string | null;
  photos: { asset_id: string; name: string; thumb_url: string | null }[];
  /** The last merge into this face, while it can still be undone. */
  last_merge: { merged_from: string; merged_at: string; merged_by_name: string | null; moved: number } | null;
};
export type Preset = 'facebook_feed' | 'square' | 'ig_portrait' | 'story';

export type Variant = {
  id: string;
  asset_id: string;
  preset: Preset;
  /** Output size in pixels. */
  width: number;
  height: number;
  /** Crop rectangle in source-image pixels. */
  crop_x: number;
  crop_y: number;
  crop_w: number;
  crop_h: number;
  focus_source: 'auto' | 'manual';
  status: 'pending' | 'processing' | 'complete' | 'failed';
};

export type CropInput = { crop_x: number; crop_y: number; crop_w: number; crop_h: number };

// ---- Campaign Planner (services/07-campaign-planner) ----
export type Channel = 'facebook' | 'instagram';

export type CampaignStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'posted' | 'active' | 'paused' | 'complete';

export type Campaign = {
  id: string;
  name: string;
  status: CampaignStatus;
  caption: string | null;
  targets: Channel[] | null;
  flight_start: string;
  flight_end: string;
  created_at: string;
  /** Why a manager rejected it. Null when it was never rejected. */
  rejected_reason?: string | null;
  /** Null or image is a photo post. reel keeps its content in /campaigns/:id/reel. */
  post_kind?: 'image' | 'reel' | null;
};

export type CampaignInput = {
  name: string;
  caption: string;
  targets: Channel[];
  objective: string;
  media_type: 'free' | 'paid' | 'both';
  flight_start: string;
  flight_end: string;
  goal_metric: string;
  goal_value: number;
  post_kind?: 'image' | 'reel';
};

/** The part of a draft the Edit screen changes. */
export type CampaignPatch = Pick<CampaignInput, 'name' | 'caption' | 'targets'>;

export type CampaignAsset = {
  campaign_id: string;
  asset_variant_id: string;
  /** Per-image caption and channels, when one was set. */
  caption?: string | null;
  channels?: Channel[] | null;
};

/** Posts of the campaigns that use a Reel, summed (GET /studio/v1/reels, Studio PR 1). Absent until PR 1 is deployed. */
export type ReelPostsSummary = {
  published: { facebook: number; instagram: number };
  dry_run: number;
  failed: number;
  unknown: number;
  last_posted_at: string | null;
};

/** Library fields of a Reel (Studio PR 1). All optional: older Studio versions send none of them. */
export type ReelLibraryFields = {
  title?: string | null;
  audio_id?: string | null;
  audio_title?: string | null;
  audio_artist?: string | null;
  photo_count?: number | null;
  /** Set when the Reel is hidden from the library. */
  archived_at?: string | null;
  /** How many posts hold this Reel (Studio list, once it sends it). */
  used_in?: number;
};

export type ReelRenderSummary = Pick<ReelRender, 'id' | 'kind' | 'status' | 'error' | 'created_at' | 'duration_ms'> &
  ReelLibraryFields & {
    /** One-hour link, only for a finished Reel that has a poster. */
    poster_url?: string | null;
    posts?: ReelPostsSummary;
    /** Optional: sent by Studio only for a finished Reel. The picker marks a Reel that is not 1080x1920 as the wrong size. */
    width?: number | null;
    height?: number | null;
    /** Optional (planner/Studio PR P2): in how many posts this Reel is attached. Absent means unknown. */
    used_in?: number | null;
  };

/** One row of GET /studio/v1/reel-drafts. */
export type ReelDraftSummary = {
  id: string;
  title: string | null;
  step: string | null;
  photo_count: number | null;
  made_id: string | null;
  created_at: string;
  updated_at: string;
  /** Fifteen-minute link to the first picked photo's small copy. */
  cover_url: string | null;
};

/** GET /studio/v1/reels/:id/usage (Studio PR 1). */
export type ReelUsage = {
  campaigns: { id: string; name: string; status: string; created_at: string }[];
  posts: {
    id: string;
    campaign_id: string;
    channel: Channel;
    status: PostStatus;
    channel_post_id: string | null;
    permalink: string | null;
    error: string | null;
    caption: string;
    published_at: string | null;
    created_at: string;
  }[];
};

/** A Reel render in Asset Studio (GET /studio/v1/reels/:id). */
export type ReelRender = ReelLibraryFields & {
  id: string;
  kind: 'video' | 'slideshow';
  status: Variant['status'];
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  /** Plain sentence, set when status is failed. */
  error: string | null;
  created_at: string;
  /** What the Reel was made from (a plan for beat Reels). Opaque to the portal except `beat.plan.audio.audio_id`. */
  spec?: unknown;
};

/** What PUT /campaigns/:id/reel takes. Music is Instagram only. */
export type ReelInput = {
  render_id: string;
  audio_id?: string | null;
  audio_title?: string | null;
  audio_artist?: string | null;
  audio_duration_ms?: number | null;
  audio_volume?: number | null;
  video_volume?: number | null;
};
export type CampaignReel = ReelInput & { campaign_id: string };

// ---- Posts inside a campaign (Planner posts API) ----
export type PostKind = 'image' | 'reel';
export type PostState = 'draft' | 'ready' | 'posted';

export type CampaignPostAsset = { post_id: string; asset_variant_id: string; caption: string | null; position: number };

export type CampaignPost = {
  id: string;
  campaign_id: string;
  /** True for the post that is the campaign itself (post id = campaign id). The campaign's own screens change it. */
  legacy: boolean;
  kind: PostKind;
  channels: Channel[];
  caption: string;
  paid: boolean;
  paid_budget: number | null;
  position: number;
  state: PostState;
  composed_by: 'human' | 'ai' | null;
  created_at: string;
  assets: CampaignPostAsset[];
  reel: (ReelInput & { post_id: string }) | null;
};

export type CampaignPostInput = { kind: PostKind; channels?: Channel[]; caption?: string; paid?: boolean; paid_budget?: number | null };
export type CampaignPostPatch = Partial<Omit<CampaignPostInput, 'kind'>>;

/** Answer of Post now for an extra post: the outcome per channel and the schedule rows. */
export type PostPostNowResult = { results: Record<string, string>; data: ScheduleRow[] };

/** One line of a campaign's history. actor is an object id, not a name. */
export type HistoryEntry = { action: string; actor: string | null; reason: string | null; created_at: string };

// ---- Channel Publisher (services/08-channel-publisher) ----
export type PostStatus = 'pending' | 'published' | 'failed' | 'unknown' | 'dry_run' | 'deleted';

export type PublishedPost = {
  id: string;
  campaign_id: string;
  /** The media item (or old campaign post) this row was posted for. */
  post_id?: string | null;
  channel: Channel;
  channel_post_id: string | null;
  asset_variant_ids: string[];
  caption: string;
  status: PostStatus;
  published_at: string | null;
  created_at: string;
  error: string | null;
  /** Live link on Facebook or Instagram. Null for older posts. */
  permalink?: string | null;
  /** Detail only. Present while a Reel is still being made at Meta. */
  reel_job?: ReelJob | null;
};

export type ReelJob = { phase: 'container' | 'processing' | 'publishing' | 'done' | 'failed' | 'unknown'; polls: number; last_status: string | null };

export type PostNowResult = {
  campaign?: Campaign;
  publish?: { dry_run?: boolean; posts?: PublishedPost[]; planned_requests?: unknown[] };
};

// ---- Reels (Asset Studio /reels, Channel Publisher /audio) ----
export type AudioTrack = {
  audio_id: string;
  title: string | null;
  artist: string | null;
  duration_ms: number | null;
  cover_url: string | null;
  /** Meta's temporary preview link (about 1.5 days). Never stored. */
  preview_url: string | null;
  beats_status?: 'none' | 'pending' | 'ready' | 'failed';
};

/** One row of GET /audio/catalog. Postgres sends NUMERIC columns as text, so numbers may be strings. */
export type CatalogRow = {
  audio_id: string;
  title: string | null;
  artist: string | null;
  duration_ms: number | null;
  bpm: number | string | null;
  bpm_person: number | string | null;
  half_double_risk: boolean | null;
  /** Second, independent finder (analyzer version 3). null on older rows. */
  bpm_second?: number | string | null;
  bpm_agree?: boolean | null;
  energy_mean: number | null;
  energy_p90: number | null;
  onset_density: number | string | null;
  confidence_label: string | null;
  mood_tag: string | null;
};

/** beat-grid/1. Times are milliseconds in preview-file time. */
export type BeatGridData = {
  schema: 'beat-grid/1';
  status: 'ready';
  audio_id: string;
  analyzer_version: number;
  duration_ms?: number;
  analyzed_to_ms: number;
  bpm: number;
  bpm_alternates?: { bpm: number; relation: 'half' | 'double' }[];
  beats_per_bar?: number;
  first_stable_beat_idx: number;
  beats_ms: number[];
  strength: number[];
  energy_per_beat?: number[];
  /** Indexes into beats_ms. */
  downbeats: number[];
  sections: { start_ms: number; end_ms: number; energy: 'low' | 'mid' | 'high'; change_strength: number }[];
  drops: { t_ms: number; beat_idx: number; kind: 'drop' | 'break' | 'build_start'; strength: number }[];
  /** Analyzer version 2 and later. */
  mood_features?: { energy_mean: number; energy_p90: number; low_band_share: number; onset_density: number };
  /** Analyzer version 3 and later. bpm is null when the second finder failed; agree is null then. */
  second_finder?: { name: string; bpm: number | null; agree: boolean | null; /** pending while Beat This! runs after the first grid was saved */ status?: 'pending' | 'ok' | 'failed' };
  wave?: { hop_ms: number; peak_b64: string; low_b64: string };
  confidence: { overall: number; label: 'good' | 'ok' | 'low'; half_double_risk: boolean; tempo_stability?: number; downbeat?: number };
};

export type BeatsAnswer = BeatGridData | { status: 'pending'; job_id?: string | null } | { status: 'failed'; error: string };

export type ReelSpec =
  | { kind: 'video'; spec: { asset_id: string; start_ms: number; end_ms: number; crop: { x: number; y: number; w: number; h: number } } }
  | { kind: 'slideshow'; spec: { photos: { variant_id: string; ms: number }[]; motion: 'still' | 'zoom_in' | 'zoom_out' | 'pan'; fade_ms: number; crops?: Record<string, { x: number; y: number; w: number; h: number }>; frames?: Record<string, { from: { cx: number; cy: number; zoom: number }; to: { cx: number; cy: number; zoom: number }; ease: 'linear' | 'in' | 'out' | 'in_out' }> } };

export type ReelViewUrl = { url: string; poster_url?: string | null; expires_in: number; duration_ms?: number };

/** reel-plan/1 (the parts the portal reads). */
export type ReelPlan = {
  schema: 'reel-plan/1';
  plan_id: string;
  total_ms: number;
  clips: { index: number; photo_id: string | null; start_ms: number; end_ms: number; start_beat_idx: number; length_beats: number; on_downbeat: boolean }[];
  warnings: { code: string; message: string; clip_index: number | null }[];
  errors: { code: string; message: string; clip_index: number | null }[];
};

/** The whole reel-plan/1 (the planner and the plan check return it; POST /reels takes it back inside `beat`). */
export type FullPlan = ReelPlan & {
  kind: 'slideshow' | 'video';
  total_frames: number;
  speed_ramps: { id: string; start_ms: number; end_ms: number; speed_from: number; speed_to: number; easing: string }[];
  source: { src_start_ms: number; src_end_ms: number; source_used_ms: number; min_speed: number } | null;
  [k: string]: unknown;
};

/** `beat` of POST /reels: a reel-plan-request/1 and the reel-plan/1 made from it. */
export type BeatBody = { request: object; plan: object };

/** POST /reels: a plain spec, or a beat plan (a video also needs spec.asset_id and spec.crop). */
export type ReelCreate = (ReelSpec | { kind: 'slideshow'; beat: BeatBody } | { kind: 'video'; spec: { asset_id: string; crop: { x: number; y: number; w: number; h: number } }; beat: BeatBody }) & {
  /** Studio PR 1: a title and the music, for the library. */
  meta?: { title?: string | null; audio?: { id: string; title?: string | null; artist?: string | null } | null };
  /** Studio PR 2: a crop per photo, keyed by photo variant id. For a beat plan it goes here; for a plain spec it goes in `spec.crops`. */
  crops?: Record<string, { x: number; y: number; w: number; h: number }>;
  /** Stamps, text, logos and frames over the Reel, in Reel time. Beside `spec` for every kind of Reel. */
  overlays?: import('./reel-overlays').Overlay[];
  /** A colour look (warm, cool, vivid, bw, faded) and a look per photo (variant id). Beside `spec` for every kind of Reel. */
  look?: string;
  looks?: Record<string, string>;
};

type Fetch = typeof fetch;

/** Builds an API client. base is the API address; getToken returns a fresh token or undefined. */
export function createApi(
  base: string,
  getToken: (forceRefresh?: boolean) => Promise<string | undefined>,
  doFetch: Fetch = fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
) {
  const root = base.replace(/\/$/, '');

  // The AWS account allows only 10 Lambdas at once. A busy moment (the Library sends many calls together) makes API Gateway
  // answer 503 with no CORS headers, so the browser reports a plain network error. Reads are safe to repeat: try up to 3 times.
  const BUSY = new Set([429, 502, 503, 504]);
  const TRIES = 3;

  async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
    const token = await getToken();
    if (!token) throw new ApiError('Your sign-in has ended. Sign in again.', 401, 'SIGNED_OUT');
    const tries = method === 'GET' ? TRIES : 1;
    const send = async (bearer: string): Promise<Response | undefined> => {
      let r: Response | undefined;
      for (let i = 1; i <= tries; i++) {
        try {
          r = await doFetch(`${root}${path}`, {
            method,
            headers: {
              Authorization: `Bearer ${bearer}`,
              ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
        } catch {
          r = undefined;
        }
        if (r && !BUSY.has(r.status)) break;
        if (i < tries) await sleep(300 * i + Math.floor(Math.random() * 300));
      }
      return r;
    };
    const started = Date.now();
    let res = await send(token);
    // The API refused the token (for example it expired a moment ago). Renew once, quietly, and repeat the call once.
    // A 401 means the API did nothing, so repeating a write is safe.
    if (res?.status === 401) {
      const fresh = await getToken(true);
      if (fresh) res = await send(fresh);
    }
    // For the Feedback box: method, path (no query), status and time of a failed call. Never a body or a header.
    if (!res || !res.ok) recordApiFailure(method, path, res?.status ?? 0, Date.now() - started);
    if (!res) throw new ApiError('No connection, or the server was busy. Check your network and try again.', 0, 'NETWORK');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const base =
        res.status === 403 ? 'Your account does not have access to this.' : data.message ?? 'Something went wrong. Try again.';
      // Show the status when the API gave no reason of its own, or when it is a server or routing fault.
      const message = data.message === undefined || res.status === 401 || res.status === 404 || res.status >= 500 ? `${base} (${res.status})` : base;
      throw new ApiError(message, res.status, data.code);
    }
    return data as T;
  }

  return {
    /** The shared call (token, errors) for the screens that keep their own API list, such as lib/objectives.ts. */
    request: call,
    moderationQueue: () => call<Page<ModerationItem>>('GET', '/guard/v1/moderation/queue'),
    approve: (id: string, note?: string) =>
      call<ModerationItem>('POST', `/guard/v1/moderation/queue/${encodeURIComponent(id)}/approve`, note ? { note } : {}),
    reject: (id: string, note: string) =>
      call<ModerationItem>('POST', `/guard/v1/moderation/queue/${encodeURIComponent(id)}/reject`, { note }),
    libraryStats: () => call<LibraryStats>('GET', '/catalog/v1/assets/stats'),
    assets: (query: string) => call<CursorPage<Asset>>('GET', `/catalog/v1/assets${query ? `?${query}` : ''}`),
    /** Manager or admin. Hides the photo from the Library and the campaign picker. The API refuses (409) when a live campaign uses it. */
    deleteAsset: (id: string) => call<unknown>('DELETE', `/catalog/v1/assets/${encodeURIComponent(id)}`),
    /** Admin only. Brings a hidden photo back. */
    restoreAsset: (id: string) => call<Asset>('POST', `/catalog/v1/assets/${encodeURIComponent(id)}/restore`),
    /** Admin only. Deletes the file for good. The photo must be hidden first. */
    /** The copies hidden under this photo, or the photo this one is hidden under. */
    assetDuplicates: (id: string) => call<DuplicatesInfo>('GET', `/catalog/v1/assets/${encodeURIComponent(id)}/duplicates`),
    /** Undo: bring a hidden copy back into the Library. Nothing was deleted. */
    undoDuplicate: (id: string) => call<{ asset_id: string; state: string }>('POST', `/catalog/v1/assets/${encodeURIComponent(id)}/duplicates/undo`),
    /** Hide a copy again after it was brought back. */
    hideDuplicateAgain: (id: string) => call<{ asset_id: string; state: string }>('POST', `/catalog/v1/assets/${encodeURIComponent(id)}/duplicates/hide-again`),
    purgeAsset: (id: string) => call<unknown>('POST', `/catalog/v1/assets/${encodeURIComponent(id)}/purge`, { confirm: 'DELETE' }),

    // Asset Studio
    /** `reset` names one preset whose manual crop is replaced by a new auto crop ("Reset to auto"). */
    autoVariants: (assetId: string, reset?: Variant['preset']) =>
      call<{ data: Variant[] }>('POST', `/studio/v1/assets/${encodeURIComponent(assetId)}/variants/auto${reset ? `?reset=${encodeURIComponent(reset)}` : ''}`),
    variants: (assetId: string) => call<{ data: Variant[] }>('GET', `/studio/v1/assets/${encodeURIComponent(assetId)}/variants`),
    cropVariant: (id: string, crop: CropInput) => call<Variant>('PATCH', `/studio/v1/variants/${encodeURIComponent(id)}`, crop),
    variantViewUrl: (id: string) => call<{ url: string; expires_in: number; storage_key?: string }>('GET', `/studio/v1/variants/${encodeURIComponent(id)}/view-url`),

    suggestPhotos: (body: { mood: PickMoodName; count?: number; seed_asset_id?: string; seed?: number; avoid?: string[] }) => call<{ data: PhotoSuggestions }>('POST', '/studio/v1/reels/pick', body),

    // Face IDs (Asset Studio). Anonymous: no names. Pictures are signed links that stop working after 15 minutes.
    faces: () => call<{ data: FaceSummary[] }>('GET', '/studio/v1/faces'),
    face: (id: string) => call<{ data: FaceDetail }>('GET', `/studio/v1/faces/${encodeURIComponent(id)}`),
    assetFaces: (assetId: string) => call<{ data: PhotoFace[]; scanned: boolean; scan_status?: string | null; scan_reason?: string | null }>('GET', `/studio/v1/assets/${encodeURIComponent(assetId)}/faces`),
    /** Staff: queues ONE scan of this photo (202). `rescan` removes the faces first; `confirm_named` is needed when a face has a person attached. */
    scanAssetFaces: (assetId: string, o: { rescan?: boolean; confirm_named?: boolean } = {}) => call<{ data: { status: string; rescan: boolean } }>('POST', `/studio/v1/assets/${encodeURIComponent(assetId)}/faces/scan`, o),
    /** Folds face `from` into face `id`: its photos get this ID. Keeps an audit row. */
    mergeFace: (id: string, from: string) => call<{ data: { merge_id: string; moved: number } }>('POST', `/studio/v1/faces/${encodeURIComponent(id)}/merge`, { from }),
    /** Undoes the last merge, when it was into `id`. */
    undoFaceMerge: (id: string) => call<{ data: { moved: number } }>('POST', `/studio/v1/faces/${encodeURIComponent(id)}/merge/undo`),
    /** "Not the same person": the photo gets a face ID of its own. */
    splitFace: (id: string, assetId: string) => call<{ data: { face_id: string } }>('POST', `/studio/v1/faces/${encodeURIComponent(id)}/split`, { asset_id: assetId }),
    /** Removes the face everywhere: Rekognition, the database and the picture. */
    deleteFace: (id: string) => call<unknown>('DELETE', `/studio/v1/faces/${encodeURIComponent(id)}`),

    // Campaign Planner
    campaigns: (query = '') => call<Page<Campaign>>('GET', `/campaigns/v1/campaigns${query ? `?${query}` : ''}`),
    campaign: (id: string) => call<Campaign>('GET', `/campaigns/v1/campaigns/${encodeURIComponent(id)}`),
    createCampaign: (input: CampaignInput) => call<Campaign>('POST', '/campaigns/v1/campaigns', input),
    /** Draft only. */
    updateCampaign: (id: string, patch: Partial<CampaignInput>) =>
      call<Campaign>('PATCH', `/campaigns/v1/campaigns/${encodeURIComponent(id)}`, patch),
    /** Draft only. Deletes for good. Answers 204. */
    deleteCampaign: (id: string) => call<unknown>('DELETE', `/campaigns/v1/campaigns/${encodeURIComponent(id)}`),
    campaignAssets: (id: string) => call<{ data: CampaignAsset[] }>('GET', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/assets`),
    addCampaignAsset: (id: string, variantId: string, extra: { caption?: string; channels?: Channel[] } = {}) =>
      call<CampaignAsset>('POST', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/assets`, { asset_variant_id: variantId, ...extra }),
    removeCampaignAsset: (id: string, variantId: string) =>
      call<unknown>('DELETE', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/assets/${encodeURIComponent(variantId)}`),
    submitCampaign: (id: string) => call<Campaign>('POST', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/submit`),
    approveCampaign: (id: string) => call<Campaign>('POST', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/approve`),
    rejectCampaign: (id: string, reason: string) =>
      call<Campaign>('POST', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/reject`, { reason }),
    /** Manager or admin. Rejected or approved back to draft. An approved one loses its schedule. */
    reviseCampaign: (id: string) => call<Campaign>('POST', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/revise`),
    /** Manager or admin. Pending approval back to draft. */
    withdrawCampaign: (id: string) => call<Campaign>('POST', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/withdraw`),
    campaignHistory: (id: string) => call<{ data: HistoryEntry[] }>('GET', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/history`),
    /** The server posts for real only when dry_run is false. Portal callers pass it explicitly. */
    postNow: (id: string, dryRun = true) =>
      call<PostNowResult>('POST', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/post-now`, { dry_run: dryRun }),

    // Posts of a campaign. The campaign's own post (id = campaign id) is changed with the campaign calls above.
    campaignPosts: (id: string) => call<{ data: CampaignPost[] }>('GET', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/posts`),
    createPost: (id: string, input: CampaignPostInput) => call<CampaignPost>('POST', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/posts`, input),
    updatePost: (id: string, postId: string, patch: CampaignPostPatch) =>
      call<CampaignPost>('PATCH', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/posts/${encodeURIComponent(postId)}`, patch),
    /** Draft only. Answers 204. */
    deleteCampaignPost: (id: string, postId: string) =>
      call<unknown>('DELETE', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/posts/${encodeURIComponent(postId)}`),
    setPostAsset: (id: string, postId: string, variantId: string) =>
      call<CampaignPostAsset>('POST', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/posts/${encodeURIComponent(postId)}/assets`, { asset_variant_id: variantId }),
    removePostAsset: (id: string, postId: string, variantId: string) =>
      call<unknown>('DELETE', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/posts/${encodeURIComponent(postId)}/assets/${encodeURIComponent(variantId)}`),
    setPostReel: (id: string, postId: string, reel: ReelInput) =>
      call<CampaignReel>('PUT', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/posts/${encodeURIComponent(postId)}/reel`, reel),
    postSchedule: (id: string, postId: string) =>
      call<{ data: ScheduleRow[] }>('GET', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/posts/${encodeURIComponent(postId)}/schedule`),
    setPostSchedule: (id: string, postId: string, times: Record<string, string>, dryRun: boolean) =>
      call<{ data: ScheduleRow[] }>('PUT', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/posts/${encodeURIComponent(postId)}/schedule`, { times, dry_run: dryRun }),
    cancelPostSchedule: (id: string, postId: string, channel?: Channel) =>
      call<{ data: ScheduleRow[] }>('DELETE', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/posts/${encodeURIComponent(postId)}/schedule${channel ? `?channel=${channel}` : ''}`),
    /** The server posts for real only when dry_run is false. Portal callers pass it explicitly. */
    postPostNow: (id: string, postId: string, dryRun = true) =>
      call<PostPostNowResult>('POST', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/posts/${encodeURIComponent(postId)}/post-now`, { dry_run: dryRun }),

    // Reel campaigns (PR #80 planner, Asset Studio reels)
    campaignReel: (id: string) => call<CampaignReel>('GET', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/reel`),
    /** Draft reel campaign only. Replaces the saved reel; no audio_id clears the music. */
    setCampaignReel: (id: string, reel: ReelInput) => call<CampaignReel>('PUT', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/reel`, reel),
    reelRenderStatus: (renderId: string) => call<{ data: ReelRender }>('GET', `/studio/v1/reels/${encodeURIComponent(renderId)}`),
    /** Newest first; no spec and no links. */
    /** Newest first. Pass the previous page's next_cursor as `before` for the next page. */
    reelRenders: (limit = 20, before?: string | null, opts?: { q?: string; status?: string; archived?: boolean; ids?: string[] }) =>
      call<{ data: ReelRenderSummary[]; next_cursor?: string | null }>('GET', `/studio/v1/reels?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}${opts?.ids?.length ? `&ids=${opts.ids.map(encodeURIComponent).join(',')}` : ''}${opts?.q ? `&q=${encodeURIComponent(opts.q)}` : ''}${opts?.status ? `&status=${encodeURIComponent(opts.status)}` : ''}${opts?.archived === undefined ? '' : `&archived=${opts.archived ? 1 : 0}`}`),
    /** Answers 204. 409 while it renders or while a campaign uses it. */
    deleteReel: (id: string) => call<unknown>('DELETE', `/studio/v1/reels/${encodeURIComponent(id)}`),
    /** Reel drafts kept on the server, so they show on every device. */
    reelDrafts: () => call<{ data: ReelDraftSummary[] }>('GET', '/studio/v1/reel-drafts'),
    reelDraft: (id: string) => call<{ data: { id: string; state: unknown; updated_at: string } }>('GET', `/studio/v1/reel-drafts/${encodeURIComponent(id)}`),
    saveReelDraft: (id: string, state: unknown) => call<{ data: { id: string } }>('PUT', `/studio/v1/reel-drafts/${encodeURIComponent(id)}`, { state }),
    /** Answers 204, also when it is already gone. */
    deleteReelDraft: (id: string) => call<unknown>('DELETE', `/studio/v1/reel-drafts/${encodeURIComponent(id)}`),
    /** Studio PR 1. 404 on an older Studio. */
    reelUsage: (id: string) => call<{ data: ReelUsage }>('GET', `/studio/v1/reels/${encodeURIComponent(id)}/usage`),
    /** Studio PR 1. title null clears it; archived true hides the Reel from the library, false shows it again. */
    patchReel: (id: string, body: { title?: string | null; archived?: boolean }) =>
      call<{ data: ReelRender }>('PATCH', `/studio/v1/reels/${encodeURIComponent(id)}`, body),
    reelPlayUrl: (renderId: string) =>
      call<{ url: string; poster_url?: string | null }>('GET', `/studio/v1/reels/${encodeURIComponent(renderId)}/view-url`),

    // Scheduled posts. `times` has one UTC time (ISO text) per channel.
    schedule: (id: string) => call<{ data: ScheduleRow[] }>('GET', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/schedule`),
    setSchedule: (id: string, times: Record<string, string>, dryRun: boolean) =>
      call<{ data: ScheduleRow[] }>('PUT', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/schedule`, { times, dry_run: dryRun }),
    cancelSchedule: (id: string, channel?: Channel) =>
      call<{ data: ScheduleRow[] }>('DELETE', `/campaigns/v1/campaigns/${encodeURIComponent(id)}/schedule${channel ? `?channel=${channel}` : ''}`),

    // Reels
    // Library DAM. U1 types every call once; U2 to U4 only use them.
    /** Search and sort. A 404 means the API is older than the portal: fall back to assets(). */
    librarySearch: (query: string) => call<CursorPage<Asset>>('GET', `/catalog/v1/library/search${query ? `?${query}` : ''}`),
    libraryFacets: (query: string) => call<LibraryFacets>('GET', `/catalog/v1/library/facets${query ? `?${query}` : ''}`),
    /** Everyone who sent photos: one row per (name, contact) pair. '' = none on file. A 404 means the API is older. */
    libraryUploaders: () => call<{ data: { name: string; contact: string; kind: string | null; count: number }[] }>('GET', '/catalog/v1/library/uploaders'),
    tags: (prefix = '', limit = 200) =>
      call<{ data: LibraryTag[] }>('GET', `/catalog/v1/tags?${new URLSearchParams({ ...(prefix ? { q: prefix } : {}), limit: String(limit) })}`),
    createTag: (name: string, kind?: string) => call<LibraryTag>('POST', '/catalog/v1/tags', { name, ...(kind ? { kind } : {}) }),
    /** Edit title, description, tags (the whole list), rating or flag. Returns the photo. */
    patchAsset: (id: string, patch: AssetPatch) => call<Asset>('PATCH', `/catalog/v1/assets/${encodeURIComponent(id)}`, patch),
    /** One change on up to 100 photos. Each photo succeeds or fails on its own. */
    bulk: (body: BulkRequest) => call<BulkResult>('POST', '/catalog/v1/assets/bulk', body),
    collections: () => call<{ data: Collection[] }>('GET', '/catalog/v1/collections'),
    collection: (id: string) => call<Collection>('GET', `/catalog/v1/collections/${encodeURIComponent(id)}`),
    createCollection: (name: string, description = '') => call<Collection>('POST', '/catalog/v1/collections', { name, description }),
    patchCollection: (id: string, patch: { name?: string; description?: string; cover_asset_id?: string | null }) =>
      call<Collection>('PATCH', `/catalog/v1/collections/${encodeURIComponent(id)}`, patch),
    deleteCollection: (id: string) => call<unknown>('DELETE', `/catalog/v1/collections/${encodeURIComponent(id)}`),
    addToCollection: (id: string, assetIds: string[]) =>
      call<CollectionAssetResult>('POST', `/catalog/v1/collections/${encodeURIComponent(id)}/assets`, { asset_ids: assetIds }),
    removeFromCollection: (id: string, assetIds: string[]) =>
      call<CollectionAssetResult>('POST', `/catalog/v1/collections/${encodeURIComponent(id)}/assets/remove`, { asset_ids: assetIds }),
    views: () => call<{ data: SavedView[] }>('GET', '/catalog/v1/views'),
    createView: (name: string, query: string, shared = false) => call<SavedView>('POST', '/catalog/v1/views', { name, query, shared }),
    patchView: (id: string, patch: { name?: string; query?: string; shared?: boolean }) => call<SavedView>('PATCH', `/catalog/v1/views/${encodeURIComponent(id)}`, patch),
    deleteView: (id: string) => call<unknown>('DELETE', `/catalog/v1/views/${encodeURIComponent(id)}`),
    /** What changed on one photo, newest first. 20 per page. */
    assetActivity: (id: string, cursor?: string | null) =>
      call<CursorPage<ActivityRow>>('GET', `/catalog/v1/assets/${encodeURIComponent(id)}/activity${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`),
    /** Consent service: the players linked to a photo, and one consent record. Staff only (marketing manager). */
    assetConsentLinks: (assetId: string) => call<{ data: ConsentLink[] }>('GET', `/consent/v1/asset-links?asset_id=${encodeURIComponent(assetId)}`),
    consentRecord: (id: string) => call<ConsentRecord>('GET', `/consent/v1/consent/${encodeURIComponent(id)}`),
    /** One Library item (photo or video), with a fresh view link. */
    asset: (id: string) => call<Asset>('GET', `/catalog/v1/assets/${encodeURIComponent(id)}`),
    /** Tracks we already analyzed (our own table, no Meta call). Numbers can arrive as text. */
    audioCatalog: () => call<{ data: CatalogRow[] }>('GET', '/publisher/v1/audio/catalog?analyzed=true'),
    /** Music search. An empty q gives the trending list. Meta may refuse (502) or be off (503). */
    audioSearch: (q: string) => call<{ data: AudioTrack[] }>('GET', `/publisher/v1/audio/search${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    /** One track with a fresh preview link. */
    audioTrack: (id: string) => call<AudioTrack>('GET', `/publisher/v1/audio/${encodeURIComponent(id)}`),
    analyzeAudio: (id: string) => call<{ status: 'ready' | 'pending' }>('POST', `/publisher/v1/audio/${encodeURIComponent(id)}/analyze`),
    audioBeats: (id: string) => call<BeatsAnswer>('GET', `/publisher/v1/audio/${encodeURIComponent(id)}/beats`),
    audioOffset: () => call<{ offset_ms: number }>('GET', '/publisher/v1/audio/offset'),
    planReel: (request: unknown) => call<FullPlan>('POST', '/studio/v1/reels/plan', request),
    /** Re-checks an edited plan. Returns it with ms rebuilt from frames, new warnings and errors. */
    checkPlan: (b: BeatBody) => call<FullPlan>('POST', '/studio/v1/reels/plan/check', b),
    createReel: (body: ReelCreate) => call<{ data: ReelRender }>('POST', '/studio/v1/reels', body),
    reel: (id: string) => call<{ data: ReelRender }>('GET', `/studio/v1/reels/${encodeURIComponent(id)}`),
    reelViewUrl: (id: string) => call<ReelViewUrl>('GET', `/studio/v1/reels/${encodeURIComponent(id)}/view-url`),
    /** The one-file preview with music. 404 NO_PREVIEW until it exists. Never the file that is posted. */
    reelPreviewUrl: (id: string) => call<{ url: string; expires_in: number }>('GET', `/studio/v1/reels/${encodeURIComponent(id)}/preview-url`),
    /** Asks Studio to (re)build the preview with music. 202; 422 when the track has no stored copy. */
    makeReelPreview: (id: string) => call<unknown>('POST', `/studio/v1/reels/${encodeURIComponent(id)}/preview`),
    /** Stores our own copy of the track preview (reused when it is already there). */
    copyAudio: (id: string) => call<{ status: 'stored' }>('POST', `/publisher/v1/audio/${encodeURIComponent(id)}/copy`),

    // Upload site switch (Media Ingest). Admin only.
    verificationSetting: () => call<VerificationSetting>('GET', '/ingest/v1/settings/verification'),
    setVerificationSetting: (required: boolean) => call<VerificationSetting>('PUT', '/ingest/v1/settings/verification', { required }),

    // Users and roles (admin only; the API refuses everyone else)
    rolesStatus: () => call<RolesStatus>('GET', '/identity/v1/roles/status'),
    roleAssignments: () => call<{ data: RoleAssignment[] }>('GET', '/identity/v1/roles/assignments'),
    roleAudit: () => call<{ data: RoleAuditRow[] }>('GET', '/identity/v1/roles/audit'),
    findPeople: (q: string) => call<{ data: FoundUser[] }>('GET', `/identity/v1/roles/users?q=${encodeURIComponent(q)}`),
    /** from = the role the screen showed (null = none). If it moved meanwhile the server answers 409 CHANGED. */
    setRole: (principalId: string, role: RoleName, from?: RoleName | null, confirmGuestAdmin?: boolean) =>
      call<{ changed: boolean; data: RoleAssignment }>('PUT', '/identity/v1/roles/assignments', { principal_id: principalId, role, ...(from !== undefined ? { from } : {}), ...(confirmGuestAdmin ? { confirm_guest_admin: true } : {}) }),
    removeRole: (assignmentId: string, seen?: RoleName | null) =>
      call<{ changed: boolean }>('DELETE', `/identity/v1/roles/assignments/${encodeURIComponent(assignmentId)}${seen ? `?role=${seen}` : ''}`),

    // Feedback box. Anyone signed in may send; the list and the actions are admin only (the API checks).
    sendFeedback: (body: unknown) => call<{ id: string }>('POST', '/identity/v1/feedback', body),
    feedbackList: (q: string) => call<{ data: FeedbackRow[] }>('GET', `/identity/v1/feedback${q ? `?${q}` : ''}`),
    feedbackOne: (id: string) => call<{ data: FeedbackDetail }>('GET', `/identity/v1/feedback/${encodeURIComponent(id)}`),
    feedbackAct: (id: string, body: { status: FeedbackStatus; action_taken?: string; link?: string }) =>
      call<{ id: string }>('POST', `/identity/v1/feedback/${encodeURIComponent(id)}/actions`, body),

    // Channel Publisher
    posts: (query = '') => call<Page<PublishedPost>>('GET', `/publisher/v1/posts${query ? `?${query}` : ''}`),
    post: (id: string) => call<PublishedPost>('GET', `/publisher/v1/posts/${encodeURIComponent(id)}`),
    /** Admin only. Removes the post on Facebook or Instagram. Never retried. */
    deletePost: (id: string) => call<PublishedPost>('DELETE', `/publisher/v1/posts/${encodeURIComponent(id)}`),

    // Analytics (Measure pages). q is a query string without the "?".
    measureOverview: (q: string) => call<Overview>('GET', `/analytics/v1/overview?${q}`),
    measureTrend: (q: string) => call<Trend>('GET', `/analytics/v1/trend?${q}`),
    measureBreakdown: (q: string) => call<Breakdown>('GET', `/analytics/v1/breakdown?${q}`),
    measureTop: (q: string) => call<Top>('GET', `/analytics/v1/top?${q}`),
    measureReach: (q: string) => call<ReachPerPost>('GET', `/analytics/v1/reach?${q}`),
    measureAudience: (q: string) => call<Audience>('GET', `/analytics/v1/audience?${q}`),
    measureBestTimes: (q: string) => call<BestTimes>('GET', `/analytics/v1/best-times${q ? `?${q}` : ''}`),
    measureBaselines: () => call<Baselines>('GET', '/analytics/v1/baselines'),
    measureFreshness: () => call<Freshness>('GET', '/analytics/v1/freshness'),
    measureCampaign: (id: string, q: string) => call<CampaignView>('GET', `/analytics/v1/campaigns/${encodeURIComponent(id)}${q ? `?${q}` : ''}`),
    measureObject: (id: string) => call<ObjectView>('GET', `/analytics/v1/objects/${encodeURIComponent(id)}`),
    measureSeries: (id: string, q: string) => call<Series>('GET', `/analytics/v1/objects/${encodeURIComponent(id)}/series?${q}`),
    measureCurves: (id: string) => call<Curves>('GET', `/analytics/v1/objects/${encodeURIComponent(id)}/curves`),
    measureRefresh: (id: string) => call<{ status: 'queued' }>('POST', `/analytics/v1/objects/${encodeURIComponent(id)}/refresh`),
  };
}

export type Api = ReturnType<typeof createApi>;
