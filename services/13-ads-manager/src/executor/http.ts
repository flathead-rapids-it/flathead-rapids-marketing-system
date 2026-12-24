// The executor's fetch: every platform call has a time limit (review H5). A hung call must not hold the single FIFO
// group until the Lambda times out. A call that timed out MAY have landed, so it is an 'unknown' error: create looks
// the objects up by name before it tries again, and a go-live failure pauses everything.
import { AdsError, type FetchFn } from '@frys/ads-core';

export const FETCH_TIMEOUT_MS = 20_000;

export function timedFetch(impl: typeof fetch, timeoutMs = FETCH_TIMEOUT_MS): FetchFn {
  return async (url, init) => {
    try {
      const r = await impl(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) });
      return { status: r.status, headers: r.headers, text: () => r.text() };
    } catch (e) {
      const name = (e as { name?: string } | null)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') throw new AdsError('unknown', `platform call timed out after ${timeoutMs} ms`, { code: 'timeout' });
      throw e;
    }
  };
}
