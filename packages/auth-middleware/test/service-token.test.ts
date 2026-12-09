import { mintServiceToken, verifyServiceToken, serviceRouteAllowed, requireAuth } from '../src/index';

const OID = '00000000-0000-4000-8000-0000000000AA';
const C1 = '11111111-1111-4111-8111-111111111111';
const C2 = '22222222-2222-4222-8222-222222222222';
const V = '33333333-3333-4333-8333-333333333333';
const KEY = 'k'.repeat(48);
const NOW = Date.UTC(2026, 11, 5, 17, 0);

describe('scheduler token', () => {
  const good = mintServiceToken(OID, C1, KEY, NOW);

  it('names the manager and the one campaign, and is a manager but never admin', () => {
    expect(verifyServiceToken(good, [KEY], NOW)).toMatchObject({
      oid: OID.toLowerCase(), campaignId: C1, via: 'scheduler', roles: ['marketing_manager'],
    });
  });
  it('never carries the key', () => {
    expect(good).not.toContain(KEY);
  });
  it('refuses a forged token (wrong key, or the old raw-key form)', () => {
    expect(verifyServiceToken(mintServiceToken(OID, C1, 'x'.repeat(48), NOW), [KEY], NOW)).toBeNull();
    expect(verifyServiceToken(`sched:${OID}:${KEY}`, [KEY], NOW)).toBeNull();
    expect(verifyServiceToken(`sched:${OID}:${C1}:${Math.floor(NOW / 1000) + 100}:${'0'.repeat(64)}`, [KEY], NOW)).toBeNull();
  });
  it('refuses a token changed in any field (oid, campaign, expiry)', () => {
    const [, oid, camp, exp, mac] = good.split(':');
    const other = '00000000-0000-4000-8000-0000000000bb';
    expect(verifyServiceToken(['sched', other, camp, exp, mac].join(':'), [KEY], NOW)).toBeNull();
    expect(verifyServiceToken(['sched', oid, C2, exp, mac].join(':'), [KEY], NOW)).toBeNull();
    expect(verifyServiceToken(['sched', oid, camp, String(Number(exp) + 60), mac].join(':'), [KEY], NOW)).toBeNull();
  });
  it('expires after about 5 minutes and is not valid from far in the future', () => {
    expect(verifyServiceToken(good, [KEY], NOW + 299_000)).not.toBeNull();
    expect(verifyServiceToken(good, [KEY], NOW + 301_000)).toBeNull();
    expect(verifyServiceToken(mintServiceToken(OID, C1, KEY, NOW + 3_600_000), [KEY], NOW)).toBeNull();
  });
  it('accepts the previous key during a rotation, and ignores empty keys', () => {
    const old = mintServiceToken(OID, C1, 'o'.repeat(48), NOW);
    expect(verifyServiceToken(old, [KEY, 'o'.repeat(48)], NOW)).not.toBeNull();
    expect(verifyServiceToken(old, [KEY, undefined], NOW)).toBeNull();
    expect(verifyServiceToken(mintServiceToken(OID, C1, '', NOW), ['', undefined], NOW)).toBeNull();
  });
  it('ignores ordinary tokens', () => {
    expect(verifyServiceToken('eyJhbGciOi.payload.sig', [KEY], NOW)).toBeNull();
  });
});

