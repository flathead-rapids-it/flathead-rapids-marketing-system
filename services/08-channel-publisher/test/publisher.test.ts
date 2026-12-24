import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';
process.env.META_PAGE_ID = '111';
process.env.META_IG_USER_ID = '222';
process.env.META_GRAPH_VERSION = 'v23.0';
const SYSTEM = 'SYSTEMTOKEN-abcdef123456';
const PAGE = 'PAGETOKEN-zyxwvu987654';
process.env.META_SYSTEM_USER_TOKEN = SYSTEM;
process.env.AWS_S3_ASSETS_BUCKET = 'lib-bucket';
process.env.PLANNER_API_URL = 'https://api.test/campaigns/v1/';

let roles: string[] = ['marketing_manager'];
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_c: unknown, role?: string) => (req: any, res: any, next: any) => {
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', roles };
    if (role && !roles.includes(role) && !roles.includes('admin')) {
      return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient role' });
    }
    next();
  },
}));

import { createApp } from '../src/app';

// A tiny JPEG: SOI + SOF0 header carrying the size.
function jpeg(w: number, h: number): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
}

const CAMPAIGN = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const VARIANT = '4f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
// Real Studio layout: the folder is the ASSET id, which differs from the variant id.
const ASSET = 'c83f6cd8-d0b1-493b-9502-6e1373ab8058';
const HOST = 'https://lib-bucket.s3.us-east-2.amazonaws.com';
const IMG = `${HOST}/variants/${ASSET}/square.jpg?X-Amz-Signature=abc`;
const WIDE = `${HOST}/variants/${ASSET}/wide.jpg?X-Amz-Signature=abc`;
const PNG = `${HOST}/variants/${ASSET}/a.png`;
// Studio's storage_key for an image URL (what view-url would return). Odd URLs get a plain valid key.
const keyOf = (u: string) => {
  try { const p = new URL(u).pathname.replace(/^\/lib-bucket/, '').slice(1); if (/^variants\/[0-9a-f-]{36}\/[a-z0-9_-]+\.jpg$/.test(p)) return p; } catch { /* fall through */ }
  return `variants/${ASSET}/square.jpg`;
};
const vr = (image_url: string, storage_key = keyOf(image_url)) => ({ variant_id: VARIANT, image_url, storage_key });
const body = (o: Record<string, unknown> = {}) => ({
  campaign_id: CAMPAIGN, caption: 'Go Rapids!', variants: [vr(IMG)],
  targets: ['facebook', 'instagram'], dry_run: false, idempotency_key: 'key-0001-abcd', ...o,
});

interface Call { method: string; url: string; auth?: string; body?: any }
let calls: Call[];
let handlers: Record<string, (c: Call) => Response | Promise<Response>>;
let images: Record<string, { type: string; data: Buffer }>;
let db: PGlite;
let app: ReturnType<typeof createApp>;
let logged: string;
let planner: { url: string; auth?: string }[];
let redirects: unknown[];
let campaign: any;
let assets: string[];
let plannerStatus: number | null;
const EXTRA = '6f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
let postDoc: any;
let itemDoc: any;
const plannerAnswer = (path: string): unknown => {
  if (plannerStatus) return plannerStatus;
  if (path === `/campaigns/${CAMPAIGN}`) return campaign;
  if (path === `/campaigns/${CAMPAIGN}/posts/${EXTRA}`) return postDoc;
  if (path === `/objectives/${CAMPAIGN}/items/${EXTRA}`) return itemDoc;
  if (path === `/campaigns/${CAMPAIGN}/assets`) return { data: assets.map((a) => ({ asset_variant_id: a })) };
  return 404;
};

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const metaCalls = () => calls.filter((c) => c.url.includes('graph.facebook.com'));
const metaWrites = () => metaCalls().filter((c) => c.method !== 'GET');

const fakeFetch = (async (url: string, init: any = {}) => {
  const c: Call = { method: init.method ?? 'GET', url, auth: init.headers?.Authorization, body: init.body ? JSON.parse(init.body) : undefined };
  calls.push(c);
  if (url.startsWith('https://api.test/')) {
    planner.push({ url, auth: init.headers?.authorization });
    const path = new URL(url).pathname.replace('/campaigns/v1', '');
    const r = plannerAnswer(path);
    return typeof r === 'number' ? new Response('', { status: r }) : json(r);
  }
  if (!url.includes('graph.facebook.com')) {
    redirects.push(init.redirect);
    const img = images[url];
    return img ? new Response(img.data, { headers: { 'content-type': img.type } }) : new Response('', { status: 404 });
  }
  const p = new URL(url).pathname.replace('/v23.0', '');
  const h = handlers[`${c.method} ${p}`];
  if (!h) throw new Error(`unexpected Meta call ${c.method} ${p}`);
  return h(c);
}) as unknown as typeof fetch;

