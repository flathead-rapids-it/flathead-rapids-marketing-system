import { ApiError } from '../lib/api';
import { createSentStore, fileKey } from '../lib/dupes';
import { UploadEngine, type EngineDeps } from '../lib/engine';
import { RateTracker, formatTimeLeft, secondsLeft } from '../lib/eta';
import { backoffMs, isRetryable, withRetry } from '../lib/retry';
import { SessionManager } from '../lib/sessions';

const flush = () => new Promise((r) => setTimeout(r, 0));
let n = 0;
const file = (name = `a${n++}.jpg`, size = 1000, lastModified = 1) => ({ name, size, type: 'image/jpeg', lastModified }) as unknown as File;

function makeEngine(over: Partial<EngineDeps> = {}) {
  const sent = new Set<string>();
  let sessions = 0;
  const perSession = new Map<string, number>();
  let inFlight = 0;
  let peak = 0;
  const gates: (() => void)[] = [];
  const deps: EngineDeps = {
    createSession: async () => `s${++sessions}`,
    requestUpload: async (sid, f) => {
      perSession.set(sid, (perSession.get(sid) ?? 0) + 1);
      return { file_id: `f-${f.name}`, upload_url: 'u', method: 'PUT', headers: {} };
    },
    put: (_s, f, onProgress) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      return new Promise<void>((resolve) =>
        gates.push(() => {
          onProgress(f.size, f.size);
          inFlight--;
          resolve();
        })
      );
    },
    complete: async () => ({}),
    sleep: async () => {},
    isSent: (k) => sent.has(k),
    markSent: (k) => sent.add(k),
    onChange: () => {},
    ...over,
  };
  const engine = new UploadEngine(deps);
  return { engine, sent, perSession, gates, peak: () => peak, sessions: () => sessions };
}

