// Collections (U4). No React here.
import type { Collection } from './api';

export const MAX_COLLECTION_NAME = 80;

/** Trimmed, single spaces. Null when empty or too long (the API checks again). */
export function cleanCollectionName(raw: string): string | null {
  const t = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  return t && t.length <= MAX_COLLECTION_NAME ? t : null;
}

export const findCollection = (list: Collection[], id: string) => list.find((c) => c.id === id) ?? null;

/** "Spring tournament (12)" */
export const collectionLabel = (c: Pick<Collection, 'name' | 'count'>) => `${c.name} (${c.count.toLocaleString('en-US')})`;

export const deleteCollectionText = (c: Pick<Collection, 'name'>) => `Delete the collection "${c.name}"? The photos stay in the Library. Only the collection goes.`;

export const removeFromCollectionText = (n: number, name: string) => `Removed ${n} photo${n === 1 ? '' : 's'} from "${name}".`;
export const addToCollectionText = (n: number, name: string) => `Added ${n} photo${n === 1 ? '' : 's'} to "${name}".`;
