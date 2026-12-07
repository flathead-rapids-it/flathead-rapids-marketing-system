import { ApiError } from './api';

export const MAX_RETRIES = 3;

/** Network drops, timeouts, 5xx and gateway-throttle 429s are worth another try. TOO_MANY_FILES is not: it needs a new session. */
export function isRetryable(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 0 || e.status >= 500) return true;
  return e.status === 429 && e.code !== 'TOO_MANY_FILES';
}

/** Exponential backoff with jitter: 2s, 4s, 8s ... capped, each between 50% and 100% of the step. */
export function backoffMs(retryIndex: number, random: () => number = Math.random, base = 2000, cap = 30000): number {
  const ceiling = Math.min(cap, base * 2 ** retryIndex);
  return Math.round(ceiling * (0.5 + random() * 0.5));
}

export async function withRetry<T>(
  fn: (retryIndex: number) => Promise<T>,
  opts: {
    sleep: (ms: number) => Promise<void>;
    retries?: number;
    random?: () => number;
    onRetry?: (retryIndex: number, error: unknown) => void;
    /** While this says false, a failure waits for `waitOnline` and does not use up a retry. */
    isOnline?: () => boolean;
    waitOnline?: () => Promise<void>;
  }
): Promise<T> {
  const retries = opts.retries ?? MAX_RETRIES;
  for (let i = 0; ; ) {
    try {
      return await fn(i);
    } catch (e) {
      if (!isRetryable(e)) throw e;
      if (opts.isOnline && opts.waitOnline && !opts.isOnline()) {
        await opts.waitOnline();
        continue;
      }
      if (i >= retries) throw e;
      opts.onRetry?.(i + 1, e);
      await opts.sleep(backoffMs(i, opts.random));
      i++;
    }
  }
}
