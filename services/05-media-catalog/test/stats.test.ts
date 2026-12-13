import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

const mockQuery = jest.fn();
let roles = ['marketing_manager'];
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, _res: any, next: any) => {
    req.user = { oid: 'u1', roles };
    next();
  },
}));

import { statsRouter, clearStatsCache, foldStats } from '../src/routes/stats';

const app = express();
app.use('/assets/stats', statsRouter);

const rows = [
  { media_type: 'photo', hidden: false, has_images: true, month: '2026-11', n: '3' },
  { media_type: 'photo', hidden: false, has_images: false, month: '2026-10', n: '2' },
  { media_type: 'photo', hidden: false, has_images: false, month: '2026-11', n: '1' },
  { media_type: 'video', hidden: false, has_images: false, month: null, n: '4' },
  { media_type: 'photo', hidden: true, has_images: true, month: '2026-11', n: '5' },
];

it('hidden duplicate copies are counted apart and stay out of the total', () => {
  const s = foldStats([...rows, { media_type: 'photo', hidden: false, dup: true, has_images: true, month: '2026-11', n: '2' }] as any);
  expect(s.total).toBe(10);
  expect(s.duplicates_hidden).toBe(2);
});

beforeEach(() => {
  jest.resetAllMocks();
  clearStatsCache();
  roles = ['marketing_manager'];
  mockQuery.mockResolvedValue({ rows });
});

it('folds grouped rows into counts; hidden photos stay out of the other numbers', () => {
  expect(foldStats(rows as any)).toEqual({
    total: 10,
    by_type: { photo: 6, video: 4 },
    hidden: 5,
    duplicates_hidden: 0,
    with_post_images: 3,
    without_post_images: 7,
    by_month: [
      { month: '2026-10', count: 2 },
      { month: '2026-11', count: 4 },
    ],
  });
});

it('uses one query and caches it', async () => {
  await request(app).get('/assets/stats');
  await request(app).get('/assets/stats');
  expect(mockQuery).toHaveBeenCalledTimes(1);
  expect(String(mockQuery.mock.calls[0][0])).toContain('GROUP BY');
});

it('hides the hidden count from managers, shows it to admins', async () => {
  expect((await request(app).get('/assets/stats')).body).not.toHaveProperty('hidden');
  roles = ['admin'];
  expect((await request(app).get('/assets/stats')).body.hidden).toBe(5);
});

it('answers 500 with a message when the query fails, and does not cache the failure', async () => {
  mockQuery.mockRejectedValueOnce(new Error('db down'));
  const bad = await request(app).get('/assets/stats');
  expect(bad.status).toBe(500);
  expect((await request(app).get('/assets/stats')).status).toBe(200);
});
