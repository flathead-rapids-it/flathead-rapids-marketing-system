import express from 'express';
import request from 'supertest';
import { createPlanRouter } from '../src/routes/plan';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    next();
  },
}));

const MGR = { 'x-test-roles': 'marketing_manager' };
const app = express();
app.use(express.json());
app.use(createPlanRouter({ auth: { tenantId: 't', clientId: 'c' } }));

const beats = Array.from({ length: 100 }, (_, i) => 250 + i * 500);
const grid = {
  bpm: 120,
  beats_ms: beats,
  strength: beats.map((_, i) => (i % 4 === 0 ? 80 : 40)),
  downbeats: beats.map((_, i) => i).filter((i) => i % 4 === 0),
  first_stable_beat_idx: 0,
  analyzed_to_ms: 50_000,
  sections: [{ start_ms: 0, end_ms: 50_000, energy: 'mid', change_strength: 0 }],
  drops: [],
  confidence: { overall: 0.9, label: 'good', half_double_risk: false },
};
const body = { schema: 'reel-plan-request/1', kind: 'slideshow', style: 'calm', grid, photos: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] };

describe('POST /reels/plan', () => {
  it('needs the marketing role', async () => {
    expect((await request(app).post('/reels/plan').send(body)).status).toBe(403);
  });

  it('plans a slideshow', async () => {
    const res = await request(app).post('/reels/plan').set(MGR).send(body);
    expect(res.status).toBe(200);
    expect(res.body.schema).toBe('reel-plan/1');
    expect(res.body.clips).toHaveLength(3);
    expect(res.body.errors).toEqual([]);
  });

  it('answers 400 with the problems for a bad request', async () => {
    const res = await request(app).post('/reels/plan').set(MGR).send({ ...body, style: 'wild', extra: true });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_INPUT');
    expect(res.body.problems.join(' ')).toMatch(/style/);
  });
});

describe('POST /reels/plan/check', () => {
  it('rechecks an edited plan', async () => {
    const planned = (await request(app).post('/reels/plan').set(MGR).send(body)).body;
    planned.clips[0].photo_id = 'zzz';
    const res = await request(app).post('/reels/plan/check').set(MGR).send({ request: body, plan: planned });
    expect(res.status).toBe(200);
    expect(res.body.errors.map((e: any) => e.code)).toContain('unknown_photo');
  });

  it('rejects a body without a plan', async () => {
    const res = await request(app).post('/reels/plan/check').set(MGR).send({ request: body });
    expect(res.status).toBe(400);
  });
});
