/**
 * In-memory stand-in for Login with Amazon and the Amazon Ads API (DSP), SHAPED like the OpenAPI specs read 2026-12-24:
 * endpoint paths, header names, 207 multi-status envelopes, state INACTIVE on create, PATCH to activate.
 * The place NAME formats, the textQuery behaviour, the radius answer and what a negative LOCATION target does are GUESSES (UNVERIFIED).
 * It refuses any host other than the expected ones, any call without the headers the spec requires, and any create that tries to set
 * state ACTIVE, so a passing test also proves the adapter's headers, hosts and "never activate on create" rule. No real network.
 */
import type { AdsAdapter, FetchFn, FetchResponse } from '@frys/ads-core';

export const ACCOUNT = '4456789012345';
export const API_HOST_NA = 'advertising-api.amazon.com';
export const TOKEN_HOST_NA = 'api.amazon.com';

export const SECRETS = {
  client_id: 'amzn1.application-oa2-client.test0001',
  client_secret: 'cs_SECRET_value_0002',
  refresh_token: 'Atzr|SECRET_refresh_0003',
  profile_id: '3300110022',
  advertiser_id: 'ADV-9001',
  advertised_product_category_id: 'cat-77',
  base_bid: '3.5',
};

/** The testkit contexts carry no credentials; give every context the fake ones, like the executor would. */
export function withCreds<T extends AdsAdapter>(a: T, creds: Record<string, string> = SECRETS): T {
  return new Proxy(a, {
    get(t, p) {
      const v = (t as any)[p];
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => v.apply(t, args.map((x) => (x && typeof x === 'object' && 'fetch' in x && 'now' in x ? { ...(x as object), credentials: creds } : x)));
    },
  });
}

export interface LoggedCall { method: string; host: string; path: string; query: Record<string, string>; headers: Record<string, string>; body?: any; form?: Record<string, string> }
type Row = Record<string, any>;
interface Fault { match: (c: LoggedCall) => boolean; status?: number; body?: unknown; headers?: Record<string, string>; networkError?: boolean; once?: boolean }

const GEO: AmazonGeoRow[] = [
  { id: 'g_us', name: 'US', category: 'COUNTRY' },
  { id: 'g_mt', name: 'Montana, US', category: 'STATE' },
  { id: 'g_id', name: 'Idaho, US', category: 'STATE' },
  { id: 'g_kal', name: 'Kalispell, MT, US', category: 'CITY' },
  { id: 'g_wf', name: 'Whitefish, MT, US', category: 'CITY' },
  { id: 'g_col_mo', name: 'Columbia, MO, US', category: 'CITY' },
  { id: 'g_col_sc', name: 'Columbia, SC, US', category: 'CITY' },
  { id: 'g_59901', name: '59901, MT, US', category: 'POSTAL_CODE' },
  { id: 'g_59904', name: '59904, MT, US', category: 'POSTAL_CODE' },
  { id: 'g_msla', name: 'Missoula DMA', category: 'DMA' },
];
interface AmazonGeoRow { id: string; name: string; category: string }

export class AmazonFixture {
  calls: LoggedCall[] = [];
  campaigns = new Map<string, Row>();
  adGroups = new Map<string, Row>();
  targets = new Map<string, Row>();
  radii = new Map<string, Row>();
  faults: Fault[] = [];
  tokensIssued = 0;
  /** The access token currently valid. A call with another token gets 401. */
  validToken = '';
  /** When false, `negative` is stored as false (a platform that ignores it): readBack must catch it. */
  honorNegative = true;
  /** Page size for list endpoints, to exercise nextToken. */
  pageSize = 100;
  private seq = 100;
  private tokenSeq = 0;
  constructor(readonly host = API_HOST_NA, readonly account = ACCOUNT) {}

