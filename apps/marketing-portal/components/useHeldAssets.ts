'use client';

import { useCallback, useMemo, useState } from 'react';
import type { Asset, createApi } from '../lib/api';
import { holdDelete, withHeld, withoutHeld, withoutId } from '../lib/heldDelete';

/**
 * Photo delete with Undo for the Library page. `shown` is the list without photos on hold.
 * Held photos stay in the page's list, so Undo puts them back in place and a reload cannot bring them back early.
 * `closePanel` closes the detail panel (with history 'replace', so Back does not reopen a held photo).
 * `onGone` runs after the API call worked: the page drops the photo for good and refreshes its counts.
 */
export function useHeldAssets(api: ReturnType<typeof createApi>, assets: readonly Asset[], closePanel: () => void, onGone: (id: string) => void) {
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
  const shown = useMemo(() => withoutHeld(assets, held), [assets, held]);
  const hold = useCallback(
    (a: Asset) => {
      const name = a.title ?? a.original_name;
      setHeld((h) => withHeld(h, a.id));
      closePanel();
      holdDelete({
        text: `Photo "${name}" hidden. An admin can restore it.`,
        name,
        commit: () => api.deleteAsset(a.id),
        onCommitted: () => {
          onGone(a.id);
          setHeld((h) => withoutId(h, a.id));
        },
        onRestore: () => setHeld((h) => withoutId(h, a.id)),
      });
    },
    [api, closePanel, onGone]
  );
  return { shown, hold };
}
