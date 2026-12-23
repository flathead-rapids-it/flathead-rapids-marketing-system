const mockQuery = jest.fn();
const mockEnd = jest.fn();
const mockConnect = jest.fn();
const mockOn = jest.fn();
const mockPoolCtor = jest.fn();

jest.mock('pg', () => ({
  Pool: class {
    constructor(config: unknown) {
      mockPoolCtor(config);
    }
    query = (...a: unknown[]) => mockQuery(...a);
    connect = () => mockConnect();
    end = () => mockEnd();
    on = (...a: unknown[]) => mockOn(...a);
  },
}));
jest.mock('@aws-sdk/dsql-signer', () => ({ DsqlSigner: class {} }));

import { createDb, runInTransaction, isConflict, poolConfig, regionFromEndpoint, withRetry, type SignerFactory } from '../src/index';

const ENDPOINT = 'abc123xyz.dsql.us-west-2.on.aws';

function fakeSigner() {
  const signer = {
    getDbConnectAdminAuthToken: jest.fn().mockResolvedValue('admin-token'),
    getDbConnectAuthToken: jest.fn().mockResolvedValue('role-token'),
  };
  const factory: SignerFactory = jest.fn(() => signer);
  return { signer, factory };
}

const conflict = (code = '40001') => Object.assign(new Error('change conflicts with another transaction (OC000)'), { code });
const noSleep = { sleep: jest.fn().mockResolvedValue(undefined), random: () => 0 };

beforeEach(() => {
  jest.clearAllMocks();
  noSleep.sleep.mockClear();
});

describe('regionFromEndpoint', () => {
  it.each([
    ['abc123xyz.dsql.us-west-2.on.aws', 'us-west-2'],
    ['abc.dsql.eu-central-1.on.aws', 'eu-central-1'],
    ['abc.dsql-fips.us-east-1.on.aws', 'us-east-1'],
  ])('%s -> %s', (endpoint, region) => expect(regionFromEndpoint(endpoint)).toBe(region));

  it.each(['localhost', 'db.example.com', '', 'abc.dsql.us-west-2.amazonaws.com'])('returns undefined for %p', (v) => {
    expect(regionFromEndpoint(v)).toBeUndefined();
  });
});

describe('poolConfig: Aurora DSQL', () => {
  it('connects to the cluster over TLS as admin, database postgres', () => {
    const { factory } = fakeSigner();
    const cfg = poolConfig({ DSQL_ENDPOINT: ENDPOINT }, factory);
    expect(cfg).toMatchObject({ host: ENDPOINT, port: 5432, database: 'postgres', user: 'admin', ssl: { rejectUnauthorized: true } });
  });

  it('takes the region from AWS_REGION, else from the endpoint', () => {
    const { factory } = fakeSigner();
    poolConfig({ DSQL_ENDPOINT: ENDPOINT, AWS_REGION: 'us-east-2' }, factory);
    expect(factory).toHaveBeenLastCalledWith(ENDPOINT, 'us-east-2');
    poolConfig({ DSQL_ENDPOINT: ENDPOINT }, factory);
    expect(factory).toHaveBeenLastCalledWith(ENDPOINT, 'us-west-2');
  });

  it('refuses an endpoint whose region it cannot work out', () => {
    expect(() => poolConfig({ DSQL_ENDPOINT: 'mystery-host' }, fakeSigner().factory)).toThrow(/region/i);
  });

  it('has no stored password: it asks for a fresh admin token every time a connection opens', async () => {
    const { signer, factory } = fakeSigner();
    const cfg = poolConfig({ DSQL_ENDPOINT: ENDPOINT }, factory);
    const password = cfg.password as () => Promise<string>;
    expect(typeof password).toBe('function');

    expect(await password()).toBe('admin-token');
    expect(await password()).toBe('admin-token');
    expect(signer.getDbConnectAdminAuthToken).toHaveBeenCalledTimes(2);
    expect(signer.getDbConnectAuthToken).not.toHaveBeenCalled();
  });

  it('a custom database role signs in with the role token, not the admin one', async () => {
    const { signer, factory } = fakeSigner();
    const cfg = poolConfig({ DSQL_ENDPOINT: ENDPOINT, DSQL_USER: 'ingest_svc' }, factory);
    expect(cfg.user).toBe('ingest_svc');
    expect(await (cfg.password as () => Promise<string>)()).toBe('role-token');
    expect(signer.getDbConnectAdminAuthToken).not.toHaveBeenCalled();
  });

  it('recycles connections before DSQL ends them at 60 minutes', () => {
    const cfg = poolConfig({ DSQL_ENDPOINT: ENDPOINT }, fakeSigner().factory);
    expect(cfg.maxLifetimeSeconds).toBeLessThan(3600);
    expect(cfg.maxLifetimeSeconds).toBeGreaterThan(0);
  });

  it('honours DB_POOL_MAX', () => {
    expect(poolConfig({ DSQL_ENDPOINT: ENDPOINT, DB_POOL_MAX: '3' }, fakeSigner().factory).max).toBe(3);
    expect(poolConfig({ DSQL_ENDPOINT: ENDPOINT }, fakeSigner().factory).max).toBe(10);
  });

  it('wins over DATABASE_URL when both are set', () => {
    const cfg = poolConfig({ DSQL_ENDPOINT: ENDPOINT, DATABASE_URL: 'postgresql://x:y@localhost/z' }, fakeSigner().factory);
    expect(cfg.host).toBe(ENDPOINT);
    expect(cfg.connectionString).toBeUndefined();
  });
});

