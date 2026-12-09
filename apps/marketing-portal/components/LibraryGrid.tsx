'use client';

import Media from './Media';
import { gridUrl } from '../lib/library';
import type { Asset } from '../lib/api';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

/**
 * The photo grid: two columns on a phone, up to five on a wide screen. A tap opens the photo.
 * PR U3 adds the selection checkboxes here (selection state is in LibraryContext).
 */
export default function LibraryGrid({ assets, dateBy, onOpen }: { assets: Asset[]; dateBy: 'taken' | 'added'; onOpen: (a: Asset, opener: HTMLElement) => void }) {
  return (
    <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-5">
      {assets.map((a) => (
        <li key={a.id} className="min-w-0">
          <button type="button" onClick={(e) => onOpen(a, e.currentTarget)} className="block w-full overflow-hidden rounded-lg border border-neutral-200 text-left dark:border-neutral-800">
            <Media url={gridUrl(a)} mime={a.mime_type} alt={a.title ?? a.original_name} thumb className="aspect-[4/3] w-full" />
            <span className="block p-2 text-sm">
              <span className="block truncate">{a.title ?? a.original_name}</span>
              <span className="block truncate text-xs text-neutral-500">
                {dateBy === 'taken' ? `Taken ${a.captured_at ? day(a.captured_at) : 'unknown'}` : `Uploaded ${day(a.created_at)}`} · {a.tags.slice(0, 3).join(', ')}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
