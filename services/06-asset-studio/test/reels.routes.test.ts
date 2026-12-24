import express from 'express';
import request from 'supertest';
import { createReelsRouter } from '../src/routes/reels';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', roles };
    next();
  },
}));

const ID = '11111111-2222-4333-8444-555555555555';
const ID2 = '22222222-3333-4444-8555-666666666666';
const ASSET = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const V1 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e61';
const NO_LIB = { title: null, audio_id: null, audio_title: null, audio_artist: null, photo_count: null, archived_at: null };
const NO_POSTS = { published: { facebook: 0, instagram: 0 }, dry_run: 0, failed: 0, unknown: 0, last_posted_at: null };
const MGR = { 'x-test-roles': 'marketing_manager' };

let asset: any;
let variant: any;
let reel: any;
let present: Set<string>;
let otherUses: boolean;
let publishOpts: any[];
let inserts: any[];
let updates: any[];
let published: string[];
let publishFails: boolean;
let listRows: any[] | null;
let listArgs: { sql: string; params: any[] } | null;
let users: any[];
let s3Calls: string[];
let s3Fail: string | null;
let order: string[];
let sumRows: any[];
let sumCalls: any[];
let seenSql: string[] = [];
let usageCampaigns: any[];
let usagePosts: any[];
let patched: any[];
let patchRow: any;

const app = () => {
  const a = express();
  a.use(express.json());
  a.use(
    createReelsRouter({
      bucket: 'b',
      s3: {
        send: async (cmd: any) => {
          const key = cmd.input.Key;
          order.push(`s3:${key}`);
          s3Calls.push(key);
          if (s3Fail && key.endsWith(s3Fail)) throw new Error('s3 down');
          if (cmd.constructor.name === 'HeadObjectCommand' && !present.has(key)) throw Object.assign(new Error('nf'), { name: 'NotFound', $metadata: { httpStatusCode: 403 } });
          return {};
        },
      } as any,
      auth: { tenantId: 't', clientId: 'c' },
      sign: async (_b, key, secs) => `https://signed/${key}?s=${secs}`,
      publish: async (id, opts) => {
        if (publishFails) throw new Error('bus down');
        published.push(id);
        publishOpts.push(opts);
      },
      db: {
        query: async (sql: string, params: any[] = []) => {
          seenSql.push(sql);
          if (sql.startsWith('INSERT INTO reel_renders')) {
            inserts.push(params);
            return { rows: [{ id: ID, kind: params[0], spec: JSON.parse(params[1]), status: 'pending', created_by: params[2], storage_key: null, size_bytes: null, title: params[3], audio_id: params[4], audio_title: params[5], audio_artist: params[6], photo_count: params[7] }] };
          }
          if (sql.includes('audio_id = $1 AND id <>')) return { rows: otherUses ? [{}] : [] };
          if (sql.startsWith('DELETE FROM reel_renders')) return void order.push('db:delete') ?? { rows: [] };
          if (sql.includes('JOIN published_posts')) return void sumCalls.push({ sql, params }) ?? { rows: sumRows };
          if (sql.includes('i.created_at')) return { rows: usageCampaigns };
          if (sql.includes('FROM published_posts')) return { rows: usagePosts };
          if (sql.startsWith('UPDATE reel_renders') && sql.includes('RETURNING')) return void patched.push({ sql, params }) ?? { rows: patchRow ? [patchRow] : [] };
          if (sql.includes('cursor_ts')) return void (listArgs = { sql, params }) ?? { rows: listRows ?? (reel ? [reel] : []) };
          if (sql.includes('FROM media_item_reels')) return { rows: users };
          if (sql.startsWith('UPDATE reel_renders')) return void updates.push(params) ?? { rows: [] };
          if (sql.includes('FROM reel_renders')) return { rows: reel ? [reel] : [] };
          if (sql.includes('FROM asset_variants')) return { rows: variant ? [variant] : [] };
          if (sql.includes('FROM media_assets') && sql.includes('media_type')) return { rows: asset ? [asset] : [] };
          if (sql.includes('FROM media_assets')) return { rows: [{ id: ASSET }] };
          return { rows: [] };
        },
      },
    })
  );
  return a;
};

