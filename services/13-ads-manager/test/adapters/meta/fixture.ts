/**
 * In-memory stand-in for the Meta Graph API: just enough shapes for the adapter. No network, no secrets.
 * Shapes follow Meta's docs (search results, campaign / ad set objects, error bodies, paging cursors).
 */
import type { FetchFn, FetchResponse } from '@frys/ads-core';

export interface Call { method: string; path: string; query: Record<string, string>; form: Record<string, string>; headers: Record<string, string> }
export interface Obj { id: string; kind: 'campaign' | 'adset'; account: string; name: string; status: string; [k: string]: unknown }

const SEARCH: Record<string, Array<Record<string, unknown>>> = {
  country: [{ key: 'US', name: 'United States', type: 'country', country_code: 'US' }],
  region: [
    { key: '3869', name: 'Montana', type: 'region', country_code: 'US', country_name: 'United States' },
    { key: '3880', name: 'Washington', type: 'region', country_code: 'US' },
  ],
  city: [
    { key: '2418956', name: 'Kalispell', type: 'city', country_code: 'US', region: 'Montana', region_id: 3869 },
    { key: '2418957', name: 'Kalispell', type: 'city', country_code: 'US', region: 'Idaho', region_id: 3858 },
    { key: '2418958', name: 'Whitefish', type: 'city', country_code: 'US', region: 'Montana', region_id: 3869 },
    { key: '2418959', name: 'Whitefish', type: 'subcity', country_code: 'US', region: 'Montana' },
  ],
  geo_market: [{ key: 'COMSCORE_MARKET:2400', name: 'Missoula, MT', type: 'geo_market' }],
};

export class MetaFixture {
  objects: Obj[] = [];
  calls: Call[] = [];
  private seq = 1000;
  private faults: Array<{ match: (c: Call) => boolean; respond: () => FetchResponse | Promise<FetchResponse>; times: number }> = [];
  headers: Record<string, string> = {};
  pageSize = 100;
  /** When set, ad set targeting is stored through this (a way to model Meta changing what it was sent). */
  rewriteTargeting?: (t: Record<string, any>) => Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

