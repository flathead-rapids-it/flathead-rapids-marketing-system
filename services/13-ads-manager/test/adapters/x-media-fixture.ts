/**
 * X media upload (api.x.com v2) and the Ads media library / Tweet routes, shaped after docs.x.com (read 2026-12-24).
 * Wraps XFixture: every other path goes to it. Response bodies beyond the doc fields are guesses (UNVERIFIED).
 * Refuses a request without an OAuth 1.0a header. No network.
 */
import type { FetchFn, FetchResponse } from '@frys/ads-core';
import { ACCOUNT, XFixture } from './x-fixture';

export const MEDIA_HOST = 'api.x.com';

export interface MediaCall { method: string; host: string; path: string; query: Record<string, string>; body?: any } // eslint-disable-line @typescript-eslint/no-explicit-any
interface Upload { id: string; total: number; received: number; segments: number[]; finalized: boolean; media_type: string; category: string }
interface Lib { media_key: string; name: string; media_category: string; media_status: string; deleted: boolean; media_type: string }
interface Tw { id: string; id_str: string; text: string; name: string; nullcast: boolean; media_keys: string; query: Record<string, string> }

export class XMediaFixture {
  readonly ads = new XFixture();
  calls: MediaCall[] = [];
  uploads = new Map<string, Upload>();
  library: Lib[] = [];
  tweets: Tw[] = [];
  /** What finalize reports for processing, and what the library says after. */
  processing: 'none' | 'in_progress' | 'failed' = 'none';
  libraryStatus = 'TRANSCODE_COMPLETED';
  private seq = 8000;

  private reply(status: number, body: unknown, headers: Record<string, string> = {}): FetchResponse {
    return { status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => JSON.stringify(body) };
  }
  writes(): MediaCall[] { return this.calls.filter((c) => c.method !== 'GET'); }

  fetch: FetchFn = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    const query = Object.fromEntries(u.searchParams);
    const auth = init?.headers?.Authorization ?? '';
    const isMedia = u.host === MEDIA_HOST;
    const adsPath = u.pathname.replace(/^\/12\//, '');
    const m = new RegExp(`^accounts/${ACCOUNT}/(media_library|tweet|tweets)$`).exec(adsPath);
    if (!isMedia && !m) return this.ads.fetch(url, init);
    const call: MediaCall = { method, host: u.host, path: isMedia ? u.pathname.replace(/^\//, '') : adsPath, query, body: init?.body ? JSON.parse(init.body) : undefined };
    this.calls.push(call);
    if (!/^OAuth /.test(auth) || !/oauth_signature="[^"]+"/.test(auth)) return this.reply(401, { errors: [{ code: 'UNAUTHORIZED_ACCESS', message: 'no oauth' }] });
    if (isMedia) return this.media(call);
    return this.adsRoute(m![1], call);
  };

  private media(c: MediaCall): FetchResponse {
    if (c.method === 'POST' && c.path === '2/media/upload/initialize') {
      const b = c.body;
      if (b?.media_category !== 'amplify_video' || !(b?.total_bytes > 0)) return this.reply(400, { title: 'Invalid Request', detail: 'bad initialize' });
      const id = String(++this.seq);
      this.uploads.set(id, { id, total: b.total_bytes, received: 0, segments: [], finalized: false, media_type: b.media_type, category: b.media_category });
      return this.reply(200, { data: { id, media_key: `13_${id}`, expires_after_secs: 86400 } });
    }
    const a = /^2\/media\/upload\/(\d+)\/(append|finalize)$/.exec(c.path);
    const up = a ? this.uploads.get(a[1]) : undefined;
    if (!a || !up) return this.reply(404, { title: 'Not Found', detail: c.path });
    if (a[2] === 'append') {
      if (c.body?.segment_index !== up.segments.length) return this.reply(400, { title: 'Invalid Request', detail: 'segment_index out of order' });
      const raw = Buffer.from(String(c.body.media), 'base64').length;
      if (String(c.body.media).length > 4 * 1024 * 1024 + 8) return this.reply(413, { title: 'Too large' });
      up.segments.push(raw);
      up.received += raw;
      return this.reply(200, { data: { expires_at: 0 } });
    }
    if (up.received !== up.total) return this.reply(400, { title: 'Invalid Request', detail: 'bytes received do not match total_bytes' });
    up.finalized = true;
    return this.reply(200, { data: { id: up.id, media_key: `13_${up.id}`, size: up.total, ...(this.processing === 'none' ? {} : { processing_info: { state: this.processing, check_after_secs: 7 } }) } });
  }

  private adsRoute(res: string, c: MediaCall): FetchResponse {
    const q = c.query;
    if (res === 'media_library') {
      if (c.method === 'POST') {
        const up = this.uploads.get(q.media_key);
        if (!up?.finalized || !q.media_category) return this.reply(400, { errors: [{ code: 'INVALID_PARAMETER', message: 'media_key' }] });
        const row: Lib = { media_key: `13_${up.id}`, name: q.name, media_category: q.media_category, media_status: this.processing === 'none' ? this.libraryStatus : 'TRANSCODE_IN_PROGRESS', deleted: false, media_type: 'VIDEO' };
        this.library.push(row);
        return this.reply(201, { data: row });
      }
      return this.reply(200, { data: this.library.filter((l) => !q.q || l.name.toLowerCase().includes(q.q.toLowerCase())), next_cursor: null });
    }
    if (res === 'tweet') {
      const lib = this.library.find((l) => l.media_key === q.media_keys);
      if (!q.as_user_id || !lib) return this.reply(400, { errors: [{ code: 'INVALID_PARAMETER', message: 'as_user_id or media_keys' }] });
      if (q.nullcast !== 'true') return this.reply(400, { errors: [{ code: 'FIXTURE', message: 'fixture only makes nullcast Tweets' }] });
      const id = String(++this.seq);
      this.tweets.push({ id, id_str: id, text: q.text, name: q.name, nullcast: true, media_keys: q.media_keys, query: q });
      return this.reply(201, { data: { id, id_str: id, text: q.text, name: q.name } });
    }
    const rows = this.tweets.filter((t) => (!q.tweet_ids || q.tweet_ids.split(',').includes(t.id)) && (!q.name || t.name.toLowerCase().startsWith(q.name.toLowerCase())));
    return this.reply(200, { data: rows.map((t) => ({ id: t.id, id_str: t.id_str, text: t.text, name: t.name })), next_cursor: null });
  }
}
