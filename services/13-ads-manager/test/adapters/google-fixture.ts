/**
 * In-memory stand-in for the Google Ads REST API (v26) and Google's OAuth token endpoint.
 * It answers only the shapes the adapter uses, applies a mutate atomically (all or nothing unless
 * partialFailure), and can inject faults. It is NOT a copy of Google's validation: it checks only
 * what the adapter promises (paused, geo present, no developer-token header).
 */
import type { FetchFn, FetchResponse } from '@frys/ads-core';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Call { url: string; path: string; body: J; headers: Record<string, string> }
export interface Fault { match: RegExp; status?: number; body?: J; /** apply the change, then fail like a lost answer */ afterApply?: boolean; throwNetwork?: boolean; once?: boolean }

const CONSTANTS: J[] = [
  { id: '2840', name: 'United States', canonicalName: 'United States', countryCode: 'US', targetType: 'Country', status: 'ENABLED' },
  { id: '21165', name: 'Montana', canonicalName: 'Montana,United States', countryCode: 'US', targetType: 'State', status: 'ENABLED' },
  { id: '21148', name: 'Illinois', canonicalName: 'Illinois,United States', countryCode: 'US', targetType: 'State', status: 'ENABLED' },
  { id: '21170', name: 'Missouri', canonicalName: 'Missouri,United States', countryCode: 'US', targetType: 'State', status: 'ENABLED' },
  { id: '1026000', name: 'Kalispell', canonicalName: 'Kalispell,Montana,United States', countryCode: 'US', targetType: 'City', status: 'ENABLED' },
  { id: '1026001', name: 'Missoula', canonicalName: 'Missoula,Montana,United States', countryCode: 'US', targetType: 'City', status: 'ENABLED' },
  { id: '1015000', name: 'Springfield', canonicalName: 'Springfield,Illinois,United States', countryCode: 'US', targetType: 'City', status: 'ENABLED' },
  { id: '1020000', name: 'Springfield', canonicalName: 'Springfield,Missouri,United States', countryCode: 'US', targetType: 'City', status: 'ENABLED' },
  { id: '9059901', name: '59901', canonicalName: '59901,Montana,United States', countryCode: 'US', targetType: 'Postal Code', status: 'ENABLED' },
  { id: '9059904', name: '59904', canonicalName: '59904,Montana,United States', countryCode: 'US', targetType: 'Postal Code', status: 'ENABLED' },
  { id: '9059802', name: '59802', canonicalName: '59802,Montana,United States', countryCode: 'US', targetType: 'Postal Code', status: 'ENABLED' },
  { id: '200762', name: 'Missoula MT', canonicalName: 'Missoula MT,Montana,United States', countryCode: 'US', targetType: 'DMA Region', status: 'ENABLED' },
  { id: '1099999', name: 'Oldtown', canonicalName: 'Oldtown,Montana,United States', countryCode: 'US', targetType: 'City', status: 'REMOVAL_PLANNED' },
];

export class GoogleFixture {
  calls: Call[] = [];
  tokenCalls = 0;
  faults: Fault[] = [];
  testAccount = true;
  currency = 'USD';
  timeZone = 'America/Denver';
  private seq = 100;
  private budgets = new Map<string, J>();
  campaigns = new Map<string, J>();
  adGroups = new Map<string, J>();
  assets = new Map<string, J>();
  criteria = new Map<string, J>(); // resourceName -> { level, parent, ...criterion }

  fetch: FetchFn = async (url, init) => {
    const body: J = init?.body ? (String(init.body).startsWith('{') ? JSON.parse(String(init.body)) : Object.fromEntries(new URLSearchParams(String(init.body)))) : {};
    const headers = Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const path = url.replace(/^https:\/\/[^/]+/, '');
    this.calls.push({ url, path, body, headers });
    const fault = this.faults.find((f) => f.match.test(path));
    if (fault && !fault.afterApply) {
      // Fails before anything is applied.
      this.drop(fault);
      if (fault.throwNetwork) throw new Error('socket hang up');
      return reply(fault.status ?? 500, fault.body ?? {});
    }
    let res: [number, J];
    try { res = this.route(path, body, headers); } catch (e) { res = [400, errorBody(String((e as Error).message), 'RequestError', 'UNKNOWN')]; }
    if (fault) {
      // Applied, but the answer is lost or an error.
      this.drop(fault);
      if (fault.throwNetwork) throw new Error('socket hang up');
      return reply(fault.status ?? 503, fault.body ?? {});
    }
    return reply(res[0], res[1]);
  };

