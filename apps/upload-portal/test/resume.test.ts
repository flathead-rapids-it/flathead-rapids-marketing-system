import { ApiError } from '../lib/api';
import { UploadEngine, type EngineDeps } from '../lib/engine';
import { withRetry } from '../lib/retry';
import { clearUnsent, loadUnsent, saveUnsent } from '../lib/unsent';

const net = () => new ApiError('No connection.', 0, 'NETWORK');
const file = (name: string) => ({ name, size: 1000, type: 'image/jpeg', lastModified: 1 }) as unknown as File;

describe('retries wait for the network', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('does not use up retries while offline, then continues when online', async () => {
    let online = false;
    let wake!: () => void;
    let calls = 0;
    const p = withRetry(
      async () => {
        calls++;
        if (calls < 8) throw net(); // far more failures than the 3 allowed retries
        return 'ok';
      },
      {
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        isOnline: () => online,
        waitOnline: () => new Promise<void>((r) => (wake = r)),
      }
    );
    await jest.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(1); // parked on the first failure, no timer counting down
    for (let i = 0; i < 5; i++) {
      wake();
      await jest.advanceTimersByTimeAsync(0);
    }
    online = true;
    wake();
    await jest.advanceTimersByTimeAsync(60_000);
    // 7 failures while offline did not stop it (the limit is 3 retries)
    await expect(p).resolves.toBe('ok');
    expect(calls).toBe(8);
  });

  it('still gives up after 3 retries when online', async () => {
    let calls = 0;
    const p = withRetry(async () => (calls++, Promise.reject(net())), {
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      isOnline: () => true,
      waitOnline: async () => {},
    });
    const done = p.catch((e) => e);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(await done).toBeInstanceOf(ApiError);
    expect(calls).toBe(4);
  });
});

function setup(over: Partial<EngineDeps> = {}) {
  const puts: { f: File; signal?: AbortSignal; fail: (e: unknown) => void; ok: () => void }[] = [];
  const deps: EngineDeps = {
    createSession: async () => 's1',
    requestUpload: async (_s, f) => ({ file_id: f.name, upload_url: 'u', method: 'PUT', headers: {} }),
    put: (_s, f, _p, signal) =>
      new Promise<void>((resolve, reject) => {
        const entry = { f, signal, fail: reject, ok: resolve };
        puts.push(entry);
        signal?.addEventListener('abort', () => reject(net()));
      }),
    complete: async () => ({}),
    sleep: async () => {},
    isSent: () => false,
    markSent: () => {},
    onChange: () => {},
    ...over,
  };
  return { engine: new UploadEngine(deps), puts };
}

describe('resume after the page returns', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('cuts frozen transfers after a long hide and sends them again', async () => {
    const t = setup();
    t.engine.add([file('a.jpg')]);
    await jest.advanceTimersByTimeAsync(0);
    expect(t.puts).toHaveLength(1);
    t.engine.resume(30_000);
    await jest.advanceTimersByTimeAsync(0);
    expect(t.puts).toHaveLength(2); // second try started
    t.puts[1].ok();
    await jest.advanceTimersByTimeAsync(0);
    expect(t.engine.snapshot()[0].status).toBe('done');
  });

  it('leaves a transfer alone after a short app switch', async () => {
    const t = setup();
    t.engine.add([file('a.jpg')]);
    await jest.advanceTimersByTimeAsync(0);
    t.engine.resume(1000);
    await jest.advanceTimersByTimeAsync(0);
    expect(t.puts).toHaveLength(1);
    expect(t.puts[0].signal?.aborted).toBe(false);
  });

  it('retries failed files that can be fixed, and only those', async () => {
    const t = setup({ complete: async () => { throw net(); } });
    t.engine.add([file('a.jpg')]);
    for (let i = 0; i < 6; i++) {
      await jest.advanceTimersByTimeAsync(0);
      t.puts.splice(0).forEach((p) => p.ok());
    }
    expect(t.engine.snapshot()[0].status).toBe('error');
    expect(t.engine.snapshot()[0].retryable).toBe(true);
    expect(t.engine.autoRetry()).toBe(1);
    expect(t.engine.snapshot()[0].status).not.toBe('error');
  });

  it('does not retry a file the server refused', async () => {
    const t = setup({ requestUpload: async () => { throw new ApiError('Too big', 413, 'TOO_BIG'); } });
    t.engine.add([file('a.jpg')]);
    await jest.advanceTimersByTimeAsync(0);
    expect(t.engine.snapshot()[0].status).toBe('error');
    expect(t.engine.autoRetry()).toBe(0);
  });
});

describe('unsent list', () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  };
  it('round trips names and sizes, and clears', () => {
    const s = mem();
    saveUnsent(s, [{ name: 'a.jpg', size: 5 }]);
    expect(loadUnsent(s)).toEqual([{ name: 'a.jpg', size: 5 }]);
    clearUnsent(s);
    expect(loadUnsent(s)).toEqual([]);
  });
  it('ignores bad data', () => {
    const s = mem();
    s.setItem('frys-upload-unsent-v1', '[1,{"name":"x","size":2},"no"]');
    expect(loadUnsent(s)).toEqual([{ name: 'x', size: 2 }]);
    s.setItem('frys-upload-unsent-v1', '{oops');
    expect(loadUnsent(s)).toEqual([]);
  });
});
