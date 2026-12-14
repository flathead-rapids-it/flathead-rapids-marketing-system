// U22: roles, table driven, over EVERY registered route (design section 10).
//   no token -> 401, volunteer -> 403, marketing_manager and admin -> let in (never 401 or 403).
// A route that only an admin may call goes in ADMIN_ONLY: then marketing_manager must get 403.
// A route without sign-in goes in PUBLIC_ROUTES (src/routes/index.ts), and must not 401.
import { PUBLIC_ROUTES } from '../../src/routes/index';
import { api, mkPerson } from '../helpers/api';
import { as } from '../helpers/auth';
import { FAMILY } from '../helpers/fixtures';
import { listRoutes, routeKey } from '../helpers/routes';
import { useTestDb } from '../helpers/pg';

/** "METHOD /path" of routes that need admin. Later PRs add rows (senders, settings, removing a suppression, hard delete). */
const ADMIN_ONLY: string[] = [
  'PATCH /settings',
  'DELETE /suppressions/:id',
  'POST /senders',
  'PATCH /senders/:id',
  'POST /templates/:id/versions/:version/approve',
  'POST /send-control/resume',
];

useTestDb();
const routes = listRoutes();

const send = (method: string, url: string, headers: Record<string, string>) => {
  const r = (api() as any)[method.toLowerCase()](url).set(headers);
  return method === 'GET' || method === 'DELETE' ? r : r.send({});
};

describe('roles over every route', () => {
  describe.each(routes.map((r) => [routeKey(r), r] as const))('%s', (key, route) => {
    const isPublic = PUBLIC_ROUTES.includes(key);
    const adminOnly = ADMIN_ONLY.includes(key);

    if (!isPublic) {
      it('401 without a token', async () => {
        expect((await send(route.method, route.url, {})).status).toBe(401);
      });
      it('401 with a token that is not a real sign-in', async () => {
        expect((await send(route.method, route.url, { Authorization: 'Bearer nope' })).status).toBe(401);
      });
      it('403 for a volunteer', async () => {
        expect((await send(route.method, route.url, as('volunteer'))).status).toBe(403);
      });
      it('403 for someone with no roles', async () => {
        expect((await send(route.method, route.url, as([]))).status).toBe(403);
      });
    }

    if (adminOnly) {
      it('403 for a marketing manager', async () => {
        expect((await send(route.method, route.url, as('marketing_manager'))).status).toBe(403);
      });
    } else if (!isPublic) {
      it('lets a marketing manager in', async () => {
        const s = (await send(route.method, route.url, as('marketing_manager'))).status;
        expect([401, 403]).not.toContain(s);
      });
    }
    if (!isPublic) {
      it('lets an admin in', async () => {
        const s = (await send(route.method, route.url, as('admin'))).status;
        expect([401, 403]).not.toContain(s);
      });
    }
  });

  it('a manager and an admin both really read data (not just "not 403")', async () => {
    const p = await mkPerson(FAMILY.joey);
    for (const who of ['marketing_manager', 'admin'] as const) {
      const r = await api().get(`/people/${p.id}`).set(as(who));
      expect(r.status).toBe(200);
      expect(r.body.data.first_name).toBe('Joey');
    }
  });

  it('every route in the app is covered above (the list is not empty)', () => {
    expect(routes.length).toBeGreaterThan(10);
  });
});
