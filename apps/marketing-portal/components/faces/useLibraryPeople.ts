'use client';

import { useCallback, useMemo, useRef } from 'react';
import type { Api } from '../../lib/api';
import { displayName, expandPeople, facesApi } from '../../lib/faces-api';
import { filterChips, withoutFilter, type LibraryFilters } from '../../lib/library';
import { usePeopleNames } from './usePeopleNames';

export interface LibraryChip { key: string; label: string; remove: () => void }

/**
 * The Library's Person filter, kept out of the page: `withPeople` adds the ids a person was known by before a People merge
 * (asked once per person per visit), and `chips` is one chip per picked person with their name, plus the other filters' chips.
 */
export function useLibraryPeople(api: Api, filters: LibraryFilters) {
  const faces = useMemo(() => facesApi(api), [api]);
  const cache = useRef(new Map<string, string[]>());
  const withPeople = useCallback(
    async (f: LibraryFilters): Promise<LibraryFilters> => (f.people.length ? { ...f, people: await expandPeople(faces, f.people, cache.current) } : f),
    [faces]
  );
  const { names } = usePeopleNames(faces, filters.people);
  /** Call after `apply` exists (it is defined later in the page). */
  const chipsFor = (apply: (f: LibraryFilters) => void): LibraryChip[] => filterChips(filters).flatMap((c) =>
    c.key === 'people'
      ? filters.people.map((id) => ({ key: `person-${id}`, label: `Person: ${displayName(id, names)}`, remove: () => apply({ ...filters, people: filters.people.filter((x) => x !== id) }) }))
      : [{ key: c.key as string, label: c.label, remove: () => apply(withoutFilter(filters, c.key)) }]
  );
  return { withPeople, chipsFor };
}