  private id(): string { return String(++this.seq) + '0000000000'.slice(0, 6); }
  addActiveCampaign(name = 'made elsewhere'): string {
    const campaignId = this.id();
    this.campaigns.set(campaignId, { campaignId, name, state: 'ACTIVE', advertiserId: 'X' });
    return campaignId;
  }
  addActiveAdGroup(campaignId: string, name = 'ad group elsewhere'): string {
    const adGroupId = this.id();
    this.adGroups.set(adGroupId, { adGroupId, campaignId, name, state: 'ACTIVE' });
    return adGroupId;
  }
  addFault(f: Fault): void { this.faults.push(f); }
  writes(): LoggedCall[] { return this.calls.filter((c) => c.method !== 'GET' && !/\/list$/.test(c.path) && c.host !== TOKEN_HOST_NA); }
  /** Force the next access token to be rejected by the API (revoked early). */
  revokeToken(): void { this.validToken = ''; }

  fetch: FetchFn = async (url, init) => {
    const u = new URL(url);
    const query: Record<string, string> = {};
    u.searchParams.forEach((v, k) => { query[k] = v; });
    const isForm = String(init?.headers?.['Content-Type'] ?? '').startsWith('application/x-www-form-urlencoded');
    const call: LoggedCall = {
      method: init?.method ?? 'GET', host: u.host, path: u.pathname, query, headers: { ...(init?.headers ?? {}) },
      ...(init?.body && !isForm ? { body: JSON.parse(init.body) } : {}),
      ...(init?.body && isForm ? { form: Object.fromEntries(new URLSearchParams(init.body)) } : {}),
    };
    this.calls.push(call);
    if (u.protocol !== 'https:') throw new Error('fixture: not https');
    const fi = this.faults.findIndex((f) => f.match(call));
    if (fi >= 0) {
      const f = this.faults[fi];
      if (f.once !== false) this.faults.splice(fi, 1);
      if (f.networkError) throw new Error('socket hang up');
      return this.reply(f.status ?? 500, f.body ?? { message: 'boom' }, f.headers);
    }
    if (u.host === TOKEN_HOST_NA) return this.token(call);
    if (u.host !== this.host) throw new Error(`fixture: unexpected host ${u.host}`);
    return this.route(call);
  };

  private reply(status: number, body: unknown, headers: Record<string, string> = {}): FetchResponse {
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return { status, headers: { get: (n: string) => h[n.toLowerCase()] ?? null }, text: async () => JSON.stringify(body) };
  }

  private token(c: LoggedCall): FetchResponse {
    const f = c.form ?? {};
    if (c.method !== 'POST' || c.path !== '/auth/o2/token') return this.reply(404, { error: 'not_found' });
    if (f.grant_type !== 'refresh_token' || f.client_id !== SECRETS.client_id || f.client_secret !== SECRETS.client_secret) return this.reply(401, { error: 'invalid_client', error_description: 'Client authentication failed' });
    if (f.refresh_token !== SECRETS.refresh_token) return this.reply(400, { error: 'invalid_grant', error_description: 'Invalid refresh token ' + f.refresh_token });
    this.tokensIssued++;
    this.validToken = `Atza|token_${++this.tokenSeq}_abcdefghijklmnop`;
    return this.reply(200, { access_token: this.validToken, token_type: 'bearer', expires_in: 3600, refresh_token: f.refresh_token });
  }

  private list(items: Row[], key: string, call: LoggedCall, tokenIn?: string): FetchResponse {
    const start = Number(tokenIn ?? 0);
    const next = start + this.pageSize < items.length ? String(start + this.pageSize) : undefined;
    return this.reply(200, { requestId: 'r1', [key]: items.slice(start, start + this.pageSize), ...(next ? { nextToken: next } : {}) });
  }

  private multi(success: Row[], error: Row[] = []): FetchResponse {
    return this.reply(207, { requestId: 'r1', ...(success.length ? { success } : {}), ...(error.length ? { error } : {}) });
  }

