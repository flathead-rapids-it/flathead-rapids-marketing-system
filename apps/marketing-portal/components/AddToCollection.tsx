'use client';

import { useEffect, useState } from 'react';
import { ApiError, type Collection, type createApi } from '../lib/api';
import { addToCollectionText, cleanCollectionName, collectionLabel, findCollection, removeFromCollectionText } from '../lib/collections';
import { outcomeText, runChunks } from '../lib/selection';

type Api = ReturnType<typeof createApi>;

const btn = 'min-h-11 shrink-0 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-40 dark:border-neutral-700';

/**
 * "Add to collection" for the selected photos (and "Remove from this collection" while one is open).
 * Opened from the bulk bar. Photos go in chunks of 100. A photo that is already in is not counted twice by the API.
 */
export default function AddToCollection({
  ids,
  collection,
  api,
  disabled,
  onMessage,
  onChanged,
}: {
  ids: string[];
  /** The collection that is open in the Library, or ''. */
  collection: string;
  api: Api;
  disabled: boolean;
  onMessage: (text: string) => void;
  onChanged: () => void;
}) {
  const [sheet, setSheet] = useState(false);
  const [list, setList] = useState<Collection[] | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!sheet) return;
    let live = true;
    api
      .collections()
      .then((r) => live && setList(r.data))
      .catch((e) => live && setError(e instanceof ApiError ? e.message : 'Could not load the collections.'));
    return () => {
      live = false;
    };
  }, [sheet, api]);

  async function send(target: { id: string; name: string }, remove: boolean) {
    if (busy || !ids.length) return;
    setBusy(true);
    setError(null);
    try {
      const o = await runChunks(ids, (part) => (remove ? api.removeFromCollection(target.id, part) : api.addToCollection(target.id, part)));
      const text = remove ? removeFromCollectionText(o.ok, target.name) : addToCollectionText(o.ok, target.name);
      onMessage(o.failed.length || o.stopped ? `${text} ${outcomeText('Result', o)}` : text);
      setSheet(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not change the collection.');
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  async function createAndAdd() {
    const n = cleanCollectionName(name);
    if (!n || busy) return;
    setBusy(true);
    setError(null);
    try {
      const c = await api.createCollection(n);
      setBusy(false);
      setName('');
      await send({ id: c.id, name: c.name }, false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not make the collection.');
      setBusy(false);
    }
  }

  const current = list && collection ? findCollection(list, collection) : null;

  return (
    <>
      <button type="button" disabled={disabled} onClick={() => setSheet(true)} className={btn}>
        Add to collection
      </button>
      {collection && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => void send({ id: collection, name: current?.name ?? 'this collection' }, true)}
          className={btn}
        >
          Remove from this collection
        </button>
      )}
      {sheet && (
        <div role="dialog" aria-modal="true" aria-label="Add to collection" className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 md:items-center" onClick={busy ? undefined : () => setSheet(false)}>
          <div className="grid max-h-[85dvh] w-full max-w-md gap-3 overflow-y-auto rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:rounded-2xl dark:bg-neutral-950" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">
                Add {ids.length} photo{ids.length === 1 ? '' : 's'} to…
              </h2>
              <button type="button" disabled={busy} onClick={() => setSheet(false)} className="min-h-11 px-3 font-medium underline">
                Close
              </button>
            </div>
            {list === null && !error && <p className="text-sm">Loading…</p>}
            {list && list.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">No collections yet. Make one below.</p>}
            {list && list.length > 0 && (
              <ul className="grid gap-2">
                {list.map((c) => (
                  <li key={c.id}>
                    <button type="button" disabled={busy} onClick={() => void send({ id: c.id, name: c.name }, false)} className="min-h-11 w-full rounded-lg border border-neutral-300 px-4 text-left disabled:opacity-40 dark:border-neutral-700">
                      {collectionLabel(c)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void createAndAdd();
              }}
            >
              <input value={name} onChange={(e) => setName(e.target.value)} aria-label="New collection name" placeholder="New collection" className="min-h-11 min-w-0 flex-1 rounded-md border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900" />
              <button type="submit" disabled={busy || !cleanCollectionName(name)} className="min-h-11 rounded-lg bg-brand px-4 font-semibold text-white disabled:opacity-40">
                Make and add
              </button>
            </form>
            {error && (
              <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
                {error}
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}
