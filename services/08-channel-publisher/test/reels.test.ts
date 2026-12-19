// Reels and beat API. Meta, the Planner, SQS and the analyzer are fakes with recorded-style answers. No network.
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
const PREVIEW = 'https://audio.fbcdn.net/preview/abc.mp4?sig=SECRETSIGNATURE123';
process.env.META_SYSTEM_USER_TOKEN = SYSTEM;
process.env.AWS_S3_ASSETS_BUCKET = 'lib-bucket';
process.env.PLANNER_API_URL = 'https://api.test/campaigns/v1/';

let roles: string[] = ['marketing_manager'];
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_c: unknown, role?: string) => (req: any, res: any, next: any) => {
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', roles };
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient role' });
    next();
  },
}));

import { createApp } from '../src/app';
import { createGraph } from '../src/graph';
import { handleReelPoll, pollReel, MAX_POLLS, type PollerDeps } from '../src/reel-poller';

const CAMPAIGN = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const RENDER = 'c83f6cd8-d0b1-493b-9502-6e1373ab8058';
const HOST = 'https://lib-bucket.s3.us-east-2.amazonaws.com';
const VIDEO = `${HOST}/reels/${RENDER}.mp4?X-Amz-Signature=abc`;
const KEY = `reels/${RENDER}.mp4`;
const MP4_HEAD = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);

interface Call { method: string; url: string; auth?: string; headers?: Record<string, string>; body?: any }
let calls: Call[];
let handlers: Record<string, (c: Call) => Response | Promise<Response>>;
let video: { status: number; type: string; total: number; data: Buffer };
let db: PGlite;
// PGlite types rows as unknown; the tests read plain columns.
const q = async (sql: string, params?: unknown[]): Promise<any[]> => (await db.query<any>(sql, params)).rows;
let app: ReturnType<typeof createApp>;
let logged: string;
let campaign: any;
let reelRow: any;
let queued: { postId: string; delay: number }[];
let invoked: { audio_id: string; download_url: string; job_id: string }[];
let invokeError: Error | null;
let igStatus: string;
let igCopyright: { status: string; matches_found: boolean };
let fbStatus: { video_status: string; upload_status: string };
const EXTRA_POST = '6f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
let extraPost: any;

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const metaCalls = () => calls.filter((c) => c.url.includes('graph.facebook.com') || c.url.includes('rupload.facebook.com'));
const metaWrites = () => metaCalls().filter((c) => c.method !== 'GET');
const publishes = () => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/222/media_publish'));

