import fx from './fixtures/meta-responses.json';
import { facebook } from '../src/adapters/facebook.js';
import { createGraph, parseUsage, GraphError } from '../src/adapters/graph.js';
import { instagram } from '../src/adapters/instagram.js';
import { MAPS } from '../src/adapters/index.js';
import { nextFetch, OFFSETS_H } from '../src/adapters/meta-common.js';
import { mapObservations, validateRules } from '../src/core/mapping.js';
import { DIMS, METRICS } from '../src/core/registry.js';

type Reply = { status?: number; body: unknown; headers?: Record<string, string> };
type Call = { path: string; query: URLSearchParams; auth: string };

/** A fake Graph. `route` answers by path and the metric list asked for. */
function fakeGraph(route: (path: string, q: URLSearchParams) => Reply) {
  const calls: Call[] = [];
  const f = (async (url: string, init: any) => {
    const u = new URL(url);
    calls.push({ path: u.pathname.replace(/^\/v23\.0/, ''), query: u.searchParams, auth: init.headers.Authorization });
    const r = route(calls[calls.length - 1].path, u.searchParams);
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, headers: { get: (n: string) => r.headers?.[n] ?? null }, json: async () => r.body };
  }) as unknown as typeof fetch;
  return { g: createGraph({ fetch: f, systemToken: 'SYSTEM_TOKEN_FIXTURE', version: 'v23.0' }), calls };
}

const obj = (objectType: string, id = '111') => ({ id: 'o1', platformObjectId: id, objectType, publishedAt: new Date('2026-12-01T00:00:00Z'), fetchStage: 0 });
const byName = (rows: { nativeName: string; dimKey: string }[], name: string, dim = '') => rows.find((r) => r.nativeName === name && r.dimKey === dim) as any;

beforeEach(() => { process.env.META_PAGE_ID = '1000'; });

describe('instagram adapter', () => {
  it('reads a feed post: one batch call, the page token in the header, no impressions asked for', async () => {
    const { g, calls } = fakeGraph((path, q) =>
      path === '/1000' ? { body: fx.pageToken }
      : q.get('breakdown') ? { body: fx.igProfileActivity }
      : { body: fx.igFeedInsights });
    const r = await instagram.fetchObject(obj('image'), g);
    expect(byName(r.obs, 'views')).toMatchObject({ value: 559, availability: 'ok', period: 'lifetime', periodStart: '1970-01-01' });
    expect(byName(r.obs, 'reach').value).toBe(230);
    expect(byName(r.obs, 'profile_activity', 'action_type=bio_link_clicked').value).toBe(3);
    expect(calls.map((c) => c.path)).toEqual(['/1000', '/111/insights', '/111/insights']);
    expect(calls[1].query.get('metric')).not.toMatch(/impressions/);
    expect(calls[1].auth).toBe('Bearer PAGE_TOKEN_FIXTURE');
    expect(calls.every((c) => !c.query.has('access_token'))).toBe(true);
  });

  it('error 100 on the list: asks each metric alone, the bad one becomes na, the rest keep values', async () => {
    const { g, calls } = fakeGraph((path, q) => {
      if (path === '/1000') return { status: 200, body: fx.pageToken };
      if (q.get('breakdown')) return { body: fx.igEmpty };
      const asked = q.get('metric')!.split(',');
      if (asked.length > 1 || asked[0] === 'follows') return { status: 400, body: fx.igImpressionsError100 };
      return { body: { data: fx.igFeedInsights.data.filter((d) => d.name === asked[0]) } };
    });
    const r = await instagram.fetchObject(obj('image'), g);
    expect(byName(r.obs, 'follows')).toMatchObject({ value: null, availability: 'na', reason: 'error_100' });
    expect(byName(r.obs, 'views')).toMatchObject({ value: 559, availability: 'ok' });
    expect(r.obs.filter((o) => o.availability === 'ok')).toHaveLength(8);
    expect(calls.length).toBe(1 + 1 + 9 + 1); // token, failed list, 9 single metrics, profile_activity
  });

  it('an empty set is unavailable, never zero', async () => {
    const { g } = fakeGraph((path) => (path === '/1000' ? { body: fx.pageToken } : { body: fx.igEmpty }));
    const r = await instagram.fetchObject(obj('image'), g);
    expect(r.obs.length).toBeGreaterThan(8);
    expect(r.obs.every((o) => o.availability === 'na' && o.value === null && o.reason === 'empty_response')).toBe(true);
  });

  it('asks for Reel metrics on a short_video and skips profile_activity', async () => {
    const { g, calls } = fakeGraph((path) => (path === '/1000' ? { body: fx.pageToken } : { body: fx.igEmpty }));
    await instagram.fetchObject(obj('short_video'), g);
    expect(calls[1].query.get('metric')).toContain('ig_reels_avg_watch_time');
    expect(calls).toHaveLength(2);
  });
});

