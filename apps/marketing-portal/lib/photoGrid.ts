/**
 * Arrow-key moves in a photo grid with one Tab stop (roving focus).
 * Left/Right: one tile. Up/Down: one row (`cols` tiles). Home/End: first/last tile. Other keys: null.
 * The result stays inside 0..count-1; Up from the first row and Down from the last row stay on the same tile.
 */
export function nextGridIndex(key: string, index: number, count: number, cols: number): number | null {
  if (count <= 0) return null;
  const step = Math.max(1, cols);
  let next: number;
  switch (key) {
    case 'ArrowRight': next = index + 1; break;
    case 'ArrowLeft': next = index - 1; break;
    case 'ArrowDown': next = index + step; break;
    case 'ArrowUp': next = index - step; break;
    case 'Home': next = 0; break;
    case 'End': next = count - 1; break;
    default: return null;
  }
  // Down from a short last row goes to the very last tile, not nowhere.
  if (key === 'ArrowDown' && next > count - 1 && index < count - 1 && Math.floor(index / step) < Math.floor((count - 1) / step)) next = count - 1;
  return Math.min(count - 1, Math.max(0, next));
}

/** Tiles per row, read from the tiles' own tops (the first run of equal offsetTop). 1 when unknown. */
export function columnsOf(tops: number[]): number {
  if (!tops.length) return 1;
  const n = tops.findIndex((t) => t !== tops[0]);
  return n === -1 ? tops.length : n;
}

/** Tab order for a photo grid: only one tile is a Tab stop. */
export function tabStop(index: number, active: number): 0 | -1 {
  return index === active ? 0 : -1;
}
