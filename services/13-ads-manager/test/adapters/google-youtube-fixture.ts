/**
 * YouTube resumable upload (www.googleapis.com/upload/youtube/v3/videos), shaped after the resumable protocol guide
 * (read 2026-12-24): POST -> 200 + Location, PUT bytes -> 201 + video resource. Wraps GoogleFixture: every other URL goes to it.
 * The real private-only behaviour of unverified projects is NOT modelled; `forcePrivate` lets a test see what the adapter would do
 * if it happened (it does not look: privacy is never read back here).
 */
import type { BytesFetchFn, FetchFn, FetchResponse } from '@frys/ads-core';
import { GoogleFixture } from './google-fixture';

export interface YtSession { uri: string; resource: any; length: number; type: string; token: string } // eslint-disable-line @typescript-eslint/no-explicit-any
export interface YtVideo { id: string; title: string; privacyStatus: string; bytes: number }

const reply = (status: number, body: unknown, headers: Record<string, string> = {}): FetchResponse => ({ status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => JSON.stringify(body) });

export class YouTubeFixture {
  readonly google = new GoogleFixture();
  starts: Array<{ headers: Record<string, string>; body: any }> = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  puts: Array<{ uri: string; headers: Record<string, string>; bytes: number }> = [];
  sessions = new Map<string, YtSession>();
  videos: YtVideo[] = [];
  /** Next answers to force: 'quota' on the session start, 'drop' to lose the PUT answer after the video is made. */
  next?: 'quota' | 'drop' | 'put500';
  private seq = 0;

  /** videos.update and videos.delete calls, in order. `manage` can be forced to fail ('forbidden' = the scope does not allow it). */
  manageCalls: Array<{ method: string; id: string; privacyStatus?: string }> = [];
  manage?: 'forbidden';

  fetch: FetchFn = async (url, init) => {
    if (url.startsWith('https://www.googleapis.com/youtube/v3/videos')) {
      const u = new URL(url);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      const id = String(init?.method === 'DELETE' ? u.searchParams.get('id') : body?.id);
      this.manageCalls.push({ method: String(init?.method), id, privacyStatus: body?.status?.privacyStatus });
      if (this.manage === 'forbidden') return reply(403, { error: { code: 403, message: 'insufficient scope', errors: [{ reason: 'forbidden' }] } });
      const v = this.videos.find((x) => x.id === id);
      if (!v) return reply(404, { error: { code: 404, message: 'not found' } });
      if (init?.method === 'DELETE') { this.videos = this.videos.filter((x) => x.id !== id); return reply(204, {}); }
      v.privacyStatus = body.status.privacyStatus;
      return reply(200, { id, status: { privacyStatus: v.privacyStatus } });
    }
    if (!url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')) return this.google.fetch(url, init);
    const headers = Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = init?.body ? JSON.parse(init.body) : undefined;
    this.starts.push({ headers, body });
    if (!/^Bearer tok-/.test(headers.authorization ?? '')) return reply(401, { error: { code: 401, message: 'no token' } });
    if (this.next === 'quota') { this.next = undefined; return reply(403, { error: { code: 403, message: 'The request cannot be completed because you have exceeded your quota.', errors: [{ reason: 'quotaExceeded' }] } }); }
    const id = `s${++this.seq}`;
    const uri = `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=${id}&part=snippet,status`;
    this.sessions.set(uri, { uri, resource: body, length: Number(headers['x-upload-content-length']), type: headers['x-upload-content-type'], token: headers.authorization });
    return reply(200, {}, { location: uri });
  };

  fetchBytes: BytesFetchFn = async (uri, init) => {
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    this.puts.push({ uri, headers, bytes: init.body.byteLength });
    const s = this.sessions.get(uri);
    if (!s || init.method !== 'PUT') return reply(404, { error: { code: 404, message: 'no such session' } });
    if (init.body.byteLength !== s.length) return reply(400, { error: { code: 400, message: 'length mismatch' } });
    const n = this.next;
    this.next = undefined;
    if (n === 'put500') return reply(503, { error: { code: 503, message: 'backend error' } });
    const v: YtVideo = { id: `vid${String(++this.seq).padStart(8, '0')}`.slice(0, 11), title: s.resource?.snippet?.title, privacyStatus: s.resource?.status?.privacyStatus, bytes: init.body.byteLength };
    this.videos.push(v);
    if (n === 'drop') throw new Error('socket hang up');
    return reply(201, { id: v.id, snippet: { title: v.title }, status: { privacyStatus: v.privacyStatus } });
  };
}
