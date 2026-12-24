/**
 * YouTube upload for Google Demand Gen video (U1, "V8a"). Google Ads takes a video only by YouTube id: an offline
 * upload is not possible. The video goes up PRIVATE (review M5). It is switched to unlisted only after the Google asset exists (setUnlisted), and deleted (deleteVideo) when the create fails. Never public. Resumable protocol, two requests:
 *   1. POST https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status
 *      headers X-Upload-Content-Length / X-Upload-Content-Type, JSON video resource -> 200 + Location header
 *   2. PUT <Location> with the bytes -> 201 + the video resource (id)
 * (docs: using_resumable_upload_protocol and uploading_a_video, read 2026-12-24.)
 *
 * videos.update (setUnlisted) and videos.delete (deleteVideo) are NOT allowed by the youtube.upload scope (UNVERIFIED: believed to need
 * https://www.googleapis.com/auth/youtube or youtube.force-ssl; 50 quota units each, not counted by the insert ledger). Without that scope the
 * video simply stays private (safe) and the delete fails loudly; the owner removes it in YouTube Studio.
 *
 * Own OAuth: scope https://www.googleapis.com/auth/youtube.upload on the channel owner's refresh token, kept in the
 * `youtube_upload_oauth` secret. The executor puts it in ctx.credentials as youtube_client_id, youtube_client_secret,
 * youtube_refresh_token. The Ads refresh token is never used here and this one never calls the Ads API.
 *
 * A lost answer to the PUT is AdsError('unknown'): the video may exist. It is never retried here; the owner looks in
 * YouTube Studio. (The protocol has a resume query; not built. shortcut: upgrade when uploads get large or flaky.)
 */
import { AdsError, scrub } from '@frys/ads-core';
import type { BytesFetchFn, FetchResponse, UploadContext } from '@frys/ads-core';
import { YouTubeQuota } from './quota.js';

const PLATFORM = 'google_ads' as const;
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';
const VIDEOS_URL = 'https://www.googleapis.com/youtube/v3/videos';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export interface YouTubeUploadInput {
  title: string;
  description: string;
  bytes: Uint8Array;
  mime: string;
}

export class YouTubeUploader {
  private token?: { value: string; expiresAt: number };
  constructor(private readonly quota: YouTubeQuota = new YouTubeQuota()) {}