  fetch: FetchFn = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    const form = init?.body ? Object.fromEntries(new URLSearchParams(init.body)) : {};
    const query = Object.fromEntries(u.searchParams);
    const call: Call = { method, path: u.pathname.replace(/^\/v[\d.]+\//, ''), query, form, headers: init?.headers ?? {} };
    this.calls.push(call);
    for (const f of this.faults) if (f.times > 0 && f.match(call)) { f.times -= 1; return f.respond(); }
    return this.route(call);
  };

  fail(match: (c: Call) => boolean, respond: () => FetchResponse | Promise<FetchResponse>, times = 1): void { this.faults.push({ match, respond, times }); }

  reply(status: number, body: unknown, headers: Record<string, string> = {}): FetchResponse {
    const all = { ...this.headers, ...headers };
    return { status, headers: { get: (n: string) => all[n.toLowerCase()] ?? null }, text: async () => JSON.stringify(body) };
  }
  error(status: number, code: number, subcode?: number, message = 'fixture error', headers: Record<string, string> = {}): FetchResponse {
    return this.reply(status, { error: { message, type: 'OAuthException', code, ...(subcode ? { error_subcode: subcode } : {}) } }, headers);
  }

  addActiveCampaign(account: string, name = 'Manual boost'): string {
    const id = String(this.seq++);
    this.objects.push({ id, kind: 'campaign', account, name, status: 'ACTIVE', effective_status: 'ACTIVE', special_ad_categories: [] });
    return id;
  }
  get(id: string): Obj { return this.objects.find((o) => o.id === id)!; }
  writes(): Call[] { return this.calls.filter((c) => c.method === 'POST'); }

  private route(c: Call): FetchResponse {
    const accountM = /^(act_\d+)\/(campaigns|adsets)$/.exec(c.path);
    if (c.path === 'search') {
      const types = JSON.parse(c.query.location_types ?? '[]') as string[];
      const q = (c.query.q ?? '').toLowerCase();
      return this.reply(200, { data: (SEARCH[types[0]] ?? []).filter((r) => String(r.name).toLowerCase().includes(q) || String(r.key).toLowerCase() === q) });
    }
    if (accountM && c.method === 'POST') return accountM[2] === 'campaigns' ? this.makeCampaign(accountM[1], c) : this.makeAdSet(accountM[1], c);
    if (accountM && c.method === 'GET' && accountM[2] === 'campaigns') {
      return this.page(this.objects.filter((o) => o.kind === 'campaign' && o.account === accountM[1]), c);
    }
    const child = /^(\d+)\/adsets$/.exec(c.path);
    if (child && c.method === 'GET') return this.page(this.objects.filter((o) => o.kind === 'adset' && o.campaign_id === child[1]), c);
    const one = /^(\d+)$/.exec(c.path);
    if (one) {
      const o = this.get(one[1]);
      if (!o) return this.error(400, 100, undefined, 'Unsupported get request');
      if (c.method === 'GET') return this.reply(200, o);
      if (c.form.status) { o.status = c.form.status; o.effective_status = c.form.status; }
      if (c.form.targeting) o.targeting = this.store(JSON.parse(c.form.targeting));
      return this.reply(200, { success: true });
    }
    return this.error(400, 100, undefined, `fixture has no route for ${c.method} ${c.path}`);
  }

  private page(rows: Obj[], c: Call): FetchResponse {
    const size = Math.min(Number(c.query.limit ?? 25), this.pageSize);
    const from = Number(c.query.after ?? 0);
    const slice = rows.slice(from, from + size);
    const more = from + size < rows.length;
    return this.reply(200, { data: slice, ...(more ? { paging: { cursors: { after: String(from + size) }, next: 'https://graph.facebook.com/next?access_token=SHOULD_NOT_BE_FOLLOWED' } } : { paging: { cursors: { after: String(from + size) } } }) });
  }

  private store(t: Record<string, any>): Record<string, any> { return this.rewriteTargeting ? this.rewriteTargeting(t) : t; } // eslint-disable-line @typescript-eslint/no-explicit-any

  private makeCampaign(account: string, c: Call): FetchResponse {
    if (c.form.special_ad_categories === undefined) return this.error(400, 100, undefined, 'special_ad_categories is required');
    if (c.form.status !== 'PAUSED') return this.error(400, 100, undefined, 'fixture only accepts PAUSED');
    const id = String(this.seq++);
    this.objects.push({ id, kind: 'campaign', account, name: c.form.name, status: 'PAUSED', effective_status: 'PAUSED', objective: c.form.objective, special_ad_categories: JSON.parse(c.form.special_ad_categories), form: c.form });
    return this.reply(200, { id });
  }

  private makeAdSet(account: string, c: Call): FetchResponse {
    const camp = this.objects.find((o) => o.id === c.form.campaign_id);
    if (!camp) return this.error(400, 100, undefined, 'campaign not found');
    if (c.form.status !== 'PAUSED') return this.error(400, 100, undefined, 'fixture only accepts PAUSED');
    const targeting = JSON.parse(c.form.targeting);
    const radii = targeting.geo_locations?.custom_locations ?? [];
    const places = Object.entries(targeting.geo_locations ?? {}).filter(([k]) => k !== 'location_types').reduce((n, [, v]) => n + (v as unknown[]).length, 0);
    if (radii.length >= 1 && places > 1) return this.error(400, 100, 1815946, 'Invalid parameter');
    const id = String(this.seq++);
    this.objects.push({
      id, kind: 'adset', account, campaign_id: camp.id, name: c.form.name, status: 'PAUSED', effective_status: 'PAUSED', targeting: this.store(targeting),
      daily_budget: c.form.daily_budget, lifetime_budget: c.form.lifetime_budget, form: c.form,
    });
    return this.reply(200, { id });
  }
}
