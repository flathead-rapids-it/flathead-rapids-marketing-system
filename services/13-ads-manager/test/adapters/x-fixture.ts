/**
 * In-memory stand-in for the X Ads API (v12), SANDBOX-SHAPED: the endpoints, parameter names and response envelopes
 * follow docs.x.com. The location NAME formats, the NE behaviour on LOCATION and the batch error shapes are guesses
 * (UNVERIFIED); a real sandbox run replaces this file's assumptions with facts.
 * It refuses any host other than the expected one and any request without an OAuth 1.0a header, so a test that
 * passes also proves the adapter signs and picks the right base URL. No real network.
 */
import type { FetchFn, FetchResponse } from '@frys/ads-core';

export const ACCOUNT = '18ce54d4x5t';
export const SANDBOX_HOST = 'ads-api-sandbox.x.com';

export interface LoggedCall { method: string; host: string; path: string; query: Record<string, string>; auth: string; json?: unknown }
interface Row { [k: string]: any }
interface Fault { match: (c: LoggedCall) => boolean; status?: number; body?: unknown; headers?: Record<string, string>; networkError?: boolean; once?: boolean }

const LOCATIONS: Row[] = [
  { name: 'United States', country_code: 'US', location_type: 'COUNTRIES', targeting_value: 'loc_us' },
  { name: 'Montana, US', country_code: 'US', location_type: 'REGIONS', targeting_value: 'loc_mt' },
  { name: 'Idaho, US', country_code: 'US', location_type: 'REGIONS', targeting_value: 'loc_id' },
  { name: 'Kalispell, MT, USA', country_code: 'US', location_type: 'CITIES', targeting_value: 'loc_kalispell' },
  { name: 'Whitefish, MT, USA', country_code: 'US', location_type: 'CITIES', targeting_value: 'loc_whitefish' },
  { name: 'Columbia, MO, USA', country_code: 'US', location_type: 'CITIES', targeting_value: 'loc_columbia_mo' },
  { name: 'Columbia, SC, USA', country_code: 'US', location_type: 'CITIES', targeting_value: 'loc_columbia_sc' },
  { name: '59901, MT, USA', country_code: 'US', location_type: 'POSTAL_CODES', targeting_value: 'loc_59901' },
  { name: '59904, MT, USA', country_code: 'US', location_type: 'POSTAL_CODES', targeting_value: 'loc_59904' },
  { name: 'Missoula MT, US', country_code: 'US', location_type: 'METROS', targeting_value: 'loc_missoula' },
];
const LANGUAGES: Row[] = [
  { name: 'English', targeting_type: 'LANGUAGE', targeting_value: 'en' },
  { name: 'Spanish', targeting_type: 'LANGUAGE', targeting_value: 'es' },
];

export class XFixture {
  calls: LoggedCall[] = [];
  campaigns = new Map<string, Row>();
  lineItems = new Map<string, Row>();
  criteria = new Map<string, Row>();
  faults: Fault[] = [];
  /** Page size for list endpoints, to exercise next_cursor. */
  pageSize = 1000;
  /** When false, NE on LOCATION is stored as EQ (a platform that ignores the operator): readBack must catch it. */
  honorNe = true;
  private seq = 0;
  constructor(readonly host = SANDBOX_HOST, readonly account = ACCOUNT) {}

  private id(p: string): string { return `${p}${(++this.seq).toString(36)}`; }
  addActiveCampaign(name = 'made elsewhere'): string {
    const id = this.id('c');
    this.campaigns.set(id, { id, name, entity_status: 'ACTIVE', deleted: false });
    return id;
  }
  addFault(f: Fault): void { this.faults.push(f); }
  writes(): LoggedCall[] { return this.calls.filter((c) => c.method !== 'GET'); }