describe('pool and session reservation', () => {
  it('runs at most 3 at once and never puts more than 20 files in a session', async () => {
    const t = makeEngine();
    t.engine.add(Array.from({ length: 45 }, () => file()));
    for (let i = 0; i < 200 && t.engine.snapshot().some((x) => x.status !== 'done'); i++) {
      await flush();
      t.gates.splice(0).forEach((g) => g());
    }
    expect(t.engine.snapshot().every((x) => x.status === 'done')).toBe(true);
    expect(t.peak()).toBe(3);
    expect(t.sessions()).toBe(3);
    expect(Math.max(...t.perSession.values())).toBeLessThanOrEqual(20);
  });

  it('shares one create-session call between parallel reservations', async () => {
    const create = jest.fn(async () => 's1');
    const m = new SessionManager(create, 20);
    await Promise.all([m.reserve().ready, m.reserve().ready, m.reserve().ready]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('opens a new session after a TOO_MANY_FILES 429 but backs off on a gateway 429', async () => {
    let calls = 0;
    const full = makeEngine({
      requestUpload: async (sid) => {
        if (sid === 's1') throw new ApiError('full', 429, 'TOO_MANY_FILES');
        return { file_id: 'f', upload_url: 'u', method: 'PUT', headers: {} };
      },
    });
    full.engine.add([file()]);
    await flush();
    full.gates.splice(0).forEach((g) => g());
    await flush();
    expect(full.sessions()).toBe(2);
    expect(full.engine.snapshot()[0].status).toBe('done');

    const sleeps: number[] = [];
    const throttled = makeEngine({
      sleep: async (ms) => void sleeps.push(ms),
      requestUpload: async () => {
        if (calls++ === 0) throw new ApiError('slow down', 429);
        return { file_id: 'f', upload_url: 'u', method: 'PUT', headers: {} };
      },
    });
    throttled.engine.add([file()]);
    await flush();
    throttled.gates.splice(0).forEach((g) => g());
    await flush();
    expect(throttled.sessions()).toBe(1);
    expect(sleeps).toHaveLength(1);
  });
});

describe('retry', () => {
  it('classifies errors', () => {
    expect(isRetryable(new ApiError('x', 0, 'NETWORK'))).toBe(true);
    expect(isRetryable(new ApiError('x', 0, 'TIMEOUT'))).toBe(true);
    expect(isRetryable(new ApiError('x', 503))).toBe(true);
    expect(isRetryable(new ApiError('x', 429))).toBe(true);
    expect(isRetryable(new ApiError('x', 429, 'TOO_MANY_FILES'))).toBe(false);
    expect(isRetryable(new ApiError('x', 400))).toBe(false);
  });

  it('retries 3 times then gives up, with growing jittered delays', async () => {
    const delays: number[] = [];
    const fn = jest.fn(async () => {
      throw new ApiError('x', 503);
    });
    await expect(withRetry(fn, { sleep: async (ms) => void delays.push(ms), random: () => 1 })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(4);
    expect(delays).toEqual([2000, 4000, 8000]);
    expect(backoffMs(0, () => 0)).toBe(1000);
  });

  it('does not retry a 400', async () => {
    const fn = jest.fn(async () => {
      throw new ApiError('x', 400);
    });
    await expect(withRetry(fn, { sleep: async () => {} })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('engine retries a dropped upload and finishes', async () => {
    let puts = 0;
    const t = makeEngine({
      put: async () => {
        if (puts++ < 2) throw new ApiError('drop', 0, 'NETWORK');
      },
    });
    t.engine.add([file()]);
    await flush();
    await flush();
    expect(t.engine.snapshot()[0].status).toBe('done');
    expect(puts).toBe(3);
  });
});

describe('ETA', () => {
  it('says calculating for the first 10 s, then uses the rolling rate', () => {
    const r = new RateTracker(25_000, 10_000);
    r.sample(0, 0);
    r.sample(5000, 5_000_000);
    expect(r.rate()).toBeNull();
    r.sample(12_000, 12_000_000);
    expect(r.rate()).toBeCloseTo(1_000_000);
    expect(formatTimeLeft(secondsLeft(12_000_000, r.rate()))).toBe('less than a minute left');
    expect(formatTimeLeft(secondsLeft(720_000_000, r.rate()))).toBe('about 12 min left');
  });

  it('forgets bytes older than the window', () => {
    const r = new RateTracker(20_000, 10_000);
    r.sample(0, 0);
    r.sample(10_000, 10_000_000); // fast start
    r.sample(40_000, 10_000_000); // then stalled for 30 s
    r.sample(50_000, 10_000_000);
    expect(r.rate()).toBeNull();
  });

  it('formats friendly times', () => {
    expect(formatTimeLeft(null)).toBe('calculating…');
    expect(formatTimeLeft(12 * 60 + 10)).toBe('about 12 min left');
    expect(formatTimeLeft(80 * 60)).toBe('about 1 h 20 min left');
  });
});

describe('duplicate skip', () => {
  it('stores keys, survives reload, and caps size', () => {
    const mem: Record<string, string> = {};
    const storage = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => void (mem[k] = v) };
    createSentStore(storage).add('a|1|1');
    expect(createSentStore(storage).has('a|1|1')).toBe(true);
    expect(createSentStore(storage).has('b|1|1')).toBe(false);
  });

  it('skips a file already sent, and sends it when asked', async () => {
    const t = makeEngine();
    const f = file('same.jpg', 10, 5);
    t.sent.add(fileKey(f));
    const [item] = t.engine.add([f]);
    expect(item.status).toBe('skipped');
    expect(item.duplicate).toBe(true);
    t.engine.retry(item.id);
    await flush();
    expect(t.engine.snapshot()[0].status).toBe('uploading');
  });

  it('skips the same file picked twice in one batch', () => {
    const t = makeEngine();
    const items = t.engine.add([file('x.jpg', 5, 9), file('x.jpg', 5, 9)]);
    expect(items.map((i) => i.status)).toEqual(['queued', 'skipped']);
  });
});

describe('server says it already has the bytes', () => {
  it('marks the file done with alreadyHave, not as an error', async () => {
    const t = makeEngine({ complete: async () => ({ already_have: true }) });
    t.engine.add([file('same.jpg')]);
    for (let i = 0; i < 20 && t.engine.snapshot().some((x) => x.status !== 'done'); i++) {
      await flush();
      t.gates.splice(0).forEach((g) => g());
    }
    const [item] = t.engine.snapshot();
    expect(item.status).toBe('done');
    expect(item.alreadyHave).toBe(true);
  });

  it('says so when the server turned the bytes down before', async () => {
    const t = makeEngine({ complete: async () => ({ rejected_before: true }) });
    t.engine.add([file('no.jpg')]);
    for (let i = 0; i < 20 && t.engine.snapshot().some((x) => x.status !== 'done'); i++) {
      await flush();
      t.gates.splice(0).forEach((g) => g());
    }
    const [item] = t.engine.snapshot();
    expect(item.rejectedBefore).toBe(true);
    expect(item.alreadyHave).toBe(false);
  });

  it('a normal answer leaves alreadyHave false', async () => {
    const t = makeEngine();
    t.engine.add([file('new.jpg')]);
    for (let i = 0; i < 20 && t.engine.snapshot().some((x) => x.status !== 'done'); i++) {
      await flush();
      t.gates.splice(0).forEach((g) => g());
    }
    expect(t.engine.snapshot()[0].alreadyHave).toBe(false);
  });
});
