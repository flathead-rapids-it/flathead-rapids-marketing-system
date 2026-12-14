/** Orders music search results so the track the person typed comes first. Meta's own order is kept inside each group. */

const fold = (s: string | null | undefined): string =>
  (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** 0 exact title word, 1 title starts with, 2 title contains, 3 artist matches, 4 the rest. */
function group(title: string | null, artist: string | null, q: string): number {
  const t = fold(title);
  const w = fold(q);
  if (!w) return 4;
  if (` ${t} `.includes(` ${w} `)) return 0;
  if (t.startsWith(w)) return 1;
  if (t.includes(w)) return 2;
  if (fold(artist).includes(w)) return 3;
  return 4;
}

export function rankAudio<T extends { title: string | null; artist: string | null }>(tracks: T[], query: string | undefined): T[] {
  if (!query || !fold(query)) return tracks;
  return tracks
    .map((t, i) => ({ t, i, g: group(t.title, t.artist, query) }))
    .sort((a, b) => a.g - b.g || a.i - b.i)
    .map((x) => x.t);
}