describe('route allow list', () => {
  const u = verifyServiceToken(mintServiceToken(OID, C1, KEY, NOW), [KEY], NOW)!;
  it('allows Studio view-url, Publisher publish for its own campaign, and Planner reads of it', () => {
    expect(serviceRouteAllowed(u, 'GET', `/studio/v1/variants/${V}/view-url`, {})).toBe(true);
    expect(serviceRouteAllowed(u, 'POST', '/publisher/v1/publish', { campaign_id: C1 })).toBe(true);
    expect(serviceRouteAllowed(u, 'GET', `/campaigns/v1/campaigns/${C1}`, {})).toBe(true);
    expect(serviceRouteAllowed(u, 'GET', `/campaigns/v1/campaigns/${C1}/assets?x=1`, {})).toBe(true);
    expect(serviceRouteAllowed(u, 'GET', `/campaigns/v1/campaigns/${C1}/reel`, {})).toBe(true);
  });
  it('allows the Planner reads of its own objective and one item, and nothing else on /objectives', () => {
    expect(serviceRouteAllowed(u, 'GET', `/campaigns/v1/objectives/${C1}`, {})).toBe(true);
    expect(serviceRouteAllowed(u, 'GET', `/campaigns/v1/objectives/${C1}/items/${V}`, {})).toBe(true);
    expect(serviceRouteAllowed(u, 'GET', `/campaigns/v1/objectives/${C2}/items/${V}`, {})).toBe(false);
    expect(serviceRouteAllowed(u, 'GET', `/campaigns/v1/objectives/${C1}/items`, {})).toBe(false);
    expect(serviceRouteAllowed(u, 'POST', `/campaigns/v1/objectives/${C1}/items/${V}/approve`, {})).toBe(false);
    expect(serviceRouteAllowed(u, 'PUT', `/campaigns/v1/objectives/${C1}/items/${V}/schedule`, {})).toBe(false);
  });
  it('allows only the GET of a Reel view-url, nothing else on /reels', () => {
    expect(serviceRouteAllowed(u, 'GET', `/studio/v1/reels/${V}/view-url`, {})).toBe(true);
    expect(serviceRouteAllowed(u, 'GET', `/studio/v1/reels/${V}/view-url?x=1`, {})).toBe(true);
    expect(serviceRouteAllowed(u, 'GET', `/studio/v1/reels/${V}`, {})).toBe(false);
    expect(serviceRouteAllowed(u, 'POST', '/studio/v1/reels', { kind: 'video' })).toBe(false);
    expect(serviceRouteAllowed(u, 'POST', `/studio/v1/reels/${V}/view-url`, {})).toBe(false);
    expect(serviceRouteAllowed(u, 'GET', `/studio/v1/reels/not-an-id/view-url`, {})).toBe(false);
  });
  it('refuses another campaign', () => {
    expect(serviceRouteAllowed(u, 'POST', '/publisher/v1/publish', { campaign_id: C2 })).toBe(false);
    expect(serviceRouteAllowed(u, 'POST', '/publisher/v1/publish', {})).toBe(false);
    expect(serviceRouteAllowed(u, 'GET', `/campaigns/v1/campaigns/${C2}`, {})).toBe(false);
    expect(serviceRouteAllowed(u, 'GET', `/campaigns/v1/campaigns/${C2}/reel`, {})).toBe(false);
  });
  it('refuses everything else: approve, post-now, schedule, create, delete a post, list posts', () => {
    expect(serviceRouteAllowed(u, 'POST', `/campaigns/v1/campaigns/${C1}/approve`, {})).toBe(false);
    expect(serviceRouteAllowed(u, 'POST', `/campaigns/v1/campaigns/${C1}/post-now`, { campaign_id: C1 })).toBe(false);
    expect(serviceRouteAllowed(u, 'PUT', `/campaigns/v1/campaigns/${C1}/schedule`, {})).toBe(false);
    expect(serviceRouteAllowed(u, 'POST', '/campaigns/v1/campaigns', {})).toBe(false);
    expect(serviceRouteAllowed(u, 'DELETE', `/publisher/v1/posts/${V}`, {})).toBe(false);
    expect(serviceRouteAllowed(u, 'GET', '/publisher/v1/posts', {})).toBe(false);
    expect(serviceRouteAllowed(u, 'POST', `/studio/v1/assets/${V}/variants/auto`, {})).toBe(false);
  });
  it('does not limit a signed-in person', () => {
    const person = { oid: OID, email: '', name: '', roles: ['marketing_manager' as const], iat: 0, exp: 0 };
    expect(serviceRouteAllowed(person, 'POST', `/campaigns/v1/campaigns/${C1}/approve`, {})).toBe(true);
  });
});

describe('requireAuth with a scheduler token', () => {
  const cfg = { tenantId: 't', clientId: 'c' };
  const run = async (mw: any, req: any) => {
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const next = jest.fn();
    await mw(req, { status }, next);
    return { status, next };
  };
  beforeEach(() => (process.env.SCHEDULER_SERVICE_KEY = KEY));
  afterEach(() => {
    delete process.env.SCHEDULER_SERVICE_KEY;
    delete process.env.SCHEDULER_SERVICE_KEY_PREVIOUS;
  });
  const bearer = (c = C1) => `Bearer ${mintServiceToken(OID, c, KEY)}`;

  it('lets an allowed request through as a scheduler user', async () => {
    const req: any = { method: 'POST', originalUrl: '/publish', body: { campaign_id: C1 }, headers: { authorization: bearer() } };
    const { next } = await run(requireAuth(cfg, 'marketing_manager'), req);
    expect(next).toHaveBeenCalled();
    expect(req.user).toMatchObject({ via: 'scheduler', campaignId: C1 });
  });
  it('answers 403 for a disallowed route and for another campaign', async () => {
    const approve: any = { method: 'POST', originalUrl: `/campaigns/${C1}/approve`, body: {}, headers: { authorization: bearer() } };
    const a = await run(requireAuth(cfg, 'marketing_manager'), approve);
    expect(a.status).toHaveBeenCalledWith(403);
    expect(a.next).not.toHaveBeenCalled();
    const wrong: any = { method: 'POST', originalUrl: '/publish', body: { campaign_id: C2 }, headers: { authorization: bearer() } };
    expect((await run(requireAuth(cfg, 'marketing_manager'), wrong)).status).toHaveBeenCalledWith(403);
  });
  it('answers 403 where admin is required', async () => {
    const req: any = { method: 'GET', originalUrl: `/campaigns/${C1}`, body: {}, headers: { authorization: bearer() } };
    expect((await run(requireAuth(cfg, 'admin'), req)).status).toHaveBeenCalledWith(403);
  });
  it('answers 401 for a forged token and for a raw key', async () => {
    for (const authorization of [`Bearer ${mintServiceToken(OID, C1, 'x'.repeat(48))}`, `Bearer sched:${OID}:${KEY}`]) {
      const req: any = { method: 'POST', originalUrl: '/publish', body: { campaign_id: C1 }, headers: { authorization } };
      expect((await run(requireAuth(cfg, 'marketing_manager'), req)).status).toHaveBeenCalledWith(401);
    }
  });
  it('accepts a token signed with the previous key', async () => {
    process.env.SCHEDULER_SERVICE_KEY = 'n'.repeat(48);
    process.env.SCHEDULER_SERVICE_KEY_PREVIOUS = KEY;
    const req: any = { method: 'GET', originalUrl: `/campaigns/${C1}`, body: {}, headers: { authorization: bearer() } };
    expect((await run(requireAuth(cfg, 'marketing_manager'), req)).next).toHaveBeenCalled();
  });
});
