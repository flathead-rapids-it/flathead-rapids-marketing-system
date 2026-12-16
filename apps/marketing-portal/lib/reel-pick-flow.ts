// The photo part of the Reel maker, as three small screens inside the "Photos or video" step:
//   how    : choose "Pick for me" or "I'll choose"
//   auto   : mood and count, suggested set (ReelSuggest)
//   manual : the Library grid with a small tray of what is picked
//   review : the picked photos as a compact grid; reorder, remove, add more, pick again
// The screen is kept in the address as ?pick=. Pure functions, so Jest can cover them.

import { DEFAULT_DENSITY, parseDensity, type Density } from './density';
import { STEP_ORDER, type Step } from './reel-draft';

export type Pane = 'how' | 'auto' | 'manual' | 'review';
export const PANES: Pane[] = ['how', 'auto', 'manual', 'review'];

export const parsePane = (v: string | null | undefined): Pane | null => (PANES.includes(v as Pane) ? (v as Pane) : null);

/** Review needs at least one photo. Every other screen opens. */
export function reachablePane(want: Pane, picked: number): Pane {
  return want === 'review' && picked < 1 ? 'how' : want;
}

/** The screen to open when the step opens: the review when photos are already picked, else the question. */
export const defaultPane = (picked: number): Pane => (picked > 0 ? 'review' : 'how');

const RANK: Record<Pane, number> = { how: 0, auto: 1, manual: 1, review: 2 };
/** One number for "how far along": a later step is always higher; inside the photo step a later screen is higher. */
export const flowRank = (step: Step, pane: Pane | null): number => STEP_ORDER.indexOf(step) * 10 + (step === 'media' && pane ? RANK[pane] : 0);

/** What the Next button says and does on the photo step. The label names what comes next. */
export function nextOnMedia(pane: Pane, picked: number, min: number): { label: string; action: 'review' | 'prepare' | 'none' } {
  if (pane === 'how' && picked === 0) return { label: 'Choose a way above', action: 'none' };
  if (pane === 'review') return { label: 'Next: timing', action: picked >= min ? 'prepare' : 'none' };
  return { label: picked > 0 ? `Review ${picked} ${picked === 1 ? 'photo' : 'photos'}` : 'Review photos', action: picked > 0 ? 'review' : 'none' };
}

/** Why Next is off on the photo step, or null. */
export function mediaReason(pane: Pane, picked: number, min: number): string | null {
  if (pane === 'how') return picked > 0 ? null : 'Choose how to pick photos.';
  if (pane === 'review') return picked >= min ? null : `Pick at least ${min} photos (${picked} so far).`;
  return picked > 0 ? null : pane === 'auto' ? 'Press Suggest photos, then Use.' : 'Tap photos to pick them.';
}

/** Grid columns by density for the Library grid and the suggested set. Smaller than the Library page: these are picking tiles. */
export const REEL_GRID: Record<Density, string> = {
  large: 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5',
  comfortable: 'grid-cols-3 sm:grid-cols-5 lg:grid-cols-7 xl:grid-cols-9',
  compact: 'grid-cols-3 sm:grid-cols-7 lg:grid-cols-10 xl:grid-cols-12',
};

/** What Next to Timing must do with the photos already prepared: keep them (same photos, same order), put them in the new order, or prepare again. */
export function prepareAction(prepared: string[], picked: string[]): 'keep' | 'reorder' | 'rebuild' {
  if (prepared.length !== picked.length || !picked.every((id) => prepared.includes(id))) return 'rebuild';
  return picked.every((id, i) => prepared[i] === id) ? 'keep' : 'reorder';
}

export const REEL_DENSITY_KEY = 'frys.reel.density';

export function readReelDensity(): Density {
  try {
    return parseDensity(window.localStorage.getItem(REEL_DENSITY_KEY) ?? DEFAULT_DENSITY);
  } catch {
    return DEFAULT_DENSITY;
  }
}
export function writeReelDensity(d: Density): void {
  try {
    window.localStorage.setItem(REEL_DENSITY_KEY, d);
  } catch {
    /* blocked storage: the choice lasts until the page closes */
  }
}
