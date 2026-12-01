import { verifyServiceToken, requireAuth } from '../src/index';

const OID = '00000000-0000-4000-8000-0000000000AA';
const KEY = 'k'.repeat(40);

describe('scheduled-post service token', () => {
  it('is a manager for the scheduling user when the key matches', () => {
    expect(verifyServiceToken(`sched:${OID}:${KEY}`, KEY)).toMatchObject({ oid: OID.toLowerCase(), roles: ['marketing_manager'] });
  });
  it('is refused with a wrong key, a wrong length, a bad oid, or no key configured', () => {
    expect(verifyServiceToken(`sched:${OID}:${'x'.repeat(40)}`, KEY)).toBeNull();
    expect(verifyServiceToken(`sched:${OID}:short`, KEY)).toBeNull();
    expect(verifyServiceToken(`sched:not-a-guid:${KEY}`, KEY)).toBeNull();
    expect(verifyServiceToken(`sched:${OID}:${KEY}`, '')).toBeNull();
    expect(verifyServiceToken('eyJhbGciOi.payload.sig', KEY)).toBeNull();
  });
  it('middleware accepts it, never as admin, and answers 401 for a wrong key', async () => {
    process.env.SCHEDULER_SERVICE_KEY = KEY;
    try {
      const mw = requireAuth({ tenantId: 't', clientId: 'c' });
      const req: any = { headers: { authorization: `Bearer sched:${OID}:${KEY}` } };
      const next = jest.fn();
      await mw(req, {}, next);
      expect(next).toHaveBeenCalled();
      expect(req.user.roles).toEqual(['marketing_manager']);

      const admin = requireAuth({ tenantId: 't', clientId: 'c' }, 'admin');
      const status = jest.fn(() => ({ json: jest.fn() }));
      const next2 = jest.fn();
      await admin({ headers: { authorization: `Bearer sched:${OID}:${KEY}` } }, { status }, next2);
      expect(next2).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(403);

      const status3 = jest.fn(() => ({ json: jest.fn() }));
      await mw({ headers: { authorization: `Bearer sched:${OID}:${'x'.repeat(40)}` } }, { status: status3 }, jest.fn());
      expect(status3).toHaveBeenCalledWith(401);
    } finally {
      delete process.env.SCHEDULER_SERVICE_KEY;
    }
  });
});