const videoBody = { kind: 'video', spec: { asset_id: ASSET, start_ms: 0, end_ms: 10000, crop: { x: 0, y: 0, w: 1080, h: 1920 } } };
const showBody = { kind: 'slideshow', spec: { photos: [V1, V1, V1].map((v) => ({ variant_id: v, ms: 3000 })), motion: 'pan', fade_ms: 500 } };

beforeEach(() => {
  asset = { media_type: 'video', size_bytes: '1000' };
  variant = { asset_id: ASSET, preset: 'story', status: 'complete' };
  reel = { id: ID, kind: 'video', spec: {}, status: 'complete', storage_key: `reels/${ID}.mp4`, poster_key: `reels/${ID}.jpg`, width: 1080, height: 1920, duration_ms: 10000, size_bytes: '5000000' };
  present = new Set(); otherUses = false; publishOpts = [];
  listRows = null; listArgs = null; users = []; s3Calls = []; s3Fail = null; order = [];
  seenSql = []; sumRows = []; sumCalls = []; usageCampaigns = []; usagePosts = []; patched = []; patchRow = { ...reel };
  inserts = []; updates = []; published = []; publishFails = false;
});

describe('POST /reels', () => {
  it('needs the marketing role', async () => {
    expect((await request(app()).post('/reels').send(videoBody)).status).toBe(403);
    expect((await request(app()).post('/reels').set({ 'x-test-roles': 'viewer' }).send(videoBody)).status).toBe(403);
  });
  it('saves a pending video row, starts the render, answers 202 without storage keys', async () => {
    const res = await request(app()).post('/reels').set(MGR).send(videoBody);
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ id: ID, kind: 'video', status: 'pending', created_by: 'u1' });
    expect(res.body.data).not.toHaveProperty('storage_key');
    expect(inserts[0][0]).toBe('video');
    expect(published).toEqual([ID]);
  });
  it('accepts a slideshow of story post images', async () => {
    const res = await request(app()).post('/reels').set(MGR).send(showBody);
    expect(res.status).toBe(202);
    expect(JSON.parse(inserts[0][1]).motion).toBe('pan');
  });
  it.each([
    ['a bad body', { kind: 'video', spec: { ...videoBody.spec, end_ms: 1000 } }, 400],
    ['no kind', {}, 400],
  ])('400 for %s', async (_n, body, status) => {
    const res = await request(app()).post('/reels').set(MGR).send(body);
    expect(res.status).toBe(status);
    expect(inserts).toHaveLength(0);
    expect(published).toHaveLength(0);
  });
  it('404 for a missing video, 422 for a photo or a too-large video', async () => {
    asset = undefined;
    expect((await request(app()).post('/reels').set(MGR).send(videoBody)).status).toBe(404);
    asset = { media_type: 'photo', size_bytes: '1' };
    expect((await request(app()).post('/reels').set(MGR).send(videoBody)).status).toBe(422);
    asset = { media_type: 'video', size_bytes: '1600000000' };
    expect((await request(app()).post('/reels').set(MGR).send(videoBody)).body.code).toBe('TOO_LARGE');
  });
  it('422 when a photo has no complete story post image, 404 when it does not exist', async () => {
    variant = { ...variant, preset: 'square' };
    expect((await request(app()).post('/reels').set(MGR).send(showBody)).status).toBe(422);
    variant = undefined;
    expect((await request(app()).post('/reels').set(MGR).send(showBody)).status).toBe(404);
  });
  it('if the render cannot be started the row is marked failed and the caller gets 502', async () => {
    publishFails = true;
    const res = await request(app()).post('/reels').set(MGR).send(videoBody);
    expect(res.status).toBe(502);
    expect(updates[0]).toEqual([ID, 'Could not start the render']);
  });
});

describe('GET /reels/:id', () => {
  it('returns the row', async () => {
    const res = await request(app()).get(`/reels/${ID}`).set(MGR);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: ID, status: 'complete', size_bytes: 5000000 });
    expect(res.body.data).not.toHaveProperty('poster_key');
  });
  it('404 for a bad or unknown id', async () => {
    expect((await request(app()).get('/reels/nope').set(MGR)).status).toBe(404);
    reel = undefined;
    expect((await request(app()).get(`/reels/${ID}`).set(MGR)).status).toBe(404);
  });
});

