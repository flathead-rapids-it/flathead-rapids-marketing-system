// The transaction-retry helper, with a fake store that raises DSQL's write conflict (40001).
import type { Conn, Store } from '../../src/lib/db';
import { inTransaction } from '../../src/lib/tx';

const conflict = () => Object.assign(new Error('change conflicts with another transaction'), { code: '40001' });

function fakeStore(failCommits: number) {
  const log: string[] = [];
  let commitsLeft = failCommits;
  let released = 0;
  const store: Store = {
    query: async () => ({ rows: [], rowCount: 0 }),
    end: async () => {},
    connect: async () => {
      const conn: Conn = {
        query: async (sql: string) => {
          log.push(sql);
          if (sql === 'COMMIT' && commitsLeft-- > 0) throw conflict();
          return { rows: [], rowCount: 0 };
        },
        release: () => { released++; },
      };
      return conn;
    },
  };
  return { store, log, released: () => released };
}

const noWait = { sleep: async () => {}, random: () => 0 };

describe('inTransaction', () => {
  it('commits and returns the value', async () => {
    const { store, log } = fakeStore(0);
    const out = await inTransaction(store, async (q) => { await q.query('INSERT x'); return 7; }, noWait);
    expect(out).toBe(7);
    expect(log).toEqual(['BEGIN', 'INSERT x', 'COMMIT']);
  });

  it('runs the WHOLE function again after a conflict at COMMIT', async () => {
    const { store, log, released } = fakeStore(2);
    let runs = 0;
    const out = await inTransaction(store, async (q) => { runs++; await q.query('INSERT x'); return 'ok'; }, noWait);
    expect(out).toBe('ok');
    expect(runs).toBe(3);
    expect(log.filter((l) => l === 'BEGIN')).toHaveLength(3);
    expect(log.filter((l) => l === 'ROLLBACK')).toHaveLength(2);
    expect(released()).toBe(3); // a connection is never leaked
  });

  it('gives up after the attempts and throws the conflict', async () => {
    const { store } = fakeStore(99);
    await expect(inTransaction(store, async () => 1, { ...noWait, attempts: 3 })).rejects.toMatchObject({ code: '40001' });
  });

  it('does not retry an ordinary error, rolls back and releases', async () => {
    const { store, log, released } = fakeStore(0);
    let runs = 0;
    await expect(inTransaction(store, async () => { runs++; throw new Error('boom'); }, noWait)).rejects.toThrow('boom');
    expect(runs).toBe(1);
    expect(log).toEqual(['BEGIN', 'ROLLBACK']);
    expect(released()).toBe(1);
  });
});
