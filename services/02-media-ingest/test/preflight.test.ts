import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';
process.env.CORS_ALLOW_ORIGINS = 'https://marketing.flatheadrapids.com';

jest.mock('../src/db/client', () => ({ db: { query: jest.fn(async () => ({ rows: [] })) } }));
const mockVerify = jest.fn();
jest.mock('@frys/auth-middleware', () => ({ verifyToken: (...a: unknown[]) => mockVerify(...a) }));

import app from '../src/app';

const ORIGIN = 'https://marketing.flatheadrapids.com';

describe('browser preflight on the whole ingest app', () => {
  it.each(['/settings/verification', '/uploads', '/verify/options'])('OPTIONS %s is 204 with no sign-in', async (path) => {
    const res = await request(app)
      .options(path)
      .set('Origin', ORIGIN)
      .set('Access-Control-Request-Method', 'PUT')
      .set('Access-Control-Request-Headers', 'authorization,content-type');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('GET and PUT on settings without a token are still 401, with the CORS origin header', async () => {
    for (const method of ['get', 'put'] as const) {
      const res = await request(app)[method]('/settings/verification').set('Origin', ORIGIN);
      expect(res.status).toBe(401);
      expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    }
  });
});
