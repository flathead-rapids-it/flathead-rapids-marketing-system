import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

const mockQuery = jest.fn();
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('@aws-sdk/client-s3', () => ({ S3Client: class { send = jest.fn(); }, DeleteObjectCommand: class { constructor(public input: any) {} }, GetObjectCommand: class { constructor(public input: any) {} } }));
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: async () => 'https://signed/x' }));
jest.mock('@aws-sdk/client-eventbridge', () => ({ EventBridgeClient: class { send = jest.fn(); }, PutEventsCommand: class { constructor(public input: unknown) {} } }));
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', roles };
    next();
  },
}));

import app from '../src/app';
import { encodeCursor } from '../src/cursor';
import { decodeSearchCursor, encodeSearchCursor } from '../src/search/cursor';

const A = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const B = '4f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const SOCCER = '5f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const GOAL = '6f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const mgr = { 'x-test-roles': 'marketing_manager' };

const asset = (id: string, key: string) => ({ id, storage_key: `assets/${id}.jpg`, media_type: 'photo', cursor_key: key });

function respond(over: { rows?: any[]; tags?: any[] } = {}) {
  mockQuery.mockImplementation(async (q: string, params: any[]) => {
    if (q.startsWith('SELECT id, name, label, merged_into FROM tags WHERE name IN')) {
      const all = over.tags ?? [{ id: SOCCER, name: 'soccer', label: 'Soccer', merged_into: null }, { id: GOAL, name: 'goal', label: 'Goal', merged_into: null }];
      return { rows: all.filter((t) => params.includes(t.name)) };
    }
    if (q.includes('FROM asset_thumbs') || q.includes('FROM asset_playback')) return { rows: [] };
    if (q.includes('GROUP BY 1, 2, 3')) return { rows: [{ media_type: 'photo', rating: 0, flag: 'none', n: '3' }, { media_type: 'photo', rating: 4, flag: 'pick', n: '2' }, { media_type: 'video', rating: 0, flag: 'none', n: '1' }] };
    if (q.includes('FROM asset_tags l JOIN tags')) return { rows: [{ name: 'soccer', label: 'Soccer', n: '5' }] };
    if (q.includes('no_rating')) return { rows: [{ no_rating: '0', no_name: '2' }] };
    return { rows: over.rows ?? [] };
  });
}

const searchSql = () => mockQuery.mock.calls.map((c) => c[0] as string).find((q) => q.includes('FROM media_assets WHERE'))!;
const searchParams = () => mockQuery.mock.calls.find((c) => (c[0] as string).includes('FROM media_assets WHERE'))![1] as unknown[];

beforeEach(() => {
  mockQuery.mockReset();
  respond();
});

