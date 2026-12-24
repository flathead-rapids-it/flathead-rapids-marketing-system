// Review M4, account side: the guard refuses a sandbox account on the production secret and a production account on the sandbox secret.
// Names only; no secret is read. PGlite and the fake adapter, no network.
import type { PGlite } from '@electric-sql/pglite';
import type { QTx } from '../../src/core/repo';
import { toAccount } from '../../src/core/killswitch-logic';
import { SYSTEM } from '../../src/executor/deps';
import { openSession } from '../../src/executor/guard';
import { runCreate } from '../../src/executor/create';
import { PLAN_ID, futurePlan, makeDeps, openDb, resetDb, seedAccount, seedPlan, setFlags, ALL_ON_SANDBOX } from './harness';

let pg: PGlite;
let db: QTx;
beforeAll(async () => { ({ pg, db } = await openDb()); });
afterAll(async () => { await pg.close(); });
beforeEach(async () => { await resetDb(pg); });

const NAMES = { meta: 'frys/ads/meta', 'meta-sandbox': 'frys/ads/meta-sandbox' };
const setRef = (ref: string) => pg.query('UPDATE ad_accounts SET credential_ref = $1', [ref]);

describe('credential lane (M4)', () => {
  test('a sandbox account on the production secret is refused before any platform call', async () => {
    await seedAccount(pg, { env: 'sandbox' });
    await setFlags(pg, ALL_ON_SANDBOX);
    await setRef(NAMES.meta);
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db);
    h.deps.secretNames = NAMES;
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.state).toBe('failed');
    expect(r.error).toMatch(/credential lane mismatch: sandbox account/);
    expect(h.adapter.callCount('create')).toBe(0);
  });

  test('a sandbox account on the sandbox secret works', async () => {
    await seedAccount(pg, { env: 'sandbox' });
    await setFlags(pg, ALL_ON_SANDBOX);
    await setRef(NAMES['meta-sandbox']);
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db);
    h.deps.secretNames = NAMES;
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('done');
  });

  test('a production account on the sandbox secret is refused by the guard, on the production secret it passes the lane check', async () => {
    await seedAccount(pg, { env: 'production', monthly: 100_000 });
    await setFlags(pg, { ads_enabled: 'true', 'enabled:meta_ads': 'true', test_run: 'false' });
    const h = makeDeps(pg, db);
    h.deps.secretNames = NAMES;
    const row = async () => toAccount((await pg.query<any>('SELECT * FROM ad_accounts')).rows[0]);
    await setRef(NAMES['meta-sandbox']);
    const bad = openSession(h.deps, await row(), SYSTEM, {});
    await expect((bad.ctx() as any).guard({ op: 'create', platform: 'meta_ads' })).rejects.toThrow(/credential lane mismatch: production account/);
    await setRef(NAMES.meta);
    const good = openSession(h.deps, await row(), SYSTEM, {});
    await expect((good.ctx() as any).guard({ op: 'create', platform: 'meta_ads' })).resolves.toBeUndefined();
    await good.close();
  });
});
