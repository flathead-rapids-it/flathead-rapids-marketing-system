import { createYoutube, createYtClient, classifyYoutube, nextFetch, OFFSETS_H, YtError, CORE_METRICS } from '../src/adapters/youtube.js';
import { ADAPTERS, MAPS } from '../src/adapters/index.js';
import { mapObservations, validateRules } from '../src/core/mapping.js';
import { DIMS, METRICS } from '../src/core/registry.js';

// Fixtures follow the documented shape of youtubeAnalytics#resultTable (columnHeaders, rows; `rows` omitted when empty).
// Numbers are made up: no YouTube credential exists, so nothing here was recorded from the live API.
const table = (cols: [string, 'DIMENSION' | 'METRIC'][], rows?: unknown[][]) => ({
  kind: 'youtubeAnalytics#resultTable',
  columnHeaders: cols.map(([name, columnType]) => ({ name, columnType, dataType: columnType === 'DIMENSION' ? 'STRING' : 'FLOAT' })),
  ...(rows ? { rows } : {}),
});
const core = table(CORE_METRICS.map((m) => [m, 'METRIC'] as [string, 'METRIC']), [[1200, 900, 340, 17.5, 41.2]]);
const engagement = table(['likes', 'dislikes', 'comments', 'shares', 'subscribersGained', 'subscribersLost', 'videosAddedToPlaylists'].map((m) => [m, 'METRIC'] as [string, 'METRIC']), [[50, 2, 7, 9, 4, 1, 3]]);
const traffic = table([['insightTrafficSourceType', 'DIMENSION'], ['views', 'METRIC']], [['EXT_URL', 300], ['YT_SEARCH', 120]]);
const err400 = { error: { code: 400, message: 'The query is not supported.', errors: [{ reason: 'badRequest' }] } };

/** Fake YouTube: `route` answers by the metric list asked for. */
function fake(route: (q: URLSearchParams) => { status?: number; body: any }) {
  const calls: { url: string; auth: string | undefined; method: string; body?: string }[] = [];
  const f = (async (url: string, init: any) => {
    calls.push({ url, auth: init.headers?.Authorization, method: init.method, body: init.body?.toString() });
    if (url.startsWith('https://oauth2.googleapis.com/')) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ access_token: 'ACCESS_FIXTURE' }) };
    const r = route(new URL(url).searchParams);
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, headers: { get: () => null }, json: async () => r.body };
  }) as unknown as typeof fetch;
  const secretJson = JSON.stringify({ client_id: 'cid', client_secret: 'SECRET_FIXTURE', refresh_token: 'REFRESH_FIXTURE' });
  const adapter = createYoutube({ client: () => createYtClient({ fetch: f, secretJson }), now: () => new Date('2026-12-10T00:00:00Z') });
  return { adapter, calls };
}
const g = () => ({ calls: 0, usagePct: 0, regainAfterS: 0, version: 'v2' }) as any;
const obj = (objectType: string) => ({ id: 'o1', platformObjectId: 'VID123', objectType, publishedAt: new Date('2026-12-01T12:00:00Z'), fetchStage: 0 });
const by = (rows: any[], name: string, dim = '') => rows.find((r) => r.nativeName === name && r.dimKey === dim);

const answerByMetrics = (q: URLSearchParams) => {
  if (q.get('dimensions')) return { body: traffic };
  const m = q.get('metrics')!;
  if (m.startsWith('views,')) return { body: core };
  if (m.startsWith('likes,')) return { body: engagement };
  return { body: table([['cardClicks', 'METRIC']], [[5]]) };
};