describe('GET /reels/:id/view-url', () => {
  it('signs the video and its poster for one hour', async () => {
    const res = await request(app()).get(`/reels/${ID}/view-url`).set(MGR);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      url: `https://signed/reels/${ID}.mp4?s=3600`,
      poster_url: `https://signed/reels/${ID}.jpg?s=3600`,
      expires_in: 3600, width: 1080, height: 1920, duration_ms: 10000, mime_type: 'video/mp4',
    });
  });
  it('names the track the render was made for, or null', async () => {
    expect((await request(app()).get(`/reels/${ID}/view-url`).set(MGR)).body).toMatchObject({ audio_id: null, audio_title: null, audio_artist: null });
    Object.assign(reel, { audio_id: '555', audio_title: 'Go Go Go', audio_artist: 'Dhruv' });
    expect((await request(app()).get(`/reels/${ID}/view-url`).set(MGR)).body).toMatchObject({ audio_id: '555', audio_title: 'Go Go Go', audio_artist: 'Dhruv' });
  });
  it('null poster when there is none, 409 until complete', async () => {
    reel.poster_key = null;
    expect((await request(app()).get(`/reels/${ID}/view-url`).set(MGR)).body.poster_url).toBeNull();
    reel.status = 'processing';
    expect((await request(app()).get(`/reels/${ID}/view-url`).set(MGR)).status).toBe(409);
  });
  it('needs the role', async () => {
    expect((await request(app()).get(`/reels/${ID}/view-url`)).status).toBe(403);
  });
});

describe('GET /reels', () => {
  it('needs the marketing role', async () => {
    expect((await request(app()).get('/reels')).status).toBe(403);
  });
  it('lists a short summary: no spec, no storage keys, a poster link only when complete', async () => {
    listRows = [
      { id: ID, kind: 'slideshow', status: 'failed', error: 'x', created_by: 'u1', created_at: 'T', duration_ms: null, spec: { secret: 1 }, storage_key: 'reels/a.mp4', poster_key: 'reels/a.jpg', cursor_ts: 'C' },
      { id: ID2, kind: 'video', status: 'complete', error: null, created_by: 'u1', created_at: 'T', duration_ms: 9000, poster_key: 'reels/b.jpg', cursor_ts: 'C' },
    ];
    const res = await request(app()).get('/reels?limit=500').set(MGR);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { id: ID, kind: 'slideshow', status: 'failed', error: 'x', created_by: 'u1', created_at: 'T', duration_ms: null, poster_url: null, ...NO_LIB, used_in: 0, posts: NO_POSTS },
      { id: ID2, kind: 'video', status: 'complete', error: null, created_by: 'u1', created_at: 'T', duration_ms: 9000, poster_url: 'https://signed/reels/b.jpg?s=3600', ...NO_LIB, used_in: 0, posts: NO_POSTS },
    ]);
    expect(res.body.next_cursor).toBeNull();
    expect(listArgs!.params).toEqual([51]);
    expect(listArgs!.sql).toContain("created_by NOT LIKE 'system:creative-%'"); // L6: ad render rows are not Reels a person made
  });
  it('pages: asks for one extra row, hands back a cursor, and reads it on the next call', async () => {
    listRows = [1, 2, 3].map((n) => ({ id: ID, kind: 'video', status: 'complete', error: null, created_by: 'u', created_at: 'T', duration_ms: 1, poster_key: null, cursor_ts: `2026-12-0${n} 10:00:00.123456+00` }));
    const first = await request(app()).get('/reels?limit=2').set(MGR);
    expect(listArgs!.params).toEqual([3]);
    expect(first.body.data).toHaveLength(2);
    expect(first.body.next_cursor).toBe(`2026-12-02 10:00:00.123456+00_${ID}`);
    await request(app()).get('/reels').query({ limit: 2, before: first.body.next_cursor }).set(MGR);
    expect(listArgs!.params).toEqual([3, '2026-12-02 10:00:00.123456+00', ID]);
    expect(listArgs!.sql).toContain('(created_at, id) < ($2::timestamptz, $3::uuid)');
  });
  it('filters: ids, q, status, archived, with values passed as parameters', async () => {
    const res = await request(app()).get(`/reels?ids=${ID},${ID2}&q=100%25_a&status=complete&archived=0`).set(MGR);
    expect(res.status).toBe(200);
    expect(listArgs!.params).toEqual([51, [ID, ID2], '%100\\%\\_a%', 'complete']);
    expect(listArgs!.sql).toContain('id = ANY($2::uuid[])');
    expect(listArgs!.sql).toContain('title ILIKE $3');
    expect(listArgs!.sql).toContain('status = $4');
    expect(listArgs!.sql).toContain('archived_at IS NULL');
  });
  it('ids asks for up to 50 rows, and the cursor stays $2 and $3', async () => {
    await request(app()).get(`/reels?ids=${ID}`).set(MGR);
    expect(listArgs!.params[0]).toBe(51);
    await request(app()).get(`/reels?archived=1&before=${encodeURIComponent(`2026-12-02 10:00:00+00_${ID}`)}`).set(MGR);
    expect(listArgs!.params).toEqual([21, '2026-12-02 10:00:00+00', ID]);
    expect(listArgs!.sql).toContain('archived_at IS NOT NULL');
  });
  it('400 for a bad ids, status or archived value', async () => {
    for (const q of ['ids=nope', 'ids=', 'status=x', 'archived=2', `q=${'a'.repeat(101)}`]) {
      expect((await request(app()).get(`/reels?${q}`).set(MGR)).status).toBe(400);
    }
  });
  it('400 for a cursor that is not one', async () => {
    expect((await request(app()).get('/reels?before=x%27%3Bdrop').set(MGR)).status).toBe(400);
  });
});