describe('poolConfig: plain Postgres URL (local work)', () => {
  it('uses the URL with no TLS by default', () => {
    expect(poolConfig({ DATABASE_URL: 'postgresql://u:p@localhost:5432/db' })).toMatchObject({
      connectionString: 'postgresql://u:p@localhost:5432/db',
      ssl: false,
    });
  });

  it('turns TLS on, with verification, only when asked', () => {
    expect(poolConfig({ DATABASE_URL: 'postgresql://u:p@h/db', DATABASE_SSL: 'require' }).ssl).toEqual({ rejectUnauthorized: true });
  });

  it('never turns verification off', () => {
    for (const ssl of ['require', 'disable', 'no-verify', '']) {
      const cfg = poolConfig({ DATABASE_URL: 'postgresql://u:p@h/db', DATABASE_SSL: ssl });
      expect(JSON.stringify(cfg.ssl)).not.toContain('"rejectUnauthorized":false');
    }
  });
});

describe('poolConfig: nothing set', () => {
  it.each([{}, { DSQL_ENDPOINT: '  ' }, { DATABASE_URL: '' }])('throws a clear error for %p', (env) => {
    expect(() => poolConfig(env)).toThrow(/No database configured/);
  });
});

describe('isConflict', () => {
  it('is true only for SQLSTATE 40001', () => {
    expect(isConflict(conflict())).toBe(true);
    expect(isConflict(conflict('23505'))).toBe(false); // unique violation
    expect(isConflict(conflict('42P01'))).toBe(false); // missing table
    expect(isConflict(new Error('plain'))).toBe(false);
    expect(isConflict(null)).toBe(false);
    expect(isConflict('40001')).toBe(false);
  });
});

