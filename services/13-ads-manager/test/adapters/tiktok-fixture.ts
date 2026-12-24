/**
 * In-memory stand-in for the TikTok Business API (v1.3). The SHAPES are GUESSES (UNVERIFIED): the TikTok doc pages could
 * not be read, so paths, field names, enums and error codes follow the adapter's own assumptions (see ads-tiktok-handover.md).
 * A passing test proves the adapter is consistent with this file, not that TikTok behaves this way.
 * It refuses any other host, any request without the Access-Token header, and it dedupes creates by request_id like the
 * real Smart+ endpoints are meant to. No real network.
 */
import type { FetchFn, FetchResponse } from '@frys/ads-core';

export const ADVERTISER = '7000000000000000001';
export const TOKEN = 'tt_test_ACCESS_TOKEN_0001';
export const HOST = 'business-api.tiktok.com';

export interface LoggedCall { method: string; host: string; path: string; query: Record<string, any>; headers: Record<string, string>; json?: any; bytes?: number } // eslint-disable-line @typescript-eslint/no-explicit-any
interface Row { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any
interface Fault { match: (c: LoggedCall) => boolean; status?: number; body?: unknown; headers?: Record<string, string>; networkError?: boolean; once?: boolean }

const REGIONS: Row[] = [
  { location_id: '6252001', name: 'United States', level: 'COUNTRY', region_code: 'US' },
  { location_id: '5667009', name: 'Montana', level: 'PROVINCE_STATE', parent_id: '6252001' },
  { location_id: '5596512', name: 'Idaho', level: 'PROVINCE_STATE', parent_id: '6252001' },
  { location_id: '2077456', name: 'Australia', level: 'COUNTRY', region_code: 'AU' },
  { location_id: '9999991', name: 'Idaho', level: 'PROVINCE_STATE', parent_id: '2077456' }, // same name, other country
];
const ZIPS: Row[] = [
  { geo_id: 'zip_59901', name: '59901', geo_type: 'ZIP_CODE' },
  { geo_id: 'zip_59904', name: '59904', geo_type: 'ZIP_CODE' },
  { geo_id: 'zip_59902a', name: '59902', geo_type: 'ZIP_CODE' },
  { geo_id: 'zip_59902b', name: '59902', geo_type: 'ZIP_CODE' }, // ambiguous on purpose
];

export class TikTokFixture {
  calls: LoggedCall[] = [];
  campaigns = new Map<string, Row>();
  adgroups = new Map<string, Row>();
  videos = new Map<string, Row>();
  faults: Fault[] = [];
  pageSize = 1000;
  private seq = 0;
  private byRequest = new Map<string, string>();
  constructor(readonly token = TOKEN, readonly advertiser = ADVERTISER) {}

  private id(): string { return String(7_100_000_000_000_000_000n + BigInt(++this.seq)); }
  addActiveCampaign(name = 'made elsewhere'): string {
    const id = this.id();
    this.campaigns.set(id, { campaign_id: id, campaign_name: name, operation_status: 'ENABLE' });
    return id;
  }
  addFault(f: Fault): void { this.faults.push(f); }
  writes(): LoggedCall[] { return this.calls.filter((c) => c.method !== 'GET'); }

  private reply(status: number, body: unknown, headers: Record<string, string> = {}): FetchResponse {
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return { status, headers: { get: (n: string) => h[n.toLowerCase()] ?? null }, text: async () => JSON.stringify(body) };
  }
  private ok(data: unknown): FetchResponse { return this.reply(200, { code: 0, message: 'OK', request_id: 'req', data }); }
  private err(code: number, message: string): FetchResponse { return this.reply(200, { code, message, request_id: 'req' }); }

  fetch: FetchFn = async (url, init) => this.handle(url, init?.method ?? 'GET', init?.headers ?? {}, init?.body ? JSON.parse(init.body) : undefined);

