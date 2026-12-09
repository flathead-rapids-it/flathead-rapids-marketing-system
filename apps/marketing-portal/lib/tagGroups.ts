// The club tag set, in groups. Used by the filter (group the tags that exist) and the tag editor (quick add).
// "auto" tags are set by the catalog from Rekognition (services/05-media-catalog/src/clubTags.ts). The others are
// added by a person: Rekognition cannot see them (role on the field, funny, posed vs candid, action, real blur).
// Keep the auto names in step with AUTO_CLUB_TAGS in the catalog service.
export interface TagGroup {
  id: string;
  title: string;
  auto: string[];
  byHand: string[];
}

export const TAG_GROUPS: TagGroup[] = [
  { id: 'shot', title: 'Shot type', auto: ['portrait', 'group shot', 'huddle', 'wide shot'], byHand: ['action shot', 'team photo', 'candid', 'scenery'] },
  { id: 'mood', title: 'Mood', auto: ['smiling'], byHand: ['funny', 'celebration', 'intense'] },
  { id: 'sport', title: 'Sport', auto: ['soccer'], byHand: ['training', 'game day'] },
  { id: 'subject', title: 'Subject', auto: ['kids', 'ball'], byHand: ['crowd'] },
  { id: 'role', title: 'Role on the field', auto: [], byHand: ['field player', 'goalkeeper', 'referee', 'coach', 'spectator'] },
  { id: 'quality', title: 'Quality', auto: [], byHand: ['blurry', 'dark'] },
];

const groupOf = new Map(TAG_GROUPS.flatMap((g) => [...g.auto, ...g.byHand].map((n) => [n, g.id] as const)));

/** Splits tags into the groups above, keeping the order they came in. Tags that are in no group go last under "Other". Empty groups are left out. */
export function groupTags<T extends { name: string }>(tags: T[]): { id: string; title: string; items: T[] }[] {
  const out = TAG_GROUPS.map((g) => ({ id: g.id, title: g.title, items: tags.filter((t) => groupOf.get(t.name) === g.id) }));
  out.push({ id: 'other', title: 'Other', items: tags.filter((t) => !groupOf.has(t.name)) });
  return out.filter((g) => g.items.length > 0);
}

/** The quick-add list for the editor: every group with the tags the photo does not have yet. */
export function quickAdd(have: string[]): { id: string; title: string; names: string[] }[] {
  const h = new Set(have);
  return TAG_GROUPS.map((g) => ({ id: g.id, title: g.title, names: [...g.auto, ...g.byHand].filter((n) => !h.has(n)) })).filter((g) => g.names.length > 0);
}
