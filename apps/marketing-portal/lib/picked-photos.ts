import { MAX_PHOTOS } from './reels';

/** Moves the item at `from` by `delta` places (-1 earlier, +1 later). Out of range returns the same list. */
export function moveItem<T>(list: T[], from: number, delta: number): T[] {
  const to = from + delta;
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const next = list.slice();
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x);
  return next;
}

/** The counter above the picked photos. At the limit it says what to do, not only the number. */
export function pickedCounter(count: number, min: number): string {
  if (count >= MAX_PHOTOS) return `${count} of ${MAX_PHOTOS} picked. ${MAX_PHOTOS} is the most. Remove one to add another.`;
  if (count < min) return `${count} of ${MAX_PHOTOS} picked. Need ${min} or more.`;
  return `${count} of ${MAX_PHOTOS} picked.`;
}

/** The one-line pace summary shown by default: "About 10 photos for 15 s". The long version sits behind "Why this number?". */
export function shortPaceLine(wanted: number, holdMs: number): string {
  return `About ${wanted} ${wanted === 1 ? 'photo' : 'photos'} for ${Math.round((wanted * holdMs) / 1000)} s`;
}

/** Status line after "Use": how many were picked, and how many hand picks it replaced (0 = none). */
export function usedText(picked: number, replaced: number): string {
  return replaced > 0 ? `${picked} photos picked. Replaced your ${replaced}. Next to continue.` : `${picked} photos picked. Next to continue.`;
}
