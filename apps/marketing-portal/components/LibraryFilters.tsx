'use client';

import { groupTags } from '../lib/tagGroups';
import { NO_FILTERS, parseTags, type DateBy, type LibraryFilters, type MediaType } from '../lib/library';
import type { LibraryFacets } from '../lib/api';
import UploaderPicker from './UploaderPicker';
import PersonFilter from './faces/PersonFilter';

const input = 'min-h-11 min-w-0 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';

const n = (v: number | undefined) => (v === undefined ? '' : ` (${v.toLocaleString('en-US')})`);

/**
 * The filter form. On a phone it is a bottom sheet (`sheet`), on a wide screen a side column.
 * Counts come from /library/facets and are optional: with no counts the form looks the same without numbers.
 */
export default function LibraryFilterForm({
  draft,
  setDraft,
  sheet,
  setSheet,
  admin,
  facets,
  onApply,
}: {
  draft: LibraryFilters;
  setDraft: (f: LibraryFilters) => void;
  sheet: boolean;
  setSheet: (open: boolean) => void;
  admin: boolean;
  facets: LibraryFacets | null;
  onApply: (f: LibraryFilters) => void;
}) {
  const set = (patch: Partial<LibraryFilters>) => setDraft({ ...draft, ...patch });
  const picked = parseTags(draft.tags);
  const suggestions = (facets?.tags ?? []).filter((t) => !picked.includes(t.name)).slice(0, 20);

  return (
    <form
      aria-label="Filters"
      onSubmit={(e) => {
        e.preventDefault();
        onApply(draft);
      }}
      className={`shrink-0 gap-3 p-4 md:static md:grid md:max-h-none md:w-64 md:content-start md:overflow-visible md:rounded-none md:border-r md:border-b-0 md:border-neutral-200 md:bg-transparent dark:md:border-neutral-800 ${
        sheet ? 'fixed inset-x-0 bottom-0 z-40 grid max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-2xl bg-white pb-[max(1rem,env(safe-area-inset-bottom))] dark:bg-neutral-950' : 'hidden'
      }`}
    >
      <div className="flex items-center justify-between">
        <h1 className="hidden text-xl font-semibold md:block">Library</h1>
        <h2 className="text-lg font-semibold md:hidden">Filters</h2>
        <button type="button" onClick={() => setSheet(false)} className="min-h-11 px-3 font-medium underline md:hidden">
          Close
        </button>
      </div>
      {facets && <p className="text-sm text-neutral-600 dark:text-neutral-400">{facets.total.toLocaleString('en-US')} match these filters</p>}
      <label className="grid gap-1 text-sm">
        Type
        <select value={draft.mediaType} onChange={(e) => set({ mediaType: e.target.value as MediaType })} className={input}>
          <option value="">All</option>
          <option value="photo">Photos{n(facets?.by_type.photo)}</option>
          <option value="video">Videos{n(facets?.by_type.video)}</option>
          <option value="document">Documents{n(facets?.by_type.document)}</option>
        </select>
      </label>
      <label className="grid gap-1 text-sm">
        Tags (commas between tags)
        <input value={draft.tags} onChange={(e) => set({ tags: e.target.value })} placeholder="soccer, spring 2026" className={input} />
      </label>
      {picked.length > 1 && (
        <label className="grid gap-1 text-sm">
          A photo needs
          <select value={draft.tagMode} onChange={(e) => set({ tagMode: e.target.value as 'all' | 'any' })} className={input}>
            <option value="all">Every one of these tags</option>
            <option value="any">Any one of these tags</option>
          </select>
        </label>
      )}
      {suggestions.length > 0 && (
        <div className="grid gap-2">
          {groupTags(suggestions).map((g) => (
            <div key={g.id}>
              <p className="text-xs font-medium text-neutral-600 dark:text-neutral-400">{g.title}</p>
              <ul aria-label={`${g.title} tags`} className="flex flex-wrap gap-2">
                {g.items.map((t) => (
                  <li key={t.name}>
                    <button type="button" onClick={() => set({ tags: [...picked, t.name].join(', '), noTags: false })} className="min-h-11 rounded-full bg-neutral-100 px-3 text-sm dark:bg-neutral-900">
                      {t.label} ({t.count})
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      <label className="grid gap-1 text-sm">
        Without these tags
        <input value={draft.notTags} onChange={(e) => set({ notTags: e.target.value })} placeholder="wide shot" className={input} />
      </label>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={draft.noTags} onChange={(e) => set({ noTags: e.target.checked, tags: e.target.checked ? '' : draft.tags })} className="size-5" />
        Photos with no tags
      </label>
      <label className="grid gap-1 text-sm">
        Rating
        <select value={draft.ratingMin} onChange={(e) => set({ ratingMin: Number(e.target.value) })} className={input}>
          <option value={0}>Any</option>
          {[5, 4, 3, 2, 1].map((s) => (
            <option key={s} value={s}>
              {s}+ stars
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1 text-sm">
        Flag
        <select value={draft.flag} onChange={(e) => set({ flag: e.target.value as LibraryFilters['flag'] })} className={input}>
          <option value="">Any</option>
          <option value="pick">Picked{n(facets?.by_flag.pick)}</option>
          <option value="reject">Rejected{n(facets?.by_flag.reject)}</option>
          <option value="none">Not flagged{n(facets?.by_flag.none)}</option>
        </select>
      </label>
      <label className="grid gap-1 text-sm">
        Duplicates
        <select value={draft.duplicates} onChange={(e) => set({ duplicates: e.target.value as LibraryFilters['duplicates'] })} className={input} disabled={draft.hidden}>
          <option value="">Hide worse copies (normal)</option>
          <option value="has">Photos that have hidden copies</option>
          <option value="hidden">Hidden copies (to bring one back)</option>
        </select>
      </label>
      <UploaderPicker
        value={{ name: draft.uploaderName, contact: draft.uploaderContact }}
        text={draft.uploader}
        onPick={(p) => set({ uploaderName: p.name, uploaderContact: p.contact, uploader: '' })}
        onText={(t) => set({ uploader: t })}
      />
      <PersonFilter value={draft.people} onChange={(people) => set({ people })} />
      <fieldset className="grid gap-1 text-sm">
        <legend className="mb-1">Dates are</legend>
        {(['taken', 'added'] as DateBy[]).map((v) => (
          <label key={v} className="flex min-h-11 items-center gap-2">
            <input type="radio" name="dateBy" value={v} checked={draft.dateBy === v} onChange={() => set({ dateBy: v })} className="size-5" />
            {v === 'taken' ? 'When taken' : 'When uploaded'}
          </label>
        ))}
      </fieldset>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-1">
        <label className="grid gap-1 text-sm">
          From
          <input type="date" value={draft.from} onChange={(e) => set({ from: e.target.value })} className={input} />
        </label>
        <label className="grid gap-1 text-sm">
          To
          <input type="date" value={draft.to} onChange={(e) => set({ to: e.target.value })} className={input} />
        </label>
      </div>
      {admin && (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={draft.hidden} onChange={(e) => set({ hidden: e.target.checked })} className="size-5" />
          Hidden (deleted) photos
        </label>
      )}
      <div className="flex gap-2">
        <button type="submit" className="min-h-11 flex-1 rounded-lg bg-brand px-4 font-semibold text-white">
          Show
        </button>
        <button type="button" onClick={() => onApply({ ...NO_FILTERS, sort: draft.sort, dir: draft.dir })} className="min-h-11 px-3 font-medium underline">
          Clear
        </button>
      </div>
    </form>
  );
}
