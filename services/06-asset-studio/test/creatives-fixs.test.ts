// Fixes from the final creatives review (H1 to H4, M3, M7, M8): words checks, the consent race, overlays on video, faces.
// The database tests run the real migrations on an in-memory Postgres (test/helpers/face-db.ts).
import express from 'express';
import request from 'supertest';
import { getSlot, slotStatus, type SlotSpec } from '@frys/ad-specs';
import { checkVariantWords, recheckCopy } from '../src/creative-checks/index.js';
import { canvasRenderId } from '../src/creative-canvas.js';
import { finish } from '../src/creative-render/common.js';
import { encodeArgs, encodeMeasured, PROFILE_FPS, PROFILE_FPS_NUM } from '../src/creative-render/encode.js';
import { focusCheck, gateStatus, resolveFocal, focusUnknownCheck } from '../src/creative-render/focus.js';
import { placeOverlays } from '../src/creative-render/overlays.js';
import { reframeArgs, firstRate } from '../src/creative-render/video-reframe/args.js';
import { createCreativesRouter } from '../src/routes/creatives';
import { photoKept } from '../src/reel-canvas.js';
import { newFaceTestDb, type FaceTestDb } from './helpers/face-db.js';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, _res: any, next: any) => { req.user = { oid: 'u1', roles: ['marketing_manager'] }; next(); },
}));

const M = '6f1a2b3c-0000-4000-8000-000000000001';
const V = '7a000000-0000-4000-8000-000000000001';
const PHOTO = '5c5c5c5c-0000-4000-8000-000000000030';
const REEL = '9a8b7c6d-0000-4000-8000-000000000010';
const REELS = 'meta.ig_reels.video';

/** The same slot with its copy_len rules at error level, so a too-long text must change the status. */
const strictCopy = (id: string): SlotSpec => {
  const s = getSlot(id)!;
  return { ...s, rules: s.rules.map((r) => (r.check === 'copy_len' ? { ...r, severity: 'error' as const } : r)) };
};

describe('H1: the words are checked', () => {
  it('copy that is too long fails copy_len, audio rights fail closed, and the YouTube state is not judged here', () => {
    const slot = getSlot(REELS)!;
    const r = checkVariantWords(slot, { copy: { primary_texts: ['x'.repeat(280)] }, audio_policy: undefined });
    expect(r.find((c) => c.id === 'copy_len')?.ok).toBe(false);
    expect(r.find((c) => c.id === 'audio_rights')?.ok).toBe(false);
    expect(r.some((c) => c.id === ('youtube_ready' as any))).toBe(false);
    expect(checkVariantWords(slot, { copy: { primary_texts: ['short'] }, audio_policy: 'none' }).every((c) => c.ok)).toBe(true);
  });

  it('an overlay outside a safe zone fails overlay_in_safe (it can fail on video)', () => {
    const slot = getSlot(REELS)!;
    const r = checkVariantWords(slot, { audio_policy: 'none' }, { overlayBoxes: [{ x: 0.01, y: 0.01, w: 0.3, h: 0.05 }] });
    expect(r.some((c) => c.id === 'overlay_in_safe' && !c.ok)).toBe(true);
  });

  it('a Google slot with no headline is invalid (copy_required)', () => {
    const slot = getSlot('google.dg.text')!;
    const checks = checkVariantWords(slot, { copy: {}, audio_policy: 'none' });
    expect(slotStatus(slot, checks)).toBe('invalid');
  });
});