describe('withRetry', () => {
  it('returns at once when there is no conflict', async () => {
    const fn = jest.fn().mockResolvedValue('ok');
    await expect(withRetry(fn, noSleep)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(noSleep.sleep).not.toHaveBeenCalled();
  });

  it('tries again after a conflict and returns the later result', async () => {
    const fn = jest.fn().mockRejectedValueOnce(conflict()).mockRejectedValueOnce(conflict()).mockResolvedValue('ok');
    await expect(withRetry(fn, noSleep)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('gives up after 4 tries and throws the conflict', async () => {
    const fn = jest.fn().mockRejectedValue(conflict());
    await expect(withRetry(fn, noSleep)).rejects.toMatchObject({ code: '40001' });
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it('does not retry any other error (a real bug must fail fast)', async () => {
    const fn = jest.fn().mockRejectedValue(conflict('23505'));
    await expect(withRetry(fn, noSleep)).rejects.toMatchObject({ code: '23505' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('waits longer each time: 25, 50, 100 ms with no jitter', async () => {
    const fn = jest.fn().mockRejectedValue(conflict());
    await withRetry(fn, noSleep).catch(() => {});
    expect(noSleep.sleep.mock.calls.map((c) => c[0])).toEqual([25, 50, 100]);
  });

  it('adds jitter of at most half the wait', async () => {
    const fn = jest.fn().mockRejectedValue(conflict());
    await withRetry(fn, { ...noSleep, random: () => 1 }).catch(() => {});
    expect(noSleep.sleep.mock.calls.map((c) => c[0])).toEqual([37.5, 75, 150]);
  });

  it('respects a custom attempt count', async () => {
    const fn = jest.fn().mockRejectedValue(conflict());
    await withRetry(fn, { ...noSleep, attempts: 2 }).catch(() => {});
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe('transaction', () => {
  const client = () => {
    const log: string[] = [];
    return { log, query: jest.fn(async (sql: string) => (log.push(sql), { rows: [] })), release: jest.fn() };
  };

  it('runs BEGIN, the body, COMMIT on one connection and releases it', async () => {
    const c = client();
    mockConnect.mockResolvedValue(c);
    const db = createDb({ DATABASE_URL: 'postgresql://u:p@localhost/db' });
    const out = await runInTransaction(db, async (tx) => (await tx.query('UPDATE t SET x = 1'), 'ok'), noSleep);
    expect(out).toBe('ok');
    expect(c.log).toEqual(['BEGIN', 'UPDATE t SET x = 1', 'COMMIT']);
    expect(c.release).toHaveBeenCalledTimes(1);
  });

  it('runs the whole body again after a 40001 conflict at commit', async () => {
    const first = client();
    first.query.mockImplementation(async (sql: string) => {
      first.log.push(sql);
      if (sql === 'COMMIT') throw conflict();
      return { rows: [] };
    });
    const second = client();
    mockConnect.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const db = createDb({ DATABASE_URL: 'postgresql://u:p@localhost/db' });
    const body = jest.fn(async (tx: { query: (s: string) => Promise<unknown> }) => void (await tx.query('UPDATE t SET x = 1')));
    await runInTransaction(db, body as any, noSleep);
    expect(body).toHaveBeenCalledTimes(2);
    expect(first.log).toContain('ROLLBACK');
    expect(second.log).toEqual(['BEGIN', 'UPDATE t SET x = 1', 'COMMIT']);
    expect(first.release).toHaveBeenCalledTimes(1);
  });

  it('rolls back and rethrows any other error without retrying', async () => {
    const c = client();
    mockConnect.mockResolvedValue(c);
    const db = createDb({ DATABASE_URL: 'postgresql://u:p@localhost/db' });
    await expect(runInTransaction(db, async () => { throw new Error('boom'); }, noSleep)).rejects.toThrow('boom');
    expect(c.log).toEqual(['BEGIN', 'ROLLBACK']);
    expect(mockConnect).toHaveBeenCalledTimes(1);
  });

  it('says plainly when a handle has no transaction support', () => {
    expect(() => runInTransaction({ query: jest.fn(), end: jest.fn() } as any, async () => 1)).toThrow(/no transaction support/);
  });
});

describe('createDb', () => {
  it('builds one pool from the chosen config and survives idle-connection errors', () => {
    createDb({ DATABASE_URL: 'postgresql://u:p@localhost/db' });
    expect(mockPoolCtor).toHaveBeenCalledTimes(1);
    expect(mockOn).toHaveBeenCalledWith('error', expect.any(Function));
    const onError = mockOn.mock.calls[0][1] as (e: Error) => void;
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => onError(new Error('connection reset'))).not.toThrow();
    spy.mockRestore();
  });

  it('passes the statement and parameters straight to the pool', async () => {
    mockQuery.mockResolvedValue({ rows: [{ n: 1 }] });
    const db = createDb({ DATABASE_URL: 'postgresql://u:p@localhost/db' });
    await expect(db.query('SELECT $1::int AS n', [1])).resolves.toEqual({ rows: [{ n: 1 }] });
    expect(mockQuery).toHaveBeenCalledWith('SELECT $1::int AS n', [1]);
  });

  it('retries a single statement that hit a write conflict', async () => {
    mockQuery.mockRejectedValueOnce(conflict()).mockResolvedValue({ rows: [] });
    const db = createDb({ DATABASE_URL: 'postgresql://u:p@localhost/db' });
    await expect(db.query('UPDATE t SET x = 1')).resolves.toEqual({ rows: [] });
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('does not hide other errors', async () => {
    mockQuery.mockRejectedValue(conflict('23503'));
    const db = createDb({ DATABASE_URL: 'postgresql://u:p@localhost/db' });
    await expect(db.query('INSERT INTO t VALUES (1)')).rejects.toMatchObject({ code: '23503' });
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('closes the pool on end()', async () => {
    mockEnd.mockResolvedValue(undefined);
    await createDb({ DATABASE_URL: 'postgresql://u:p@localhost/db' }).end();
    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  it('throws at startup when nothing is configured, so a service never half-starts', () => {
    expect(() => createDb({})).toThrow(/No database configured/);
  });
});
