'use client';

import { useCallback, useEffect, useState } from 'react';
import { readParam, setParams, URL_EVENT } from '../lib/deeplink';

/**
 * One query param as state: [value, set].
 * - value is null when the param is absent. It is null on the first render (static export has no
 *   search string on the server) and filled in after mount, so check `ready` before showing Not found.
 * - set(value, mode) writes the URL: 'push' for opening a detail view (Back closes it),
 *   'replace' (default) for filters. set(null) removes the param.
 * - Re-reads on Back/Forward (popstate) and on changes made by setParams elsewhere on the page.
 */
export function useQueryParam(name: string): [string | null, (value: string | null, mode?: 'push' | 'replace') => void, boolean] {
  const [value, setValue] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const read = () => setValue(readParam(window.location.search, name));
    read();
    setReady(true);
    window.addEventListener('popstate', read);
    window.addEventListener(URL_EVENT, read);
    return () => {
      window.removeEventListener('popstate', read);
      window.removeEventListener(URL_EVENT, read);
    };
  }, [name]);

  const set = useCallback(
    (v: string | null, mode: 'push' | 'replace' = 'replace') => setParams({ [name]: v }, mode),
    [name],
  );

  return [value, set, ready];
}
