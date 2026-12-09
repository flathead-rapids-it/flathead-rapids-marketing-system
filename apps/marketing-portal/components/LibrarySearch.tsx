'use client';

import { forwardRef, useEffect, useRef, useState } from 'react';

export const SEARCH_DELAY_MS = 300;

/**
 * The search box. It tells the page about a change 300 ms after the last key, so one word is one request.
 * `value` is the applied search (from the address bar). Typing never blocks on the network.
 */
const LibrarySearch = forwardRef<HTMLInputElement, { value: string; onSearch: (q: string) => void }>(function LibrarySearch({ value, onSearch }, ref) {
  const [text, setText] = useState(value);
  const last = useRef(value);

  // A change from outside (Clear, Back, a saved view) replaces what is typed.
  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      setText(value);
    }
  }, [value]);

  useEffect(() => {
    if (text.trim() === last.current.trim()) return;
    const t = setTimeout(() => {
      last.current = text;
      onSearch(text);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [text, onSearch]);

  return (
    <input
      ref={ref}
      type="search"
      role="searchbox"
      aria-label="Search the library"
      value={text}
      onChange={(e) => setText(e.target.value.slice(0, 100))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          last.current = text;
          onSearch(text);
        }
        if (e.key === 'Escape') e.currentTarget.blur();
      }}
      placeholder="Search photos, names, tags (press /)"
      enterKeyHint="search"
      className="min-h-11 w-full min-w-0 rounded-md border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900"
    />
  );
});

export default LibrarySearch;
