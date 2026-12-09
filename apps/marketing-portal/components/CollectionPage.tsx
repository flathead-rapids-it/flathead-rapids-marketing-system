'use client';

import { useState } from 'react';
import IdChip from './IdChip';
import CopyLink from './CopyLink';
import { ApiError, type Collection, type createApi } from '../lib/api';
import { cleanCollectionName, deleteCollectionText } from '../lib/collections';

type Api = ReturnType<typeof createApi>;

const btn = 'min-h-11 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-40 dark:border-neutral-700';

/**
 * The header shown above the grid while one collection is open (?collection=<id>): name, description, how many
 * photos, its ID and a link to copy. The photos below come from the normal list, so every filter and sort still works.
 * Rename and delete are for the person who made it, or an admin (the API refuses anyone else and the message shows here).
 */
export default function CollectionPage({ collection, api, onChanged, onClose }: { collection: Collection; api: Api; onChanged: () => void; onClose: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(collection.name);
  const [description, setDescription] = useState(collection.description);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(job: () => Promise<unknown>, fail: string, then?: () => void) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await job();
      then?.();
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : fail);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Collection" className="mb-3 grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      {editing ? (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const n = cleanCollectionName(name);
            if (!n) return setError('Give the collection a name (80 characters at most).');
            void run(() => api.patchCollection(collection.id, { name: n, description }), 'Could not save the collection.', () => setEditing(false));
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Collection name" className="min-h-11 rounded-md border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900" />
          <textarea value={description} onChange={(e) => setDescription(e.target.value.slice(0, 500))} aria-label="Description" rows={2} className="rounded-md border border-neutral-300 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-900" />
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={`${btn} bg-brand font-semibold text-white`}>
              Save
            </button>
            <button type="button" onClick={() => (setEditing(false), setName(collection.name), setDescription(collection.description))} className={btn}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="flex items-start justify-between gap-2">
            <h2 className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere]">{collection.name}</h2>
            <button type="button" onClick={onClose} className="min-h-11 shrink-0 px-3 font-medium underline">
              Show all photos
            </button>
          </div>
          {collection.description && <p className="text-sm [overflow-wrap:anywhere]">{collection.description}</p>}
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {collection.count.toLocaleString('en-US')} photo{collection.count === 1 ? '' : 's'}
            {collection.created_by_name ? ` · made by ${collection.created_by_name}` : ''}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <IdChip id={collection.id} label="Collection ID" showLabel />
            <CopyLink params={{ collection: collection.id }} />
            <button type="button" onClick={() => setEditing(true)} className={btn}>
              Rename
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => window.confirm(deleteCollectionText(collection)) && void run(() => api.deleteCollection(collection.id), 'Could not delete the collection.', onClose)}
              className={`${btn} border-red-700 text-red-700 dark:border-red-300 dark:text-red-300`}
            >
              Delete collection
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
          {error}
        </p>
      )}
    </section>
  );
}