  /** Binary upload: the multipart body is read as text just enough to find the fields. */
  fetchBytes = async (url: string, init: { method: string; headers?: Record<string, string>; body: Uint8Array }): Promise<FetchResponse> => {
    const text = Buffer.from(init.body).toString('latin1');
    const field = (n: string) => new RegExp(`name="${n}"\\r\\n\\r\\n([^\\r]*)\\r\\n`).exec(text)?.[1];
    const json = { advertiser_id: field('advertiser_id'), upload_type: field('upload_type'), video_signature: field('video_signature'), file_name: field('file_name'), has_file: /name="video_file"; filename="/.test(text) };
    return this.handle(url, init.method, init.headers ?? {}, json, init.body.byteLength, /^multipart\/form-data; boundary=\S+$/.test(init.headers?.['Content-Type'] ?? ''));
  };

  private handle(url: string, method: string, headers: Record<string, string>, json: any, bytes?: number, multipartOk = true): FetchResponse { // eslint-disable-line @typescript-eslint/no-explicit-any
    const u = new URL(url);
    const query: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
    u.searchParams.forEach((v, k) => { try { query[k] = /^[[{]/.test(v) ? JSON.parse(v) : v; } catch { query[k] = v; } }); // only arrays and objects are JSON text
    const call: LoggedCall = { method, host: u.host, path: u.pathname.replace(/^\/open_api\/v1\.3\//, ''), query, headers, json, bytes };
    this.calls.push(call);
    if (u.host !== HOST) throw new Error(`fixture: unexpected host ${u.host}`);
    if (u.protocol !== 'https:' || !u.pathname.startsWith('/open_api/v1.3/')) throw new Error('fixture: not https or wrong root');
    if (headers['Access-Token'] !== this.token) return this.err(40105, 'Access token is invalid or expired');
    const fi = this.faults.findIndex((f) => f.match(call));
    if (fi >= 0) {
      const f = this.faults[fi];
      if (f.once !== false) this.faults.splice(fi, 1);
      if (f.networkError) throw new Error('socket hang up');
      return this.reply(f.status ?? 500, f.body ?? { code: 50000, message: 'boom' }, f.headers);
    }
    const adv = method === 'GET' ? String(query.advertiser_id) : String(json?.advertiser_id);
    if (adv !== this.advertiser && !call.path.startsWith('tool/')) return this.err(40002, 'advertiser_id is wrong');
    if (bytes !== undefined && !multipartOk) return this.err(40002, 'not multipart');
    return this.route(call);
  }

  private page(rows: Row[], c: LoggedCall): FetchResponse {
    const page = Number(c.query.page ?? 1);
    const size = Math.min(Number(c.query.page_size ?? this.pageSize), this.pageSize);
    return this.ok({ list: rows.slice((page - 1) * size, page * size), page_info: { page, page_size: size, total_number: rows.length, total_page: Math.max(1, Math.ceil(rows.length / size)) } });
  }

  private route(c: LoggedCall): FetchResponse {
    const f = c.query.filtering ?? {};
    const b = c.json ?? {};
    switch (`${c.method} ${c.path}`) {
      case 'GET tool/region/': return this.ok({ region_info: REGIONS });
      case 'GET tool/targeting/search/': return this.ok({ location_list: ZIPS.filter((z) => z.name.includes(String(c.query.keywords ?? ''))) });
      case 'GET campaign/get/': return this.page([...this.campaigns.values()].filter((r) => r.operation_status !== 'DELETE' && (!f.campaign_ids || f.campaign_ids.includes(r.campaign_id))), c);
      case 'GET smart_plus/adgroup/get/': return this.page([...this.adgroups.values()].filter((r) => r.operation_status !== 'DELETE' && (!f.campaign_ids || f.campaign_ids.includes(r.campaign_id)) && (!f.adgroup_ids || f.adgroup_ids.includes(r.adgroup_id))), c);
      case 'POST smart_plus/campaign/create/': {
        if (!b.request_id || !b.campaign_name || !b.objective_type) return this.err(40002, 'missing parameter');
        if (this.byRequest.has(`c${b.request_id}`)) return this.ok({ campaign_id: this.byRequest.get(`c${b.request_id}`) });
        const id = this.id();
        this.campaigns.set(id, { campaign_id: id, campaign_name: b.campaign_name, objective_type: b.objective_type, operation_status: b.operation_status ?? 'ENABLE', budget_mode: b.budget_mode });
        this.byRequest.set(`c${b.request_id}`, id);
        return this.ok({ campaign_id: id });
      }
      case 'POST smart_plus/adgroup/create/': {
        if (!b.request_id || !b.adgroup_name || !this.campaigns.has(String(b.campaign_id))) return this.err(40002, 'missing parameter or unknown campaign');
        if (this.byRequest.has(`g${b.request_id}`)) return this.ok({ adgroup_id: this.byRequest.get(`g${b.request_id}`) });
        const id = this.id();
        this.adgroups.set(id, { adgroup_id: id, adgroup_name: b.adgroup_name, campaign_id: String(b.campaign_id), operation_status: b.operation_status ?? 'ENABLE', budget_mode: b.budget_mode, budget: b.budget, targeting_spec: { location_ids: b.targeting_spec?.location_ids ?? [] }, placements: b.placements, schedule_start_time: b.schedule_start_time, schedule_end_time: b.schedule_end_time });
        this.byRequest.set(`g${b.request_id}`, id);
        return this.ok({ adgroup_id: id });
      }
      case 'POST smart_plus/adgroup/update/': {
        const g = this.adgroups.get(String(b.adgroup_id));
        if (!g) return this.err(40002, 'unknown ad group');
        if (b.targeting_spec) g.targeting_spec = { location_ids: b.targeting_spec.location_ids };
        return this.ok({});
      }
      case 'POST campaign/status/update/': return this.status(this.campaigns, b.campaign_ids, b.operation_status);
      case 'POST smart_plus/adgroup/status/update/': return this.status(this.adgroups, b.adgroup_ids, b.operation_status);
      case 'GET file/video/ad/search/': return this.page([...this.videos.values()], c);
      case 'POST file/video/ad/upload/': {
        if (b.upload_type !== 'UPLOAD_BY_FILE' || !b.video_signature || !b.file_name || !b.has_file) return this.err(40002, 'bad upload');
        const id = `v_${this.id()}`;
        this.videos.set(id, { video_id: id, file_name: b.file_name, size: c.bytes });
        return this.ok([{ video_id: id, file_name: b.file_name }]);
      }
      case 'GET file/video/ad/info/': return this.ok({ list: (c.query.video_ids as string[]).map((i) => this.videos.get(i)).filter(Boolean) });
      default: return this.reply(404, { code: 40001, message: `no route ${c.path}` });
    }
  }

  private status(store: Map<string, Row>, ids: string[] | undefined, st: string): FetchResponse {
    if (!Array.isArray(ids) || !['ENABLE', 'DISABLE', 'DELETE'].includes(st)) return this.err(40002, 'bad status update');
    if (ids.some((i) => !store.has(String(i)))) return this.err(40002, 'unknown id');
    for (const i of ids) store.get(String(i))!.operation_status = st;
    return this.ok({});
  }
}