const fakeFetch = (async (url: string, init: any = {}) => {
  const c: Call = { method: init.method ?? 'GET', url, auth: init.headers?.Authorization, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
  calls.push(c);
  if (url.startsWith('https://api.test/')) {
    const p = new URL(url).pathname.replace('/campaigns/v1', '');
    if (p === `/campaigns/${CAMPAIGN}`) return json(campaign);
    if (p === `/campaigns/${CAMPAIGN}/posts/${EXTRA_POST}`) return extraPost === null ? new Response('', { status: 404 }) : json(extraPost);
    if (p === `/campaigns/${CAMPAIGN}/reel`) return reelRow ? json(reelRow) : new Response('', { status: 404 });
    return new Response('', { status: 404 });
  }
  if (url.startsWith(HOST)) {
    return new Response(video.data, { status: video.status, headers: { 'content-type': video.type, 'content-range': `bytes 0-1023/${video.total}` } });
  }
  if (url.startsWith('https://rupload.facebook.com/')) {
    return json({ success: true });
  }
  const u = new URL(url);
  const p = u.pathname.replace('/v23.0', '');
  const h = handlers[`${c.method} ${p}`];
  if (!h) throw new Error(`unexpected Meta call ${c.method} ${p}`);
  return h({ ...c, url });
}) as unknown as typeof fetch;

const queue = { send: async (postId: string, delay: number) => { queued.push({ postId, delay }); } };
const analyzer = { invoke: async (p: any) => { if (invokeError) throw invokeError; invoked.push(p); } };

const pollerDeps = (over: Partial<PollerDeps> = {}): PollerDeps => ({
  db,
  queue,
  graph: () => createGraph({ fetch: fakeFetch, systemToken: SYSTEM, version: 'v23.0', pageId: '111', igUserId: '222', sleep: async () => {} }),
  ...over,
});

const reelBody = (o: Record<string, unknown> = {}, reel: Record<string, unknown> = {}) => ({
  campaign_id: CAMPAIGN, caption: 'Go Rapids!', kind: 'reel', targets: ['instagram'], dry_run: false, idempotency_key: `key-${Math.random().toString(36).slice(2, 12)}`,
  reel: { render_id: RENDER, video_url: VIDEO, storage_key: KEY, audio: { audio_id: '555', audio_volume: 60, video_volume: 40 }, ...reel }, ...o,
});
const send = (b: unknown) => request(app).post('/publish').set('Authorization', 'Bearer user-token').send(b as object);

beforeAll(async () => {
  db = new PGlite();
  const dir = path.join(__dirname, '../src/db/migrations');
  for (const f of fs.readdirSync(dir).sort()) await db.exec(fs.readFileSync(path.join(dir, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX'));
  app = createApp({ db, fetch: fakeFetch, queue, analyzer, graphOptions: { sleep: async () => {}, pollIntervalMs: 0 } });
});

beforeEach(async () => {
  roles = ['marketing_manager'];
  calls = []; queued = []; invoked = []; invokeError = null; logged = '';
  igStatus = 'FINISHED'; igCopyright = { status: 'completed', matches_found: false }; fbStatus = { video_status: 'ready', upload_status: 'complete' };
  campaign = { id: CAMPAIGN, status: 'approved', caption: 'Go Rapids!', targets: ['facebook', 'instagram'], post_kind: 'reel' };
  reelRow = { render_id: RENDER, audio_id: '555', audio_volume: 60, video_volume: 40, audio_offset_ms: 0 };
  extraPost = { id: EXTRA_POST, campaign_id: CAMPAIGN, legacy: false, kind: 'reel', caption: 'Go Rapids!', channels: ['facebook', 'instagram'], assets: [], reel: { ...reelRow } };
  video = { status: 206, type: 'video/mp4', total: 5_000_000, data: MP4_HEAD };
  for (const k of ['log', 'info', 'warn', 'error'] as const) jest.spyOn(console, k).mockImplementation((...a: unknown[]) => { logged += a.map(String).join(' ') + '\n'; });
  handlers = {
    'GET /111': () => json({ access_token: PAGE, name: 'Flathead Rapids', id: '111' }),
    'POST /222/media': () => json({ id: 'RC1' }),
    'GET /RC1': (c) => json(new URL(c.url).searchParams.get('fields') === 'copyright_check_status'
      ? { copyright_check_status: igCopyright, id: 'RC1' }
      : { status_code: igStatus, id: 'RC1' }),
    'POST /222/media_publish': () => json({ id: 'IGR1' }),
    'GET /222/content_publishing_limit': () => json({ data: [{ quota_usage: 2, config: { quota_total: 50 } }] }),
    'GET /IGR1': () => json({ permalink: 'https://www.instagram.com/reel/ABC/' }),
    'POST /111/video_reels': (c) => json(c.body?.upload_phase === 'start' ? { video_id: '777', upload_url: 'https://rupload.facebook.com/x' } : { success: true }),
    'GET /777': (c) => json(new URL(c.url).searchParams.get('fields') === 'permalink_url'
      ? { permalink_url: 'https://www.facebook.com/reel/777' }
      : { status: { video_status: fbStatus.video_status, uploading_phase: { status: fbStatus.upload_status } } }),
    'DELETE /777': () => json({ success: true }),
    'DELETE /IGR1': () => json({ success: true }),
    'GET /ig_audio': (c) => json({ audio: [{ audio_id: '555', title: 'Go Go Go', display_artist: 'Dhruv', duration_in_ms: 118000, download_url: PREVIEW, cover_art_url: 'https://cdn.test/c.jpg' }, { audio_id: 'bad/id', title: 'x' }], q: new URL(c.url).searchParams.get('search_query') }),
    'GET /555': () => json({ title: 'Go Go Go', display_artist: 'Dhruv', duration_in_ms: 118000, download_url: PREVIEW }),
  };
  await db.exec('DELETE FROM reel_jobs; DELETE FROM published_posts; DELETE FROM publish_attempts; DELETE FROM audio_beat_grids; DELETE FROM audio_offset_calibrations; DELETE FROM music_catalog;');
  // Most tests here post Instagram alone. The Facebook-first rule needs a live Facebook post for the same post id, so seed one.
  for (const id of [CAMPAIGN, EXTRA_POST]) await seedFacebook(id, 'published');
});
const seedFacebook = (postId: string, status: string) =>
  db.query("INSERT INTO published_posts (campaign_id, post_id, channel, asset_variant_ids, caption, status, attempted_by) VALUES ($1, $1, 'facebook', '[]', 'Go Rapids!', $2, 'a1b2c3d4-0000-4000-8000-00000000aaaa')", [postId, status]);
afterEach(() => jest.restoreAllMocks());
afterAll(() => db.close());

describe('reel input', () => {
  it('needs a reel object, a matching key, and no variants', async () => {
    expect((await send(reelBody({}, { storage_key: 'reels/other.mp4' }))).status).toBe(400);
    expect((await send({ ...reelBody(), reel: undefined })).status).toBe(400);
    expect((await send(reelBody({ variants: [{ variant_id: RENDER }] }))).status).toBe(400);
    expect((await send(reelBody({}, { storage_key: `reels/${CAMPAIGN}.mp4` }))).status).toBe(400); // key of another render
    expect((await send(reelBody({}, { audio: { audio_id: 'abc' } }))).status).toBe(400);
    expect((await send(reelBody({ kind: 'carousel' }))).status).toBe(400);
    expect((await send(reelBody({ dry_run: 'container' }, {}))).status).toBe(403); // not admin
  });

  it('keeps the old image path: kind may be left out', async () => {
    const r = await send({ campaign_id: CAMPAIGN, caption: 'x', targets: ['instagram'], dry_run: true, variants: [] });
    expect(r.status).toBe(400); // an image post still needs one variant
  });
});

describe('Range check', () => {
  it.each([
    ['200 instead of 206', { status: 200 }],
    ['wrong type', { type: 'image/jpeg' }],
    ['no ftyp box', { data: Buffer.alloc(64) }],
    ['over 250 MB', { total: 251 * 1024 * 1024 }],
  ])('refuses %s before anything is stored', async (_n, over) => {
    video = { ...video, ...over };
    const r = await send(reelBody({ dry_run: true }));
    expect(r.status).toBe(400);
    expect((await q("SELECT COUNT(*) AS n FROM published_posts WHERE attempt_id IS NOT NULL"))[0].n).toBe(0); // the seeded Facebook rows have no attempt
  });

  it('refuses a video outside our bucket or at another key, and asks for bytes 0-1023', async () => {
    expect((await send(reelBody({ dry_run: true }, { video_url: 'https://evil.test/reels/x.mp4' }))).status).toBe(400);
    expect((await send(reelBody({ dry_run: true }, { video_url: `${HOST}/reels/${CAMPAIGN}.mp4` }))).status).toBe(400);
    const ok = await send(reelBody({ dry_run: true }));
    expect(ok.status).toBe(200);
    const get = calls.find((c) => c.url.startsWith(HOST))!;
    expect(get.headers?.Range).toBe('bytes=0-1023');
  });
});

describe('dry run', () => {
  it('plans Instagram and Facebook steps, clamps volumes, sends nothing to Meta', async () => {
    const r = await send(reelBody({ dry_run: true, targets: ['instagram', 'facebook'] }, { audio: { audio_id: '555', audio_volume: 0, video_volume: 250 } }));
    expect(r.status).toBe(200);
    const ig = r.body.planned_requests.find((p: any) => p.step === 'create_container');
    expect(ig.body.media_type).toBe('REELS');
    expect(JSON.parse(ig.body.audio_configuration)).toEqual({ audio_id: '555', audio_volume: 1, video_volume: 100 });
    expect(r.body.planned_requests.filter((p: any) => p.channel === 'facebook').map((p: any) => p.step)).toEqual(['start', 'upload', 'status', 'finish']);
    expect(metaCalls()).toHaveLength(0);
    expect(r.body.posts.every((p: any) => p.status === 'dry_run')).toBe(true);
  });

  it('container mode is admin only, creates a container, never publishes', async () => {
    expect((await send(reelBody({ dry_run: 'container' }))).status).toBe(403);
    roles = ['admin'];
    igStatus = 'IN_PROGRESS';
    const r = await send(reelBody({ dry_run: 'container' }));
    expect(r.status).toBe(200);
    expect(r.body.dry_run).toBe('container');
    expect(r.body.container).toMatchObject({ container_id: 'RC1', status_code: 'IN_PROGRESS', copyright_check_status: null });
    expect(publishes()).toHaveLength(0);
    expect(r.body.container.audio_configuration).toEqual({ audio_id: '555', audio_volume: 60, video_volume: 40 });
    expect(JSON.parse(calls.find((c) => c.url.endsWith('/222/media'))!.body.audio_configuration)).toEqual(r.body.container.audio_configuration);
    expect(metaWrites().map((c) => c.url.split('/v23.0')[1])).toEqual(['/222/media']);
    igStatus = 'FINISHED';
    const r2 = await send(reelBody({ dry_run: 'container' }));
    expect(r2.body.container.copyright_check_status).toMatchObject({ matches_found: false });
    expect((await send(reelBody({ dry_run: 'container', targets: ['facebook'] }))).status).toBe(400);
  });
});

describe('approval', () => {
  it.each([
    ['another render', { render_id: CAMPAIGN }],
    ['another track', { audio_id: '999' }],
    ['other volume', { audio_volume: 61 }],
    ['other offset', { audio_offset_ms: 120 }],
  ])('refuses a swap: %s', async (_n, change) => {
    reelRow = { ...reelRow, ...change };
    const r = await send(reelBody());
    expect(r.status).toBe(422);
    expect(metaWrites()).toHaveLength(0);
    expect(queued).toHaveLength(0);
  });

  it('refuses an unapproved campaign, a photo campaign, and a missing saved reel', async () => {
    campaign = { ...campaign, status: 'draft' };
    expect((await send(reelBody())).status).toBe(409);
    campaign = { ...campaign, status: 'approved', post_kind: undefined };
    expect((await send(reelBody())).status).toBe(422);
    campaign = { ...campaign, post_kind: 'reel' };
    reelRow = null;
    expect((await send(reelBody())).status).toBe(404);
  });

  it('an extra Reel post is checked against the Planner post, not the campaign reel', async () => {
    campaign = { ...campaign, post_kind: undefined, caption: 'The campaign caption' }; // the campaign's own post is something else
    reelRow = null;
    const r = await send({ ...reelBody(), post_id: EXTRA_POST });
    expect(r.status).toBe(202);
    expect(r.body.posts.map((p: any) => p.post_id)).toEqual([EXTRA_POST]);
  });

  it.each([
    ['another render', (d: any) => { d.reel.render_id = CAMPAIGN; }, 422],
    ['another track', (d: any) => { d.reel.audio_id = '999'; }, 422],
    ['no reel saved', (d: any) => { d.reel = null; }, 502],
    ['an image post', (d: any) => { d.kind = 'image'; }, 422],
  ])('refuses an extra Reel post with %s', async (_n, mutate, status) => {
    mutate(extraPost);
    const r = await send({ ...reelBody(), post_id: EXTRA_POST });
    expect(r.status).toBe(status);
    expect(metaWrites()).toHaveLength(0);
    expect(queued).toHaveLength(0);
  });

  it('refuses a Reel when the queue is not configured', async () => {
    const bare = createApp({ db, fetch: fakeFetch, graphOptions: { sleep: async () => {} } });
    const r = await request(bare).post('/publish').set('Authorization', 'Bearer user-token').send(reelBody());
    expect(r.status).toBe(503);
    expect(metaWrites()).toHaveLength(0);
  });
});

describe('start and poll (Instagram)', () => {
  async function start(b = reelBody()) {
    const r = await send(b);
    expect(r.status).toBe(202);
    return r.body.posts[0].id as string;
  }

  it('creates the container once, stores the job and queues the first poll after 60 s', async () => {
    const body = reelBody();
    const id = await start(body);
    const create = calls.find((c) => c.method === 'POST' && c.url.endsWith('/222/media'))!;
    expect(create.body).toMatchObject({ media_type: 'REELS', video_url: VIDEO, share_to_feed: true });
    expect(JSON.parse(create.body.audio_configuration)).toEqual({ audio_id: '555', audio_volume: 60, video_volume: 40 });
    expect(queued).toEqual([{ postId: id, delay: 60 }]);
    const job = (await q('SELECT phase, container_id FROM reel_jobs WHERE post_id = $1', [id]))[0];
    expect(job).toEqual({ phase: 'container', container_id: 'RC1' });
    expect((await q('SELECT status FROM published_posts WHERE id = $1', [id]))[0].status).toBe('pending');
    expect(publishes()).toHaveLength(0);
    // the same key never reaches Meta again
    const again = await send(body);
    expect(again.status).toBe(409);
    expect(calls.filter((c) => c.url.endsWith('/222/media'))).toHaveLength(1);
  });

  it('still working: queues the next poll and does not publish', async () => {
    const id = await start();
    igStatus = 'IN_PROGRESS';
    queued = [];
    expect(await pollReel(pollerDeps(), id)).toBe('queued');
    expect(queued).toEqual([{ postId: id, delay: 60 }]);
    const job = (await q('SELECT phase, polls FROM reel_jobs WHERE post_id = $1', [id]))[0];
    expect(job).toEqual({ phase: 'processing', polls: 1 });
    expect(publishes()).toHaveLength(0);
  });

  it('finished: publishes, stores the permalink, ends the job', async () => {
    const id = await start();
    const out = await handleReelPoll(pollerDeps(), { Records: [{ body: JSON.stringify({ post_id: id }) }] });
    expect(out).toEqual(['published']);
    const post = (await q('SELECT status, channel_post_id, permalink FROM published_posts WHERE id = $1', [id]))[0];
    expect(post).toEqual({ status: 'published', channel_post_id: 'IGR1', permalink: 'https://www.instagram.com/reel/ABC/' });
    expect((await q('SELECT phase FROM reel_jobs WHERE post_id = $1', [id]))[0].phase).toBe('done');
  });

  it('a double SQS delivery publishes once', async () => {
    const id = await start();
    const outs = await Promise.all([pollReel(pollerDeps(), id), pollReel(pollerDeps(), id)]);
    expect(outs.sort()).toEqual(['published', 'skipped']);
    expect(publishes()).toHaveLength(1);
    expect(await pollReel(pollerDeps(), id)).toBe('skipped'); // a late delivery too
    expect(publishes()).toHaveLength(1);
  });

  it.each(['ERROR', 'EXPIRED'])('Meta says %s: failed, nothing published', async (code) => {
    const id = await start();
    igStatus = code;
    expect(await pollReel(pollerDeps(), id)).toBe('failed');
    const post = (await q('SELECT status, error FROM published_posts WHERE id = $1', [id]))[0];
    expect(post.status).toBe('failed');
    expect(post.error).toContain(code);
    expect(publishes()).toHaveLength(0);
  });

  it('a copyright match stops the post', async () => {
    const id = await start();
    igCopyright = { status: 'completed', matches_found: true };
    expect(await pollReel(pollerDeps(), id)).toBe('failed');
    expect(publishes()).toHaveLength(0);
  });

  it('gives up after the poll limit with a plain message', async () => {
    const id = await start();
    igStatus = 'IN_PROGRESS';
    const seen: string[] = [];
    for (let i = 0; i < MAX_POLLS + 2; i++) seen.push(await pollReel(pollerDeps(), id));
    expect(seen.filter((s) => s === 'queued')).toHaveLength(MAX_POLLS - 1);
    expect(seen[MAX_POLLS - 1]).toBe('failed');
    expect((await q('SELECT error FROM published_posts WHERE id = $1', [id]))[0].error).toMatch(/Nothing was posted/);
  });

  it('a publish with no answer is unknown and is never retried', async () => {
    const id = await start();
    handlers['POST /222/media_publish'] = () => { throw new Error('boom'); };
    expect(await pollReel(pollerDeps(), id)).toBe('unknown');
    expect((await q('SELECT status FROM published_posts WHERE id = $1', [id]))[0].status).toBe('unknown');
    expect(await pollReel(pollerDeps(), id)).toBe('skipped');
    expect(publishes()).toHaveLength(1);
  });

  it('Meta app block 5258005 gets a clear, final message', async () => {
    const id = await start();
    handlers['GET /RC1'] = () => json({ error: { code: 200, error_subcode: 5258005, message: 'API access blocked' } }, 400);
    expect(await pollReel(pollerDeps(), id)).toBe('failed');
    expect((await q('SELECT error FROM published_posts WHERE id = $1', [id]))[0].error).toMatch(/blocked this app for now/);
  });

  it('a failed read is only a missed poll', async () => {
    const id = await start();
    handlers['GET /RC1'] = () => { throw new Error('network down'); };
    expect(await pollReel(pollerDeps(), id)).toBe('queued');
  });

  it('a refused track fails the post with a clear message, makes one container, and never retries without music', async () => {
    handlers['POST /222/media'] = () => json({ error: { message: 'Audio is not available for this account', code: 100 } }, 400);
    const r = await send(reelBody());
    expect(r.status).toBe(201);
    expect(r.body.posts[0].status).toBe('failed');
    expect(r.body.posts[0].error).toMatch(/Nothing was posted/);
    expect(r.body.posts[0].error).toMatch(/music/);
    expect(calls.filter((c) => c.url.endsWith('/222/media'))).toHaveLength(1); // no second try without audio_configuration
    expect(publishes()).toHaveLength(0);
    expect(queued).toHaveLength(0);
  });

  it('a container Meta marks ERROR fails the post and says nothing was posted', async () => {
    const r = await send(reelBody());
    igStatus = 'ERROR';
    await pollReel(pollerDeps(), r.body.posts[0].id);
    const p = (await q('SELECT status, error FROM published_posts WHERE id = $1', [r.body.posts[0].id]))[0];
    expect(p.status).toBe('failed');
    expect(p.error).toMatch(/Nothing was posted/);
    expect(publishes()).toHaveLength(0);
  });

  it('refuses at the daily limit and creates nothing', async () => {
    handlers['GET /222/content_publishing_limit'] = () => json({ data: [{ quota_usage: 50, config: { quota_total: 50 } }] });
    const r = await send(reelBody());
    expect(r.status).toBe(201);
    expect(r.body.posts[0].status).toBe('failed');
    expect(r.body.posts[0].error).toMatch(/limit/);
    expect(calls.filter((c) => c.url.endsWith('/222/media'))).toHaveLength(0);
  });

  it('tells the settle hook about the final state, and survives a hook error', async () => {
    const id = await start();
    const settled: any[] = [];
    await pollReel(pollerDeps({ onSettled: async (p) => { settled.push(p.status); throw new Error('planner down'); } }), id);
    expect(settled).toEqual(['published']);
  });
});

describe('Facebook Reel', () => {
  it('start and upload with file_url, then poll, then finish; no audio is sent', async () => {
    const r = await send(reelBody({ targets: ['facebook'] }));
    expect(r.status).toBe(202);
    const id = r.body.posts[0].id;
    const up = calls.find((c) => c.url.startsWith('https://rupload.facebook.com/video-upload/v23.0/777'))!;
    expect(up.headers?.file_url).toBe(VIDEO);
    expect(up.auth).toBe(`OAuth ${PAGE}`);
    expect(JSON.stringify(calls.filter((c) => c.body))).not.toContain('audio_configuration');

    fbStatus = { video_status: 'processing', upload_status: 'in_progress' };
    expect(await pollReel(pollerDeps(), id)).toBe('queued');
    expect(calls.filter((c) => c.url.endsWith('/111/video_reels') && c.body?.upload_phase === 'finish')).toHaveLength(0);
    // What Meta really answers before the finish call (seen in production): upload_complete, not 'ready'.
    fbStatus = { video_status: 'upload_complete', upload_status: 'complete' };
    expect(await pollReel(pollerDeps(), id)).toBe('published');
    const fin = calls.find((c) => c.url.endsWith('/111/video_reels') && c.body?.upload_phase === 'finish')!;
    expect(fin.body).toMatchObject({ video_id: '777', video_state: 'PUBLISHED', description: 'Go Rapids!' });
    const post = (await q('SELECT channel_post_id, permalink FROM published_posts WHERE id = $1', [id]))[0];
    expect(post).toEqual({ channel_post_id: '777', permalink: 'https://www.facebook.com/reel/777' });
  });

  it('audio on a Facebook-only request is accepted and ignored', async () => {
    const r = await send(reelBody({ targets: ['facebook'] }, { audio: { audio_id: '555', audio_volume: 60, video_volume: 40 } }));
    expect(r.status).toBe(202);
  });
});

describe('Facebook first', () => {
  const both = async () => {
    const r = await send(reelBody({ targets: ['instagram', 'facebook'] }));
    expect(r.status).toBe(202);
    const by = (c: string) => r.body.posts.find((p: any) => p.channel === c).id as string;
    return { fb: by('facebook'), ig: by('instagram'), channels: r.body.posts.map((p: any) => p.channel) };
  };
  const status = async (id: string) => (await q('SELECT status, error FROM published_posts WHERE id = $1', [id]))[0];

  it('refuses a real Instagram-only Reel with 409 FB_REQUIRED when Facebook is not live', async () => {
    await db.exec('DELETE FROM published_posts');
    const r = await send(reelBody());
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('FB_REQUIRED');
    expect(metaWrites()).toHaveLength(0);
    expect(queued).toHaveLength(0);
  });

  it('an Instagram-only Reel may start while the Facebook Reel is still processing; failed or unknown still refuse', async () => {
    await db.exec('DELETE FROM published_posts');
    await seedFacebook(CAMPAIGN, 'failed');
    expect((await send(reelBody())).status).toBe(409);
    await db.exec('DELETE FROM published_posts');
    await seedFacebook(CAMPAIGN, 'pending');
    expect((await send(reelBody())).status).toBe(202);
  });

  it('starts Facebook first and both in parallel', async () => {
    const { channels } = await both();
    expect(channels).toEqual(['facebook', 'instagram']);
    expect(queued).toHaveLength(2);
  });

  it('Instagram ready while Facebook still processes: waits, publishes nothing', async () => {
    const { fb, ig } = await both();
    fbStatus = { video_status: 'processing', upload_status: 'in_progress' };
    queued = [];
    expect(await pollReel(pollerDeps(), ig)).toBe('queued');
    expect(publishes()).toHaveLength(0);
    expect((await status(ig)).status).toBe('pending');
    // Facebook goes live, then Instagram follows
    fbStatus = { video_status: 'ready', upload_status: 'complete' };
    expect(await pollReel(pollerDeps(), fb)).toBe('published');
    expect(await pollReel(pollerDeps(), ig)).toBe('published');
    expect(publishes()).toHaveLength(1);
  });

  it('an old published Facebook row does not unlock a new attempt that is still pending', async () => {
    const { ig } = await both(); // the seeded row from beforeEach is published, the new Facebook row is pending
    fbStatus = { video_status: 'processing', upload_status: 'in_progress' };
    expect(await pollReel(pollerDeps(), ig)).toBe('queued');
    expect(publishes()).toHaveLength(0);
  });

  it('Instagram ends failed, nothing posted, when Facebook failed', async () => {
    const { fb, ig } = await both();
    fbStatus = { video_status: 'error', upload_status: 'error' };
    expect(await pollReel(pollerDeps(), fb)).toBe('failed');
    expect(await pollReel(pollerDeps(), ig)).toBe('failed');
    expect((await status(ig)).error).toBe('Not posted because Facebook did not post.');
    expect(publishes()).toHaveLength(0);
  });

  it('Instagram ends failed when Facebook is unknown', async () => {
    const { fb, ig } = await both();
    await db.query("UPDATE published_posts SET status = 'unknown' WHERE id = $1", [fb]);
    expect(await pollReel(pollerDeps(), ig)).toBe('failed');
    expect(publishes()).toHaveLength(0);
  });

  it('gives up waiting for Facebook after 25 polls, nothing posted', async () => {
    const { ig } = await both();
    fbStatus = { video_status: 'processing', upload_status: 'in_progress' };
    await db.query('UPDATE reel_jobs SET polls = 24 WHERE post_id = $1', [ig]);
    expect(await pollReel(pollerDeps({ maxPolls: undefined }), ig)).toBe('failed');
    expect(publishes()).toHaveLength(0);
  });

  it('refuses a Facebook-only Reel when the saved item has Instagram and Instagram is at its limit', async () => {
    handlers['GET /222/content_publishing_limit'] = () => json({ data: [{ quota_usage: 50, config: { quota_total: 50 } }] });
    const r = await send({ ...reelBody({ targets: ['facebook'] }), post_id: EXTRA_POST });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('IG_LIMIT');
    expect(metaWrites()).toHaveLength(0);
  });
});

describe('delete', () => {
  it('refuses while the Reel is processing, then deletes a published Facebook Reel by video id', async () => {
    const r = await send(reelBody({ targets: ['facebook'] }));
    const id = r.body.posts[0].id;
    roles = ['admin'];
    expect((await request(app).delete(`/posts/${id}`)).status).toBe(409);
    expect((await request(app).get(`/posts/${id}`)).body.reel_job).toMatchObject({ phase: 'container' });
    await pollReel(pollerDeps(), id);
    const del = await request(app).delete(`/posts/${id}`);
    expect(del.status).toBe(200);
    expect(del.body.status).toBe('deleted');
    expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/777'))).toBe(true);
  });
});

describe('audio search ranking', () => {
  const row = (id: string, title: string, artist: string) => ({ audio_id: id, title, display_artist: artist, duration_in_ms: 1000 });
  it('reads every page and puts the exact title word first, keeping Meta order inside a group', async () => {
    const page1 = [row('1', 'Other song', 'Nobody'), row('2', 'Mi Tropa', 'Z'), row('3', 'Song', 'Tropa Boys'), row('4', 'Tropicana', 'Q')];
    const page2 = [row('5', 'Tropa Do Phonk', 'DJ X'), row('6', 'TRÓPA', 'Y'), row('7', 'Tropa Remix', 'DJ X')];
    handlers['GET /ig_audio'] = (c) => {
      const after = new URL(c.url).searchParams.get('after');
      return after ? json({ audio: page2 }) : json({ audio: page1, paging: { cursors: { after: 'A1' }, next: 'https://x' } });
    };
    const r = await request(app).get('/audio/search').query({ q: 'tropa' });
    expect(r.body.data.map((t: any) => t.audio_id)).toEqual(['2', '5', '6', '7', '3', '1', '4']);
    expect(calls.filter((c) => c.url.includes('/ig_audio'))).toHaveLength(2);
  });
});

describe('audio proxy', () => {
  it('searches music, drops bad ids, and never returns a token', async () => {
    const r = await request(app).get('/audio/search').query({ q: 'soccer & more' });
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0]).toMatchObject({ audio_id: '555', title: 'Go Go Go', artist: 'Dhruv', duration_ms: 118000 });
    const call = calls.find((c) => c.url.includes('/ig_audio'))!;
    expect(call.url).toContain('audio_type=music');
    expect(call.url).toContain('search_query=soccer+%26+more');
    expect(JSON.stringify(r.body)).not.toContain(SYSTEM);
    expect(JSON.stringify(r.body)).not.toContain(PAGE);
    expect((await request(app).get('/audio/search').query({ q: 'x'.repeat(101) })).status).toBe(400);
  });

  it('GET /audio/:id carries beats_status', async () => {
    expect((await request(app).get('/audio/555')).body.beats_status).toBe('none');
    await request(app).post('/audio/555/analyze');
    expect((await request(app).get('/audio/555')).body.beats_status).toBe('pending');
    expect((await request(app).get('/audio/abc')).status).toBe(404);
  });
});

describe('beat analysis', () => {
  const grid = { schema: 'beat-grid/1', bpm: 99.4, analyzer_version: 1, beats_ms: [70, 530], strength: [60, 40], wave: { hop_ms: 20, peak_b64: 'AA' }, sections: [{ start_ms: 0 }], confidence: { overall: 0.9 } };
  const makeReady = (v = 3) => db.query(`UPDATE audio_beat_grids SET status='ready', analyzer_version=$1, grid=$2, expires_at = NOW() + INTERVAL '90 days' WHERE audio_id='555'`, [v, JSON.stringify(grid)]);

  it('a new track: claims a pending row, fetches the link from Meta, invokes the analyzer once', async () => {
    const r = await request(app).post('/audio/555/analyze').send({ download_url: 'https://evil.test/x' });
    expect(r.status).toBe(202);
    expect(r.body.status).toBe('pending');
    expect(invoked).toHaveLength(1);
    expect(invoked[0]).toEqual({ audio_id: '555', download_url: PREVIEW, job_id: r.body.job_id }); // never the client's URL
    // second caller joins the running job: no second invoke
    const again = await request(app).post('/audio/555/analyze');
    expect(again.status).toBe(202);
    expect(again.body.job_id).toBe(r.body.job_id);
    expect(invoked).toHaveLength(1);
    expect(logged).not.toContain('SECRETSIGNATURE');
  });

  it('a ready grid with the current version is a cache hit: no Meta call, no invoke', async () => {
    await request(app).post('/audio/555/analyze');
    await makeReady();
    calls = []; invoked = [];
    const r = await request(app).post('/audio/555/analyze');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'ready', analyzer_version: 3 });
    expect(metaCalls()).toHaveLength(0);
    expect(invoked).toHaveLength(0);
  });

  it('an old analyzer version is recomputed', async () => {
    await request(app).post('/audio/555/analyze');
    await makeReady(0);
    invoked = [];
    expect((await request(app).post('/audio/555/analyze')).status).toBe(202);
    expect(invoked).toHaveLength(1);
  });

  it('a pending row older than 3 minutes is taken over with a new job', async () => {
    const first = await request(app).post('/audio/555/analyze');
    await db.query(`UPDATE audio_beat_grids SET requested_at = NOW() - INTERVAL '10 minutes'`);
    expect((await request(app).get('/audio/555/beats')).body).toMatchObject({ status: 'failed' });
    const second = await request(app).post('/audio/555/analyze');
    expect(second.status).toBe(202);
    expect(second.body.job_id).not.toBe(first.body.job_id);
    expect(invoked).toHaveLength(2);
  });

  it('force is admin only', async () => {
    await request(app).post('/audio/555/analyze');
    await makeReady();
    expect((await request(app).post('/audio/555/analyze?force=true')).status).toBe(403);
    roles = ['admin'];
    invoked = [];
    expect((await request(app).post('/audio/555/analyze?force=true')).status).toBe(202);
    expect(invoked).toHaveLength(1);
  });

  it('an analyzer that cannot start leaves a failed row, not a stuck pending one', async () => {
    invokeError = new Error(`cannot invoke ${PREVIEW}`);
    const r = await request(app).post('/audio/555/analyze');
    expect(r.status).toBe(502);
    expect(JSON.stringify(r.body)).not.toContain('SECRETSIGNATURE');
    expect(logged).not.toContain('SECRETSIGNATURE');
    expect((await request(app).get('/audio/555/beats')).body.status).toBe('failed');
    invokeError = null;
    expect((await request(app).post('/audio/555/analyze')).status).toBe(202); // a failed row can be retried at once
  });

  it('refuses a bad id, and a missing analyzer', async () => {
    expect((await request(app).post('/audio/12ab/analyze')).status).toBe(404);
    const bare = createApp({ db, fetch: fakeFetch, graphOptions: { sleep: async () => {} } });
    expect((await request(bare).post('/audio/555/analyze')).status).toBe(503);
    expect((await q('SELECT COUNT(*) AS n FROM audio_beat_grids'))[0].n).toBe(0);
  });

  it('GET beats: 404, 202, failed, ready, and the compact summary', async () => {
    expect((await request(app).get('/audio/555/beats')).status).toBe(404);
    await request(app).post('/audio/555/analyze');
    expect((await request(app).get('/audio/555/beats')).status).toBe(202);
    await db.query(`UPDATE audio_beat_grids SET status='failed', error='preview download failed'`);
    expect((await request(app).get('/audio/555/beats')).body).toEqual({ status: 'failed', error: 'preview download failed' });
    await db.query(`UPDATE audio_beat_grids SET status='ready'`);
    await makeReady();
    const full = await request(app).get('/audio/555/beats');
    expect(full.status).toBe(200);
    expect(full.body.beats_ms).toEqual([70, 530]);
    expect(full.body.audio_id).toBe('555');
    const sum = (await request(app).get('/audio/555/beats?summary=true')).body;
    expect(sum.beats_ms).toBeUndefined();
    expect(sum.wave).toBeUndefined();
    expect(sum).toMatchObject({ bpm: 99.4, beat_count: 2, sections: [{ start_ms: 0 }] });
  });

  it('an expired grid is deleted on read', async () => {
    await request(app).post('/audio/555/analyze');
    await makeReady();
    await db.query(`UPDATE audio_beat_grids SET expires_at = NOW() - INTERVAL '1 day'`);
    expect((await request(app).get('/audio/555/beats')).status).toBe(404);
    expect((await q('SELECT COUNT(*) AS n FROM audio_beat_grids'))[0].n).toBe(0);
  });
});