describe('DELETE /reels/:id', () => {
  it('needs the marketing role', async () => {
    expect((await request(app()).delete(`/reels/${ID}`)).status).toBe(403);
  });
  it('removes the video, the poster, the preview, then the row', async () => {
    const res = await request(app()).delete(`/reels/${ID}`).set(MGR);
    expect(res.status).toBe(204);
    expect(order).toEqual([`s3:reels/${ID}.mp4`, `s3:reels/${ID}.jpg`, `s3:reels/${ID}-preview.mp4`, 'db:delete']);
  });
  it('404 for a bad or unknown id, and nothing is touched', async () => {
    expect((await request(app()).delete('/reels/nope').set(MGR)).status).toBe(404);
    reel = null;
    expect((await request(app()).delete(`/reels/${ID}`).set(MGR)).status).toBe(404);
    expect(order).toEqual([]);
  });
  it('409 while it renders, but a stuck one can go', async () => {
    reel = { ...reel, status: 'processing', updated_at: new Date().toISOString() };
    const res = await request(app()).delete(`/reels/${ID}`).set(MGR);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('REEL_RENDERING');
    expect(order).toEqual([]);
    reel = { ...reel, updated_at: new Date(Date.now() - 30 * 60_000).toISOString() };
    expect((await request(app()).delete(`/reels/${ID}`).set(MGR)).status).toBe(204);
  });
  it('409 when a campaign uses it, naming the campaign, and nothing is deleted', async () => {
    users = [{ name: 'Summer Reel', status: 'scheduled' }];
    const res = await request(app()).delete(`/reels/${ID}`).set(MGR);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('REEL_IN_USE');
    expect(res.body.message).toContain('Summer Reel: scheduled');
    expect(order).toEqual([]);
  });
  it('the delete guard and the usage view also read Reels of media items of an objective', async () => {
    users = [{ name: 'Spring signups', status: 'approved' }];
    expect((await request(app()).delete(`/reels/${ID}`).set(MGR)).status).toBe(409);
    expect(seenSql.some((q) => q.includes('FROM media_item_reels mr JOIN media_items i') && q.includes('JOIN objectives o'))).toBe(true);
    await request(app()).get(`/reels/${ID}/usage`).set(MGR);
    expect(seenSql.filter((q) => q.includes('FROM media_item_reels mr')).length).toBeGreaterThanOrEqual(2);
  });
  it('keeps the row when a file delete fails, so no row points at a missing file', async () => {
    s3Fail = '.jpg';
    const res = await request(app()).delete(`/reels/${ID}`).set(MGR);
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('DELETE_FAILED');
    expect(order).not.toContain('db:delete');
    s3Fail = null;
    expect((await request(app()).delete(`/reels/${ID}`).set(MGR)).status).toBe(204);
  });
});