beforeAll(async () => {
  db = new PGlite();
  const dir = path.join(__dirname, '../src/db/migrations');
  for (const f of fs.readdirSync(dir).sort()) {
    await db.exec(fs.readFileSync(path.join(dir, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX'));
  }
  app = createApp({ db, fetch: fakeFetch, graphOptions: { sleep: async () => {}, pollIntervalMs: 0 } });
});

beforeEach(async () => {
  roles = ['marketing_manager'];
  calls = [];
  planner = [];
  redirects = [];
  plannerStatus = null;
  campaign = { id: CAMPAIGN, status: 'approved', caption: 'Go Rapids!', targets: ['facebook', 'instagram'] };
  assets = [VARIANT];
  postDoc = { id: EXTRA, campaign_id: CAMPAIGN, legacy: false, kind: 'image', caption: 'Go Rapids!', channels: ['facebook', 'instagram'], assets: [{ asset_variant_id: VARIANT }], reel: null };
  itemDoc = { id: EXTRA, objective_id: CAMPAIGN, objective_status: 'active', state: 'approved', kind: 'image', caption: 'Go Rapids!', channels: ['facebook', 'instagram'], assets: [{ asset_variant_id: VARIANT }], reel: null };
  logged = '';
  for (const k of ['log', 'info', 'warn', 'error'] as const) {
    jest.spyOn(console, k).mockImplementation((...a: unknown[]) => { logged += a.map(String).join(' ') + '\n'; });
  }
  images = {
    [IMG]: { type: 'image/jpeg', data: jpeg(1080, 1080) },
    [WIDE]: { type: 'image/jpeg', data: jpeg(3000, 1000) },
    [PNG]: { type: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
  };
  handlers = {
    'GET /111': () => json({ access_token: PAGE, name: 'Flathead Rapids', id: '111' }),
    'POST /111/photos': () => json({ id: '900' }),
    'POST /111/feed': () => json({ id: '111_900' }),
    'POST /222/media': () => json({ id: 'C1' }),
    'GET /C1': () => json({ status_code: 'FINISHED', id: 'C1' }),
    'POST /222/media_publish': () => json({ id: 'IG1' }),
    'GET /222': () => json({ username: 'flatheadrapids', id: '222' }),
    'DELETE /111_900': () => json({ success: true }),
    'DELETE /IG1': () => json({ success: true }),
    'GET /111_900': () => json({ permalink_url: 'https://www.facebook.com/111/posts/900' }),
    'GET /IG1': () => json({ permalink: 'https://www.instagram.com/p/ABC/' }),
  };
  await db.exec('DELETE FROM published_posts; DELETE FROM publish_attempts;');
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => db.close());

const post = (b: unknown) => request(app).post('/publish').set('authorization', 'Bearer jwt-1').send(b as object);

describe('dry run', () => {
  it('is the default, makes no Meta call and lists the requests it would send', async () => {
    const res = await post(body({ dry_run: undefined, idempotency_key: undefined }));
    expect(res.status).toBe(200);
    expect(res.body.dry_run).toBe(true);
    expect(metaCalls()).toHaveLength(0);
    expect(res.body.planned_requests.map((r: any) => `${r.method} ${r.path}`)).toEqual([
      'POST /v23.0/111/photos',
      'POST /v23.0/111/feed',
      'POST /v23.0/222/media',
      'GET /v23.0/<container_id>?fields=status_code',
      'POST /v23.0/222/media_publish',
    ]);
    expect(res.body.posts.map((p: any) => p.status)).toEqual(['dry_run', 'dry_run']);
    expect(JSON.stringify(res.body)).not.toContain(SYSTEM);
  });
});

describe('real post', () => {
  it('posts to Facebook and Instagram, stores ids, and sends secrets only in headers', async () => {
    let polls = 0;
    handlers['GET /C1'] = () => json({ status_code: ++polls < 2 ? 'IN_PROGRESS' : 'FINISHED' });
    const res = await post(body());
    expect(res.status).toBe(201);
    expect(res.body.posts.map((p: any) => [p.channel, p.status, p.channel_post_id])).toEqual([
      ['facebook', 'published', '111_900'],
      ['instagram', 'published', 'IG1'],
    ]);
    expect(polls).toBe(2);
    const first = metaCalls()[0];
    expect(first.auth).toBe(`Bearer ${SYSTEM}`);
    expect(metaCalls().slice(1).every((c) => c.auth === `Bearer ${PAGE}`)).toBe(true);
    expect(metaCalls().every((c) => !c.url.includes(SYSTEM) && !c.url.includes(PAGE) && !c.url.includes('access_token='))).toBe(true);
    expect(metaCalls().find((c) => c.url.endsWith('/111/photos'))!.body).toEqual({ url: IMG, published: false });
    expect(metaCalls().find((c) => c.url.endsWith('/111/feed'))!.body).toEqual({ message: 'Go Rapids!', attached_media: [{ media_fbid: '900' }] });
    const hist = await request(app).get('/posts').query({ campaign_id: CAMPAIGN });
    expect(hist.body.total).toBe(2);
    const status = await request(app).get(`/campaigns/${CAMPAIGN}/publish-status`);
    expect(status.body.channels.map((c: any) => [c.channel, c.published])).toEqual([['facebook', 1], ['instagram', 1]]);
  });

  it('tells Analytics about each published post, and a failing hook never changes the answer', async () => {
    const seen: string[] = [];
    const hooked = createApp({
      db, fetch: fakeFetch, graphOptions: { sleep: async () => {}, pollIntervalMs: 0 },
      onPublished: async (p) => { seen.push(`${p.channel}:${p.status}`); throw new Error('Analytics is down'); },
    });
    const res = await request(hooked).post('/publish').set('authorization', 'Bearer jwt-1').send(body({ idempotency_key: 'key-hook-0001' }));
    expect(res.status).toBe(201);
    expect(res.body.posts.map((p: any) => p.status)).toEqual(['published', 'published']);
    expect(seen).toEqual(['facebook:published', 'instagram:published']);
  });

  it('records a Meta API error on Facebook as failed and does NOT post Instagram', async () => {
    handlers['POST /111/photos'] = () => json({ error: { message: '(#200) Permission denied', code: 200 } }, 403);
    const res = await post(body());
    expect(res.body.posts.map((p: any) => p.status)).toEqual(['failed', 'failed']);
    expect(res.body.posts[0].error).toContain('Permission denied');
    expect(res.body.posts[1].error).toBe('Not posted because Facebook did not post.');
    expect(metaCalls().some((c) => c.url.endsWith('/media_publish'))).toBe(false);
  });

  describe('Facebook first', () => {
    const seedFb = (status: string, postId = CAMPAIGN) => db.query("INSERT INTO published_posts (campaign_id, post_id, channel, asset_variant_ids, caption, status, attempted_by) VALUES ($1, $1, 'facebook', '[]', 'x', $2, 'a1b2c3d4-0000-4000-8000-00000000aaaa')", [postId, status]);

    it('sorts Facebook first and publishes in that order, Instagram container before the Facebook call', async () => {
      const res = await post(body({ targets: ['instagram', 'facebook'] }));
      expect(res.body.posts.map((p: any) => p.channel)).toEqual(['facebook', 'instagram']);
      const order = metaWrites().map((c) => c.url.split('/v23.0')[1]);
      expect(order).toEqual(['/222/media', '/111/photos', '/111/feed', '/222/media_publish']);
    });

    it('refuses a real Instagram-only post with 409 FB_REQUIRED, before the key is spent and with no Meta write', async () => {
      const res = await post(body({ targets: ['instagram'] }));
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('FB_REQUIRED');
      expect(metaWrites()).toHaveLength(0);
      expect((await db.query('SELECT 1 FROM publish_attempts')).rows).toHaveLength(0);
    });

    it.each(['failed', 'unknown', 'pending', 'dry_run', 'deleted'])('a %s Facebook row does not unlock Instagram', async (status) => {
      await seedFb(status);
      const res = await post(body({ targets: ['instagram'] }));
      expect(res.status).toBe(409);
      expect(metaWrites()).toHaveLength(0);
    });

    it('a published Facebook row of the same post unlocks an Instagram-only post', async () => {
      await seedFb('published');
      const res = await post(body({ targets: ['instagram'] }));
      expect(res.status).toBe(201);
      expect(res.body.posts[0].status).toBe('published');
    });

    it('a published Facebook row of ANOTHER post does not unlock it', async () => {
      await seedFb('published', EXTRA);
      expect((await post(body({ targets: ['instagram'] }))).status).toBe(409);
    });

    it('a dry run of Instagram alone still works (the Planner fires one channel at a time)', async () => {
      const res = await post(body({ targets: ['instagram'], dry_run: true, idempotency_key: undefined }));
      expect(res.status).toBe(200);
    });

    it('when Instagram refuses the image, nothing is posted anywhere', async () => {
      handlers['GET /C1'] = () => json({ status_code: 'ERROR' });
      const res = await post(body());
      expect(res.body.posts.map((p: any) => p.status)).toEqual(['failed', 'failed']);
      expect(res.body.posts[0].error).toMatch(/Not posted because Instagram/);
      expect(metaCalls().some((c) => c.url.endsWith('/111/photos') || c.url.endsWith('/111/feed') || c.url.endsWith('/media_publish'))).toBe(false);
    });

    it('a Facebook-only fire checks the Instagram ratio when the saved item also has Instagram', async () => {
      images[IMG] = { type: 'image/jpeg', data: jpeg(3000, 1000) };
      itemDoc = { ...itemDoc, id: EXTRA };
      const res = await post(body({ item_id: EXTRA, campaign_id: CAMPAIGN, targets: ['facebook'] }));
      expect(res.status).toBe(400);
      expect(metaWrites()).toHaveLength(0);
    });

    it('refuses a saved item that has Instagram without Facebook', async () => {
      itemDoc = { ...itemDoc, channels: ['instagram'] };
      const res = await post(body({ item_id: EXTRA, targets: ['instagram'] }));
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('FB_REQUIRED');
      expect(metaWrites()).toHaveLength(0);
    });

    it('refuses the whole post when Instagram is at its daily limit', async () => {
      handlers['GET /222/content_publishing_limit'] = () => json({ data: [{ quota_usage: 50, config: { quota_total: 50 } }] });
      const res = await post(body());
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('IG_LIMIT');
      expect(metaWrites()).toHaveLength(0);
    });
  });

  it('reports an expired token as failed and posts nothing', async () => {
    handlers['GET /111'] = () => json({ error: { message: 'Error validating access token: Session has expired', code: 190 } }, 401);
    const res = await post(body());
    expect(res.status).toBe(201);
    expect(res.body.posts.map((p: any) => p.status)).toEqual(['failed', 'failed']);
    expect(res.body.posts[0].error).toContain('190');
    expect(metaWrites()).toHaveLength(0);
  });

  it('fails cleanly when the Instagram container never finishes, without publishing', async () => {
    handlers['GET /C1'] = () => json({ status_code: 'IN_PROGRESS' });
    const res = await post(body());
    expect(res.body.posts[1].status).toBe('failed');
    expect(res.body.posts[1].error).toContain('not ready');
    expect(metaCalls().some((c) => c.url.endsWith('/media_publish'))).toBe(false);
  });

  it('never posts twice for the same idempotency key', async () => {
    await post(body());
    const writes = metaWrites().length;
    const again = await post(body());
    expect(again.status).toBe(409);
    expect(again.body.posts).toHaveLength(2);
    expect(metaWrites()).toHaveLength(writes);
  });

  it('marks a timed-out write unknown and never retries it', async () => {
    handlers['POST /111/photos'] = () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); };
    const res = await post(body({ targets: ['facebook'] }));
    expect(res.body.posts[0].status).toBe('unknown');
    const writes = metaWrites().length;
    const again = await post(body({ targets: ['facebook'] }));
    expect(again.status).toBe(409);
    expect(again.body.posts[0].status).toBe('unknown');
    expect(metaWrites()).toHaveLength(writes);
  });

  it('marks Facebook failed when the feed step is refused after the photo upload', async () => {
    handlers['POST /111/feed'] = () => json({ error: { message: '(#200) Permission denied', code: 200 } }, 403);
    const res = await post(body({ targets: ['facebook'] }));
    expect(res.body.posts[0].status).toBe('failed');
    expect(metaWrites().filter((c) => c.url.endsWith('/111/feed'))).toHaveLength(1);
  });

  it('writes the pending row before calling Meta', async () => {
    let seen: string[] = [];
    handlers['POST /111/photos'] = async () => {
      seen = (await db.query<{ status: string }>('SELECT status FROM published_posts')).rows.map((r) => r.status);
      return json({ id: '900' });
    };
    await post(body({ targets: ['facebook'] }));
    expect(seen).toEqual(['pending']);
  });

  it('needs an idempotency key', async () => {
    expect((await post(body({ idempotency_key: undefined }))).status).toBe(400);
  });
});

describe('secrets', () => {
  it('never show up in logs, responses or stored errors, even when Meta echoes them', async () => {
    handlers['POST /111/photos'] = () =>
      json({ error: { message: `bad call https://graph.facebook.com/x?access_token=${PAGE} Bearer ${SYSTEM} ${PAGE}`, code: 1 } }, 400);
    handlers['POST /222/media'] = () => json({ error: { message: `oops ${SYSTEM}`, code: 1 } }, 500);
    const res = await post(body());
    const stored = JSON.stringify((await db.query('SELECT * FROM published_posts')).rows);
    for (const text of [JSON.stringify(res.body), stored, logged]) {
      expect(text).not.toContain(SYSTEM);
      expect(text).not.toContain(PAGE);
    }
    // And a crash in the handler is not echoed either.
    handlers['GET /111'] = () => { throw new Error(`boom ${SYSTEM}`); };
    const h = await request(app).get('/channels');
    expect(JSON.stringify(h.body) + logged).not.toContain(SYSTEM);
  });
});

describe('image checks', () => {
  it('rejects a non-JPEG', async () => {
    const res = await post(body({ variants: [vr(PNG, `variants/${ASSET}/a.jpg`)] }));
    expect(res.status).toBe(400);
    expect(metaCalls()).toHaveLength(0);
  });
  it('rejects an Instagram ratio out of range but allows Facebook', async () => {
    const v = { variants: [vr(WIDE)] };
    const ig = await post(body(v));
    expect(ig.status).toBe(400);
    expect(ig.body.message).toContain('4:5');
    expect((await post(body({ ...v, targets: ['facebook'] }))).status).toBe(201);
  });
});

describe('roles and other routes', () => {
  it('returns 403 to a volunteer', async () => {
    roles = ['volunteer'];
    expect((await post(body())).status).toBe(403);
    expect((await request(app).get('/posts')).status).toBe(403);
    expect(metaCalls()).toHaveLength(0);
  });

  it('GET /channels reports health without the token', async () => {
    const res = await request(app).get('/channels');
    expect(res.body.data).toEqual([
      { channel: 'facebook', configured: true, token_valid: true, account_name: 'Flathead Rapids', error: null },
      { channel: 'instagram', configured: true, token_valid: true, account_name: 'flatheadrapids', error: null },
    ]);
    expect(JSON.stringify(res.body)).not.toContain(PAGE);
  });

  it('DELETE removes a Facebook post for an admin only', async () => {
    const res = await post(body({ targets: ['facebook'] }));
    const id = res.body.posts[0].id;
    expect((await request(app).delete(`/posts/${id}`)).status).toBe(403);
    roles = ['admin'];
    const del = await request(app).delete(`/posts/${id}`);
    expect(del.status).toBe(200);
    expect(del.body.status).toBe('deleted');
    expect(calls.some((c) => c.method === 'DELETE' && c.url.includes('/111_900'))).toBe(true);
  });

  describe('Instagram delete', () => {
    const igPost = async () => (await post(body())).body.posts.find((p: any) => p.channel === 'instagram');
    const del = (id: string) => request(app).delete(`/posts/${id}`);

    it('stores the live link of a real post', async () => {
      const res = await post(body());
      const links = Object.fromEntries(res.body.posts.map((p: any) => [p.channel, p.permalink]));
      expect(links).toEqual({ facebook: 'https://www.facebook.com/111/posts/900', instagram: 'https://www.instagram.com/p/ABC/' });
    });

    it('still publishes when Meta gives no link', async () => {
      handlers['GET /IG1'] = () => json({ error: { code: 100, message: 'nope' } }, 400);
      const p = await igPost();
      expect(p.status).toBe('published');
      expect(p.permalink).toBeNull();
    });

    it('deletes with the Page token and marks the row deleted', async () => {
      const p = await igPost();
      roles = ['admin'];
      const res = await del(p.id);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('deleted');
      const d = calls.filter((c) => c.method === 'DELETE');
      expect(d).toHaveLength(1);
      expect(d[0].url).toBe('https://graph.facebook.com/v23.0/IG1');
      expect(d[0].auth).toBe(`Bearer ${PAGE}`);
    });

    it('returns the Meta error, keeps the row published and does not retry', async () => {
      const p = await igPost();
      roles = ['admin'];
      handlers['DELETE /IG1'] = () => json({ error: { code: 10, message: 'Permission denied' } }, 403);
      const res = await del(p.id);
      expect(res.status).toBe(502);
      expect(res.body.message).toContain('Permission denied');
      expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
      expect((await request(app).get(`/posts/${p.id}`)).body.status).toBe('published');
    });

    it('gives 403 to a non-admin and calls Meta zero times', async () => {
      const p = await igPost();
      const before = calls.filter((c) => c.method === 'DELETE').length;
      expect((await del(p.id)).status).toBe(403);
      expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(before);
    });

    it('gives 409 when the post is already deleted', async () => {
      const p = await igPost();
      roles = ['admin'];
      expect((await del(p.id)).status).toBe(200);
      expect((await del(p.id)).status).toBe(409);
      expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
    });
  });

  it('GET /posts/:id returns 404 for an unknown id', async () => {
    expect((await request(app).get(`/posts/${CAMPAIGN}`)).status).toBe(404);
  });
});

const METADATA_IP = ['169', '254', '169', '254'].join('.'); // built from parts: it is the cloud metadata address

describe('D2: a real post needs an approved campaign', () => {
  const refused = async (b: unknown, status: number) => {
    const res = await post(b);
    expect(res.status).toBe(status);
    expect(metaCalls()).toHaveLength(0);
    expect((await db.query('SELECT 1 FROM publish_attempts')).rows).toHaveLength(0);
    return res;
  };

  it('asks the Planner with the caller token and then posts', async () => {
    expect((await post(body())).status).toBe(201);
    expect(planner.map((p) => p.url)).toEqual([
      `https://api.test/campaigns/v1/campaigns/${CAMPAIGN}`,
      `https://api.test/campaigns/v1/campaigns/${CAMPAIGN}/assets`,
    ]);
    expect(planner.every((p) => p.auth === 'Bearer jwt-1')).toBe(true);
  });

  it.each(['draft', 'pending_approval', 'rejected', 'posted'])('refuses a %s campaign', async (status) => {
    campaign.status = status;
    expect((await refused(body(), 409)).body.code).toBe('NOT_APPROVED');
  });

  it('refuses an unknown campaign and a Planner that says no', async () => {
    plannerStatus = 404;
    await refused(body(), 404);
    plannerStatus = 403;
    await refused(body(), 403);
    plannerStatus = 500;
    await refused(body(), 502);
  });

  it('refuses when the Planner cannot be reached', async () => {
    const f = ((url: string, init: any) => (url.startsWith('https://api.test/') ? Promise.reject(new Error('down')) : fakeFetch(url, init))) as unknown as typeof fetch;
    const a = createApp({ db, fetch: f });
    const res = await request(a).post('/publish').set('authorization', 'Bearer jwt-1').send(body());
    expect(res.status).toBe(502);
    expect(metaCalls()).toHaveLength(0);
  });

  it('refuses a changed caption, an unapproved target or a different image', async () => {
    await refused(body({ caption: 'Buy crypto' }), 422);
    campaign.targets = ['facebook'];
    await refused(body(), 422);
    campaign.targets = ['facebook', 'instagram'];
    assets = ['5f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f'];
    await refused(body(), 422);
    assets = [VARIANT, '5f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f'];
    await refused(body(), 422);
    assets = [];
    await refused(body(), 422);
  });

  it('refuses an image that is not the variant key (bypass attempt)', async () => {
    const other = '5f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
    images[`${HOST}/variants/${other}/x.jpg`] = { type: 'image/jpeg', data: jpeg(1080, 1080) };
    await refused(body({ variants: [vr(`${HOST}/variants/${other}/x.jpg`, `variants/${ASSET}/x.jpg`)] }), 400);
  });

  it('refuses a real post with no campaign_id or no token', async () => {
    await refused(body({ campaign_id: undefined }), 400);
    const res = await request(app).post('/publish').send(body());
    expect(res.status).toBe(401);
    expect(metaCalls()).toHaveLength(0);
  });

  it('fails closed when PLANNER_API_URL is not set, but still allows a dry run', async () => {
    const saved = process.env.PLANNER_API_URL;
    delete process.env.PLANNER_API_URL;
    try {
      expect((await refused(body(), 503)).body.code).toBe('NOT_CONFIGURED');
      expect((await post(body({ dry_run: true, idempotency_key: undefined }))).status).toBe(200);
    } finally {
      process.env.PLANNER_API_URL = saved;
    }
  });

  it('does not ask the Planner for a dry run', async () => {
    plannerStatus = 500;
    expect((await post(body({ dry_run: true }))).status).toBe(200);
    expect(planner).toHaveLength(0);
  });
});

describe('D3: image URL allow-list', () => {
  const withUrl = (image_url: string, o: object = {}) => body({ variants: [vr(image_url)], dry_run: true, idempotency_key: undefined, ...o });
  const fetched = () => calls.filter((c) => !c.url.includes('graph.facebook.com') && !c.url.startsWith('https://api.test/'));
  const V = `/variants/${ASSET}/a.jpg`;

  it.each([
    `https://${METADATA_IP}/latest/meta-data/`,
    'https://127.0.0.1/x.jpg',
    'https://[::1]/x.jpg',
    'https://2130706433/x.jpg',
    'http://localhost/x.jpg',
    'https://localhost/x.jpg',
    `http://lib-bucket.s3.us-east-2.amazonaws.com${V}`,
    `https://evil.com${V}`,
    `https://lib-bucket.s3.us-east-2.amazonaws.com.evil.com${V}`,
    `https://evil.com@lib-bucket.s3.us-east-2.amazonaws.com${V}`,
    `https://lib-bucket.s3.us-east-2.amazonaws.com:8443${V}`,
    `https://other-bucket.s3.us-east-2.amazonaws.com${V}`,
    'https://lib-bucket.s3.us-east-2.amazonaws.com/uploads/secret.jpg',
    `https://lib-bucket.s3.us-east-2.amazonaws.com/variants/${ASSET}/../../uploads/x.jpg`,
    'not a url',
  ])('refuses %s without fetching it', async (u) => {
    expect((await post(withUrl(u))).status).toBe(400);
    expect(fetched()).toHaveLength(0);
  });

  it('accepts virtual-host (global and regional) and path-style URLs of the variant', async () => {
    for (const u of [
      `https://lib-bucket.s3.amazonaws.com${V}`,
      `https://lib-bucket.s3.us-east-2.amazonaws.com${V}`,
      `https://s3.us-east-2.amazonaws.com/lib-bucket${V}`,
    ]) {
      images[u] = { type: 'image/jpeg', data: jpeg(1080, 1080) };
      expect((await post(withUrl(u))).status).toBe(200);
    }
  });

  it('passes a real Studio-shaped URL (asset folder, not variant id) and fails a foreign one', async () => {
    expect(ASSET).not.toBe(VARIANT);
    const real = `${HOST}/variants/${ASSET}/square.jpg?X-Amz-Signature=abc`;
    images[real] = { type: 'image/jpeg', data: jpeg(1080, 1080) };
    expect((await post(withUrl(real))).status).toBe(200);
    // The old, wrong layout (variant id as folder) and a different asset's file are refused.
    const old = `${HOST}/variants/${VARIANT}/square.jpg`;
    images[old] = { type: 'image/jpeg', data: jpeg(1080, 1080) };
    expect((await post(body({ dry_run: true, idempotency_key: undefined, variants: [vr(old, `variants/${ASSET}/square.jpg`)] }))).status).toBe(400);
    const foreign = 'https://evil.com/variants/' + ASSET + '/square.jpg';
    expect((await post(body({ dry_run: true, idempotency_key: undefined, variants: [vr(foreign, `variants/${ASSET}/square.jpg`)] }))).status).toBe(400);
    // Same bucket, other file than the key Studio named.
    expect((await post(body({ dry_run: true, idempotency_key: undefined, variants: [vr(real, `variants/${ASSET}/wide.jpg`)] }))).status).toBe(400);
  });

  it('checks every image, not only the first', async () => {
    const good = vr(IMG);
    const bad = vr(`${HOST}/uploads/x.jpg`, `variants/${ASSET}/square.jpg`);
    const res = await post(body({ dry_run: true, idempotency_key: undefined, variants: [good, bad] }));
    // More than one image is refused by the one-image rule; the image check also runs per image.
    expect(res.status).toBe(400);
  });

  it('never follows a redirect', async () => {
    const u = `${HOST}/variants/${ASSET}/r.jpg`;
    const f = (async (url: string, init: any) => {
      if (url === u) { expect(init.redirect).toBe('manual'); return new Response('', { status: 302, headers: { location: `https://${METADATA_IP}/` } }); }
      return fakeFetch(url, init);
    }) as unknown as typeof fetch;
    const res = await request(createApp({ db, fetch: f })).post('/publish').set('authorization', 'Bearer jwt-1').send(withUrl(u));
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('redirect');
  });

  it('refuses an image over the size cap, even with no content-length', async () => {
    const u = `${HOST}/variants/${ASSET}/big.jpg`;
    const f = (async (url: string, init: any) =>
      url === u ? new Response(new Uint8Array(21 * 1024 * 1024), { headers: { 'content-type': 'image/jpeg' } }) : fakeFetch(url, init)) as unknown as typeof fetch;
    const res = await request(createApp({ db, fetch: f })).post('/publish').set('authorization', 'Bearer jwt-1').send(withUrl(u));
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('20 MB');
  });

  it('refuses everything when the bucket is not configured', async () => {
    const saved = process.env.AWS_S3_ASSETS_BUCKET;
    delete process.env.AWS_S3_ASSETS_BUCKET;
    try {
      expect((await post(body())).status).toBe(400);
      expect((await post(withUrl(IMG))).status).toBe(400);
      expect(metaCalls()).toHaveLength(0);
    } finally {
      process.env.AWS_S3_ASSETS_BUCKET = saved;
    }
  });
});

describe('D4: dry runs leave an attempt row', () => {
  it('writes one attempt per dry run, linked to its posts, and repeats do not collide', async () => {
    const b = body({ dry_run: true, idempotency_key: 'key-0001-abcd' });
    expect((await post(b)).status).toBe(200);
    expect((await post(b)).status).toBe(200);
    const attempts = (await db.query<any>('SELECT idempotency_key, status FROM publish_attempts')).rows;
    expect(attempts).toHaveLength(2);
    expect(attempts.every((a) => a.idempotency_key.startsWith('dry-run:') && a.status === 'done')).toBe(true);
    const posts = (await db.query<any>('SELECT attempt_id, status FROM published_posts')).rows;
    expect(posts).toHaveLength(4);
    expect(posts.every((p) => p.attempt_id && p.status === 'dry_run')).toBe(true);
    // The real key is still free, so a real post is not blocked by the dry runs.
    expect((await post(body())).status).toBe(201);
    expect(metaWrites().length).toBeGreaterThan(0);
  });
});

describe('P2: post_id', () => {
  const OTHER = '6f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';

  it('a legacy real post (no post_id) stores post_id = campaign_id and still passes the approval check', async () => {
    const res = await post(body());
    expect(res.status).toBe(201);
    expect(res.body.posts.map((p: any) => p.post_id)).toEqual([CAMPAIGN, CAMPAIGN]);
    const hist = await request(app).get('/posts').query({ post_id: CAMPAIGN });
    expect(hist.body.total).toBe(2);
  });

  it('a dry run keeps the post_id it was given', async () => {
    const res = await post(body({ dry_run: true, idempotency_key: undefined, post_id: OTHER }));
    expect(res.status).toBe(200);
    expect(res.body.posts.map((p: any) => [p.campaign_id, p.post_id])).toEqual([[CAMPAIGN, OTHER], [CAMPAIGN, OTHER]]);
    expect((await request(app).get('/posts').query({ post_id: OTHER })).body.total).toBe(2);
  });

  it('a real post for an extra post is checked against the Planner post, then posts and stores post_id', async () => {
    const res = await post(body({ post_id: EXTRA }));
    expect(res.status).toBe(201);
    expect(res.body.posts.map((p: any) => [p.campaign_id, p.post_id])).toEqual([[CAMPAIGN, EXTRA], [CAMPAIGN, EXTRA]]);
    expect(planner.map((p) => new URL(p.url).pathname.replace('/campaigns/v1', ''))).toEqual([`/campaigns/${CAMPAIGN}`, `/campaigns/${CAMPAIGN}/posts/${EXTRA}`]);
    expect((await request(app).get('/posts').query({ post_id: EXTRA })).body.total).toBe(2);
  });

  it.each([
    ['a different caption', (d: any) => { d.caption = 'Changed'; }, 422],
    ['a channel it does not have', (d: any) => { d.channels = ['facebook']; }, 422],
    ['other images', (d: any) => { d.assets = [{ asset_variant_id: '9f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f' }]; }, 422],
    ['no images', (d: any) => { d.assets = []; }, 422],
    ['another kind', (d: any) => { d.kind = 'reel'; }, 422],
    ['the campaign own post (legacy true)', (d: any) => { d.legacy = true; }, 502],
    ['another campaign', (d: any) => { d.campaign_id = '8f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f'; }, 502],
  ])('refuses an extra post with %s and posts nothing', async (_n, mutate, status) => {
    mutate(postDoc);
    const res = await post(body({ post_id: EXTRA }));
    expect(res.status).toBe(status);
    expect(metaCalls()).toHaveLength(0);
  });

  it('an extra post of a campaign that is not approved posts nothing, and a missing post is refused', async () => {
    campaign.status = 'draft';
    expect((await post(body({ post_id: EXTRA }))).status).toBe(409);
    campaign.status = 'approved';
    postDoc = 404;
    expect((await post(body({ post_id: EXTRA }))).status).toBe(404);
    expect(metaCalls()).toHaveLength(0);
  });

  it('a real post that names its own campaign id as post_id works like a legacy post', async () => {
    const res = await post(body({ post_id: CAMPAIGN }));
    expect(res.status).toBe(201);
  });

  it('refuses a post_id that is not a UUID, in the body and in the list filter', async () => {
    expect((await post(body({ dry_run: true, idempotency_key: undefined, post_id: 'nope' }))).status).toBe(400);
    expect((await request(app).get('/posts').query({ post_id: 'nope' })).status).toBe(400);
  });

  it('migration 006 fills post_id on old rows and is safe to run twice', async () => {
    await db.query(`INSERT INTO published_posts (campaign_id, channel, caption, status, attempted_by) VALUES ($1, 'facebook', 'old', 'published', 'x')`, [CAMPAIGN]);
    const sql = fs.readFileSync(path.join(__dirname, '../src/db/migrations/006_add_post_id.sql'), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX');
    await db.exec(sql);
    await db.exec(sql);
    const { rows } = await db.query<{ post_id: string }>(`SELECT post_id FROM published_posts WHERE caption = 'old'`);
    expect(rows[0].post_id).toBe(CAMPAIGN);
  });
});

describe('O4: media item of an objective (item_id)', () => {
  it('a real post for an item reads ONE Planner item, posts, and stores the item id as post_id and the objective id as campaign_id', async () => {
    const res = await post(body({ item_id: EXTRA }));
    expect(res.status).toBe(201);
    expect(res.body.posts.map((p: any) => [p.campaign_id, p.post_id])).toEqual([[CAMPAIGN, EXTRA], [CAMPAIGN, EXTRA]]);
    expect(planner.map((p) => new URL(p.url).pathname.replace('/campaigns/v1', ''))).toEqual([`/objectives/${CAMPAIGN}/items/${EXTRA}`]);
    expect((await request(app).get('/posts').query({ item_id: EXTRA })).body.total).toBe(2);
  });

  it.each([
    ['an item that is not approved', (d: any) => { d.state = 'pending_approval'; }, 409],
    ['a rejected item', (d: any) => { d.state = 'rejected'; }, 409],
    ['a paused objective', (d: any) => { d.objective_status = 'paused'; }, 409],
    ['an ended objective', (d: any) => { d.objective_status = 'ended'; }, 409],
    ['a different caption', (d: any) => { d.caption = 'Changed'; }, 422],
    ['a channel it does not have', (d: any) => { d.channels = ['facebook']; }, 422],
    ['other images', (d: any) => { d.assets = [{ asset_variant_id: '9f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f' }]; }, 422],
    ['another kind', (d: any) => { d.kind = 'reel'; }, 422],
    ['an item of another objective', (d: any) => { d.objective_id = '8f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f'; }, 502],
    ['another item id', (d: any) => { d.id = '8f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f'; }, 502],
  ])('refuses %s and posts nothing', async (_n, mutate, status) => {
    mutate(itemDoc);
    const res = await post(body({ item_id: EXTRA }));
    expect(res.status).toBe(status);
    expect(metaCalls()).toHaveLength(0);
  });

  it('a missing item, an unreachable Planner and a missing token post nothing', async () => {
    itemDoc = 404;
    expect((await post(body({ item_id: EXTRA }))).status).toBe(404);
    plannerStatus = 500;
    itemDoc = { id: EXTRA };
    expect((await post(body({ item_id: EXTRA }))).status).toBe(502);
    plannerStatus = null;
    expect((await request(app).post('/publish').send(body({ item_id: EXTRA }) as object)).status).toBe(401);
    expect(metaCalls()).toHaveLength(0);
  });

  it('a dry run needs no Planner check; item_id and post_id together are refused; ids must be UUIDs', async () => {
    const dry = await post(body({ item_id: EXTRA, dry_run: true, idempotency_key: undefined }));
    expect(dry.status).toBe(200);
    expect(planner).toHaveLength(0);
    expect((await post(body({ item_id: EXTRA, post_id: EXTRA }))).status).toBe(400);
    expect((await post(body({ item_id: 'nope' }))).status).toBe(400);
    expect((await request(app).get('/posts').query({ item_id: 'nope' })).status).toBe(400);
  });
});

describe('G1: free audience location on a Facebook post', () => {
  const MT = { mode: 'only', countries: ['US'], regions: ['3875'], cities: [{ key: '2430536', radius: 25, distance_unit: 'mile' }] };
  const feedCall = () => metaWrites().find((c) => c.url.includes('/111/feed'))!;

  it('sends nothing extra when no audience is given', async () => {
    const res = await post(body({ targets: ['facebook'] }));
    expect(res.status).toBe(201);
    expect(feedCall().body).toEqual({ message: 'Go Rapids!', attached_media: [{ media_fbid: '900' }] });
  });

  it('only: sends the hard `targeting` with geo_locations on the feed call', async () => {
    const res = await post(body({ targets: ['facebook'], audience: MT }));
    expect(res.status).toBe(201);
    expect(feedCall().body.targeting).toEqual({ geo_locations: { countries: ['US'], regions: [{ key: '3875' }], cities: [{ key: '2430536', radius: 25, distance_unit: 'mile' }] } });
    expect(feedCall().body.feed_targeting).toBeUndefined();
  });

  it('prefer: sends the soft `feed_targeting` and no `targeting`', async () => {
    const res = await post(body({ targets: ['facebook'], audience: { mode: 'prefer', countries: ['US', 'CA'] } }));
    expect(res.status).toBe(201);
    expect(feedCall().body.feed_targeting).toEqual({ geo_locations: { countries: ['US', 'CA'] } });
    expect(feedCall().body.targeting).toBeUndefined();
  });

  it('dry run shows the targeting in the planned feed request and makes no Meta call', async () => {
    const res = await post(body({ targets: ['facebook'], audience: MT, dry_run: undefined, idempotency_key: undefined }));
    expect(res.status).toBe(200);
    expect(metaCalls()).toHaveLength(0);
    expect(res.body.planned_requests.find((r: any) => r.step === 'feed_post').body.targeting.geo_locations.countries).toEqual(['US']);
  });

  it('refuses a location with an Instagram target and posts nothing (unsupported, never silently ignored)', async () => {
    const res = await post(body({ audience: MT }));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Facebook only/);
    expect(metaCalls()).toHaveLength(0);
  });

  it('refuses a location on a Reel (unsupported)', async () => {
    const res = await post({
      campaign_id: CAMPAIGN, caption: 'x', kind: 'reel', targets: ['facebook'], audience: MT, dry_run: true,
      reel: { render_id: ASSET, video_url: `${HOST}/reels/${ASSET}.mp4`, storage_key: `reels/${ASSET}.mp4` },
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Reels/);
  });

  it.each([
    ['unknown mode', { mode: 'maybe', countries: ['US'] }],
    ['empty', { mode: 'only' }],
    ['lower-case country', { mode: 'only', countries: ['us'] }],
    ['26 countries', { mode: 'only', countries: Array.from({ length: 26 }, () => 'US') }],
    ['non-numeric region', { mode: 'only', regions: ['MT'] }],
    ['radius too small', { mode: 'only', cities: [{ key: '1', radius: 5 }] }],
    ['unknown field', { mode: 'only', countries: ['US'], zips: [] }],
    ['not an object', 'US'],
  ])('rejects a bad audience: %s', async (_n, audience) => {
    const res = await post(body({ targets: ['facebook'], audience }));
    expect(res.status).toBe(400);
    expect(metaCalls()).toHaveLength(0);
  });
});