describe('facebook adapter', () => {
  it('reads a post: reactions by type plus a total row, clicks the same way', async () => {
    const { g, calls } = fakeGraph((path) => (path === '/1000' ? { body: fx.pageToken } : { body: fx.fbPostInsights }));
    const r = await facebook.fetchObject(obj('image', '1000_55'), g);
    expect(byName(r.obs, 'post_media_view').value).toBe(653);
    expect(byName(r.obs, 'post_total_media_view_unique').value).toBe(378);
    expect(byName(r.obs, 'post_reactions_by_type_total', 'type=like').value).toBe(5);
    expect(byName(r.obs, 'post_reactions_total').value).toBe(12);
    expect(byName(r.obs, 'post_clicks_total').value).toBe(49);
    expect(byName(r.obs, 'post_clicks_by_type', 'type=photo view').value).toBe(44);
    expect(calls[1].path).toBe('/1000_55/insights');
    expect(calls[1].query.get('metric')).not.toMatch(/impressions/);
  });

  it('a photo post answers post_video_avg_time_watched with no value: na, not 0', async () => {
    const { g } = fakeGraph((path) => (path === '/1000' ? { body: fx.pageToken } : { body: fx.fbPhotoAvgTimeEmpty }));
    const r = await facebook.fetchObject(obj('image', '1000_55'), g);
    expect(byName(r.obs, 'post_media_view')).toMatchObject({ availability: 'na', reason: 'empty_response' });
  });

  it('a removed metric (error 100) is na for that metric only', async () => {
    const { g } = fakeGraph((path, q) => {
      if (path === '/1000') return { body: fx.pageToken };
      const asked = q.get('metric')!.split(',');
      if (asked.length > 1 || asked[0] === 'post_clicks_by_type') return { status: 400, body: fx.fbInvalidMetricError100 };
      return { body: { data: fx.fbPostInsights.data.filter((d) => d.name === asked[0]) } };
    });
    const r = await facebook.fetchObject(obj('image', '1000_55'), g);
    expect(byName(r.obs, 'post_clicks_by_type')).toMatchObject({ availability: 'na', reason: 'error_100' });
    expect(byName(r.obs, 'post_media_view').value).toBe(653);
  });

  it('a Reel uses video_insights and keeps the retention graph as a curve', async () => {
    const { g, calls } = fakeGraph((path) => (path === '/1000' ? { body: fx.pageToken } : { body: fx.fbReelVideoInsights }));
    const r = await facebook.fetchObject(obj('short_video', '777'), g);
    expect(calls[1].path).toBe('/777/video_insights');
    expect(calls[1].query.has('metric')).toBe(false);
    expect(byName(r.obs, 'fb_reels_total_plays').value).toBe(20);
    expect(r.obs.some((o) => o.nativeName === 'post_video_retention_graph')).toBe(false);
    expect(r.curves).toEqual([{ curve: 'retention', points: [[0, 1], [1, 0.8], [2, 0.5]] }]);
  });
});

