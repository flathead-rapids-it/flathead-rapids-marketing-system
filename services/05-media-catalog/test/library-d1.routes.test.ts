import request from 'supertest';
import { addAsset, addTag, makeQuery, newState, uuid, type FakeState } from './fakeDb';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';
process.env.AWS_EVENTBRIDGE_BUS = 'frys-events';

const mockEbSend = jest.fn();
let roles: string[] = ['marketing_manager'];
let signedIn = true;

jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => (global as any).__q(...a) } }));
jest.mock('../src/view-url', () => ({ viewUrl: async () => 'https://view.example/x' }));
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class { send = jest.fn(); },
  DeleteObjectCommand: class { constructor(public input: unknown) {} },
}));
jest.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: class { send = (...a: unknown[]) => mockEbSend(...a); },
  PutEventsCommand: class { constructor(public input: unknown) {} },
}));
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_c: unknown, need?: string) => (req: any, res: any, next: any) => {
    if (!signedIn) return res.status(401).json({ code: 'UNAUTHORIZED' });
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', name: 'Pat Manager', roles };
    if (need && !roles.includes(need) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    next();
  },
}));

import app from '../src/app';
import { clearTagCache } from '../src/routes/tags';

let s: FakeState;
beforeEach(() => {
  s = newState();
  (global as any).__q = makeQuery(s);
  roles = ['marketing_manager'];
  signedIn = true;
  mockEbSend.mockReset().mockResolvedValue({});
  clearTagCache();
});

describe('browser preflight (OPTIONS) answers 204 before any sign-in, on every new route', () => {
  const ID = uuid();
  it.each([
    '/tags',
    `/tags/${ID}`,
    '/assets/bulk',
    `/assets/${ID}`,
    '/collections',
    '/views',
    '/library/search',
  ])('OPTIONS %s', async (path) => {
    signedIn = false;
    const res = await request(app).options(path).set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'authorization,content-type');
    expect(res.status).toBe(204);
    expect(s.sql).toHaveLength(0);
  });

  it('without a token the real calls are still refused', async () => {
    signedIn = false;
    expect((await request(app).get('/tags')).status).toBe(401);
    expect((await request(app).post('/assets/bulk').send({})).status).toBe(401);
  });
});

describe('tags routes', () => {
  it('GET /tags lists tags with counts of visible photos, most used first', async () => {
    const a = addAsset(s);
    const hidden = addAsset(s, { status: 'deleted' });
    const goal = addTag(s, 'goal', { label: 'Goal' });
    const raft = addTag(s, 'raft');
    addTag(s, 'old', { merged_into: goal.id });
    for (const [asset, tag] of [[a, goal], [hidden, goal], [a, raft], [hidden, raft]] as const) s.links.push({ asset_id: asset.id, tag_id: tag.id, source: 'manual', created_by: null });
    s.links.push({ asset_id: addAsset(s).id, tag_id: goal.id, source: 'auto', created_by: null });
    const res = await request(app).get('/tags');
    expect(res.status).toBe(200);
    expect(res.body.data.map((t: any) => [t.name, t.count])).toEqual([['goal', 2], ['raft', 1]]);
  });

  it('GET /tags escapes typed wildcards and caps the limit', async () => {
    const calls: unknown[][] = [];
    (global as any).__q = async (...a: unknown[]) => (calls.push(a), { rows: [] });
    await request(app).get('/tags').query({ q: '50%_Off', limit: '9999' });
    expect(calls[0][1]).toEqual(['50\\%\\_off%', 500]);
    expect(String(calls[0][0])).not.toContain('50%');
  });

  it('POST /tags normalizes the name: 201 for a new tag, 200 for the same name again', async () => {
    const first = await request(app).post('/tags').send({ name: '  Spring   2026 ', kind: 'season' });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ name: 'spring 2026', label: 'Spring 2026', kind: 'season' });
    const again = await request(app).post('/tags').send({ name: 'SPRING 2026' });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(s.tags).toHaveLength(1);
  });

  it.each([[{ name: '' }], [{ name: 5 }], [{ name: 'x'.repeat(61) }], [{ name: 'ok', kind: 'nope' }], [{}]])('POST /tags rejects %j', async (body) => {
    expect((await request(app).post('/tags').send(body)).status).toBe(400);
    expect(s.tags).toHaveLength(0);
  });

  it('PATCH /tags/:id changes capitals and spaces only', async () => {
    const t = addTag(s, 'spring 2026', { label: 'spring 2026' });
    const ok = await request(app).patch(`/tags/${t.id}`).send({ label: 'Spring  2026', kind: 'season' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ label: 'Spring 2026', kind: 'season', name: 'spring 2026' });
    const word = await request(app).patch(`/tags/${t.id}`).send({ label: 'Fall 2026' });
    expect(word.status).toBe(400);
    expect(word.body.code).toBe('NAME_CHANGE');
    expect(s.tags[0].label).toBe('Spring 2026');
  });

  it('PATCH /tags/:id: 404 for unknown or bad ids, 409 for a merged tag, 400 for an empty body', async () => {
    expect((await request(app).patch('/tags/not-an-id').send({ label: 'x' })).status).toBe(404);
    expect((await request(app).patch(`/tags/${uuid()}`).send({ label: 'x' })).status).toBe(404);
    const keep = addTag(s, 'goal');
    const merged = addTag(s, 'goals', { merged_into: keep.id });
    expect((await request(app).patch(`/tags/${merged.id}`).send({ label: 'Goals' })).status).toBe(409);
    expect((await request(app).patch(`/tags/${keep.id}`).send({})).status).toBe(400);
  });

  it('tags need the marketing_manager role', async () => {
    roles = ['viewer'];
    expect((await request(app).get('/tags')).status).toBe(403);
    expect((await request(app).post('/tags').send({ name: 'x' })).status).toBe(403);
  });
});