describe('POST /reels meta', () => {
  const meta = { title: '  Summer rapids ', audio: { id: 'a1', title: 'Song', artist: 'Band' } };
  it('copies title, music and the photo count into the row', async () => {
    const res = await request(app()).post('/reels').set(MGR).send({ ...showBody, meta });
    expect(res.status).toBe(202);
    expect(inserts[0].slice(3)).toEqual(['Summer rapids', 'a1', 'Song', 'Band', 3]);
    expect(res.body.data).toMatchObject({ title: 'Summer rapids', audio_id: 'a1', photo_count: 3 });
  });
  it('stays null without meta, and a video has no photo count', async () => {
    await request(app()).post('/reels').set(MGR).send(videoBody);
    expect(inserts[0].slice(3)).toEqual([null, null, null, null, null]);
  });
  it('400 for a meta of the wrong type or size', async () => {
    for (const bad of ['x', [], { title: 5 }, { title: 'a'.repeat(121) }, { audio: 'x' }, { audio: { title: 'no id' } }, { audio: { id: 'a'.repeat(65) } }, { audio: { id: 'a', artist: 'b'.repeat(201) } }]) {
      const res = await request(app()).post('/reels').set(MGR).send({ ...videoBody, meta: bad });
      expect(res.status).toBe(400);
    }
    expect(inserts).toEqual([]);
  });
});

describe('GET /reels posts summary', () => {
  it('asks once for the whole page and folds the groups per Reel', async () => {
    listRows = [
      { id: ID, kind: 'video', status: 'complete', created_at: 'T', title: 'A', audio_title: 'S', photo_count: 4, poster_key: null },
      { id: ID2, kind: 'video', status: 'complete', created_at: 'T', poster_key: null },
    ];
    sumRows = [
      { render_id: ID, channel: 'facebook', status: 'published', n: '2', last_at: '2026-12-01T10:00:00Z' },
      { render_id: ID, channel: 'instagram', status: 'published', n: '1', last_at: '2026-12-03T10:00:00Z' },
      { render_id: ID, channel: 'instagram', status: 'dry_run', n: '3', last_at: null },
      { render_id: ID, channel: 'facebook', status: 'failed', n: '1', last_at: null },
      { render_id: ID, channel: 'facebook', status: 'unknown', n: '1', last_at: null },
      { render_id: ID, channel: 'facebook', status: 'deleted', n: '9', last_at: '2027-01-01T00:00:00Z' },
    ];
    const res = await request(app()).get('/reels').set(MGR);
    expect(sumCalls).toHaveLength(1);
    expect(sumCalls[0].params).toEqual([ID, ID2]);
    expect(res.body.data[0]).toMatchObject({ title: 'A', audio_title: 'S', photo_count: 4 });
    expect(res.body.data[0].posts).toEqual({ published: { facebook: 2, instagram: 1 }, dry_run: 3, failed: 1, unknown: 1, last_posted_at: '2026-12-03T10:00:00Z' });
    expect(res.body.data[1].posts).toEqual(NO_POSTS);
  });
  it('asks nothing when the page is empty', async () => {
    listRows = [];
    await request(app()).get('/reels').set(MGR);
    expect(sumCalls).toEqual([]);
  });
});

describe('GET /reels/:id/usage', () => {
  it('needs the role; 404 for a bad or unknown id', async () => {
    expect((await request(app()).get(`/reels/${ID}/usage`)).status).toBe(403);
    expect((await request(app()).get('/reels/nope/usage').set(MGR)).status).toBe(404);
    reel = null;
    expect((await request(app()).get(`/reels/${ID}/usage`).set(MGR)).status).toBe(404);
  });
  it('returns campaigns and posts, without storage keys or variant ids', async () => {
    usageCampaigns = [{ id: ID2, name: 'Summer', status: 'approved', created_at: 'T' }];
    usagePosts = [{ id: 'p1', campaign_id: ID2, channel: 'instagram', status: 'published', permalink: 'https://ig/p', caption: 'Hi', published_at: 'P', created_at: 'T', asset_variant_ids: ['x'], storage_key: 'k' }];
    const res = await request(app()).get(`/reels/${ID}/usage`).set(MGR);
    expect(res.status).toBe(200);
    expect(res.body.data.campaigns).toEqual([{ id: ID2, name: 'Summer', status: 'approved', created_at: 'T' }]);
    expect(res.body.data.posts).toEqual([{ id: 'p1', campaign_id: ID2, channel: 'instagram', status: 'published', channel_post_id: null, permalink: 'https://ig/p', error: null, caption: 'Hi', published_at: 'P', created_at: 'T' }]);
  });
  it('empty lists when no campaign uses it', async () => {
    const res = await request(app()).get(`/reels/${ID}/usage`).set(MGR);
    expect(res.body.data).toEqual({ campaigns: [], posts: [] });
  });
});

