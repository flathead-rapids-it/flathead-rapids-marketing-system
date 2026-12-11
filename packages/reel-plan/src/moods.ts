// Mood recipes for the photo picker. Every weight, cutoff and mix target lives here, so tuning is a config change.
// shortcut: all numbers are first guesses, not measured on real photos. Tune after the owner rates sets (plan step 5).

export type Mood = 'hype' | 'joyful' | 'calm';
export const MOOD_NAMES: readonly Mood[] = ['hype', 'joyful', 'calm'];

/** What kind of shot a photo is. One type per photo; the first rule that matches wins. */
export type ShotType = 'action' | 'group' | 'smile' | 'close' | 'other';

export interface MoodRecipe {
  /** Weights S1..S9. They sum to 100. S10 (hand rating) is a bonus on top. */
  w: { quality: number; action: number; smile: number; close: number; group: number; light: number; color: number; shape: number; event: number };
  /** Share of the set per shot type. Missing type = 0. */
  mix: Partial<Record<ShotType, number>>;
  /** Target mean luma and contrast, 0..1. */
  luma: number;
  contrast: number;
}

export const MOODS: Record<Mood, MoodRecipe> = {
  hype: {
    w: { quality: 15, action: 25, smile: 5, close: 10, group: 10, light: 10, color: 10, shape: 5, event: 10 },
    mix: { action: 0.5, close: 0.3, group: 0.2 },
    luma: 0.55,
    contrast: 0.6,
  },
  joyful: {
    w: { quality: 15, action: 10, smile: 25, close: 20, group: 10, light: 10, color: 10, shape: 5, event: 10 },
    mix: { close: 0.3, smile: 0.3, group: 0.2, action: 0.2 },
    luma: 0.6,
    contrast: 0.45,
  },
  calm: {
    w: { quality: 15, action: 0, smile: 10, close: 20, group: 20, light: 10, color: 15, shape: 5, event: 10 },
    mix: { group: 0.4, close: 0.4, action: 0.2 },
    luma: 0.5,
    contrast: 0.3,
  },
};

export const PICK_RULES = {
  /** Reel is 1080x1920. A photo whose short side is below this is dropped. */
  minShortSide: 1080,
  /** Laplacian variance on a 512 px copy. Below this = blurry. */
  minSharpness: 40,
  /** Laplacian variance that counts as fully sharp. */
  fullSharpness: 300,
  /** Hamming distance (of 64 bits) at or below this = near-duplicate. */
  dupDistance: 6,
  /** Face width (fraction of image) that counts as a close-up. Same cutoff as the `portrait` tag. */
  closeFaceWidth: 0.07,
  /** A face may be in this many photos of one set (one more when the pool has fewer than 4 distinct faces). */
  faceCap: 2,
  fewFacesPool: 4,
  /** Bonus for a photo whose faces are not yet in the set. */
  newFaceBonus: 8,
  /** Penalty when a shot type would pass its mix target by more than one. Plan said 15; that let one tag outscore the mix, so it is 40. */
  mixPenalty: 40,
  /** Bonus for rating 4 or 5 with flag 'pick'. */
  handBonus: 10,
  /** Share of the set that must be in the seed's event window. */
  eventShare: 0.7,
  /** With a seed, a pick is drawn among photos scoring within this many points of the best. */
  varietyBand: 10,
  /** Points taken off a photo that was shown recently (the `avoid` list). */
  avoidPenalty: 20,
  eventWindowMs: 3 * 3600 * 1000,
} as const;

/** Tags (lower case) the picker reads. Action is hand-tagged only today; soccer + ball is the weaker fallback. */
export const TAGS = {
  action: ['action shot'],
  actionWeak: ['soccer', 'ball'],
  smile: ['smiling'],
  portrait: ['portrait'],
  group: ['group shot', 'huddle', 'wide shot'],
} as const;
