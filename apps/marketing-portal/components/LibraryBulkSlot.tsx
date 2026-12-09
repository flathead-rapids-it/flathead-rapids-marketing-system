'use client';

// Empty slot. PR U3 puts the selection bar here (it reads the selection from LibraryContext).
// The page mounts it already, so U3 edits only this file and LibraryGrid.tsx.
export default function LibraryBulkSlot(_props: { onChanged: () => void }) {
  return null;
}
