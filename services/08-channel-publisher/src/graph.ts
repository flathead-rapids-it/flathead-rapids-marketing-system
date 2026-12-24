// Meta Graph API client. fetch is injected so tests use recorded responses.
// The secret goes only in the Authorization header: never in a URL, a log or an error.
import { addSecret, scrub } from './redact.js';
import { audienceFields, type Audience } from './audience.js';
import { rankAudio } from './audio-rank.js';

export type FetchFn = typeof fetch;

/**
 * kind:
 *  - api:     Meta answered with an error. The request was refused, nothing was posted.
 *  - auth:    Meta says the token is invalid or expired (code 190).
 *  - unknown: a write got no usable answer (timeout, network, 5xx). The post may exist.
 *  - network: a read failed.
 */
export class GraphError extends Error {
  constructor(
    message: string,
    readonly kind: 'api' | 'auth' | 'unknown' | 'network',
    readonly status?: number,
    readonly code?: number
  ) {
    super(scrub(message));
  }
}

export interface GraphConfig {
  fetch: FetchFn;
  systemToken: string;
  version: string;
  pageId: string;
  igUserId: string;
  timeoutMs?: number;
  pollAttempts?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface PlannedRequest {
  channel: 'facebook' | 'instagram';
  step: string;
  method: 'POST' | 'GET';
  path: string;
  body?: Record<string, unknown>;
}

const BASE = 'https://graph.facebook.com';

export function planFor(
  channel: 'facebook' | 'instagram',
  c: { version: string; pageId: string; igUserId: string },
  caption: string,
  imageUrl: string,
  audience?: Audience
): PlannedRequest[] {
  const v = `/${c.version}`;
  if (channel === 'facebook') {
    return [
      { channel, step: 'upload_photo', method: 'POST', path: `${v}/${c.pageId}/photos`, body: { url: imageUrl, published: false } },
      { channel, step: 'feed_post', method: 'POST', path: `${v}/${c.pageId}/feed`, body: { message: caption, attached_media: [{ media_fbid: '<photo_id>' }], ...audienceFields(audience) } },
    ];
  }
  return [
    { channel, step: 'create_container', method: 'POST', path: `${v}/${c.igUserId}/media`, body: { image_url: imageUrl, caption } },
    { channel, step: 'wait_until_finished', method: 'GET', path: `${v}/<container_id>?fields=status_code` },
    { channel, step: 'publish', method: 'POST', path: `${v}/${c.igUserId}/media_publish`, body: { creation_id: '<container_id>' } },
  ];
}

export interface ReelAudio { audioId: string; audioVolume: number; videoVolume: number }
export interface ReelRequest { videoUrl: string; caption: string; shareToFeed: boolean; coverMs?: number; audio?: ReelAudio }

/** The value of the Instagram `audio_configuration` parameter (a JSON string). */
export function audioConfiguration(a: ReelAudio): string {
  return JSON.stringify({ audio_id: a.audioId, audio_volume: a.audioVolume, video_volume: a.videoVolume });
}

/** The body of the Instagram Reel container create call. Shared by the real call and the dry-run plan. */
export function reelContainerBody(r: ReelRequest): Record<string, unknown> {
  return {
    media_type: 'REELS',
    video_url: r.videoUrl,
    caption: r.caption,
    share_to_feed: r.shareToFeed,
    ...(r.coverMs !== undefined ? { thumb_offset: r.coverMs } : {}),
    ...(r.audio ? { audio_configuration: audioConfiguration(r.audio) } : {}),
  };
}

/** Dry-run plan for a Reel. Facebook never gets the Meta track (no documented attach step). */
export function planForReel(
  channel: 'facebook' | 'instagram',
  c: { version: string; pageId: string; igUserId: string },
  r: ReelRequest
): PlannedRequest[] {
  const v = `/${c.version}`;
  if (channel === 'facebook') {
    return [
      { channel, step: 'start', method: 'POST', path: `${v}/${c.pageId}/video_reels`, body: { upload_phase: 'start' } },
      { channel, step: 'upload', method: 'POST', path: `https://rupload.facebook.com/video-upload/${c.version}/<video_id>`, body: { file_url: r.videoUrl } },
      { channel, step: 'status', method: 'GET', path: `${v}/<video_id>?fields=status` },
      { channel, step: 'finish', method: 'POST', path: `${v}/${c.pageId}/video_reels`, body: { video_id: '<video_id>', upload_phase: 'finish', video_state: 'PUBLISHED', description: r.caption } },
    ];
  }
  return [
    { channel, step: 'create_container', method: 'POST', path: `${v}/${c.igUserId}/media`, body: reelContainerBody(r) },
    { channel, step: 'wait_until_finished', method: 'GET', path: `${v}/<container_id>?fields=status_code` },
    { channel, step: 'publish', method: 'POST', path: `${v}/${c.igUserId}/media_publish`, body: { creation_id: '<container_id>' } },
  ];
}

const NUMERIC_ID = /^\d{1,32}$/;

export interface AudioTrack {
  audio_id: string;
  title: string | null;
  artist: string | null;
  duration_ms: number | null;
  cover_url: string | null;
  preview_url: string | null;
}

/** Only the fields the portal needs. The preview link is Meta's temporary https link and is never stored. */
function toTrack(a: any): AudioTrack {
  const https = (u: unknown) => (typeof u === 'string' && u.startsWith('https://') ? u : null);
  return {
    audio_id: String(a?.audio_id ?? a?.id ?? ''),
    title: typeof a?.title === 'string' ? a.title : null,
    artist: typeof a?.display_artist === 'string' ? a.display_artist : null,
    duration_ms: typeof a?.duration_in_ms === 'number' ? a.duration_in_ms : null,
    cover_url: https(a?.cover_art_url ?? a?.cover_url), // shortcut: the cover field name was not recorded in the read-only check
    preview_url: https(a?.download_url),
  };
}

export function createGraph(cfg: GraphConfig) {
  const timeoutMs = cfg.timeoutMs ?? 10_000;
  const pollAttempts = cfg.pollAttempts ?? 5;
  const pollIntervalMs = cfg.pollIntervalMs ?? 2_000;
  const sleep = cfg.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  addSecret(cfg.systemToken);

  async function call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    auth: string,
    opts: { query?: Record<string, string>; body?: Record<string, unknown>; absolute?: string; headers?: Record<string, string> } = {}
  ): Promise<any> {
    const write = method !== 'GET';
    const qs = opts.query ? `?${new URLSearchParams(opts.query)}` : '';
    let res: Response;
    try {
      res = await cfg.fetch(opts.absolute ?? `${BASE}/${cfg.version}${path}${qs}`, {
        method,
        headers: {
          Authorization: opts.absolute ? `OAuth ${auth}` : `Bearer ${auth}`,
          ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
          ...opts.headers,
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new GraphError(
        `Meta did not answer: ${(err as Error).name}`,
        write ? 'unknown' : 'network'
      );
    }
    let json: any;
    try {
      json = await res.json();
    } catch {
      json = undefined;
    }
    const e = json?.error;
    if (e) {
      const code = typeof e.code === 'number' ? e.code : undefined;
      throw new GraphError(
        `Meta error ${code ?? res.status}${e.error_subcode ? `/${e.error_subcode}` : ''}: ${e.message ?? 'unknown'}`,
        code === 190 ? 'auth' : 'api',
        res.status,
        code
      );
    }
    if (!res.ok || json === undefined) {
      throw new GraphError(`Meta replied HTTP ${res.status}`, write ? 'unknown' : 'network', res.status);
    }
    return json;
  }

  let page: { token: string; name: string } | undefined;
  /** A system user token cannot post to a Page directly: swap it for the Page token first. */
  async function pageToken() {
    if (page) return page;
    const j = await call('GET', `/${cfg.pageId}`, cfg.systemToken, { query: { fields: 'access_token,name' } });
    if (!j.access_token) throw new GraphError('Meta gave no Page access for this system user', 'api');
    addSecret(j.access_token);
    page = { token: j.access_token, name: j.name ?? '' };
    return page;
  }

  return {
    pageToken,

    /** Read-only health: is the token valid, are the Page and Instagram account reachable. */
    async health() {
      const out: { channel: 'facebook' | 'instagram'; token_valid: boolean; account_name: string | null; error: string | null }[] = [];
      let p: Awaited<ReturnType<typeof pageToken>> | undefined;
      try {
        p = await pageToken();
        out.push({ channel: 'facebook', token_valid: true, account_name: p.name, error: null });
      } catch (err) {
        out.push({ channel: 'facebook', token_valid: !(err instanceof GraphError && err.kind === 'auth'), account_name: null, error: (err as Error).message });
      }
      try {
        const j = await call('GET', `/${cfg.igUserId}`, p ? p.token : cfg.systemToken, { query: { fields: 'username' } });
        out.push({ channel: 'instagram', token_valid: true, account_name: j.username ?? null, error: null });
      } catch (err) {
        out.push({ channel: 'instagram', token_valid: !(err instanceof GraphError && err.kind === 'auth'), account_name: null, error: (err as Error).message });
      }
      return out;
    },

    async postFacebook(caption: string, imageUrl: string, audience?: Audience): Promise<string> {
      const p = await pageToken();
      // A regular feed post with the photo attached (a plain /photos upload shows only under Photos in the
      // mobile app). Step 1 leaves an unpublished photo if step 2 fails: invisible and harmless.
      const up = await call('POST', `/${cfg.pageId}/photos`, p.token, { body: { url: imageUrl, published: false } });
      if (!up.id) throw new GraphError('Meta answered without a photo id', 'unknown');
      const j = await call('POST', `/${cfg.pageId}/feed`, p.token, {
        body: { message: caption, attached_media: [{ media_fbid: String(up.id) }], ...audienceFields(audience) },
      });
      const id = j.id;
      if (!id) throw new GraphError('Meta answered without a post id', 'unknown');
      return String(id);
    },

    /** Instagram photo steps 1 and 2: make the container and wait until it is FINISHED. A container is not a post, so a failure here is safe. */
    async prepareInstagramImage(caption: string, imageUrl: string): Promise<string> {
      const p = await pageToken();
      const c = await call('POST', `/${cfg.igUserId}/media`, p.token, { body: { image_url: imageUrl, caption } });
      // A failed write here is safe: a container is not a post.
      let status = '';
      for (let i = 0; i < pollAttempts; i++) {
        const s = await call('GET', `/${c.id}`, p.token, { query: { fields: 'status_code' } });
        status = s.status_code;
        if (status === 'FINISHED') break;
        if (status === 'ERROR' || status === 'EXPIRED') throw new GraphError(`Instagram could not process the image (${status})`, 'api');
        if (i < pollAttempts - 1) await sleep(pollIntervalMs);
      }
      if (status !== 'FINISHED') throw new GraphError('Instagram image is not ready yet. Nothing was posted.', 'api');
      return String(c.id);
    },

    // ---- Reels -------------------------------------------------------------------------------------------

    /** Instagram Reel step 1. A container is not a post, so a failed call here is safe. Returns the container id. */
    async createInstagramReel(r: ReelRequest): Promise<string> {
      const p = await pageToken();
      const c = await call('POST', `/${cfg.igUserId}/media`, p.token, { body: reelContainerBody(r) });
      if (!c.id) throw new GraphError('Meta answered without a container id', 'api');
      return String(c.id);
    },

    /** status_code is IN_PROGRESS, FINISHED, ERROR, EXPIRED or PUBLISHED. */
    async instagramStatus(containerId: string): Promise<{ status_code: string; status: string | null }> {
      const p = await pageToken();
      const s = await call('GET', `/${containerId}`, p.token, { query: { fields: 'status_code,status' } });
      return { status_code: String(s.status_code ?? ''), status: typeof s.status === 'string' ? s.status : null };
    },

    /** Copyright check of a container. matches_found true means: do not publish. */
    async copyrightStatus(containerId: string): Promise<{ status: string | null; matches_found: boolean }> {
      const p = await pageToken();
      const j = await call('GET', `/${containerId}`, p.token, { query: { fields: 'copyright_check_status' } });
      const c = j.copyright_check_status ?? {};
      return { status: typeof c.status === 'string' ? c.status : null, matches_found: c.matches_found === true };
    },

    /** Instagram publish. A write: with no answer the result is 'unknown' and the caller must never retry. */
    async publishInstagram(containerId: string): Promise<string> {
      const p = await pageToken();
      const j = await call('POST', `/${cfg.igUserId}/media_publish`, p.token, { body: { creation_id: containerId } });
      if (!j.id) throw new GraphError('Meta answered without a post id', 'unknown');
      return String(j.id);
    },

    /** Reels left today. Meta's two pages disagree on the cap (50 or 100), so the caller reads the live number. */
    async publishingLimit(): Promise<{ used: number; total: number } | null> {
      const p = await pageToken();
      const j = await call('GET', `/${cfg.igUserId}/content_publishing_limit`, p.token, { query: { fields: 'quota_usage,config' } });
      const row = Array.isArray(j.data) ? j.data[0] : undefined;
      const used = Number(row?.quota_usage);
      const total = Number(row?.config?.quota_total);
      return Number.isFinite(used) && Number.isFinite(total) && total > 0 ? { used, total } : null;
    },

    /** Facebook Reel steps 1 and 2: get a video id, then give Meta the file link. Both are safe to fail (nothing is published). */
    async startFacebookReel(fileUrl: string): Promise<string> {
      const p = await pageToken();
      const s = await call('POST', `/${cfg.pageId}/video_reels`, p.token, { body: { upload_phase: 'start' } });
      const id = String(s.video_id ?? '');
      if (!NUMERIC_ID.test(id)) throw new GraphError('Meta answered without a video id', 'api');
      // shortcut: Meta fetches the file from our signed link. Streaming the bytes to Meta is the fallback if this is refused.
      const u = await call('POST', '', p.token, {
        absolute: `https://rupload.facebook.com/video-upload/${cfg.version}/${id}`,
        headers: { file_url: fileUrl },
      });
      if (u.success === false) throw new GraphError('Meta did not accept the video link', 'api');
      return id;
    },

    async facebookReelStatus(videoId: string): Promise<{ video_status: string; upload_status: string }> {
      const p = await pageToken();
      const j = await call('GET', `/${videoId}`, p.token, { query: { fields: 'status' } });
      return {
        video_status: String(j.status?.video_status ?? ''),
        upload_status: String(j.status?.uploading_phase?.status ?? ''),
      };
    },

    /** Facebook Reel step 4 (publishes). A write: with no answer the result is 'unknown', never retried. Returns the video id. */
    async finishFacebookReel(videoId: string, description: string): Promise<string> {
      const p = await pageToken();
      const j = await call('POST', `/${cfg.pageId}/video_reels`, p.token, {
        body: { video_id: videoId, upload_phase: 'finish', video_state: 'PUBLISHED', description },
      });
      if (j.success === false) throw new GraphError('Meta did not publish the Reel', 'unknown');
      return videoId;
    },

    // ---- Audio (Instagram music, music only) ---------------------------------------------------------------

    async searchAudio(query?: string): Promise<AudioTrack[]> {
      const q: Record<string, string> = { audio_type: 'music', user_id: cfg.igUserId };
      if (query) q.search_query = query;
      // A search reads every page (up to 8, one request at a time) so the best match is not stuck on a later page. Trending reads one.
      const maxPages = query ? 8 : 1;
      const rows: any[] = [];
      for (let page = 0; page < maxPages; page++) {
        const j = await call('GET', '/ig_audio', cfg.systemToken, { query: q });
        rows.push(...(Array.isArray(j.audio) ? j.audio : []));
        const after = j.paging?.next ? j.paging?.cursors?.after : undefined;
        if (typeof after !== 'string' || !after) break;
        q.after = after;
      }
      const seen = new Set<string>();
      const tracks = rows.map(toTrack).filter((t: AudioTrack) => NUMERIC_ID.test(t.audio_id) && !seen.has(t.audio_id) && !!seen.add(t.audio_id));
      return rankAudio(tracks, query);
    },

    async audioMeta(audioId: string): Promise<AudioTrack> {
      if (!NUMERIC_ID.test(audioId)) throw new GraphError('Bad audio id', 'api');
      const j = await call('GET', `/${audioId}`, cfg.systemToken, { query: { user_id: cfg.igUserId } });
      return toTrack({ audio_id: audioId, ...j });
    },

    /** Facebook post and Instagram media are both removed with DELETE /<id> and the Page token. */
    async deletePost(postId: string): Promise<void> {
      const p = await pageToken();
      const j = await call('DELETE', `/${postId}`, p.token);
      if (j.success === false) throw new GraphError('Meta did not delete the post', 'api');
    },

    /** Live link to a post. Best effort: null when Meta does not give one. */
    async permalink(channel: 'facebook' | 'instagram', postId: string): Promise<string | null> {
      try {
        const p = await pageToken();
        const field = channel === 'facebook' ? 'permalink_url' : 'permalink';
        const j = await call('GET', `/${postId}`, p.token, { query: { fields: field } });
        const link = j[field];
        return typeof link === 'string' && link.startsWith('https://') ? link : null;
      } catch {
        return null;
      }
    },
  };
}

export type Graph = ReturnType<typeof createGraph>;