describe('youtube adapter', () => {
  it('is registered, off by default through the platform row, and its map is valid against the registry', () => {
    expect(ADAPTERS.youtube.platform).toBe('youtube');
    expect(validateRules(MAPS.youtube, METRICS, DIMS)).toEqual([]);
  });

  it('reads a video: lifetime rows, bearer header only, no secret in any URL, GET only for reports', async () => {
    const { adapter, calls } = fake(answerByMetrics);
    const gg = g();
    const r = await adapter.fetchObject(obj('video'), gg);
    expect(by(r.obs, 'views')).toMatchObject({ value: 1200, availability: 'ok', period: 'lifetime', periodStart: '1970-01-01' });
    expect(by(r.obs, 'estimatedMinutesWatched').value).toBe(340);
    expect(by(r.obs, 'cardClicks').value).toBe(5);
    expect(by(r.obs, 'views_by_traffic', 'insightTrafficSourceType=EXT_URL').value).toBe(300);
    const reports = calls.filter((c) => c.url.startsWith('https://youtubeanalytics.googleapis.com/v2/reports'));
    expect(reports).toHaveLength(4);
    expect(gg.calls).toBe(4);
    expect(reports.every((c) => c.method === 'GET' && c.auth === 'Bearer ACCESS_FIXTURE')).toBe(true);
    expect(reports.every((c) => !/FIXTURE|access_token|key=/.test(c.url))).toBe(true);
    const q = new URL(reports[0].url).searchParams;
    expect(q.get('ids')).toBe('channel==MINE');
    expect(q.get('filters')).toBe('video==VID123');
    expect(q.get('startDate')).toBe('2026-12-01');
    expect(q.get('endDate')).toBe('2026-12-10');
  });

  it('a Short does not ask for card clicks', async () => {
    const { adapter, calls } = fake(answerByMetrics);
    const r = await adapter.fetchObject(obj('short_video'), g());
    expect(by(r.obs, 'cardClicks')).toBeUndefined();
    expect(calls.some((c) => c.url.includes('cardClicks'))).toBe(false);
  });

  it('empty answer (no rows) is na, never 0', async () => {
    const { adapter } = fake((q) => ({ body: q.get('dimensions') ? table([['insightTrafficSourceType', 'DIMENSION'], ['views', 'METRIC']]) : table(q.get('metrics')!.split(',').map((m) => [m, 'METRIC'] as [string, 'METRIC'])) }));
    const r = await adapter.fetchObject(obj('video'), g());
    expect(r.obs.every((o) => o.availability === 'na' && o.value === null)).toBe(true);
    expect(by(r.obs, 'views')).toMatchObject({ reason: 'empty_response' });
    expect(by(r.obs, 'views_by_traffic')).toMatchObject({ availability: 'na' });
  });

  it('400 on a list: asks each metric alone, the bad one becomes na, the rest keep values', async () => {
    const { adapter } = fake((q) => {
      const m = q.get('metrics')!;
      if (!q.get('dimensions') && m.split(',').length > 1 && m.startsWith('views')) return { status: 400, body: err400 };
      if (m === 'engagedViews') return { status: 400, body: err400 };
      if (m === 'views') return { body: table([['views', 'METRIC']], [[77]]) };
      return answerByMetrics(q);
    });
    const r = await adapter.fetchObject(obj('short_video'), g());
    expect(by(r.obs, 'engagedViews')).toMatchObject({ value: null, availability: 'na', reason: 'error_400' });
    expect(by(r.obs, 'views').value).toBe(77);
    expect(CORE_METRICS.every((m) => by(r.obs, m))).toBe(true);
  });

  it('classifies errors and keeps secrets out of messages', async () => {
    expect(classifyYoutube(new YtError('x', 'api', 401))).toEqual({ kind: 'auth' });
    expect(classifyYoutube(new YtError('x', 'api', 403, 'quotaExceeded'))).toEqual({ kind: 'rate', retryAfterS: 3600 });
    expect(classifyYoutube(new YtError('x', 'api', 403, 'forbidden'))).toEqual({ kind: 'auth' });
    expect(classifyYoutube(new YtError('x', 'api', 404))).toEqual({ kind: 'permanent' });
    expect(classifyYoutube(new YtError('x', 'network'))).toEqual({ kind: 'transient' });
    const { adapter } = fake(() => ({ status: 403, body: { error: { code: 403, message: 'Quota', errors: [{ reason: 'quotaExceeded' }] } } }));
    const e = await adapter.fetchObject(obj('video'), g()).catch((x) => x);
    expect(adapter.classify(e).kind).toBe('rate');
    expect(String(e.message)).not.toMatch(/FIXTURE/);
  });

  it('without credentials the first call fails as auth, before any network call', async () => {
    let called = 0;
    const yt = createYtClient({ fetch: (async () => { called++; return {} as any; }) as any, secretJson: undefined });
    const e = await yt.report({}).catch((x) => x);
    expect(classifyYoutube(e).kind).toBe('auth');
    expect(called).toBe(0);
  });

  it('schedule is daily to day 60, weekly after, then stops', () => {
    expect(nextFetch(1, -1)).toEqual({ delayHours: 23, nextStage: 0 });
    expect(nextFetch(24, 0)).toEqual({ delayHours: 24, nextStage: 1 });
    expect(nextFetch(OFFSETS_H[OFFSETS_H.length - 1], OFFSETS_H.length - 2)).toBeNull();
    expect(OFFSETS_H[59]).toBe(1440);
    expect(OFFSETS_H[60] - OFFSETS_H[59]).toBe(168);
  });

  it('maps native rows to canonical metrics through the real map file', async () => {
    const { adapter } = fake(answerByMetrics);
    const r = await adapter.fetchObject(obj('video'), g());
    const { mapped } = mapObservations(r.obs.map((o) => ({ ...o, period: 'lifetime' })), MAPS.youtube, { objectType: 'video', day: '2026-12-10' }, METRICS);
    const m = (metric: string, dim = '') => mapped.find((o) => o.metric === metric && o.dimKey === dim);
    expect(m('watch_time_s')?.value).toBe(340 * 60);
    expect(m('avg_watch_pct')?.value).toBeCloseTo(0.412);
    expect(m('views', 'traffic_source=EXT_URL')?.value).toBe(300);
    expect(m('follows')?.value).toBe(4);
  });
});