  private async accessToken(ctx: UploadContext): Promise<string> {
    const c = ctx.credentials;
    if (!c?.youtube_refresh_token || !c.youtube_client_id || !c.youtube_client_secret) {
      throw new AdsError('refused', 'the YouTube upload secret is missing (youtube_client_id, youtube_client_secret, youtube_refresh_token)', { platform: PLATFORM, code: 'no_youtube_credentials' });
    }
    const now = ctx.now().getTime();
    if (this.token && this.token.expiresAt - 60_000 > now) return this.token.value;
    const form = new URLSearchParams({ grant_type: 'refresh_token', client_id: c.youtube_client_id, client_secret: c.youtube_client_secret, refresh_token: c.youtube_refresh_token });
    let res: FetchResponse;
    try {
      res = await ctx.fetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(), signal: ctx.signal });
    } catch (e) {
      throw new AdsError('transient', `YouTube token request failed: ${scrub(e instanceof Error ? e.message : String(e))}`, { platform: PLATFORM });
    }
    let j: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { j = JSON.parse(await res.text()); } catch { /* keep {} */ }
    if (res.status >= 500) throw new AdsError('transient', `YouTube token endpoint ${res.status}`, { platform: PLATFORM, httpStatus: res.status });
    if (res.status !== 200 || typeof j.access_token !== 'string') throw new AdsError('auth', `YouTube refused the refresh token (${scrub(String(j.error ?? res.status))})`, { platform: PLATFORM, httpStatus: res.status, code: String(j.error ?? 'token_refused') });
    this.token = { value: j.access_token, expiresAt: now + (Number(j.expires_in) || 3600) * 1000 };
    return j.access_token;
  }

  /** Upload one video as PRIVATE and return its id. Counts one videos.insert against the daily quota. */
  async uploadPrivate(ctx: UploadContext, input: YouTubeUploadInput): Promise<string> {
    if (!(input.bytes.byteLength > 0)) throw new AdsError('refused', 'empty video file', { platform: PLATFORM, code: 'empty_file' });
    if (!/^video\//.test(input.mime)) throw new AdsError('refused', 'YouTube upload needs a video/* MIME type', { platform: PLATFORM, code: 'bad_mime' });
    const token = await this.accessToken(ctx);
    this.quota.charge(ctx.now());
    const auth = { authorization: `Bearer ${token}` };

    // 1. Start the session. Nothing exists on YouTube yet, so a failure here is safe to retry.
    let start: FetchResponse;
    try {
      start = await ctx.fetch(UPLOAD_URL, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(input.bytes.byteLength), 'x-upload-content-type': input.mime },
        body: JSON.stringify({ snippet: { title: input.title.slice(0, 100), description: input.description.slice(0, 5000), categoryId: '22' }, status: { privacyStatus: 'private', selfDeclaredMadeForKids: false } }),
        signal: ctx.signal,
      });
    } catch (e) {
      throw new AdsError('transient', `YouTube session request failed: ${scrub(e instanceof Error ? e.message : String(e))}`, { platform: PLATFORM });
    }
    const startText = await start.text();
    const session = start.headers.get('location');
    if (start.status !== 200 || !session) throw mapYouTubeError(start.status, startText, start.headers.get('retry-after'), false);
    if (!session.startsWith('https://www.googleapis.com/upload/youtube/')) throw new AdsError('permanent', 'YouTube answered with an upload address on an unexpected host', { platform: PLATFORM, code: 'bad_session_uri' });

    // 2. Send the bytes. A lost answer may mean the video exists: 'unknown'.
    const put: BytesFetchFn = ctx.fetchBytes;
    let done: FetchResponse;
    try {
      done = await put(session, { method: 'PUT', headers: { ...auth, 'content-type': input.mime }, body: input.bytes, signal: ctx.signal });
    } catch (e) {
      throw new AdsError('unknown', `YouTube upload may have landed (${scrub(e instanceof Error ? e.message : String(e))}); check YouTube Studio before retrying`, { platform: PLATFORM, code: 'network_after_send' });
    }
    const text = await done.text();
    if (done.status !== 200 && done.status !== 201) throw mapYouTubeError(done.status, text, done.headers.get('retry-after'), true);
    let id: unknown;
    try { id = JSON.parse(text)?.id; } catch { /* handled below */ }
    if (typeof id !== 'string' || !VIDEO_ID.test(id)) throw new AdsError('unknown', 'YouTube answered the upload without a usable video id', { platform: PLATFORM, code: 'no_video_id' });
    return id;
  }

  /** videos.update: private -> unlisted. Idempotent. Call only after the Google asset exists. */
  async setUnlisted(ctx: UploadContext, id: string): Promise<void> {
    this.checkId(id);
    const token = await this.accessToken(ctx);
    const res = await this.send(ctx, `${VIDEOS_URL}?part=status`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8' }, body: JSON.stringify({ id, status: { privacyStatus: 'unlisted', selfDeclaredMadeForKids: false } }) });
    if (res.status !== 200) throw mapYouTubeError(res.status, await res.text(), res.headers.get('retry-after'), false);
  }

  /** videos.delete: clean up a video whose asset was never made. 204 = gone; 404 counts as gone. */
  async deleteVideo(ctx: UploadContext, id: string): Promise<void> {
    this.checkId(id);
    const token = await this.accessToken(ctx);
    const res = await this.send(ctx, `${VIDEOS_URL}?id=${encodeURIComponent(id)}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
    if (res.status !== 204 && res.status !== 200 && res.status !== 404) throw mapYouTubeError(res.status, await res.text(), res.headers.get('retry-after'), false);
  }

  private checkId(id: string): void {
    if (!VIDEO_ID.test(id)) throw new AdsError('refused', 'not a YouTube video id', { platform: PLATFORM, code: 'bad_video_id' });
  }

  private async send(ctx: UploadContext, url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<FetchResponse> {
    try { return await ctx.fetch(url, { ...init, signal: ctx.signal }); } catch (e) {
      throw new AdsError('transient', `YouTube request failed: ${scrub(e instanceof Error ? e.message : String(e))}`, { platform: PLATFORM });
    }
  }
}

export function mapYouTubeError(status: number, body: string, retryAfter: string | null, afterSend: boolean): AdsError {
  let j: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  try { j = JSON.parse(body); } catch { /* keep {} */ }
  const reason = String(j?.error?.errors?.[0]?.reason ?? '');
  const msg = scrub(String(j?.error?.message ?? `YouTube ${status}`));
  const opts = { platform: PLATFORM, httpStatus: status, ...(reason ? { code: reason } : {}) };
  if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded' || status === 429) {
    const h = Number(retryAfter);
    return new AdsError('rate', `YouTube quota: ${msg}`, { ...opts, retryAfterS: Number.isFinite(h) && h > 0 ? h : 3600 });
  }
  if (status === 401 || status === 403) return new AdsError('auth', `YouTube ${status}: ${msg}`, opts);
  if (status >= 500) return new AdsError(afterSend ? 'unknown' : 'transient', `YouTube ${status}: ${msg}`, opts);
  return new AdsError('permanent', `YouTube ${status}: ${msg}`, opts);
}
