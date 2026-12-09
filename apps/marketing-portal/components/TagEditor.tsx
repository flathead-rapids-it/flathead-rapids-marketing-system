'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ApiError, type Asset, type LibraryTag, type createApi } from '../lib/api';
import { quickAdd } from '../lib/tagGroups';
import { addTag, removeTag, splitTyped, suggest } from '../lib/tags';

type Api = ReturnType<typeof createApi>;

/**
 * Tag chips with a remove button, and an input with suggestions from the tag list. Built by hand
 * (no dependency): type a tag and press Enter or comma, or tap a suggestion. Each change is saved at once
 * (PATCH with the whole list) and put back if the save fails. 44 px targets for a phone.
 */
export default function TagEditor({ asset, api, onSaved }: { asset: Asset; api: Api; onSaved: (patch: Partial<Asset>) => void }) {
  const [tags, setTags] = useState<string[]>(asset.tags);
  const [typed, setTyped] = useState('');
  const [all, setAll] = useState<Pick<LibraryTag, 'name' | 'label'>[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);

  // The tag list is fetched the first time the box gets focus, not for every photo that is opened.
  const loadAll = () => {
    if (loaded) return;
    setLoaded(true);
    api
      .tags('', 500)
      .then((r) => setAll(r.data))
      .catch(() => undefined);
  };

  useEffect(() => setTags(asset.tags), [asset.tags]);

  const options = useMemo(() => (typed.trim() ? suggest(all, typed, tags) : []), [all, typed, tags]);

  async function save(next: string[]) {
    const before = tags;
    setTags(next);
    setBusy(true);
    setError(null);
    try {
      const res = await api.patchAsset(asset.id, { tags: next });
      onSaved({ tags: res.tags, updated_at: res.updated_at });
    } catch (e) {
      setTags(before);
      setError(e instanceof ApiError ? e.message : 'Could not save the tags.');
    } finally {
      setBusy(false);
    }
  }

  function commit(text: string) {
    let next = tags;
    for (const piece of splitTyped(text)) next = addTag(next, piece) ?? next;
    setTyped('');
    if (next !== tags) void save(next);
    input.current?.focus();
  }

  return (
    <div className="grid gap-2">
      <h3 className="text-sm font-medium">Tags</h3>
      {tags.length > 0 ? (
        <ul aria-label="Tags on this photo" className="flex flex-wrap gap-2">
          {tags.map((t) => (
            <li key={t}>
              <button
                type="button"
                disabled={busy}
                onClick={() => void save(removeTag(tags, t))}
                aria-label={`Remove tag ${t}`}
                className="min-h-11 max-w-full truncate rounded-full bg-neutral-100 px-4 text-sm disabled:opacity-60 dark:bg-neutral-900"
              >
                {t} <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">No tags yet.</p>
      )}
      <div className="flex gap-2">
        <input
          ref={input}
          value={typed}
          disabled={busy}
          onFocus={loadAll}
          onChange={(e) => {
            const v = e.target.value;
            // A comma ends a tag, also when text with commas is pasted.
            if (v.includes(',')) commit(v);
            else setTyped(v.slice(0, 60));
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit(typed);
            }
          }}
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-label="Add a tag"
          placeholder="Add a tag"
          enterKeyHint="done"
          autoCapitalize="none"
          autoCorrect="off"
          className="min-h-11 min-w-0 flex-1 rounded-md border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900"
        />
        <button type="button" disabled={busy || !typed.trim()} onClick={() => commit(typed)} className="min-h-11 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-40 dark:border-neutral-700">
          Add
        </button>
      </div>
      <ul id={listId} role="listbox" aria-label="Tag suggestions" className="flex flex-wrap gap-2">
        {options.map((o) => (
          <li key={o.name} role="option" aria-selected={false}>
            <button type="button" disabled={busy} onClick={() => commit(o.name)} className="min-h-11 rounded-full border border-neutral-300 px-3 text-sm dark:border-neutral-700">
              {o.label}
            </button>
          </li>
        ))}
      </ul>
      <details className="grid gap-2">
        <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">Club tags</summary>
        {quickAdd(tags).map((g) => (
          <div key={g.id}>
            <p className="text-xs font-medium text-neutral-600 dark:text-neutral-400">{g.title}</p>
            <ul aria-label={`${g.title} quick add`} className="flex flex-wrap gap-2">
              {g.names.map((n) => (
                <li key={n}>
                  <button type="button" disabled={busy} onClick={() => commit(n)} className="min-h-11 rounded-full border border-neutral-300 px-3 text-sm dark:border-neutral-700">
                    {n}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </details>
      {busy && <p className="text-sm text-neutral-600 dark:text-neutral-400">Saving…</p>}
      {error && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
          {error}
        </p>
      )}
    </div>
  );
}
