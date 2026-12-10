'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useApi } from './Shell';
import CollectionPage from './CollectionPage';
import NotFound from './NotFound';
import { holdDelete, withHeld, withoutHeld, withoutId } from '../lib/heldDelete';
import { ApiError, type Collection } from '../lib/api';
import { cleanCollectionName, collectionLabel, findCollection } from '../lib/collections';

/**
 * `collection` is the id in the address bar. `onPick` sets or clears the collection filter.
 * `refreshKey` changes after photos are added or removed, so the counts follow.
 */
export type LibraryCollectionsProps = { collection: string; onPick: (id: string | null) => void; refreshKey?: number };

const chip = 'min-h-11 shrink-0 rounded-full border px-4 text-sm';

/** A row of collections to tap, a "New collection" button, and the header of the open one. */
export default function LibraryCollections({ collection, onPick, refreshKey = 0 }: LibraryCollectionsProps) {
  const api = useApi();
  const [list, setList] = useState<Collection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  // Collections deleted but not saved yet (the 8 s Undo hold).
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());

  const refresh = useCallback(async () => {
    try {
      setList((await api.collections()).data);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the collections.');
    }
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  const visible = list ? withoutHeld(list, held) : null;
  const open = visible && collection ? findCollection(visible, collection) : null;

  /** Delete: leave the collection page (show all photos), hide it, and call the API after the Undo hold. */
  function hold(c: Collection) {
    setHeld((h) => withHeld(h, c.id));
    onPick(null);
    holdDelete({
      text: `Collection "${c.name}" deleted. The photos stay in the Library.`,
      name: c.name,
      commit: () => api.deleteCollection(c.id),
      onCommitted: () => {
        void refresh().finally(() => setHeld((h) => withoutId(h, c.id)));
      },
      onRestore: () => {
        setHeld((h) => withoutId(h, c.id));
        onPick(c.id);
      },
    });
  }

  async function create() {
    const n = cleanCollectionName(name);
    if (!n || busy) return;
    setBusy(true);
    setError(null);
    try {
      const c = await api.createCollection(n);
      setName('');
      setAdding(false);
      await refresh();
      onPick(c.id);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not make the collection.');
    } finally {
      setBusy(false);
    }
  }

  // A collection that does not exist (or was deleted) shows Not found. Nothing redirects.
  if (collection && visible && !open) {
    return (
      <div className="mb-3">
        <NotFound what="collection" id={collection} kind="not_found" backHref="/library/" backLabel="Back to Library" />
      </div>
    );
  }

  return (
    <div className="mb-3 grid gap-2">
      <Link href="/faces/" className="inline-flex min-h-11 items-center justify-self-start font-medium underline">
        Faces
      </Link>
      {open && <CollectionPage key={open.id} collection={open} api={api} onChanged={() => void refresh()} onDelete={hold} onClose={() => onPick(null)} />}
      {(visible === null || visible.length > 0 || adding) && (
        <ul aria-label="Collections" className="flex gap-2 overflow-x-auto pb-1">
          {(visible ?? []).map((c) => (
            <li key={c.id} className="shrink-0">
              <button type="button" aria-pressed={c.id === collection} onClick={() => onPick(c.id === collection ? null : c.id)} className={`${chip} ${c.id === collection ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}>
                {collectionLabel(c)}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
          {error}
        </p>
      )}
      {adding ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label="New collection name" placeholder="Collection name" className="min-h-11 min-w-0 flex-1 rounded-md border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900" />
          <button type="submit" disabled={busy || !cleanCollectionName(name)} className="min-h-11 rounded-lg bg-brand px-4 font-semibold text-white disabled:opacity-40">
            Make
          </button>
          <button type="button" onClick={() => (setAdding(false), setName(''))} className="min-h-11 px-3 font-medium underline">
            Cancel
          </button>
        </form>
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="min-h-11 self-start rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700">
          New collection
        </button>
      )}
    </div>
  );
}