describe('PATCH /assets/:id', () => {
  const patch = (id: string, body: object) => request(app).patch(`/assets/${id}`).send(body);

  it('lowercases tags, writes links and the JSON copy, and logs tag_added', async () => {
    const a = addAsset(s);
    const res = await patch(a.id, { tags: [' Goal ', 'goal', 'Team'] });
    expect(res.status).toBe(200);
    expect(res.body.tags).toEqual(['goal', 'team']);
    expect(s.links).toHaveLength(2);
    expect(s.activity).toEqual([expect.objectContaining({ asset_id: a.id, action: 'tag_added', actor_name: 'Pat Manager', diff: { tags: expect.arrayContaining(['goal', 'team']) } })]);
    expect(mockEbSend).toHaveBeenCalledTimes(1);
  });

  it('replacing the list removes tags and logs tag_removed', async () => {
    const a = addAsset(s, { tags: ['old', 'keep'] });
    await patch(a.id, { tags: ['keep', 'new'] });
    expect(s.activity.map((e) => [e.action, e.diff.tags])).toEqual([['tag_added', ['new']], ['tag_removed', ['old']]]);
  });

  it('merges metadata keys instead of replacing the object', async () => {
    const a = addAsset(s, { metadata: { event: 'Cup', purged_at: null, note: 'x' } });
    const res = await patch(a.id, { metadata: { note: 'y', extra: 1 } });
    expect(res.status).toBe(200);
    expect(res.body.metadata).toEqual({ event: 'Cup', purged_at: null, note: 'y', extra: 1 });
  });

  it.each([['purged_at'], ['purged_by']])('refuses metadata.%s', async (key) => {
    const a = addAsset(s);
    const res = await patch(a.id, { metadata: { [key]: 'x' } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('RESERVED_KEY');
    expect(s.sql).toHaveLength(0);
  });

  it('sets rating and flag and logs the old and new values', async () => {
    const a = addAsset(s, { rating: 2 });
    const res = await patch(a.id, { rating: 5, flag: 'pick' });
    expect(res.body).toMatchObject({ rating: 5, flag: 'pick' });
    expect(s.activity.map((e) => [e.action, e.diff])).toEqual([['rating', { from: 2, to: 5 }], ['flag', { from: null, to: 'pick' }]]);
  });

  it('writes no activity row when a value did not change', async () => {
    const a = addAsset(s, { title: 'Same', rating: 3 });
    await patch(a.id, { title: 'Same', rating: 3 });
    expect(s.activity).toHaveLength(0);
  });

  it('logs title changes with the old title', async () => {
    const a = addAsset(s, { title: 'Old' });
    await patch(a.id, { title: 'New' });
    expect(s.activity[0]).toMatchObject({ action: 'title', diff: { from: 'Old', to: 'New' } });
  });

  it.each([
    [{ rating: 6 }], [{ rating: -1 }], [{ rating: 2.5 }], [{ rating: '3' }], [{ flag: 'star' }], [{ title: 5 }],
    [{ tags: 'goal' }], [{ tags: [1] }], [{ tags: [''] }], [{ tags: ['x'.repeat(61)] }], [{ metadata: ['a'] }], [{ metadata: null }], [{ nothing: true }],
  ])('rejects %j with 400 and writes nothing', async (body) => {
    const a = addAsset(s);
    expect((await patch(a.id, body)).status).toBe(400);
    expect(s.sql).toHaveLength(0);
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('flag null clears the flag', async () => {
    const a = addAsset(s, { flag: 'reject' });
    expect((await patch(a.id, { flag: null })).body.flag).toBeNull();
  });

  it('404 for a missing, hidden or malformed id', async () => {
    const hidden = addAsset(s, { status: 'deleted' });
    expect((await patch(uuid(), { title: 'x' })).status).toBe(404);
    expect((await patch(hidden.id, { title: 'x' })).status).toBe(404);
    expect((await patch('nope', { title: 'x' })).status).toBe(404);
  });
});

describe('POST /assets/bulk', () => {
  const bulk = (body: object) => request(app).post('/assets/bulk').send(body);

  it.each([
    [{ ids: [], action: 'hide' }],
    [{ action: 'hide' }],
    [{ ids: ['nope'], action: 'hide' }],
    [{ ids: [uuid()], action: 'delete_forever' }],
    [{ ids: [uuid()], action: 'add_tags' }],
    [{ ids: [uuid()], action: 'add_tags', tags: [] }],
    [{ ids: [uuid()], action: 'set_rating', rating: 9 }],
    [{ ids: [uuid()], action: 'set_flag', flag: 'x' }],
    [{ ids: [uuid()], action: 'set_flag' }],
  ])('rejects %j with 400', async (body) => {
    expect((await bulk(body)).status).toBe(400);
    expect(s.sql).toHaveLength(0);
  });

  it('refuses more than 100 photos', async () => {
    const res = await bulk({ ids: Array.from({ length: 101 }, () => uuid()), action: 'set_rating', rating: 1 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TOO_MANY');
    expect(s.sql).toHaveLength(0);
  });

  it('accepts exactly 100 and answers per photo, with one activity row per changed photo', async () => {
    const assets = Array.from({ length: 100 }, () => addAsset(s));
    const res = await bulk({ ids: assets.map((a) => a.id), action: 'set_rating', rating: 4 });
    expect(res.status).toBe(200);
    expect(res.body.ok).toHaveLength(100);
    expect(res.body.failed).toEqual([]);
    expect(s.activity).toHaveLength(100);
    expect(assets.every((a) => a.rating === 4)).toBe(true);
  });

  it('add_tags: tags every photo, reports a missing id, and gives an Undo that removes only what was added', async () => {
    const a = addAsset(s);
    const b = addAsset(s, { tags: ['goal'] });
    const missing = uuid();
    const res = await bulk({ ids: [a.id, b.id, missing], action: 'add_tags', tags: ['Goal', 'Raft'] });
    expect(res.body.ok).toEqual([a.id, b.id]);
    expect(res.body.failed).toEqual([{ id: missing, code: 'NOT_FOUND' }]);
    expect(a.tags).toEqual(['goal', 'raft']);
    expect(b.tags).toEqual(['goal', 'raft']);
    expect(s.activity.map((e) => [e.asset_id, e.action, e.diff.tags])).toEqual([[a.id, 'tag_added', ['goal', 'raft']], [b.id, 'tag_added', ['raft']]]);
    expect(res.body.undo).toEqual(expect.arrayContaining([
      { action: 'remove_tags', tags: ['goal', 'raft'], ids: [a.id] },
      { action: 'remove_tags', tags: ['raft'], ids: [b.id] },
    ]));
  });

  it('add_tags to a photo that already has the tag changes nothing and writes no activity row', async () => {
    const a = addAsset(s);
    await bulk({ ids: [a.id], action: 'add_tags', tags: ['goal'] });
    s.activity.length = 0;
    const res = await bulk({ ids: [a.id], action: 'add_tags', tags: ['goal'] });
    expect(res.body.ok).toEqual([a.id]);
    expect(res.body.undo).toEqual([]);
    expect(s.activity).toHaveLength(0);
  });

  it('remove_tags: an unknown tag is a no-op and does not create a tag', async () => {
    const a = addAsset(s);
    await bulk({ ids: [a.id], action: 'add_tags', tags: ['goal'] });
    const res = await bulk({ ids: [a.id], action: 'remove_tags', tags: ['goal', 'never-existed'] });
    expect(res.body.ok).toEqual([a.id]);
    expect(a.tags).toEqual([]);
    expect(s.tags.map((t) => t.name)).toEqual(['goal']);
    expect(res.body.undo).toEqual([{ action: 'add_tags', tags: ['goal'], ids: [a.id] }]);
  });

  it('set_rating and set_flag keep the old value in the activity diff and in the Undo, grouped by value', async () => {
    const a = addAsset(s, { rating: 2 });
    const b = addAsset(s, { rating: 2 });
    const c = addAsset(s, { rating: 5 });
    const res = await bulk({ ids: [a.id, b.id, c.id], action: 'set_rating', rating: 0 });
    expect(s.activity.map((e) => e.diff)).toEqual([{ from: 2, to: 0, bulk: true }, { from: 2, to: 0, bulk: true }, { from: 5, to: 0, bulk: true }]);
    expect(res.body.undo).toEqual([{ action: 'set_rating', rating: 2, ids: [a.id, b.id] }, { action: 'set_rating', rating: 5, ids: [c.id] }]);

    const flag = await bulk({ ids: [a.id], action: 'set_flag', flag: 'reject' });
    expect(a.flag).toBe('reject');
    expect(flag.body.undo).toEqual([{ action: 'set_flag', flag: null, ids: [a.id] }]);
  });

  it('hide: refuses photos in a waiting, approved or scheduled campaign (ASSET_IN_USE) and hides the rest', async () => {
    const free = addAsset(s);
    const used = addAsset(s);
    s.blocked.add(used.id);
    const res = await bulk({ ids: [free.id, used.id], action: 'hide' });
    expect(res.body.ok).toEqual([free.id]);
    expect(res.body.failed).toEqual([{ id: used.id, code: 'ASSET_IN_USE' }]);
    expect(free.status).toBe('deleted');
    expect(used.status).toBe('active');
    expect(s.activity).toEqual([expect.objectContaining({ asset_id: free.id, action: 'hidden' })]);
    expect(s.events).toEqual([expect.objectContaining({ asset_id: free.id, by: 'a1b2c3d4-0000-4000-8000-00000000aaaa' })]);
  });

  it('does not touch a photo that is already hidden', async () => {
    const hidden = addAsset(s, { status: 'deleted' });
    const res = await bulk({ ids: [hidden.id], action: 'set_rating', rating: 3 });
    expect(res.body.failed).toEqual([{ id: hidden.id, code: 'NOT_FOUND' }]);
    expect(hidden.rating).toBeNull();
  });

  it('a photo whose write fails is reported and the others still go through', async () => {
    const a = addAsset(s);
    const b = addAsset(s);
    s.failActivity = true;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await bulk({ ids: [a.id, b.id], action: 'set_rating', rating: 1 });
    expect(res.status).toBe(200);
    expect(res.body.ok).toEqual([]);
    expect(res.body.failed).toEqual([{ id: a.id, code: 'ERROR' }, { id: b.id, code: 'ERROR' }]);
    expect(res.body.undo).toEqual([]);
  });

  it('needs the marketing_manager role', async () => {
    roles = ['viewer'];
    expect((await bulk({ ids: [uuid()], action: 'hide' })).status).toBe(403);
  });
});
