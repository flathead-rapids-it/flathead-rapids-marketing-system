import { ApiError } from '../lib/api';
import { isReelReuse, objectivesApi } from '../lib/objectives';

describe('reuse a Reel already in another post', () => {
  it('knows the server answer', () => {
    expect(isReelReuse(new ApiError('x', 409, 'REEL_DUPLICATE_IN_OBJECTIVE'))).toBe(true);
    expect(isReelReuse(new ApiError('x', 409, 'REEL_HIDDEN'))).toBe(false);
    expect(isReelReuse(null)).toBe(false);
  });
  it('adds ?confirm=1 only when confirmed', async () => {
    const calls: string[] = [];
    const api = objectivesApi({ request: (async (_m: string, path: string) => { calls.push(path); return {}; }) as never });
    await api.setReel('o', 'i', 'r');
    await api.setReel('o', 'i', 'r', true);
    expect(calls[0].endsWith('/reel')).toBe(true);
    expect(calls[1].endsWith('/reel?confirm=1')).toBe(true);
  });
});