describe('PATCH /reels/:id', () => {
  it('needs the marketing role', async () => {
    expect((await request(app()).patch(`/reels/${ID}`).send({ title: 'x' })).status).toBe(403);
  });
  it('renames, trimmed; null or blank clears the title', async () => {
    const res = await request(app()).patch(`/reels/${ID}`).set(MGR).send({ title: ' New ' });
    expect(res.status).toBe(200);
    expect(patched[0].params).toEqual([ID, 'New']);
    expect(patched[0].sql).not.toContain('archived_at');
    await request(app()).patch(`/reels/${ID}`).set(MGR).send({ title: '  ' });
    expect(patched[1].params).toEqual([ID, null]);
  });
  it('hides and shows again', async () => {
    await request(app()).patch(`/reels/${ID}`).set(MGR).send({ archived: true });
    expect(patched[0].sql).toContain('archived_at = COALESCE(archived_at, NOW())');
    await request(app()).patch(`/reels/${ID}`).set(MGR).send({ archived: false });
    expect(patched[1].sql).toContain('archived_at = NULL');
  });
  it('400 for nothing to change or a wrong type, 404 for a bad or unknown id', async () => {
    for (const body of [{}, { title: 5 }, { title: 'a'.repeat(121) }, { archived: 'yes' }, []]) {
      expect((await request(app()).patch(`/reels/${ID}`).set(MGR).send(body)).status).toBe(400);
    }
    expect(patched).toEqual([]);
    expect((await request(app()).patch('/reels/nope').set(MGR).send({ title: 'x' })).status).toBe(404);
    patchRow = null;
    expect((await request(app()).patch(`/reels/${ID}`).set(MGR).send({ title: 'x' })).status).toBe(404);
  });
});

describe('preview with music', () => {
  const TRACK = `audio/555`;
  it('delete removes the track copy with the last Reel that uses it, and keeps it while another Reel does', async () => {
    reel = { ...reel, audio_id: '555' };
    expect((await request(app()).delete(`/reels/${ID}`).set(MGR)).status).toBe(204);
    expect(order).toEqual([`s3:reels/${ID}.mp4`, `s3:reels/${ID}.jpg`, `s3:reels/${ID}-preview.mp4`, `s3:${TRACK}`, 'db:delete']);
    order = []; otherUses = true;
    expect((await request(app()).delete(`/reels/${ID}`).set(MGR)).status).toBe(204);
    expect(order).not.toContain(`s3:${TRACK}`);
  });
  it('preview-url: 404 until the preview file exists, then a one-hour link', async () => {
    let r = await request(app()).get(`/reels/${ID}/preview-url`).set(MGR);
    expect([r.status, r.body.code]).toEqual([404, 'NO_PREVIEW']);
    present.add(`reels/${ID}-preview.mp4`);
    r = await request(app()).get(`/reels/${ID}/preview-url`).set(MGR);
    expect(r.status).toBe(200);
    expect(r.body.url).toBe(`https://signed/reels/${ID}-preview.mp4?s=3600`);
    expect((await request(app()).get(`/reels/${ID}/preview-url`)).status).toBe(403);
  });
  it('POST preview needs a track and a stored copy, then asks for a preview-only render', async () => {
    expect((await request(app()).post(`/reels/${ID}/preview`).set(MGR)).body.code).toBe('NO_TRACK');
    reel = { ...reel, audio_id: '555' };
    expect((await request(app()).post(`/reels/${ID}/preview`).set(MGR)).body.code).toBe('NO_TRACK_COPY');
    present.add(TRACK);
    const r = await request(app()).post(`/reels/${ID}/preview`).set(MGR);
    expect(r.status).toBe(202);
    expect(published).toEqual([ID]);
    expect(publishOpts).toEqual([{ preview: true }]);
  });
});
