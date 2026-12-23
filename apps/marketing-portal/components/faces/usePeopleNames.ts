'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { facesApi, fetchNames, type PersonName } from '../../lib/faces-api';

/**
 * Names for person ids, from Mail's narrow lookup. `ids` may change; only ids not seen before are fetched.
 * A merged-away person is followed to the person they became. `put` adds a row the screen already holds (a person just picked).
 */
export function usePeopleNames(api: ReturnType<typeof facesApi>, ids: (string | null | undefined)[]) {
  const [names, setNames] = useState<ReadonlyMap<string, PersonName>>(new Map());
  const asked = useRef(new Set<string>());
  const key = [...new Set(ids.filter((x): x is string => !!x))].sort().join(',');
  useEffect(() => {
    if (!key) return;
    let want = key.split(',').filter((id) => !asked.current.has(id));
    (async () => {
      // Follow merges: a row that says "merged into X" makes X wanted too (a few hops at most).
      for (let hop = 0; hop < 3 && want.length; hop++) {
        want.forEach((id) => asked.current.add(id));
        let rows: PersonName[] = [];
        try {
          rows = await fetchNames(api, want, new Map());
        } catch {
          return;
        }
        setNames((prev) => {
          const m = new Map(prev);
          rows.forEach((r) => m.set(r.id, r));
          return m;
        });
        want = rows.map((r) => r.merged_into_id).filter((x): x is string => !!x && !asked.current.has(x));
      }
    })();
    // No cancel on cleanup: a request that is already out still fills the cache (React runs effects twice in development).
  }, [api, key]);
  const put = useCallback((p: PersonName) => setNames((prev) => new Map(prev).set(p.id, p)), []);
  return { names, put };
}