describe('offset calibration', () => {
  const cal = (o: Record<string, unknown> = {}) => ({ offset_ms: 120, method: 'screen_recording', av_error_ms: 12, ...o });

  it('defaults to 0, and the latest accepted row wins', async () => {
    expect((await request(app).get('/audio/offset')).body).toEqual({ offset_ms: 0, calibration_id: null, measured_at: null });
    roles = ['admin'];
    const a = (await request(app).post('/audio/offset-calibrations').send(cal())).body;
    expect(a.status).toBe('proposed');
    expect((await request(app).get('/audio/offset')).body.offset_ms).toBe(0); // proposed is not used
    expect((await request(app).patch(`/audio/offset-calibrations/${a.id}`).send({ status: 'accepted' })).body.status).toBe('accepted');
    expect((await request(app).get('/audio/offset')).body).toMatchObject({ offset_ms: 120, calibration_id: a.id });
    const b = (await request(app).post('/audio/offset-calibrations').send(cal({ offset_ms: -40 }))).body;
    await request(app).patch(`/audio/offset-calibrations/${b.id}`).send({ status: 'accepted' });
    expect((await request(app).get('/audio/offset')).body.offset_ms).toBe(-40);
  });

  it('is admin only and validates input', async () => {
    expect((await request(app).post('/audio/offset-calibrations').send(cal())).status).toBe(403);
    roles = ['admin'];
    expect((await request(app).post('/audio/offset-calibrations').send(cal({ offset_ms: 30001 }))).status).toBe(400);
    expect((await request(app).post('/audio/offset-calibrations').send(cal({ offset_ms: -2001 }))).status).toBe(400);
    expect((await request(app).post('/audio/offset-calibrations').send(cal({ method: 'guess' }))).status).toBe(400);
    expect((await request(app).patch('/audio/offset-calibrations/nope').send({ status: 'accepted' })).status).toBe(404);
    const a = (await request(app).post('/audio/offset-calibrations').send(cal())).body;
    expect((await request(app).patch(`/audio/offset-calibrations/${a.id}`).send({ status: 'proposed' })).status).toBe(400);
  });
});

