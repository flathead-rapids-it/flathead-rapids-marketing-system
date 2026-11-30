// Meta Graph API client. fetch is injected so tests use recorded responses.
// The secret goes only in the Authorization header: never in a URL, a log or an error.
import { addSecret, scrub } from './redact.js';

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
  imageUrl: string
): PlannedRequest[] {
  const v = `/${c.version}`;
  if (channel === 'facebook') {
    return [
      { channel, step: 'upload_photo', method: 'POST', path: `${v}/${c.pageId}/photos`, body: { url: imageUrl, published: false } },
      { channel, step: 'feed_post', method: 'POST', path: `${v}/${c.pageId}/feed`, body: { message: caption, attached_media: [{ media_fbid: '<photo_id>' }] } },
    ];
  }
  return [
    { channel, step: 'create_container', method: 'POST', path: `${v}/${c.igUserId}/media`, body: { image_url: imageUrl, caption } },
    { channel, step: 'wait_until_finished', method: 'GET', path: `${v}/<container_id>?fields=status_code` },
    { channel, step: 'publish', method: 'POST', path: `${v}/${c.igUserId}/media_publish`, body: { creation_id: '<container_id>' } },
  ];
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
    opts: { query?: Record<string, string>; body?: Record<string, unknown> } = {}
  ): Promise<any> {
    const write = method !== 'GET';
    const qs = opts.query ? `?${new URLSearchParams(opts.query)}` : '';
    let res: Response;
    try {
      res = await cfg.fetch(`${BASE}/${cfg.version}${path}${qs}`, {
        method,
        headers: {
          Authorization: `Bearer ${auth}`,
          ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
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

    async postFacebook(caption: string, imageUrl: string): Promise<string> {
      const p = await pageToken();
      // A regular feed post with the photo attached (a plain /photos upload shows only under Photos in the
      // mobile app). Step 1 leaves an unpublished photo if step 2 fails: invisible and harmless.
      const up = await call('POST', `/${cfg.pageId}/photos`, p.token, { body: { url: imageUrl, published: false } });
      if (!up.id) throw new GraphError('Meta answered without a photo id', 'unknown');
      const j = await call('POST', `/${cfg.pageId}/feed`, p.token, {
        body: { message: caption, attached_media: [{ media_fbid: String(up.id) }] },
      });
      const id = j.id;
      if (!id) throw new GraphError('Meta answered without a post id', 'unknown');
      return String(id);
    },

    async postInstagram(caption: string, imageUrl: string): Promise<string> {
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
      const j = await call('POST', `/${cfg.igUserId}/media_publish`, p.token, { body: { creation_id: c.id } });
      if (!j.id) throw new GraphError('Meta answered without a post id', 'unknown');
      return String(j.id);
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