  private route(c: LoggedCall): FetchResponse {
    const h = c.headers;
    const v1 = c.path.startsWith('/adsApi/v1/');
    if (h.Authorization !== `Bearer ${this.validToken}` || !this.validToken) return this.reply(401, { message: 'Unauthorized' });
    if (v1) { if (h['Amazon-Ads-ClientId'] !== SECRETS.client_id) return this.reply(400, { message: 'missing Amazon-Ads-ClientId' }); }
    else {
      if (h['Amazon-Advertising-API-ClientId'] !== SECRETS.client_id) return this.reply(400, { message: 'missing Amazon-Advertising-API-ClientId' });
      if (h['Amazon-Advertising-API-Scope'] !== SECRETS.profile_id) return this.reply(400, { message: 'missing Amazon-Advertising-API-Scope' });
    }
    if (h['Amazon-Ads-AccountId'] !== this.account) return this.reply(403, { message: 'account not visible' });

    const p = c.path;
    if (c.method === 'GET' && p === '/dsp/geoLocations') {
      const q = (c.query.textQuery ?? '').toLowerCase();
      if (!q) return this.reply(400, { message: 'geoLocationIdFilter or textQuery required' });
      return this.list(GEO.filter((g) => g.name.toLowerCase().includes(q)), 'geoLocations', c, c.query.nextToken);
    }
    if (c.method === 'POST' && p === '/adsApi/v1/create/geoLocations') {
      const items = c.body?.geoLocations as Row[] | undefined;
      if (!Array.isArray(items) || !items.length || items.length > 100) return this.reply(400, { message: 'bad batch' });
      const success: Row[] = [];
      const error: Row[] = [];
      items.forEach((it, index) => {
        const r = it?.location?.radiusLocation;
        const miles = r?.units === 'MILES' ? r.pointOfInterestRadius : undefined;
        if (!r || !r.coordinates || !(miles >= 2 && miles <= 100)) { error.push({ index, errors: [{ code: 'FIELD_VALUE_IS_OUT_OF_RANGE', message: 'radius must be 2 to 100 miles' }] }); return; }
        const geoLocationId = `rad_${this.id()}`;
        this.radii.set(geoLocationId, r);
        success.push({ index, geoLocation: { geoLocationId, location: { radiusLocation: r } } });
      });
      return this.multi(success, error);
    }
    if (c.method !== 'POST' && c.method !== 'PATCH') return this.reply(404, { message: p });

    if (p === '/dsp/v1/campaigns/list') {
      const f = c.body?.campaignIdFilter as string[] | undefined;
      return this.list([...this.campaigns.values()].filter((r) => !f || f.includes(r.campaignId)), 'campaigns', c, c.body?.nextToken);
    }
    if (p === '/dsp/v1/adGroups/list') {
      const f = c.body?.adGroupIdFilter as string[] | undefined;
      const cf = c.body?.campaignIdFilter as string[] | undefined;
      return this.list([...this.adGroups.values()].filter((r) => (!f || f.includes(r.adGroupId)) && (!cf || cf.includes(r.campaignId))), 'adGroups', c, c.body?.nextToken);
    }
    if (p === '/dsp/v1/campaigns' && c.method === 'POST') return this.write(c, 'campaigns', this.campaigns, 'campaignId', true);
    if (p === '/dsp/v1/campaigns' && c.method === 'PATCH') return this.write(c, 'campaigns', this.campaigns, 'campaignId', false);
    if (p === '/dsp/v1/adGroups' && c.method === 'POST') return this.write(c, 'adGroups', this.adGroups, 'adGroupId', true);
    if (p === '/dsp/v1/adGroups' && c.method === 'PATCH') return this.write(c, 'adGroups', this.adGroups, 'adGroupId', false);
    if (p === '/dsp/v1/targets/list') {
      const f = c.body?.filters ?? {};
      const items = [...this.targets.values()].filter((t) => (!f.adGroupIdFilter || f.adGroupIdFilter.includes(t.adGroupId)) && (!f.targetTypeFilter || f.targetTypeFilter.includes('LOCATION')));
      return this.list(items, 'targets', c, c.body?.nextToken);
    }
    if (p === '/dsp/v1/targets' && c.method === 'POST') {
      const items = c.body?.targets as Row[] | undefined;
      if (!Array.isArray(items) || !items.length || items.length > 1000) return this.reply(400, { message: 'bad batch' });
      const success: Row[] = [];
      const error: Row[] = [];
      items.forEach((t, index) => {
        const loc = t?.targetDetails?.locationTarget;
        if (!this.adGroups.has(t?.adGroupId)) return void error.push({ index, message: 'ad group not found', errors: [{ errorCode: 'NOT_FOUND', errorMessage: 'ad group' }] });
        if (t.adProduct !== 'AMAZON_DSP' || t.state !== 'ENABLED' || typeof t.negative !== 'boolean' || loc?.targetType !== 'LOCATION' || !loc?.geoLocation) return void error.push({ index, errors: [{ errorCode: 'INVALID', errorMessage: 'bad target' }] });
        const known = GEO.some((g) => g.id === loc.geoLocation) || this.radii.has(loc.geoLocation);
        if (!known) return void error.push({ index, errors: [{ errorCode: 'NOT_FOUND', errorMessage: 'geoLocation' }] });
        const targetId = this.id();
        this.targets.set(targetId, { targetId, adGroupId: t.adGroupId, adProduct: 'AMAZON_DSP', state: 'ENABLED', negative: this.honorNegative ? t.negative : false, targetDetails: { locationTarget: { geoLocation: loc.geoLocation, targetType: 'LOCATION' } } });
        success.push({ index, targetId });
      });
      return this.multi(success, error);
    }
    if (p === '/dsp/v1/targets/delete' && c.method === 'POST') {
      const ids = c.body?.targetIds as string[] | undefined;
      if (!Array.isArray(ids)) return this.reply(400, { message: 'bad body' });
      const success: Row[] = [];
      const error: Row[] = [];
      ids.forEach((targetId, index) => (this.targets.delete(targetId) ? success.push({ index, targetId }) : error.push({ index, targetId, errors: [{ errorCode: 'NOT_FOUND', errorMessage: 'target' }] })));
      return this.multi(success, error);
    }
    return this.reply(404, { message: p });
  }

