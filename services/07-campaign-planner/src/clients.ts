// The Planner's two outbound calls. Both forward the caller's own token and take an injectable
// fetch, so tests need no network.

export type Fetch = typeof fetch;

export type ViewUrl =
  | { ok: true; url: string; storage_key: string; width?: number; height?: number }
  | { ok: false; kind: 'not_found' | 'not_ready' | 'forbidden' | 'error'; message: string };

export type ReelViewUrl =
  | { ok: true; url: string; storage_key: string; width?: number; height?: number; duration_ms?: number; audio?: { audio_id: string; audio_title: string | null; audio_artist: string | null } }
  | { ok: false; kind: 'not_found' | 'not_ready' | 'forbidden' | 'error'; message: string };

export interface StudioClient {
  /** Resolves a variant to a URL that needs no login. A 404 means the variant does not exist. */
  viewUrl(variantId: string, authorization: string): Promise<ViewUrl>;
  /** Same for a finished reel render (GET /reels/:id/view-url). 409 means it is not complete. */
  reelViewUrl(renderId: string, authorization: string): Promise<ReelViewUrl>;
}

/** The reel part of a Publisher request. Audio is set only when the manager picked a track. */
export interface ReelPayload {
  render_id: string;
  video_url: string;
  storage_key: string;
  audio?: { audio_id: string; audio_volume: number; video_volume: number };
  share_to_feed: boolean;
  cover_ms?: number;
  is_ai_generated?: boolean;
}

export interface PublishRequest {
  campaign_id: string;
  /** Only for an extra post. Absent: the campaign's own post (post id = campaign id). */
  post_id?: string;
  /** A media item of an objective (campaign_id is then the objective id). The Publisher stores it as post_id. */
  item_id?: string;
  caption: string;
  /** Empty for a reel. */
  variants: { variant_id: string; image_url: string; storage_key: string }[];
  kind?: 'reel';
  reel?: ReelPayload;
  targets: string[];
  /** true: plain practice run. 'container': one practice container at Meta, never published (admin only). */
  dry_run: boolean | 'container';
  idempotency_key?: string;
}

export interface PublishResponse {
  status: number;
  body: any;
}

export interface PublisherClient {
  /**
   * Returns the HTTP status and body. Throws when no answer arrived (network error, timeout):
   * the post may or may not have happened.
   */
  publish(req: PublishRequest, authorization: string): Promise<PublishResponse>;
}

const TIMEOUT_MS = 25_000; // API Gateway cuts a request at 29 s.

const join = (base: string | undefined, path: string): string => {
  if (!base) throw new Error('service URL is not configured');
  return `${base.replace(/\/+$/, '')}${path}`;
};

export function studioClient(baseUrl: string | undefined, f: Fetch = fetch): StudioClient {
  return {
    async viewUrl(variantId, authorization) {
      try {
        const res = await f(join(baseUrl, `/variants/${encodeURIComponent(variantId)}/view-url`), {
          headers: { authorization },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.status === 404) return { ok: false, kind: 'not_found', message: 'Variant does not exist' };
        if (res.status === 401 || res.status === 403) return { ok: false, kind: 'forbidden', message: 'Asset Studio did not allow this user to use the image' };
        if (res.status === 409) return { ok: false, kind: 'not_ready', message: 'Variant is not complete' };
        if (!res.ok) return { ok: false, kind: 'error', message: `Asset Studio answered ${res.status}` };
        const body: any = await res.json();
        if (typeof body?.url !== 'string') return { ok: false, kind: 'error', message: 'Asset Studio sent no url' };
        if (typeof body?.storage_key !== 'string') return { ok: false, kind: 'error', message: 'Asset Studio sent no storage_key' };
        const num = (x: unknown) => (typeof x === 'number' && x > 0 ? x : undefined);
        return { ok: true, url: body.url, storage_key: body.storage_key, width: num(body.width), height: num(body.height) };
      } catch (err) {
        return { ok: false, kind: 'error', message: `Asset Studio unreachable: ${(err as Error).name}` };
      }
    },
    async reelViewUrl(renderId, authorization) {
      try {
        const res = await f(join(baseUrl, `/reels/${encodeURIComponent(renderId)}/view-url`), {
          headers: { authorization },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.status === 404) return { ok: false, kind: 'not_found', message: 'Reel does not exist' };
        if (res.status === 401 || res.status === 403) return { ok: false, kind: 'forbidden', message: 'Asset Studio did not allow this user to use the reel' };
        if (res.status === 409) return { ok: false, kind: 'not_ready', message: 'Reel is not complete' };
        if (!res.ok) return { ok: false, kind: 'error', message: `Asset Studio answered ${res.status}` };
        const body: any = await res.json();
        if (typeof body?.url !== 'string') return { ok: false, kind: 'error', message: 'Asset Studio sent no url' };
        if (typeof body?.storage_key !== 'string') return { ok: false, kind: 'error', message: 'Asset Studio sent no storage_key' };
        const num = (x: unknown) => (typeof x === 'number' && x > 0 ? x : undefined);
        const text = (x: unknown) => (typeof x === 'string' ? x : null);
        const audio = typeof body.audio_id === 'string' && body.audio_id ? { audio_id: body.audio_id, audio_title: text(body.audio_title), audio_artist: text(body.audio_artist) } : undefined;
        return { ok: true, url: body.url, storage_key: body.storage_key, width: num(body.width), height: num(body.height), duration_ms: num(body.duration_ms), audio };
      } catch (err) {
        return { ok: false, kind: 'error', message: `Asset Studio unreachable: ${(err as Error).name}` };
      }
    },
  };
}

export function publisherClient(baseUrl: string | undefined, f: Fetch = fetch): PublisherClient {
  return {
    async publish(req, authorization) {
      const res = await f(join(baseUrl, '/publish'), {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify(req),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = await res.json().catch(() => null);
      return { status: res.status, body };
    },
  };
}