describe('secrets', () => {
  it('no token and no preview link reach the logs across a whole Reel flow', async () => {
    const r = await send(reelBody({ targets: ['instagram', 'facebook'] }));
    for (const p of r.body.posts) await pollReel(pollerDeps(), p.id);
    await request(app).post('/audio/555/analyze');
    await request(app).get('/audio/search');
    expect(logged).not.toContain(SYSTEM);
    expect(logged).not.toContain(PAGE);
    expect(logged).not.toContain('SECRETSIGNATURE');
  });
});

describe('track copy', () => {
  const stored = new Map<string, { body: Buffer; type: string }>();
  const tracks = {
    has: async (id: string) => stored.has(id),
    put: async (id: string, body: Buffer, type: string) => { stored.set(id, { body, type }); },
  };
  let copyApp: ReturnType<typeof createApp>;
  beforeEach(() => {
    stored.clear();
    handlers['GET /preview/abc.mp4'] = () => new Response(Buffer.from('AUDIOBYTES'), { status: 200, headers: { 'content-type': 'audio/mp4' } });
    copyApp = createApp({ db, fetch: fakeFetch, tracks, graphOptions: { sleep: async () => {} } });
  });

  it('downloads the preview from the link Meta gave and stores it once', async () => {
    const r = await request(copyApp).post('/audio/555/copy').send({ download_url: 'https://evil.test/x' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'stored', reused: false, bytes: 10 });
    expect(stored.get('555')).toEqual({ body: Buffer.from('AUDIOBYTES'), type: 'audio/mp4' });
    expect(calls.some((c) => c.url.includes('evil.test'))).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain('SECRETSIGNATURE');
    calls = [];
    const again = await request(copyApp).post('/audio/555/copy');
    expect(again.body).toEqual({ status: 'stored', reused: true });
    expect(calls).toHaveLength(0); // reuse: no Meta call at all
  });

  it('refuses a bad id, a missing store, and an empty download', async () => {
    expect((await request(copyApp).post('/audio/12ab/copy')).status).toBe(404);
    expect((await request(app).post('/audio/555/copy')).status).toBe(503);
    handlers['GET /preview/abc.mp4'] = () => new Response('', { status: 200 });
    expect((await request(copyApp).post('/audio/555/copy')).status).toBe(502);
    expect(stored.size).toBe(0);
  });
});

