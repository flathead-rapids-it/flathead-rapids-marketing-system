// U7: every browser route answers OPTIONS 204 with CORS headers, with NO sign-in, for both club origins.
// The routes are read from the running app, so a new router without this behaviour fails here.
import { api } from '../helpers/api';
import { listRoutes } from '../helpers/routes';

const ORIGINS = ['https://marketing.flatheadrapids.com', 'https://upload.flatheadrapids.com'];
const routes = listRoutes();

describe('CORS preflight', () => {
  it('finds routes to test', () => {
    expect(routes.length).toBeGreaterThan(10);
  });

  describe.each(routes.map((r) => [`${r.method} ${r.path}`, r] as const))('%s', (_name, route) => {
    it.each(ORIGINS)('answers OPTIONS 204 with CORS headers for %s, without a token', async (origin) => {
      const res = await api()
        .options(route.url)
        .set('Origin', origin)
        .set('Access-Control-Request-Method', route.method)
        .set('Access-Control-Request-Headers', 'authorization,content-type');
      expect(res.status).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe(origin);
      expect(res.headers['access-control-allow-headers']).toMatch(/authorization/i);
      expect(res.headers['access-control-allow-headers']).toMatch(/content-type/i);
      expect(res.headers['access-control-allow-methods']).toContain(route.method);
    });
  });

  it('answers 204 for a stranger origin but gives it no allow-origin header', async () => {
    const res = await api().options(routes[0].url).set('Origin', 'https://not-the-club.example.net');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers a preflight for a path that does not exist too (a new router is covered before it is registered)', async () => {
    const res = await api().options('/anything/at/all').set('Origin', ORIGINS[0]);
    expect(res.status).toBe(204);
  });

  it('answers a preflight even when the Authorization header is garbage', async () => {
    const res = await api().options(routes[0].url).set('Origin', ORIGINS[0]).set('Authorization', 'Bearer not-a-token');
    expect(res.status).toBe(204);
  });
});
