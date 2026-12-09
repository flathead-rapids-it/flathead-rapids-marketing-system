'use client';

// Empty slot. PR U4 fills it: the saved views list, "Save this view", and loading one.
// `query` is the current address-bar query string (filters only). `onLoad` applies a saved query string.
export type LibraryViewsProps = { query: string; onLoad: (query: string) => void };

export default function LibraryViews(_props: LibraryViewsProps) {
  return null;
}