  fetch: FetchFn = async (url, init) => {
    const u = new URL(url);
    const query: Record<string, string> = {};
    u.searchParams.forEach((v, k) => { query[k] = v; });
    const call: LoggedCall = { method: init?.method ?? 'GET', host: u.host, path: u.pathname.replace(/^\/12\//, ''), query, auth: init?.headers?.Authorization ?? '', json: init?.body ? JSON.parse(init.body) : undefined };
    this.calls.push(call);
    if (u.host !== this.host) throw new Error(`fixture: unexpected host ${u.host}`);
    if (u.protocol !== 'https:') throw new Error('fixture: not https');
    if (!/^OAuth /.test(call.auth) || !/oauth_signature="[^"]+"/.test(call.auth) || !/oauth_signature_method="HMAC-SHA1"/.test(call.auth)) return this.reply(401, { errors: [{ code: 'UNAUTHORIZED_ACCESS', message: 'no oauth' }] });
    const fi = this.faults.findIndex((f) => f.match(call));
    if (fi >= 0) {
      const f = this.faults[fi];
      if (f.once !== false) this.faults.splice(fi, 1);
      if (f.networkError) throw new Error('socket hang up');
      return this.reply(f.status ?? 500, f.body ?? { errors: [{ code: 'INTERNAL', message: 'boom' }] }, f.headers);
    }
    return this.route(call);
  };

  private reply(status: number, body: unknown, headers: Record<string, string> = {}): FetchResponse {
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return { status, headers: { get: (n: string) => h[n.toLowerCase()] ?? null }, text: async () => JSON.stringify(body) };
  }

  private list(rows: Row[], call: LoggedCall): FetchResponse {
    const start = Number(call.query.cursor ?? 0);
    const page = rows.slice(start, start + this.pageSize);
    const next = start + this.pageSize < rows.length ? String(start + this.pageSize) : null;
    return this.reply(200, { data: page, next_cursor: next, request: { params: call.query } });
  }

  private route(c: LoggedCall): FetchResponse {
    const p = c.path.split('/');
    if (c.method === 'GET' && c.path === 'targeting_criteria/locations') {
      const q = (c.query.q ?? '').toLowerCase();
      return this.list(LOCATIONS.filter((l) => (!c.query.location_type || l.location_type === c.query.location_type) && (!c.query.country_code || l.country_code === c.query.country_code) && (!q || l.name.toLowerCase().includes(q))), c);
    }
    if (c.method === 'GET' && c.path === 'targeting_criteria/languages') return this.list(LANGUAGES, c);
    const batch = p[0] === 'batch';
    const rest = batch ? p.slice(1) : p;
    if (rest[0] !== 'accounts' || rest[1] !== this.account) return this.reply(404, { errors: [{ code: 'NOT_FOUND', message: 'account' }] });
    const res = rest[2];
    const rid = rest[3];
    if (batch && res === 'targeting_criteria' && c.method === 'POST') return this.batch(c);
    const store = res === 'campaigns' ? this.campaigns : res === 'line_items' ? this.lineItems : undefined;
    if (store) {
      if (c.method === 'GET' && !rid) {
        const csv = (s?: string) => (s ? new Set(s.split(',')) : undefined);
        const byCampaign = csv(c.query.campaign_ids);
        const byLine = csv(c.query.line_item_ids);
        const rows = [...store.values()].filter((r) => !r.deleted
          && (res === 'campaigns' ? (!byCampaign || byCampaign.has(r.id)) && (c.query.with_draft === 'true' || r.entity_status !== 'DRAFT')
            : (!byCampaign || byCampaign.has(r.campaign_id)) && (!byLine || byLine.has(r.id))));
        return this.list(rows, c);
      }
      if (c.method === 'GET' && rid) { const r = store.get(rid); return r ? this.reply(200, { data: r }) : this.reply(404, { errors: [{ code: 'NOT_FOUND', message: res }] }); }
      if (c.method === 'POST' && !rid) {
        const q = c.query;
        if (!q.name) return this.reply(400, { errors: [{ code: 'MISSING_PARAMETER', message: 'name' }] });
        const row: Row = { id: this.id(res === 'campaigns' ? 'c' : 'l'), name: q.name, entity_status: q.entity_status ?? 'ACTIVE', deleted: false, ...(res === 'line_items' ? { campaign_id: q.campaign_id, objective: q.objective, placements: q.placements } : { funding_instrument_id: q.funding_instrument_id, daily_budget_amount_local_micro: Number(q.daily_budget_amount_local_micro ?? 0) || null, total_budget_amount_local_micro: Number(q.total_budget_amount_local_micro ?? 0) || null }) };
        store.set(row.id, row);
        return this.reply(201, { data: row });
      }
      if (c.method === 'PUT' && rid) {
        const r = store.get(rid);
        if (!r) return this.reply(404, { errors: [{ code: 'NOT_FOUND', message: res }] });
        if (c.query.entity_status) r.entity_status = c.query.entity_status;
        return this.reply(200, { data: r });
      }
    }
    if (res === 'targeting_criteria' && c.method === 'GET') {
      const want = new Set((c.query.line_item_ids ?? '').split(','));
      return this.list([...this.criteria.values()].filter((r) => want.has(r.line_item_id) && !r.deleted), c);
    }
    return this.reply(404, { errors: [{ code: 'NOT_FOUND', message: c.path }] });
  }

  private batch(c: LoggedCall): FetchResponse {
    const items = c.json as Array<{ operation_type: string; params: Row }>;
    if (!Array.isArray(items) || items.length > 500) return this.reply(400, { errors: [{ code: 'BATCH', message: 'bad batch' }] });
    // All or nothing: check first, then apply.
    const errs: unknown[] = items.map((it) => {
      if (it.operation_type === 'Delete') return this.criteria.has(it.params.targeting_criterion_id) ? null : { code: 'NOT_FOUND', message: 'criterion' };
      if (!this.lineItems.has(it.params.line_item_id)) return { code: 'NOT_FOUND', message: 'line item' };
      return it.params.targeting_type && it.params.targeting_value ? null : { code: 'MISSING_PARAMETER', message: 'targeting' };
    });
    if (errs.some(Boolean)) return this.reply(200, { data: [], operation_errors: errs });
    const data = items.map((it) => {
      if (it.operation_type === 'Delete') { const r = this.criteria.get(it.params.targeting_criterion_id)!; r.deleted = true; return r; }
      const op = it.params.operator_type === 'NE' && !this.honorNe ? 'EQ' : (it.params.operator_type ?? 'EQ');
      const loc = LOCATIONS.find((l) => l.targeting_value === it.params.targeting_value);
      const row: Row = { id: this.id('t'), line_item_id: it.params.line_item_id, targeting_type: it.params.targeting_type, targeting_value: it.params.targeting_value, operator_type: op, name: loc?.name ?? it.params.targeting_value, deleted: false, ...(loc ? { location_type: loc.location_type } : {}) };
      this.criteria.set(row.id, row);
      return row;
    });
    return this.reply(200, { data, operation_errors: null });
  }
}
