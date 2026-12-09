'use client';

// Empty slot. PR U4 fills it: the collections list and the collection header. `collection` is the id in the address bar.
// `onPick` sets or clears the collection filter.
export type LibraryCollectionsProps = { collection: string; onPick: (id: string | null) => void };

export default function LibraryCollections(_props: LibraryCollectionsProps) {
  return null;
}
