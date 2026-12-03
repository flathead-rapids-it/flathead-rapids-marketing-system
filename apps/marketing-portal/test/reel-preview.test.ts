import { ApiError } from '../lib/api';
import { findPreview, type PreviewApi } from '../lib/reelPreview';

const none = () => new ApiError('No preview with music yet', 404, 'NO_PREVIEW');
const sleep = async () => undefined;

function fake(over: Partial<PreviewApi> = {}) {
  const calls: string[] = [];
  const api: PreviewApi = {
    reelPreviewUrl: async () => { calls.push('url'); return { url: 'https://signed/p.mp4' }; },
    copyAudio: async () => { calls.push('copy'); },
    makeReelPreview: async () => { calls.push('make'); },
    ...over,
  };
  return { api, calls };
}

describe('findPreview', () => {
  it('a Reel with no track has no preview and asks for nothing', async () => {
    const { api, calls } = fake();
    expect(await findPreview(api, 'r1', null, { sleep })).toBeNull();
    expect(calls).toEqual([]);
  });
  it('an existing preview is used at once, nothing is rebuilt', async () => {
    const { api, calls } = fake();
    expect(await findPreview(api, 'r1', '555', { sleep })).toBe('https://signed/p.mp4');
    expect(calls).toEqual(['url']);
  });
  it('an older Reel: stores the track, asks for a preview once, then waits for the file', async () => {
    let n = 0;
    const { api, calls } = fake({ reelPreviewUrl: async () => { calls.push('url'); if (++n < 3) throw none(); return { url: 'https://signed/p.mp4' }; } });
    expect(await findPreview(api, 'r1', '555', { sleep })).toBe('https://signed/p.mp4');
    expect(calls).toEqual(['url', 'copy', 'make', 'url', 'url']);
  });
  it('gives up quietly when the file never appears, and when Studio refuses', async () => {
    const never = fake({ reelPreviewUrl: async () => { throw none(); } });
    expect(await findPreview(never.api, 'r1', '555', { sleep, tries: 3 })).toBeNull();
    const refused = fake({ reelPreviewUrl: async () => { throw none(); }, makeReelPreview: async () => { throw new ApiError('x', 422, 'NO_TRACK_COPY'); } });
    expect(await findPreview(refused.api, 'r1', '555', { sleep })).toBeNull();
  });
  it('stops waiting when the page is left', async () => {
    let alive = true;
    const { api, calls } = fake({ reelPreviewUrl: async () => { calls.push('url'); throw none(); } });
    expect(await findPreview(api, 'r1', '555', { sleep: async () => { alive = false; }, live: () => alive })).toBeNull();
    expect(calls.filter((c) => c === 'url')).toHaveLength(1);
  });
});
