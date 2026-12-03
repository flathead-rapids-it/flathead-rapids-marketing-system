// The single-file preview of a Reel (video and music in one MP4). The Studio render makes it when the Reel was made with a stored track copy.
// An older Reel has none: ask for the copy and a preview once, then wait for the file. The final (posted) file is never involved.
import { ApiError } from './api';

export type PreviewApi = {
  reelPreviewUrl: (id: string) => Promise<{ url: string }>;
  copyAudio: (audioId: string) => Promise<unknown>;
  makeReelPreview: (id: string) => Promise<unknown>;
};

const isMissing = (e: unknown) => e instanceof ApiError && e.status === 404;

/**
 * Returns a link to the preview with music, or null when there is none (no track, a service that is not there yet, or it did not appear in time).
 * `live` lets the caller stop the wait (the page was left).
 */
export async function findPreview(
  api: PreviewApi,
  id: string,
  audioId: string | null,
  o: { tries?: number; waitMs?: number; sleep?: (ms: number) => Promise<void>; live?: () => boolean } = {}
): Promise<string | null> {
  if (!audioId) return null;
  const { tries = 20, waitMs = 3000, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), live = () => true } = o;
  const get = async () => {
    try {
      return (await api.reelPreviewUrl(id)).url;
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  };
  try {
    const first = await get();
    if (first) return first;
    // Not there: store the track (reused when already stored), then ask for a preview-only render.
    await api.copyAudio(audioId);
    await api.makeReelPreview(id);
    for (let i = 0; i < tries && live(); i++) {
      await sleep(waitMs);
      if (!live()) return null;
      const url = await get();
      if (url) return url;
    }
  } catch {
    // The preview is a bonus. The silent video with the song beside it still plays.
  }
  return null;
}