  private drop(f: Fault) { if (f.once !== false) this.faults.splice(this.faults.indexOf(f), 1); }

  // ------------------------------------------------------------- test hooks
  addCampaign(name: string, status: 'ENABLED' | 'PAUSED' = 'ENABLED'): string {
    const id = String(++this.seq);
    this.campaigns.set(id, { id, name, status, geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE_OR_INTEREST', negativeGeoTargetType: 'PRESENCE' }, budget: undefined });
    return id;
  }
  addAdGroupCriterion(adGroupId: string, geoId: string): string {
    const rn = `customers/1234567890/adGroupCriteria/${adGroupId}~${geoId}`;
    this.criteria.set(rn, { level: 'ad_group', parent: adGroupId, negative: false, type: 'LOCATION', status: 'ENABLED', location: { geoTargetConstant: `geoTargetConstants/${geoId}` }, resourceName: rn });
    return rn;
  }
  count(re: RegExp): number { return this.calls.filter((c) => re.test(c.path)).length; }
  mutateCalls(): Call[] { return this.calls.filter((c) => /googleAds:mutate$/.test(c.path)); }

  // ------------------------------------------------------------- routing
  private route(path: string, body: J, headers: Record<string, string>): [number, J] {
    if (path === '/token') { this.tokenCalls++; return body.refresh_token === 'good-refresh' ? [200, { access_token: `tok-${this.tokenCalls}`, expires_in: 3600 }] : [400, { error: 'invalid_grant' }]; }
    if (headers['developer-token']) return [400, errorBody('developer token must not be sent', 'RequestError', 'UNKNOWN')];
    if (headers.authorization === 'Bearer expired') return [401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'token expired' } }];
    if (path === '/v26/geoTargetConstants:suggest') return this.suggest(body);
    const m = /^\/v26\/customers\/(\d{10})\/googleAds:(search|mutate)$/.exec(path);
    if (!m) return [404, errorBody('no such route', 'RequestError', 'UNKNOWN')];
    if (m[2] === 'search') return [200, this.search(String(body.query))];
    return this.mutate(m[1], body);
  }

  private suggest(body: J): [number, J] {
    const names: string[] = body.locationNames?.names ?? [];
    if (names.length > 25) return [400, errorBody('at most 25 names', 'GeoTargetConstantSuggestionError', 'TOO_MANY_LOCATIONS')];
    const out: J[] = [];
    for (const n of names) for (const c of CONSTANTS) {
      if (c.countryCode === body.countryCode && (c.name.toLowerCase().startsWith(n.toLowerCase()) || c.canonicalName.toLowerCase().startsWith(n.toLowerCase()))) out.push({ geoTargetConstant: { resourceName: `geoTargetConstants/${c.id}`, ...c }, searchTerm: n, locale: 'en', reach: '1000' });
    }
    return [200, { geoTargetConstantSuggestions: out }];
  }