describe('database fixes', () => {
  let db: FaceTestDb;
  let checkConsent: jest.Mock;
  const app = () => {
    const a = express();
    a.use(express.json());
    a.use(createCreativesRouter({ db, bucket: 'lib', sign: async (_b: string, k: string) => `https://signed/${k}`, auth: {}, checkConsent } as any));
    return a;
  };
  const master = (over: Record<string, unknown> = {}) =>
    db.query(
      `INSERT INTO creative_masters (id, name, kind, source, source_version, consent_state, copy, created_by) VALUES ($1, 'm', 'video', $2::jsonb, 's1', $3, $4::jsonb, 'u1')`,
      [M, JSON.stringify({ kind: 'reel', reel_render_id: REEL }), over.consent ?? 'clear', JSON.stringify(over.copy ?? {})]
    );
  const variant = (o: Record<string, unknown> = {}) => {
    const slot = getSlot((o.slot as string) ?? REELS)!;
    return db.query(
      `INSERT INTO creative_variants (id, master_id, media_version, copy_version, slot_id, spec_version, spec_hash, status, blocked_reason, stale_reason, storage_key, checks)
       VALUES ($1, $2, 1, 1, $3, 'v', $4, $5, $6, $7, $8, $9::jsonb)`,
      [o.id ?? V, M, slot.id, slot.spec_hash, o.status ?? 'valid', o.reason ?? null, o.stale ?? null, 'key' in o ? o.key : 'creatives/x.mp4', JSON.stringify(o.checks ?? [])]
    );
  };
  const row = async () => (await db.query('SELECT * FROM creative_variants WHERE id = $1', [V])).rows[0];
  const fin = (status = 'valid') => finish({ db, s3: {} as any, bucket: 'b' }, V, { status, profile: 'std30', storage_key: 'k', poster_key: null, width: 1, height: 1, duration_ms: 1, size_bytes: 1, checks: [] });

  beforeAll(async () => { db = await newFaceTestDb(); });
  afterAll(async () => { await db.end(); });
  beforeEach(async () => {
    await db.query('DELETE FROM creative_variants');
    await db.query('DELETE FROM creative_masters');
    checkConsent = jest.fn(async () => 'clear');
  });

  it('H1: a copy edit re-checks the old file: a too-long text leaves the row not valid, the file checks stay', async () => {
    await master({ copy: { primary_texts: ['x'.repeat(280)] } });
    await variant({ stale: 'copy_changed', checks: [{ id: 'moov_first', ok: true, level: 'error', rule: 'r' }, { id: 'copy_len', ok: true, level: 'error', rule: 'old' }] });
    const slot = strictCopy(REELS);
    const m = (await db.query('SELECT * FROM creative_masters WHERE id = $1', [M])).rows[0];
    await recheckCopy(db, { ...m, copy_version: 2 }, { ...slot, spec_hash: getSlot(REELS)!.spec_hash });
    const r = await row();
    expect(r.stale_reason).toBeNull();
    expect(r.copy_version).toBe(2);
    expect(r.status).toBe('invalid');
    expect(r.checks.find((c: any) => c.id === 'copy_len' && !c.ok)).toBeTruthy();
    expect(r.checks.find((c: any) => c.id === 'copy_len' && c.rule === 'old')).toBeUndefined();
    expect(r.checks.find((c: any) => c.id === 'moov_first')).toBeTruthy();
  });

  it('H1: the route runs the re-check when a slot is asked for again after a copy edit', async () => {
    await master({ copy: { primary_texts: ['x'.repeat(280)] } });
    await variant({ stale: 'copy_changed', checks: [] });
    await db.query('UPDATE creative_masters SET copy_version = 2 WHERE id = $1', [M]);
    const res = await request(app()).post(`/creatives/${M}/variants`).send({ slot_ids: [REELS] });
    expect(res.status).toBe(201);
    const r = await row();
    expect(r.stale_reason).toBeNull();
    expect(r.checks.some((c: any) => c.id === 'copy_len' && c.ok === false)).toBe(true);
    expect(r.checks.some((c: any) => c.id === 'audio_rights')).toBe(true);
  });

  it('H2: consent turns blocked while a render runs: the finished render does not make the row valid', async () => {
    await master();
    await variant({ status: 'rendering', key: null });
    checkConsent.mockResolvedValue('blocked');
    await request(app()).post(`/creatives/${M}/consent-check`).send({});
    expect((await row()).status).toBe('blocked');
    expect(await fin()).toBe(false);
    const r = await row();
    expect(r.status).toBe('blocked');
    expect(r.blocked_reason).toBe('consent_blocked');
    expect(r.storage_key).toBeNull();
  });

  it('H2: a render for old pixels (row stale) does not write valid; a current row with clear consent does', async () => {
    await master();
    await variant({ status: 'rendering', stale: 'media_changed', key: null });
    expect(await fin()).toBe(false);
    expect((await row()).status).toBe('rendering');
    await db.query("UPDATE creative_variants SET stale_reason = NULL WHERE id = $1", [V]);
    expect(await fin()).toBe(true);
    expect((await row()).status).toBe('valid');
  });

  it('M8: consent turning clear does not wake a stale blocked row', async () => {
    await master({ consent: 'unknown' });
    await variant({ status: 'blocked', reason: 'consent_unknown', stale: 'media_changed', key: null });
    await request(app()).post(`/creatives/${M}/consent-check`).send({});
    expect((await row()).status).toBe('blocked');
  });

  it('M7: a blocked variant gets no file link, a valid one does', async () => {
    await master();
    await variant({ status: 'blocked', reason: 'consent_blocked' });
    let res = await request(app()).get(`/creatives/${M}/variants/${V}`);
    expect(res.body.data.url).toBeNull();
    expect(res.body.data.poster_url).toBeNull();
    await db.query("UPDATE creative_variants SET status = 'valid', poster_key = 'p.jpg' WHERE id = $1", [V]);
    res = await request(app()).get(`/creatives/${M}/variants/${V}`);
    expect(res.body.data.url).toBe('https://signed/creatives/x.mp4');
    expect(res.body.data.poster_url).toBe('https://signed/p.jpg');
  });
});

