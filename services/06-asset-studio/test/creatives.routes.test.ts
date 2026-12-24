import express from 'express';
import request from 'supertest';
import { getSlot } from '@frys/ad-specs';
import { createCreativesRouter } from '../src/routes/creatives';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (!roles.length) return res.status(401).json({ code: 'UNAUTHORIZED' });
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', roles };
    next();
  },
}));

const MGR = { 'x-test-roles': 'marketing_manager' };
const M = '6f1a2b3c-0000-4000-8000-000000000001';
const V = '7a000000-0000-4000-8000-000000000001';
const PHOTO = '5c5c5c5c-0000-4000-8000-000000000030';
const REEL = '9a8b7c6d-0000-4000-8000-000000000010';
const SLOT = 'google.dg.image_4x5';

let calls: { sql: string; p: any[] }[];
let master: any;
let variantRow: any;
const db = {
  query: async (sql: string, p: any[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    calls.push({ sql: s, p });
    if (/^SELECT .* FROM creative_masters WHERE id/.test(s)) return { rows: master ? [master] : [] };
    if (/^SELECT .* FROM creative_variants WHERE id/.test(s)) return { rows: variantRow ? [variantRow] : [] };
    if (/^SELECT .* FROM creative_variants/.test(s)) return { rows: variantRow ? [variantRow] : [] };
    if (/^(INSERT INTO creative_masters|UPDATE creative_masters)/.test(s)) return { rows: [{ ...master, ...{ id: M } }] };
    return { rows: [] };
  },
};
const app = (checkConsent?: any) => {
  const a = express();
  a.use(express.json());
  a.use(createCreativesRouter({ db, bucket: 'lib', sign: async (_b: string, k: string) => `https://signed/${k}`, auth: {}, checkConsent } as any));
  return a;
};
const sqls = (re: RegExp) => calls.filter((c) => re.test(c.sql));

beforeEach(() => {
  calls = [];
  variantRow = null;
  master = { id: M, kind: 'image', media_version: 1, copy_version: 1, consent_state: 'unknown', source: { kind: 'photo', asset_id: PHOTO }, copy: { headlines: ['a'] }, overlays: [], focal: null, asset_ids: [PHOTO] };
});

describe('creatives routes', () => {
  it('answers a preflight with 204 and no sign-in, on every route', async () => {
    for (const path of ['/creatives', `/creatives/${M}`, `/creatives/${M}/consent-check`, `/creatives/${M}/variants`, `/creatives/${M}/variants/${V}`]) {
      const res = await request(app()).options(path).set('Origin', 'https://x').set('Access-Control-Request-Method', 'PATCH');
      expect(res.status).toBe(204);
    }
    expect(calls).toHaveLength(0);
  });

  it('is closed without sign-in (401) and outside the marketing team (403)', async () => {
    expect((await request(app()).get('/creatives')).status).toBe(401);
    expect((await request(app()).get('/creatives').set({ 'x-test-roles': 'volunteer' })).status).toBe(403);
    expect((await request(app()).post(`/creatives/${M}/variants`).send({})).status).toBe(401);
  });

  it('makes a master and refuses a bad one with the problems', async () => {
    const ok = await request(app()).post('/creatives').set(MGR).send({ name: 'Team', kind: 'image', source: { kind: 'photo', asset_id: PHOTO }, asset_ids: [PHOTO] });
    expect(ok.status).toBe(201);
    const bad = await request(app()).post('/creatives').set(MGR).send({ name: '', kind: 'video', source: { kind: 'reel', reel_render_id: REEL }, asset_ids: [PHOTO] });
    expect(bad.status).toBe(400);
    const text = bad.body.problems.join(' ');
    expect(text).toMatch(/name/);
    expect(text).toMatch(/source_version/); // a Reel stores its version
    expect(text).toMatch(/asset_ids must be left out/); // and not a copy of its photos
  });

  it('copy edit bumps copy_version only; media edit bumps media_version and resets consent; the same body bumps nothing', async () => {
    master.consent_state = 'clear';
    await request(app()).patch(`/creatives/${M}`).set(MGR).send({ copy: { headlines: ['b'] } });
    let u = sqls(/^UPDATE creative_masters/)[0].sql;
    expect(u).toMatch(/copy_version = copy_version \+ 1/);
    expect(u.split(' RETURNING')[0]).not.toMatch(/media_version/);
    expect(sqls(/stale_reason = 'copy_changed'/)).toHaveLength(1);

    calls = [];
    await request(app()).patch(`/creatives/${M}`).set(MGR).send({ overlays: [{ id: 'o' }] });
    u = sqls(/^UPDATE creative_masters/)[0].sql;
    expect(u).toMatch(/media_version = media_version \+ 1/);
    expect(u).toMatch(/consent_state = 'unknown'/);
    expect(sqls(/stale_reason = 'media_changed'/)).toHaveLength(1);

    calls = [];
    const same = await request(app()).patch(`/creatives/${M}`).set(MGR).send({ copy: { headlines: ['a'] } });
    expect(same.status).toBe(200);
    expect(sqls(/^UPDATE/)).toHaveLength(0);
  });

  it('refuses to change the kind, and 404s an unknown master', async () => {
    expect((await request(app()).patch(`/creatives/${M}`).set(MGR).send({ kind: 'video' })).status).toBe(400);
    master = null;
    expect((await request(app()).get(`/creatives/${M}`).set(MGR)).status).toBe(404);
    expect((await request(app()).get('/creatives/not-a-uuid').set(MGR)).status).toBe(404);
  });

  it('consent check fails closed: no checker, a throwing checker and a garbage answer all leave consent unknown and variants blocked', async () => {
    for (const checker of [undefined, async () => { throw new Error('down'); }, async () => 'maybe']) {
      calls = [];
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      await request(app(checker)).post(`/creatives/${M}/consent-check`).set(MGR);
      expect(sqls(/^UPDATE creative_masters/)[0].p[0]).toBe('unknown');
      const block = sqls(/^UPDATE creative_variants SET status = 'blocked'/);
      expect(block).toHaveLength(1);
      expect(block[0].p[1]).toBe('consent_unknown');
    }
  });

  it('consent check "clear" releases variants that waited on consent', async () => {
    await request(app(async () => 'clear')).post(`/creatives/${M}/consent-check`).set(MGR);
    expect(sqls(/^UPDATE creative_masters/)[0].p[0]).toBe('clear');
    expect(sqls(/SET status = 'pending', blocked_reason = NULL/)).toHaveLength(1);
  });

  it('a variant request refuses unknown slots, and starts blocked: consent_unknown', async () => {
    const no = await request(app()).post(`/creatives/${M}/variants`).set(MGR).send({ slot_ids: ['meta.nope'] });
    expect(no.status).toBe(400);
    expect(no.body.code).toBe('UNKNOWN_SLOT');
    expect((await request(app()).post(`/creatives/${M}/variants`).set(MGR).send({ slot_ids: [] })).status).toBe(400);

    calls = [];
    const ok = await request(app()).post(`/creatives/${M}/variants`).set(MGR).send({ slot_ids: [SLOT, SLOT] });
    expect(ok.status).toBe(201);
    const ins = sqls(/^INSERT INTO creative_variants/);
    expect(ins).toHaveLength(1); // the repeated slot is made once
    expect(ins[0].sql).toMatch(/ON CONFLICT DO NOTHING/);
    expect(ins[0].p.slice(2)).toEqual([1, 1, SLOT, expect.any(String), getSlot(SLOT)!.spec_hash, 'blocked', 'consent_unknown']);
  });

  it('a variant request marks rows of another rule set or of old pixels as stale, and never deletes', async () => {
    await request(app()).post(`/creatives/${M}/variants`).set(MGR).send({ slot_ids: [SLOT] });
    const spec = sqls(/stale_reason = 'spec_changed'/)[0];
    expect(spec.sql).toMatch(/spec_hash <> \$3/);
    expect(spec.p[2]).toBe(getSlot(SLOT)!.spec_hash);
    expect(sqls(/stale_reason = 'media_changed'/)).toHaveLength(1);
    expect(sqls(/DELETE/)).toHaveLength(0);
  });

  it('queues a render only for pending video rows, never for blocked rows (image rows go to image_variant), and survives a queue error', async () => {
    const queued: any[] = [];
    const appQ = (fail = false) => {
      const a = express();
      a.use(express.json());
      a.use(createCreativesRouter({ db, bucket: 'lib', sign: async () => 'x', auth: {}, requestRender: async (j: any[]) => { queued.push(...j); if (fail) throw new Error('bus down'); } } as any));
      return a;
    };
    const vid = getSlot('meta.ig_reels.video')!;
    variantRow = { id: V, slot_id: vid.id, status: 'pending', stale_reason: null };
    await request(appQ()).post(`/creatives/${M}/variants`).set(MGR).send({ slot_ids: [vid.id] });
    expect(queued).toEqual([{ job: 'video_variant', variant_id: V }]);
    queued.length = 0;
    variantRow = { id: V, slot_id: vid.id, status: 'blocked', stale_reason: null }; // consent not clear
    await request(appQ()).post(`/creatives/${M}/variants`).set(MGR).send({ slot_ids: [vid.id] });
    variantRow = { id: V, slot_id: SLOT, status: 'pending', stale_reason: null }; // an image slot goes to the image renderer (V2)
    await request(appQ()).post(`/creatives/${M}/variants`).set(MGR).send({ slot_ids: [SLOT] });
    expect(queued).toEqual([{ job: 'image_variant', variant_id: V }]);
    queued.length = 0;
    variantRow = { id: V, slot_id: vid.id, status: 'pending', stale_reason: null };
    expect((await request(appQ(true)).post(`/creatives/${M}/variants`).set(MGR).send({ slot_ids: [vid.id] })).status).toBe(201);
  });

  it('a clear master starts its variants pending', async () => {
    master.consent_state = 'clear';
    await request(app()).post(`/creatives/${M}/variants`).set(MGR).send({ slot_ids: [SLOT] });
    expect(sqls(/^INSERT INTO creative_variants/)[0].p.slice(-2)).toEqual(['pending', null]);
  });

  it('shows one variant with signed links when files exist', async () => {
    variantRow = { id: V, master_id: M, storage_key: 'creatives/a.mp4', poster_key: null };
    const res = await request(app()).get(`/creatives/${M}/variants/${V}`).set(MGR);
    expect(res.body.data.url).toBe('https://signed/creatives/a.mp4');
    expect(res.body.data.poster_url).toBeNull();
    variantRow = null;
    expect((await request(app()).get(`/creatives/${M}/variants/${V}`).set(MGR)).status).toBe(404);
  });
});