  // ------------------------------------------------------------- GAQL (only the shapes the adapter sends)
  private search(q: string): J {
    const from = /\bFROM (\w+)/.exec(q)?.[1];
    const ids = (() => { const m = /campaign\.id (?:= (\d+)|IN \(([\d, ]+)\))/.exec(q); return m ? (m[1] ?? m[2]).split(',').map((s) => s.trim()) : null; })();
    if (from === 'asset') {
      const name = /asset\.name = '((?:[^'\\]|\\.)*)'/.exec(q)?.[1]?.replace(/\\(.)/g, '$1');
      const id = /asset\.id = (\d+)/.exec(q)?.[1];
      return { results: [...this.assets.values()].filter((a) => (name === undefined || a.name === name) && (id === undefined || a.id === id)).map((a) => ({ asset: a })) };
    }
    if (from === 'customer') return { results: [{ customer: { currencyCode: this.currency, timeZone: this.timeZone, testAccount: this.testAccount } }] };
    if (from === 'campaign') {
      const like = /campaign\.name LIKE '%(.+?)%'/.exec(q)?.[1];
      let rows = [...this.campaigns.values()].filter((c) => c.status !== 'REMOVED' || !/!= 'REMOVED'/.test(q));
      if (like) rows = rows.filter((c) => String(c.name).includes(like));
      if (/campaign\.status = 'ENABLED'/.test(q)) rows = rows.filter((c) => c.status === 'ENABLED');
      if (ids) rows = rows.filter((c) => ids.includes(c.id));
      return { results: rows.map((c) => ({ campaign: { id: c.id, name: c.name, status: c.status, geoTargetTypeSetting: c.geoTargetTypeSetting }, campaignBudget: c.budget ?? {} })) };
    }
    if (from === 'ad_group') {
      const rows = [...this.adGroups.values()].filter((g) => g.status !== 'REMOVED' && (!ids || ids.includes(g.campaign)));
      return { results: rows.map((g) => ({ adGroup: { id: g.id, name: g.name, status: g.status }, campaign: { id: g.campaign } })) };
    }
    if (from === 'campaign_criterion' || from === 'ad_group_criterion') {
      const level = from === 'campaign_criterion' ? 'campaign' : 'ad_group';
      const campaignOf = (c: J) => (level === 'campaign' ? c.parent : this.adGroups.get(c.parent)?.campaign);
      const rows = [...this.criteria.values()].filter((c) => c.level === level && (!ids || ids.includes(campaignOf(c))));
      const key = level === 'campaign' ? 'campaignCriterion' : 'adGroupCriterion';
      return { results: rows.map((c) => ({ [key]: { resourceName: c.resourceName, negative: c.negative, type: c.type, status: c.status, location: c.location, proximity: c.proximity } })) };
    }
    throw new Error(`fixture cannot answer: ${q}`);
  }

  // ------------------------------------------------------------- mutate
  private mutate(cid: string, body: J): [number, J] {
    const ops: J[] = body.mutateOperations ?? [];
    const partial = body.partialFailure === true;
    // Work on copies so a failing request changes nothing (atomic) unless partialFailure.
    const snap = this.snapshot();
    const temp = new Map<string, string>();
    const responses: J[] = [];
    const errors: Array<{ index: number; message: string; code: string }> = [];
    const resolve = (rn: string) => temp.get(rn) ?? rn;
    ops.forEach((op, index) => {
      try { responses.push(this.apply(cid, op, temp, resolve)); } catch (e) { errors.push({ index, message: (e as Error).message, code: 'MUTATE' }); responses.push({}); }
    });
    if (errors.length && !partial) {
      this.restore(snap);
      return [400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Request contains an invalid argument.', details: [{ '@type': 'type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure', errors: errors.map(failItem) }] } }];
    }
    if (body.validateOnly) { this.restore(snap); return [200, {}]; }
    if (!errors.length) return [200, { mutateOperationResponses: responses }];
    return [200, { mutateOperationResponses: responses, partialFailureError: { code: 3, message: 'partial failure', details: [{ '@type': 'type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure', errors: errors.map(failItem) }] } }];
  }

  private apply(cid: string, op: J, temp: Map<string, string>, resolve: (rn: string) => string): J {
    const id = () => String(++this.seq);
    if (op.campaignBudgetOperation) {
      const c = op.campaignBudgetOperation.create;
      const nid = id(); temp.set(c.resourceName, `customers/${cid}/campaignBudgets/${nid}`);
      if (c.explicitlyShared !== false) throw new Error('budget must not be shared');
      this.budgets.set(nid, { amountMicros: c.amountMicros, totalAmountMicros: c.totalAmountMicros });
      return { campaignBudgetResult: { resourceName: temp.get(c.resourceName) } };
    }
    if (op.campaignOperation) {
      const o = op.campaignOperation;
      if (o.create) {
        const c = o.create;
        if (c.status !== 'PAUSED') throw new Error('campaign must be created PAUSED');
        if (c.advertisingChannelType !== 'DEMAND_GEN') throw new Error('not a Demand Gen campaign');
        if (!c.geoTargetTypeSetting?.positiveGeoTargetType || !c.geoTargetTypeSetting?.negativeGeoTargetType) throw new Error('geo target type setting is required');
        if (!/^\d{4}-\d\d-\d\d 23:59:59$/.test(c.endDateTime ?? '')) throw new Error('end date time is required');
        const nid = id(); temp.set(c.resourceName, `customers/${cid}/campaigns/${nid}`);
        const budget = this.budgets.get(resolve(c.campaignBudget).split('/').pop()!);
        this.campaigns.set(nid, { id: nid, name: c.name, status: 'PAUSED', geoTargetTypeSetting: c.geoTargetTypeSetting, budget, upgradedTargeting: c.demandGenCampaignSettings?.upgradedTargeting, endDateTime: c.endDateTime, startDateTime: c.startDateTime, raw: c });
        return { campaignResult: { resourceName: temp.get(c.resourceName) } };
      }
      const u = o.update;
      const camp = this.campaigns.get(u.resourceName.split('/').pop());
      if (!camp) throw new Error('campaign not found');
      if (u.status) camp.status = u.status;
      if (u.geoTargetTypeSetting) camp.geoTargetTypeSetting = u.geoTargetTypeSetting;
      return { campaignResult: { resourceName: u.resourceName } };
    }
    if (op.adGroupOperation) {
      const o = op.adGroupOperation;
      if (o.create) {
        const c = o.create;
        if (c.status !== 'PAUSED') throw new Error('ad group must be created PAUSED');
        const nid = id(); temp.set(c.resourceName, `customers/${cid}/adGroups/${nid}`);
        this.adGroups.set(nid, { id: nid, name: c.name, status: 'PAUSED', campaign: resolve(c.campaign).split('/').pop(), channels: c.demandGenAdGroupSettings?.channelControls?.selectedChannels });
        return { adGroupResult: { resourceName: temp.get(c.resourceName) } };
      }
      const g = this.adGroups.get(o.update.resourceName.split('/').pop());
      if (!g) throw new Error('ad group not found');
      g.status = o.update.status;
      return { adGroupResult: { resourceName: o.update.resourceName } };
    }
    if (op.assetOperation) {
      const c = op.assetOperation.create;
      if (!c?.name) throw new Error('asset name is required');
      if (c.imageAsset && !c.imageAsset.data) throw new Error('image data is required');
      if (c.youtubeVideoAsset && !/^[A-Za-z0-9_-]{11}$/.test(c.youtubeVideoAsset.youtubeVideoId ?? '')) throw new Error('bad youtube video id');
      if (!c.imageAsset && !c.youtubeVideoAsset) throw new Error('unsupported asset type');
      const nid = id();
      const a = { resourceName: `customers/${cid}/assets/${nid}`, id: nid, name: c.name, type: c.imageAsset ? 'IMAGE' : 'YOUTUBE_VIDEO', ...(c.youtubeVideoAsset ? { youtubeVideoAsset: { youtubeVideoId: c.youtubeVideoAsset.youtubeVideoId } } : {}), bytes: c.imageAsset ? Buffer.from(c.imageAsset.data, 'base64').length : undefined };
      this.assets.set(nid, a);
      return { assetResult: { resourceName: a.resourceName } };
    }
    for (const [key, level] of [['campaignCriterionOperation', 'campaign'], ['adGroupCriterionOperation', 'ad_group']] as const) {
      const o = op[key];
      if (!o) continue;
      if (o.remove) { if (!this.criteria.delete(o.remove)) throw new Error('criterion not found'); return {}; }
      const c = o.create;
      const parent = resolve(level === 'campaign' ? c.campaign : c.adGroup).split('/').pop()!;
      const rn = `customers/${cid}/${level === 'campaign' ? 'campaignCriteria' : 'adGroupCriteria'}/${parent}~${id()}`;
      if (c.proximity && c.negative) throw new Error('proximity cannot be excluded');
      this.criteria.set(rn, { level, parent, negative: c.negative === true, type: c.location ? 'LOCATION' : 'PROXIMITY', status: 'ENABLED', location: c.location, proximity: c.proximity, resourceName: rn });
      return { [level === 'campaign' ? 'campaignCriterionResult' : 'adGroupCriterionResult']: { resourceName: rn } };
    }
    throw new Error('unsupported operation');
  }

  private snapshot() { return { b: new Map(this.budgets), c: new Map([...this.campaigns].map(([k, v]) => [k, { ...v }])), g: new Map([...this.adGroups].map(([k, v]) => [k, { ...v }])), k: new Map(this.criteria) }; }
  private restore(s: ReturnType<GoogleFixture['snapshot']>) { this.budgets = s.b; this.campaigns = s.c; this.adGroups = s.g; this.criteria = s.k; }
}

function failItem(e: { index: number; message: string; code: string }): J {
  return { errorCode: { requestError: e.code }, message: e.message, location: { fieldPathElements: [{ fieldName: 'mutate_operations', index: e.index }] } };
}
function errorBody(message: string, family: string, value: string): J {
  return { error: { code: 400, status: 'INVALID_ARGUMENT', message, details: [{ '@type': 'type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure', errors: [{ errorCode: { [family.charAt(0).toLowerCase() + family.slice(1)]: value }, message }] }] } };
}
function reply(status: number, body: J): FetchResponse {
  const text = JSON.stringify(body);
  return { status, headers: { get: () => null }, text: async () => text };
}
