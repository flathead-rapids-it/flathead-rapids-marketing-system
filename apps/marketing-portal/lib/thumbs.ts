// Moderation thumbnails: small pictures fetched one by one (with the sign-in), kept in memory.
// The queue shows these. The full photo loads only for the item that is open.

/** Runs at most `max` jobs at once; the rest wait their turn. */
export function createLimiter(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  const next = () => {
    if (running >= max) return;
    const go = waiting.shift();
    if (go) go();
  };
  return function run<T>(job: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        running++;
        job()
          .then(resolve, reject)
          .finally(() => {
            running--;
            next();
          });
      });
      next();
    });
  };
}

export type ThumbReply = { content_type: string; data: string };
export type ThumbFetch = (id: string) => Promise<ThumbReply>;

/** A data: link for a thumbnail reply. Only image types are allowed through. */
export function thumbSrc(r: ThumbReply): string | null {
  return /^image\/(jpeg|png|webp)$/.test(r.content_type) && /^[A-Za-z0-9+/=]+$/.test(r.data) ? `data:${r.content_type};base64,${r.data}` : null;
}

const run = createLimiter(3);
const done = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

/** The cached thumbnail, or undefined when it has not been fetched. */
export const cachedThumb = (id: string) => done.get(id);

/** Fetches a thumbnail once, at most 3 at a time. Rejects when the file has none or the call fails. A failure is not cached, so Retry works. */
export function loadThumb(fetchThumb: ThumbFetch, id: string): Promise<string> {
  const hit = done.get(id);
  if (hit) return Promise.resolve(hit);
  let p = inflight.get(id);
  if (!p) {
    p = run(async () => {
      const src = thumbSrc(await fetchThumb(id));
      if (!src) throw new Error('bad thumbnail');
      done.set(id, src);
      return src;
    }).finally(() => inflight.delete(id));
    inflight.set(id, p);
  }
  return p;
}

/** Items after `index` worth fetching early: photos only, at most `count`. */
export function upcoming<T extends { id: string; mime_type: string | null }>(items: T[], index: number, count: number): T[] {
  return items.slice(Math.max(index, 0) + 1, Math.max(index, 0) + 1 + count).filter((i) => i.mime_type?.startsWith('image/'));
}

/** Test only. */
export const _resetThumbs = () => {
  done.clear();
  inflight.clear();
};