  /** POST creates (state forced INACTIVE; a body with state ACTIVE is a 400), PATCH updates. maxItems: campaigns 5 on both, adGroups 20 on PATCH. */
  private write(c: LoggedCall, key: 'campaigns' | 'adGroups', store: Map<string, Row>, idKey: string, create: boolean): FetchResponse {
    const items = c.body?.[key] as Row[] | undefined;
    const max = key === 'campaigns' ? 5 : create ? 5 : 20;
    if (!Array.isArray(items) || !items.length || items.length > max) return this.reply(400, { errors: [{ message: 'bad batch size' }] });
    const success: Row[] = [];
    const error: Row[] = [];
    items.forEach((it, index) => {
      if (create) {
        if (it.state !== undefined) return void error.push({ index, statusCode: 400, subErrors: [{ errorCode: 'READ_ONLY', errorMessage: 'state cannot be set on create' }] });
        const need = key === 'campaigns' ? ['advertiserId', 'flights', 'frequencies', 'name', 'optimization'] : ['advertisedProductCategoryIds', 'bid', 'campaignId', 'creativeRotationType', 'endDateTime', 'frequencies', 'inventoryType', 'name', 'optimization', 'pacing', 'startDateTime', 'targetingSettings'];
        const lacking = need.filter((k) => it[k] === undefined);
        if (lacking.length) return void error.push({ index, statusCode: 400, subErrors: [{ errorCode: 'MISSING_FIELD', errorMessage: lacking.join(',') }] });
        if (key === 'adGroups' && !this.campaigns.has(it.campaignId)) return void error.push({ index, statusCode: 404, subErrors: [{ errorCode: 'NOT_FOUND', errorMessage: 'campaign' }] });
        const id = this.id();
        store.set(id, { ...it, [idKey]: id, state: 'INACTIVE', deliveryStatus: 'INACTIVE' });
        success.push({ index, [idKey]: id });
      } else {
        const row = store.get(it[idKey]);
        if (!row) return void error.push({ index, statusCode: 404, subErrors: [{ errorCode: 'NOT_FOUND', errorMessage: key }] });
        const { [idKey]: _id, targetingSettings, ...rest } = it;
        Object.assign(row, rest);
        if (targetingSettings) row.targetingSettings = { ...(row.targetingSettings ?? {}), ...targetingSettings };
        success.push({ index, [idKey]: it[idKey] });
      }
    });
    return this.multi(success, error);
  }
}
