// Club tags: turns what Rekognition returns (DetectLabels + DetectFaces) into a few tags a sports club can use.
// Rules are measured on the library (see .review/library-tags-club.md). A rule ships only when it is right
// on those photos. What Rekognition cannot tell (funny, posed vs candid, goalkeeper, referee, coach,
// spectator, real blur) is NOT guessed here: people add those by hand, from the quick-add list in the portal.
// The portal has the same group list in apps/marketing-portal/lib/tagGroups.ts.

/** Tags the code can set by itself. Everything else that is auto is a raw Rekognition label (generic) and is retired. */
export const AUTO_CLUB_TAGS = ['portrait', 'group shot', 'huddle', 'wide shot', 'smiling', 'soccer', 'ball', 'kids'] as const;
export type AutoClubTag = (typeof AUTO_CLUB_TAGS)[number];

interface Label {
  Name?: string;
  Confidence?: number;
  Instances?: { BoundingBox?: { Width?: number; Height?: number } }[];
}
interface Face {
  BoundingBox?: { Width?: number };
  Smile?: { Value?: boolean; Confidence?: number };
  Quality?: { Sharpness?: number };
}

const conf = (labels: Label[], names: string[]) =>
  Math.max(0, ...labels.filter((l) => names.includes((l.Name ?? '').toLowerCase())).map((l) => l.Confidence ?? 0));

/**
 * shortcut: thresholds are tuned on 28 photos. Re-measure with scripts/club-tags-backfill.mjs (dry run) when the library
 * grows past a few hundred, or when the label model changes.
 */
export function deriveClubTags(labels: Label[], faces: Face[]): AutoClubTag[] {
  const out: AutoClubTag[] = [];
  const person = labels.find((l) => l.Name === 'Person');
  const boxes = (person?.Instances ?? []).map((i) => (i.BoundingBox?.Width ?? 0) * (i.BoundingBox?.Height ?? 0));
  const people = boxes.length;
  const biggest = Math.max(0, ...boxes);
  const widest = Math.max(0, ...faces.map((f) => f.BoundingBox?.Width ?? 0));

  // No 'action shot' rule: the Kicking label scores 55-58 and was wrong on a standing coach and on a group photo.
  if (faces.length >= 8) out.push('group shot');
  if (people >= 1 && people <= 2 && widest >= 0.07) out.push('portrait');
  if (conf(labels, ['huddle']) >= 90) out.push('huddle');
  if (people >= 3 && biggest < 0.015) out.push('wide shot');
  // A smile only counts on a face big enough to read (width 2% of the picture) and in focus.
  if (faces.some((f) => f.Smile?.Value && (f.Smile.Confidence ?? 0) >= 90 && (f.BoundingBox?.Width ?? 0) >= 0.02 && (f.Quality?.Sharpness ?? 0) >= 7)) out.push('smiling');
  if (conf(labels, ['soccer', 'soccer ball', 'football']) >= 60) out.push('soccer');
  if (people >= 1 && conf(labels, ['soccer ball']) >= 95) out.push('ball');
  if (conf(labels, ['child', 'boy', 'girl', 'teen', 'baby']) >= 90) out.push('kids');
  return out;
}