describe('H3: overlays on video', () => {
  const star = (o: object = {}) => ({ id: '11111111-1111-4111-8111-111111111111', kind: 'stamp', name: 'star', x: 0.4, y: 0.3, width: 0.3, rotation: 0, start_ms: 0, end_ms: 5000, fade_ms: 0, ...o });
  const deps = { db: { query: async () => ({ rows: [] }) }, s3: {} as any, bucket: 'b' } as any;
  const { mkdtempSync } = jest.requireActual('node:fs');
  const dir = mkdtempSync('/tmp/fixs-');

  it('draws the PNG inside the slot safe box and reports where it landed', async () => {
    const slot = getSlot(REELS)!;
    const p = await placeOverlays(deps, { overlays: [star()] }, slot, dir);
    expect(p.files).toHaveLength(1);
    expect(p.boxes).toHaveLength(1);
    const checks = checkVariantWords(slot, { audio_policy: 'none' }, { overlayBoxes: p.boxes });
    expect(checks.filter((c) => c.id === 'overlay_in_safe').every((c) => c.ok)).toBe(true);
  });

  it('the same master draws at 9:16 and at 4:5 (same words at every size)', async () => {
    for (const id of [REELS, 'meta.ig_feed.video_4x5']) {
      const p = await placeOverlays(deps, { overlays: [star()] }, getSlot(id)!, dir);
      expect(p.files).toHaveLength(1);
    }
  });

  it('a file cut short drops an overlay that starts after the cut', async () => {
    const p = await placeOverlays(deps, { overlays: [star({ start_ms: 8000, end_ms: 9000 })] }, getSlot(REELS)!, dir, 5000);
    expect(p.files).toHaveLength(0);
  });

  it('overlay_in_safe fails when the zones cannot hold the overlay', () => {
    const slot = { ...getSlot(REELS)!, safe_zones: [{ ...getSlot(REELS)!.safe_zones[0], box: { x: 0.9, y: 0.9, w: 0.05, h: 0.05 } }] };
    const r = checkVariantWords(slot, { audio_policy: 'none' }, { overlayBoxes: [{ x: 0.4, y: 0.3, w: 0.3, h: 0.2 }] });
    expect(r.some((c) => c.id === 'overlay_in_safe' && !c.ok)).toBe(true);
  });

  it('encode args: overlays go in as inputs after the silence track, the plain chain stays without them', () => {
    const ov = [{ file: '/t/o.png', x: 1, y: 2, w: 3, h: 4, start_ms: 0, end_ms: 2000, fade_ms: 0 }];
    const base = { src: '/t/in.mp4', out: '/t/out.mp4', size: { w: 1080, h: 1920 } };
    const am = encodeArgs({ ...base, profile: 'amazon2997', overlays: ov });
    expect(am[am.indexOf('-filter_complex') + 1]).toContain('[2:v]'); // 0 picture, 1 silence, 2 overlay
    expect(am).toEqual(expect.arrayContaining(['-map', '[vout]', '-map', '1:a:0']));
    const rf = reframeArgs({ src: '/t/in.mp4', out: '/t/out.mp4', input: 'video', frames: 30, profile: 'std30', rate: firstRate(null), size: base.size, fit: { mode: 'scale', reframed: false }, overlays: ov });
    expect(rf[rf.indexOf('-filter_complex') + 1]).toContain('[1:v]');
    expect(rf[rf.indexOf('-map') + 1]).toBe('[vout]');
    expect(encodeArgs({ ...base, profile: 'std30' })).not.toContain('-filter_complex');
  });
});