describe('GET /library/search', () => {
  it('needs the marketing team', async () => {
    expect((await request(app).get('/library/search').set('x-test-roles', 'volunteer')).status).toBe(403);
    expect((await request(app).get('/library/facets').set('x-test-roles', '')).status).toBe(403);
  });

  it('answers a browser preflight with 204 before any sign-in check', async () => {
    expect((await request(app).options('/library/search')).status).toBe(204);
    expect((await request(app).options('/library/facets')).status).toBe(204);
    const pre = await request(app).options('/library/search?person=7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e61').set('Origin', 'https://x').set('Access-Control-Request-Method', 'GET');
    expect(pre.status).toBe(204);
  });

  it('the person filter is closed to people outside the marketing team', async () => {
    expect((await request(app).get('/library/search?person=7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e61').set('x-test-roles', 'volunteer')).status).toBe(403);
  });

  it('sorts by added, newest first, with id as the tie-breaker', async () => {
    respond({ rows: [asset(A, '2026-01-02 00:00:00+00')] });
    const res = await request(app).get('/library/search').set(mgr);
    expect(res.status).toBe(200);
    expect(searchSql()).toContain('ORDER BY created_at DESC, id DESC');
    expect(searchSql()).toContain('created_at IS NOT NULL');
    expect(res.body.next_cursor).toBeNull();
    expect(res.body.data[0].cursor_key).toBeUndefined();
  });

  it.each([
    ['taken', 'sort_at', 'desc', 'DESC'],
    ['edited', 'updated_at', 'asc', 'ASC'],
    ['name', 'name_sort', 'asc', 'ASC'],
    ['size', 'size_bytes', 'desc', 'DESC'],
    ['rating', 'rating', 'desc', 'DESC'],
  ])('sort=%s orders by %s %s', async (sort, col, dir, SQLDIR) => {
    await request(app).get(`/library/search?sort=${sort}&dir=${dir}`).set(mgr);
    expect(searchSql()).toContain(`ORDER BY ${col} ${SQLDIR}, id ${SQLDIR}`);
  });

  it('refuses an unknown sort or direction', async () => {
    expect((await request(app).get('/library/search?sort=title;DROP').set(mgr)).status).toBe(400);
    expect((await request(app).get('/library/search?dir=sideways').set(mgr)).status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('pages: the next cursor holds the last key, and the next page continues after it', async () => {
    respond({ rows: [asset(A, 'b.jpg'), asset(B, 'c.jpg')] });
    const first = await request(app).get('/library/search?sort=name&dir=asc&limit=1').set(mgr);
    expect(first.body.data).toHaveLength(1);
    expect(decodeSearchCursor(first.body.next_cursor)).toEqual({ s: 'name', d: 'asc', k: 'b.jpg', id: A });

    mockQuery.mockClear();
    respond({ rows: [asset(B, 'c.jpg')] });
    const second = await request(app).get(`/library/search?sort=name&dir=asc&limit=1&cursor=${first.body.next_cursor}`).set(mgr);
    expect(second.status).toBe(200);
    expect(searchSql()).toContain('(name_sort, id) > ($1::text, $2::uuid)');
    expect(searchParams().slice(0, 2)).toEqual(['b.jpg', A]);
  });

  it('descending paging uses <', async () => {
    const cursor = encodeSearchCursor({ s: 'size', d: 'desc', k: '1048576', id: A });
    await request(app).get(`/library/search?sort=size&cursor=${cursor}`).set(mgr);
    expect(searchSql()).toContain('(size_bytes, id) < ($1::bigint, $2::uuid)');
  });

  it('refuses a v1 cursor, a cursor from another sort, and junk', async () => {
    const v1 = encodeCursor({ m: 'added', t: '2026-01-01T00:00:00Z', id: A });
    expect((await request(app).get(`/library/search?cursor=${v1}`).set(mgr)).status).toBe(400);
    const other = encodeSearchCursor({ s: 'name', d: 'asc', k: 'a', id: A });
    expect((await request(app).get(`/library/search?sort=size&cursor=${other}`).set(mgr)).status).toBe(400);
    expect((await request(app).get('/library/search?cursor=junk').set(mgr)).status).toBe(400);
    const evil = encodeSearchCursor({ s: 'size', d: 'desc', k: '1; DROP', id: A });
    expect((await request(app).get(`/library/search?sort=size&cursor=${evil}`).set(mgr)).status).toBe(400);
  });

  it('GET /assets refuses a v2 cursor', async () => {
    const v2 = encodeSearchCursor({ s: 'added', d: 'desc', k: '2026-01-01 00:00:00+00', id: A });
    expect((await request(app).get(`/assets?cursor=${v2}`).set(mgr)).status).toBe(400);
  });

  it('tags: all (default) needs every tag, any needs one', async () => {
    await request(app).get('/library/search?tags=Soccer,goal').set(mgr);
    expect(searchSql()).toContain('GROUP BY asset_id HAVING COUNT(*) = $3');
    expect(searchParams().slice(0, 3)).toEqual([SOCCER, GOAL, 2]);
    mockQuery.mockClear();
    respond();
    await request(app).get('/library/search?tags=soccer,goal&tag_mode=any').set(mgr);
    expect(searchSql()).not.toContain('HAVING');
  });

  it('a multi-word tag stays one tag (commas separate)', async () => {
    respond({ tags: [{ id: SOCCER, name: 'spring 2026', label: 'Spring 2026', merged_into: null }] });
    await request(app).get('/library/search?tags=Spring%202026').set(mgr);
    expect(searchParams()[0]).toBe(SOCCER);
  });

  it('an unknown tag in all mode returns nothing without a photo query', async () => {
    const res = await request(app).get('/library/search?tags=soccer,nope').set(mgr);
    expect(res.body).toEqual({ data: [], next_cursor: null });
    expect(mockQuery.mock.calls.some((c) => (c[0] as string).includes('FROM media_assets WHERE'))).toBe(false);
  });

  it('not_tags uses NOT EXISTS, never NOT IN', async () => {
    await request(app).get('/library/search?not_tags=goal').set(mgr);
    expect(searchSql()).toContain('NOT EXISTS (SELECT 1 FROM asset_tags x WHERE x.asset_id = media_assets.id AND x.tag_id IN ($1))');
    expect(searchSql()).not.toContain('NOT IN');
  });

  it('no_tags finds photos with no tag link', async () => {
    await request(app).get('/library/search?no_tags=1').set(mgr);
    expect(searchSql()).toContain('NOT EXISTS (SELECT 1 FROM asset_tags x WHERE x.asset_id = media_assets.id)');
    expect((await request(app).get('/library/search?no_tags=1&tags=soccer').set(mgr)).status).toBe(400);
  });

  it('q escapes % and _ and also looks at tag names', async () => {
    await request(app).get('/library/search?q=50%25_off').set(mgr);
    expect(searchParams()).toEqual(['%50\\%\\_off%', '50\\%\\_off%', 51]);
    expect(searchSql()).toContain('original_name ILIKE $1');
    expect(searchSql()).toContain('name LIKE $2');
    expect((await request(app).get(`/library/search?q=${'x'.repeat(101)}`).set(mgr)).status).toBe(400);
  });

  it('rating_min and flag', async () => {
    await request(app).get('/library/search?rating_min=3&flag=pick').set(mgr);
    expect(searchSql()).toContain('rating >= $1');
    expect(searchSql()).toContain('flag = $2');
    mockQuery.mockClear();
    respond();
    await request(app).get('/library/search?flag=none').set(mgr);
    expect(searchSql()).toContain('flag IS NULL');
    expect((await request(app).get('/library/search?rating_min=9').set(mgr)).status).toBe(400);
    expect((await request(app).get('/library/search?flag=bad').set(mgr)).status).toBe(400);
  });

  it('hidden photos are for admins only', async () => {
    expect((await request(app).get('/library/search?status=deleted').set(mgr)).status).toBe(403);
    const res = await request(app).get('/library/search?status=deleted').set({ 'x-test-roles': 'admin' });
    expect(res.status).toBe(200);
    expect(searchSql()).toContain("status = 'deleted'");
    expect(searchSql()).toContain("metadata->>'purged_at' IS NULL");
  });

  it('caps the page size at 100', async () => {
    await request(app).get('/library/search?limit=100000').set(mgr);
    expect(searchParams().at(-1)).toBe(101);
  });
});

describe('GET /library/facets', () => {
  it('counts by type, rating and flag, top tags with no filter, and sorts_ready', async () => {
    const res = await request(app).get('/library/facets').set(mgr);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      total: 6,
      by_type: { photo: 5, video: 1 },
      by_rating: { '0': 4, '4': 2 },
      by_flag: { none: 4, pick: 2 },
      tags: [{ name: 'soccer', label: 'Soccer', count: 5 }],
      sorts_ready: { name: false, rating: true },
    });
  });

  it('skips tag counts when a filter is set, and refuses hidden for non-admins', async () => {
    const res = await request(app).get('/library/facets?media_type=photo').set(mgr);
    expect(res.body.tags).toBeNull();
    expect((await request(app).get('/library/facets?status=deleted').set(mgr)).status).toBe(403);
  });
});

describe('Uploaded by picker', () => {
  const P = 'Pat Smith';
  const E = 'pat@example.com';

  it('answers a preflight and needs the marketing team', async () => {
    expect((await request(app).options('/library/uploaders')).status).toBe(204);
    expect((await request(app).get('/library/uploaders').set('x-test-roles', 'volunteer')).status).toBe(403);
  });

  it('lists one row per (name, contact) pair, so a shared email or a shared name stays split', async () => {
    mockQuery.mockResolvedValue({
      rows: [
        { name: 'Pat Smith', contact: E, kind: 'email', n: '3' },
        { name: 'Patricia S', contact: E, kind: 'email', n: '2' },
        { name: 'Sam Lee', contact: 'sam@a.com', kind: 'email', n: '1' },
        { name: 'Sam Lee', contact: 'sam@b.com', kind: 'email', n: '4' },
        { name: '', contact: '', kind: null, n: '9' },
      ],
    });
    const res = await request(app).get('/library/uploaders').set(mgr);
    expect(res.status).toBe(200);
    expect(mockQuery.mock.calls[0][0]).toContain('GROUP BY 1, 2');
    expect(res.body.data).toHaveLength(5);
    expect(res.body.data[0]).toEqual({ name: P, contact: E, kind: 'email', count: 3 });
    expect(res.body.data[4]).toEqual({ name: '', contact: '', kind: null, count: 9 });
  });

  it('filters by the exact pair: both columns, as parameters', async () => {
    await request(app).get(`/library/search?uploader_name=${encodeURIComponent(P)}&uploader_contact=${encodeURIComponent(E)}`).set(mgr);
    expect(searchSql()).toContain('uploader_name = $1');
    expect(searchSql()).toContain('uploader_contact = $2');
    expect(searchSql()).not.toContain('ILIKE');
    expect(searchParams().slice(0, 2)).toEqual([P, E]);
  });

  it('filters by person: confirmed faces of any of the people, as parameters', async () => {
    const A = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e61';
    const B = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e62';
    const res = await request(app).get(`/library/search?person=${A},${B}&person=${A}`).set(mgr);
    expect(res.status).toBe(200);
    expect(searchSql()).toContain('FROM face_detections d JOIN face_group_person l');
    expect(searchSql()).toContain("l.valid_to IS NULL");
    expect(searchSql()).toContain("(d.review_state IS NULL OR d.review_state = 'confirmed')");
    expect(searchSql()).toContain('l.person_id IN ($1, $2)');
    expect(searchParams().slice(0, 2)).toEqual([A, B]);
  });

  it('refuses a person that is not an id, and more than 100', async () => {
    expect((await request(app).get('/library/search?person=nope').set(mgr)).status).toBe(400);
    const many = Array.from({ length: 101 }, (_, i) => `7a2b8c1e-5d4a-4e9b-9c7a-${String(i).padStart(12, '0')}`).join(',');
    expect((await request(app).get(`/library/search?person=${many}`).set(mgr)).status).toBe(400);
  });

  it('is not a face filter when no person is given', async () => {
    await request(app).get('/library/search').set(mgr);
    expect(searchSql()).not.toContain('face_detections');
  });

  it('with only the email, matches every name from that email', async () => {
    await request(app).get(`/library/search?uploader_contact=${encodeURIComponent(E)}`).set(mgr);
    expect(searchSql()).toContain('uploader_contact = $1');
    expect(searchSql()).not.toContain('uploader_name =');
  });

  it('with only the name, matches that name from every email', async () => {
    await request(app).get(`/library/search?uploader_name=${encodeURIComponent('Sam Lee')}`).set(mgr);
    expect(searchSql()).toContain('uploader_name = $1');
    expect(searchSql()).not.toContain('uploader_contact =');
  });

  it('empty name and contact mean photos from before tracking', async () => {
    await request(app).get('/library/search?uploader_name=&uploader_contact=').set(mgr);
    expect(searchSql()).toContain("COALESCE(uploader_name, '') = ''");
    expect(searchSql()).toContain("COALESCE(uploader_contact, '') = ''");
  });

  it('counts the pair as a filter for facets (no top tags)', async () => {
    const res = await request(app).get(`/library/facets?uploader_contact=${encodeURIComponent(E)}`).set(mgr);
    expect(res.body.tags).toBeNull();
  });
});