describe('errors and rate headers', () => {
  const err = (body: any, status: number) => fakeGraph(() => ({ status, body })).g.get('/x').catch((e) => e as GraphError);

  it('sorts errors: expired token is auth, code 4 is rate, deleted object is permanent, the rest retry', async () => {
    expect(instagram.classify(await err(fx.tokenExpired, 400))).toEqual({ kind: 'auth' });
    expect(instagram.classify(await err(fx.rateLimited, 400))).toMatchObject({ kind: 'rate' });
    expect(facebook.classify(await err(fx.gone, 400))).toEqual({ kind: 'permanent' });
    expect(facebook.classify(await err({ error: { message: 'x', code: 2 } }, 500))).toEqual({ kind: 'transient' });
    expect(facebook.classify(new Error('boom'))).toEqual({ kind: 'transient' });
  });

  it('reads the usage header and the regain wait', () => {
    const h = { get: (n: string) => (n === 'x-business-use-case-usage' ? JSON.stringify({ '1000': [{ call_count: 12, total_time: 61, total_cputime: 3, estimated_time_to_regain_access: 5 }] }) : null) };
    expect(parseUsage(h)).toEqual({ pct: 61, regainS: 300 });
    expect(parseUsage({ get: () => 'not json' })).toEqual({ pct: 0, regainS: 0 });
  });

  it('never puts the token in an error message', async () => {
    const { g } = fakeGraph(() => ({ status: 400, body: { error: { message: 'bad SYSTEM_TOKEN_FIXTURE here', code: 100 } } }));
    const e = (await g.get('/x').catch((x) => x)) as Error;
    expect(e.message).not.toContain('SYSTEM_TOKEN_FIXTURE');
  });
});

describe('schedule', () => {
  it('runs at 1 h, 24 h, 72 h, 7 d, then daily to day 30, then weekly to day 90', () => {
    expect(OFFSETS_H.slice(0, 5)).toEqual([1, 24, 72, 168, 192]);
    expect(OFFSETS_H[OFFSETS_H.length - 1]).toBeLessThanOrEqual(2160);
    expect(OFFSETS_H).toContain(720);
    expect(nextFetch('image', 1.2, 0)).toEqual({ nextStage: 1, delayHours: expect.closeTo(22.8, 5) });
  });

  it('a late tick skips the stages it missed, and the last stage ends the object', () => {
    expect(nextFetch('image', 80, 0)).toMatchObject({ nextStage: 3 });
    expect(nextFetch('image', 2000, 0)).toMatchObject({ nextStage: OFFSETS_H.length - 1 });
    expect(nextFetch('image', 2070, OFFSETS_H.length - 1)).toBeNull();
  });

  it('stories use 1 h, 6 h, 23 h', () => {
    expect(nextFetch('story', 7, 1)).toMatchObject({ nextStage: 2 });
    expect(nextFetch('story', 24, 2)).toBeNull();
  });
});

describe('map files', () => {
  it.each(['facebook', 'instagram'])('%s: every canonical name and dimension is in the registry', (p) => {
    expect(validateRules(MAPS[p], METRICS, DIMS)).toEqual([]);
  });

  it('maps the probe values, keeps unverified Reel units out of canonical rows', () => {
    const obs = [
      { nativeName: 'views', dimKey: '', period: 'lifetime', periodStart: '1970-01-01', value: 559, availability: 'ok' as const },
      { nativeName: 'ig_reels_avg_watch_time', dimKey: '', period: 'lifetime', periodStart: '1970-01-01', value: 4200, availability: 'ok' as const },
      { nativeName: 'follows', dimKey: '', period: 'lifetime', periodStart: '1970-01-01', value: null, availability: 'na' as const, reason: 'error_100' },
    ];
    const r = mapObservations(obs, MAPS.instagram, { objectType: 'short_video', day: '2026-12-04' }, METRICS);
    expect(r.mapped.map((m) => [m.metric, m.value, m.availability])).toEqual([['views', 559, 'ok'], ['follows', null, 'na']]);
    expect(r.unmapped).toEqual(['ig_reels_avg_watch_time']);
  });
});