describe('H4: faces', () => {
  const face = (left: number, top: number, w: number, h: number) => ({ bbox: { left, top, width: w, height: h }, frame_ms: null });
  const withFaces = (rows: any[]) => ({ db: { query: async (s: string) => ({ rows: s.includes('FROM face_detections') ? rows : [{ kind: 'video', spec: { asset_id: PHOTO } }] }) }, s3: {} as any, bucket: 'b' }) as any;

  it('fills the focal box from the stored faces of a photo master', async () => {
    const r = await resolveFocal(withFaces([face(0.1, 0.1, 0.1, 0.1), face(0.6, 0.2, 0.2, 0.2)]), { source: { kind: 'photo', asset_id: PHOTO }, focal: null });
    expect(r.focal?.source).toBe('faces');
    expect(r.focal?.box.x).toBeCloseTo(0.1);
    expect(r.focal?.box.w).toBeCloseTo(0.7);
    expect(r.unverified).toBe(false);
  });

  it('a box a person drew wins over faces', async () => {
    const r = await resolveFocal(withFaces([face(0.1, 0.1, 0.1, 0.1)]), { source: { kind: 'photo', asset_id: PHOTO }, focal: { box: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, source: 'manual' } });
    expect(r.focal?.source).toBe('manual');
  });

  it('a video Reel with faces and no usable box is unverified, and never valid', async () => {
    const r = await resolveFocal(withFaces([face(0.1, 0.1, 0.1, 0.1)]), { source: { kind: 'reel', reel_render_id: REEL }, focal: null });
    expect(r.focal).toBeNull();
    expect(r.unverified).toBe(true);
    expect(gateStatus('valid', [focusUnknownCheck()])).toBe('valid_unverified');
    expect(gateStatus('invalid', [focusUnknownCheck()])).toBe('invalid');
    expect(gateStatus('valid', [])).toBe('valid');
    expect(slotStatus(getSlot(REELS)!, [])).toBe('valid'); // without the gate the same row would be valid
  });

  it('no faces and no box stays as it was', async () => {
    expect(await resolveFocal(withFaces([]), { source: { kind: 'photo', asset_id: PHOTO }, focal: null })).toEqual({ focal: null, unverified: false });
  });

  it('a face wider than the canvas window is reported as cut, and the check is an error for faces', () => {
    const story = { x: 0, y: 0, w: 1000, h: 1778 };
    const win = { x: 0, y: 500, w: 1000, h: 800 }; // 5:4 window
    const kept = photoKept(2000, 2000, story, win, [{ left: 0.1, top: 0.1, width: 0.3, height: 0.7 }]);
    expect(kept).toBeLessThan(0.98);
    const c = focusCheck(kept, 'faces');
    expect(c.ok).toBe(false);
    expect(c.level).toBe('error');
    expect(slotStatus(getSlot(REELS)!, [c])).toBe('invalid');
    expect(focusCheck(kept, 'labels').level).toBe('warn');
    expect(photoKept(2000, 2000, story, win, [])).toBe(1);
  });
});

describe('M3 and the shared constants', () => {
  it('M3: the canvas render id changes with the slot rules', () => {
    expect(canvasRenderId(M, 1, 1080, 1080, 'aaaa')).not.toBe(canvasRenderId(M, 1, 1080, 1080, 'bbbb'));
    expect(canvasRenderId(M, 1, 1080, 1080, 'aaaa')).toBe(canvasRenderId(M, 1, 1080, 1080, 'aaaa'));
  });

  it('the frame rate is one table: the string and the number agree', () => {
    expect(PROFILE_FPS).toEqual({ std30: '30', amazon2997: '30000/1001' });
    expect(PROFILE_FPS_NUM.amazon2997).toBeCloseTo(29.97, 2);
  });

  it('encodeMeasured: no retry without a floor, one retry under it, none for Amazon', async () => {
    const run = jest.fn(async () => undefined);
    const low = async () => ({ info: { videoKbps: 100 } });
    await encodeMeasured(null, 'std30', run, low);
    expect(run).toHaveBeenCalledTimes(1);
    run.mockClear();
    await encodeMeasured(516, 'std30', run, low);
    expect(run).toHaveBeenCalledTimes(2);
    run.mockClear();
    await encodeMeasured(516, 'amazon2997', run, low);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