describe('music catalog', () => {
  const grid = {
    schema: 'beat-grid/1', bpm: 128.4, analyzer_version: 2, duration_ms: 118000, first_stable_beat_idx: 2, beats_ms: [70, 530],
    bpm_alternates: [{ bpm: 256.8, relation: 'double' }, { bpm: 64.2, relation: 'half' }],
    mood_features: { energy_mean: 62, energy_p90: 80, low_band_share: 31, onset_density: 3.4 },
    confidence: { overall: 0.9, label: 'good', half_double_risk: false },
    second_finder: { name: 'beat_this/final0', bpm: 64.1, agree: true },
  };
  const ready = async (g: unknown = grid, v = 3) => {
    await request(app).post('/audio/555/analyze');
    await db.query(`UPDATE audio_beat_grids SET status='ready', analyzer_version=$1, grid=$2, expires_at = NOW() + INTERVAL '90 days' WHERE audio_id='555'`, [v, JSON.stringify(g)]);
  };

  it('answers a preflight with 204 and no sign-in', async () => {
    roles = [];
    expect((await request(app).options('/audio/catalog')).status).toBe(204);
    expect((await request(app).options('/audio/555/catalog')).status).toBe(204);
  });

  it('search stores text only; no preview link reaches the table', async () => {
    await request(app).get('/audio/search?q=go');
    const rows = await q('SELECT * FROM music_catalog');
    expect(rows).toHaveLength(1); // the 'bad/id' row is dropped by the Graph client
    expect(rows[0]).toMatchObject({ audio_id: '555', title: 'Go Go Go', artist: 'Dhruv', duration_ms: 118000, bpm: null });
    expect(JSON.stringify(rows)).not.toContain('SECRETSIGNATURE');
    expect(JSON.stringify(rows)).not.toContain('cdn.test');
  });

  it('reading a ready grid stores the numbers; a version 1 grid without mood_features still works', async () => {
    await request(app).get('/audio/search');
    await ready();
    expect((await request(app).get('/audio/555/beats')).status).toBe(200);
    let row = (await q('SELECT * FROM music_catalog'))[0];
    expect(row).toMatchObject({ bpm: '128.40', bpm_alt_double: '256.80', bpm_alt_half: '64.20', energy_mean: 62, low_band_share: 31, onset_density: '3.40', confidence_label: 'good', analyzer_version: 3, half_double_risk: false, bpm_second: '64.10', bpm_agree: true, second_finder: 'beat_this/final0' });
    const { mood_features, second_finder, ...old } = grid;
    void second_finder;
    await ready(old, 1);
    expect((await request(app).get('/audio/555/beats')).status).toBe(200);
    row = (await q('SELECT * FROM music_catalog'))[0];
    expect(row).toMatchObject({ energy_mean: null, analyzer_version: 1, bpm_second: null, bpm_agree: null });
  });

  it('lists summary rows, filters by BPM and text, never returns beat times, and hides gone tracks', async () => {
    await request(app).get('/audio/search');
    await ready();
    await request(app).get('/audio/555/beats');
    const all = await request(app).get('/audio/catalog');
    expect(all.status).toBe(200);
    expect(all.body.data).toHaveLength(1);
    expect(all.body.data[0]).not.toHaveProperty('beats_ms');
    expect((await request(app).get('/audio/catalog?bpm_min=120&bpm_max=130&q=go%20go')).body.data).toHaveLength(1);
    expect((await request(app).get('/audio/catalog?bpm_min=140')).body.data).toHaveLength(0);
    expect((await request(app).get('/audio/catalog?q=%25')).body.data).toHaveLength(0); // % is not a wildcard
    expect((await request(app).get('/audio/catalog?bpm_min=abc')).status).toBe(400);
    await db.query(`UPDATE music_catalog SET gone_at = NOW()`);
    expect((await request(app).get('/audio/catalog')).body.data).toHaveLength(0);
    await request(app).get('/audio/search'); // Meta returns it again
    expect((await request(app).get('/audio/catalog')).body.data).toHaveLength(1);
  });

  it('a person BPM and mood are saved, win the BPM filter, and can be cleared', async () => {
    await request(app).get('/audio/search');
    await ready();
    await request(app).get('/audio/555/beats');
    const r = await request(app).patch('/audio/555/catalog').send({ bpm_person: 64, mood_tag: 'calm' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ bpm_person: '64.00', bpm_checked_by: 'person', mood_tag: 'calm', mood_source: 'person' });
    expect((await request(app).get('/audio/catalog?bpm_max=70')).body.data).toHaveLength(1);
    const c = await request(app).patch('/audio/555/catalog').send({ bpm_person: null, mood_tag: null });
    expect(c.body).toMatchObject({ bpm_person: null, bpm_checked_by: null, mood_tag: null, mood_source: null });
  });

  it('refuses bad input and a track that is not in the catalog', async () => {
    expect((await request(app).patch('/audio/555/catalog').send({ bpm_person: 64 })).status).toBe(404);
    expect((await request(app).patch('/audio/12ab/catalog').send({ bpm_person: 64 })).status).toBe(404);
    expect((await request(app).patch('/audio/555/catalog').send({})).status).toBe(400);
    expect((await request(app).patch('/audio/555/catalog').send({ bpm_person: 5 })).status).toBe(400);
    expect((await request(app).patch('/audio/555/catalog').send({ bpm_person: '120' })).status).toBe(400);
    expect((await request(app).patch('/audio/555/catalog').send({ mood_tag: 'sad' })).status).toBe(400);
  });

  it('a catalog write that fails does not break search', async () => {
    await db.exec('ALTER TABLE music_catalog RENAME TO music_catalog_x');
    try {
      expect((await request(app).get('/audio/search')).status).toBe(200);
      expect(logged).toContain('catalog write failed');
    } finally { await db.exec('ALTER TABLE music_catalog_x RENAME TO music_catalog'); }
  });
});
