// Helpers for the photo detail panel: tags, activity text, consent summary. No React here.
import type { ActivityRow, ConsentLink, ConsentRecord, LibraryTag } from './api';

export const MAX_TAG_LENGTH = 60;
export const MAX_TAGS = 50;

/** Same rule as the API: trimmed, single spaces, lowercase. The key that filters match. */
export const tagKey = (raw: string) => raw.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/** A new list with the tag added. Null when the text is empty, too long, a duplicate, or the list is full. */
export function addTag(tags: string[], raw: string): string[] | null {
  const key = tagKey(raw);
  if (!key || key.length > MAX_TAG_LENGTH || tags.length >= MAX_TAGS || tags.some((t) => tagKey(t) === key)) return null;
  return [...tags, key];
}

export const removeTag = (tags: string[], name: string) => tags.filter((t) => tagKey(t) !== tagKey(name));

/** The comma in "a, b" ends a tag. Splits typed or pasted text into the tags to add. */
export const splitTyped = (text: string) => text.split(',').map((t) => t.trim()).filter(Boolean);

/** Suggestions for what is typed: names that start with it first, then ones that contain it. Never a tag already on the photo. */
export function suggest(all: Pick<LibraryTag, 'name' | 'label'>[], typed: string, have: string[], max = 8): Pick<LibraryTag, 'name' | 'label'>[] {
  const key = tagKey(typed);
  const haveKeys = new Set(have.map(tagKey));
  const open = all.filter((t) => !haveKeys.has(t.name));
  if (!key) return open.slice(0, max);
  const starts = open.filter((t) => t.name.startsWith(key));
  const contains = open.filter((t) => !t.name.startsWith(key) && t.name.includes(key));
  return [...starts, ...contains].slice(0, max);
}

const stars = (n: unknown) => (typeof n === 'number' && n > 0 ? `${n} star${n === 1 ? '' : 's'}` : 'no rating');
const flagText = (f: unknown) => (f === 'pick' ? 'picked' : f === 'reject' ? 'rejected' : 'no flag');
const names = (v: unknown) => (Array.isArray(v) ? v.map(String).join(', ') : '');

/** One line for the activity list, from the action and its diff. Unknown actions are shown by name, never hidden. */
export function activityText(r: Pick<ActivityRow, 'action' | 'diff'>): string {
  const d = r.diff ?? {};
  switch (r.action) {
    case 'tag_added':
      return `added ${names(d.tags)}`;
    case 'tag_removed':
      return `removed ${names(d.tags)}`;
    case 'rating':
      return `changed the rating from ${stars(d.from)} to ${stars(d.to)}`;
    case 'flag':
      return `changed the flag from ${flagText(d.from)} to ${flagText(d.to)}`;
    case 'title':
      return 'changed the title';
    case 'description':
      return 'changed the description';
    case 'hidden':
      return 'deleted the photo (an admin can restore it)';
    case 'restored':
      return 'restored the photo';
    case 'purged':
      return 'deleted the photo forever';
    case 'collection_added':
      return `added it to the collection ${String(d.name ?? '')}`.trim();
    case 'collection_removed':
      return `removed it from the collection ${String(d.name ?? '')}`.trim();
    case 'duplicate_undone':
      return 'brought this copy back into the Library (it was hidden as a duplicate)';
    case 'duplicate_hidden_again':
      return 'hid this copy again as a duplicate';
    default:
      return r.action.replace(/_/g, ' ');
  }
}

export type ConsentState = 'granted' | 'expired' | 'denied' | 'none';
export type ConsentSummary = { linked: number; counts: Record<ConsentState, number>; soonestExpiry: string | null; headline: string };

/**
 * What the consent card shows. A link with no consent record is "none". Granted but past its date is "expired".
 * The card says what is on file; it is a hint for staff, not a legal check.
 */
export function consentSummary(links: ConsentLink[], records: Record<string, ConsentRecord | undefined>, now = new Date()): ConsentSummary {
  const counts: Record<ConsentState, number> = { granted: 0, expired: 0, denied: 0, none: 0 };
  let soonest: string | null = null;
  for (const l of links) {
    const rec = l.consent_id ? records[l.consent_id] : undefined;
    if (!rec) counts.none += 1;
    else if (!rec.granted) counts.denied += 1;
    else if (rec.expires_at && new Date(rec.expires_at) < now) counts.expired += 1;
    else {
      counts.granted += 1;
      if (rec.expires_at && (!soonest || rec.expires_at < soonest)) soonest = rec.expires_at;
    }
  }
  const bad = counts.denied + counts.expired + counts.none;
  const headline =
    links.length === 0
      ? 'No players are linked to this photo'
      : bad === 0
        ? `Consent on file for all ${links.length} linked player${links.length === 1 ? '' : 's'}`
        : `${bad} of ${links.length} linked player${links.length === 1 ? '' : 's'} without valid consent`;
  return { linked: links.length, counts, soonestExpiry: soonest, headline };
}
