'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import LoadingImage from '../LoadingImage';
import VariantThumb from '../VariantThumb';
import Wait from '../Wait';
import { useApi } from '../Shell';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import CopyButton from '../CopyButton';
import CopyLink from '../CopyLink';
import { Alert, BusyButton, input, primary, secondary } from '../ui';
import { setParams, shortId } from '../../lib/deeplink';
import { CHANNEL_LABEL, ITEM_STATE_LABEL, KIND_LABEL, objErrorText, type Item, type Objective } from '../../lib/objectives';
import type { ReelRenderSummary } from '../../lib/api';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { CHANNEL_CHIPS, PLAIN_CHIPS, POSTS_PAGE, POST_SORTS, STATE_CHIPS, chipCounts, closedLine, emptyText, isClosed, isNarrowed, listPosts, parseAdd, parseChips, parsePages, parsePostSort, posterQueries, postsCountText, rowView, shownCount, toggleChip, type AddResult } from '../../lib/objectiveItems';
import AddItem from './AddItem';
import BulkBar from './BulkBar';
import ItemView, { StatePill } from './ItemView';
import { useObjApi, useRoles } from './useObjApi';

/** The add form's own address parts. Cleared whenever the form closes. */
const ADD_PARAMS = { add: null, skip: null, pick: null, rq: null, rf: null } as const;

const EMPTY: Item[] = [];
const HINT_TONE = { ok: 'text-green-800 dark:text-green-300', wait: 'text-neutral-700 dark:text-neutral-300', bad: 'text-red-800 dark:text-red-300', quiet: 'text-neutral-600 dark:text-neutral-400' } as const;

/** The Posts and Reels of one objective. ?item=<id> opens one; ?add=image or ?add=reel opens the add form (any other ?add= shows the list). */
export default function ItemsTab({ objective, onChanged }: { objective: Objective; onChanged: () => void }) {
  const api = useObjApi();
  const studio = useApi();
  const { canWrite } = useRoles();
  const [itemId] = useQueryParam('item');
  const [addParam] = useQueryParam('add');
  const add = parseAdd(addParam);
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [posters, setPosters] = useState<Record<string, string>>({});
  const closed = isClosed(objective.status);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  /** An error from the add flow, shown above the post it was about. */
  const [landError, setLandError] = useState<string | null>(null);
  /** The draft just added without media: the list scrolls to it. */
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const addedRef = useRef<HTMLLIElement>(null);
  const landRef = useRef<HTMLDivElement>(null);
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });

  const load = useCallback(async () => {
    try {
      const list = (await api.items(objective.id)).data;
      setItems(list);
      setError(null);
    } catch (e) {
      setError(objErrorText(e, 'Could not load the posts.'));
    }
  }, [api, objective.id]);
  useEffect(() => void load(), [load]);

  // The list's own address parts: ?pq search, ?pf chips, ?ps sort, ?pn pages of 20 that are open.
  const [pqParam] = useQueryParam('pq');
  const [pfParam] = useQueryParam('pf');
  const [psParam] = useQueryParam('ps');
  const [pnParam] = useQueryParam('pn');
  const q = pqParam ?? '';
  const sort = parsePostSort(psParam);
  const chips = parseChips(pfParam);
  const pages = parsePages(pnParam);
  const all = items ?? EMPTY;
  const matching = useMemo(() => listPosts(all, q, pfParam, sort), [all, q, pfParam, sort]);
  const count = shownCount(pages, matching.length);
  const shown = useMemo(() => matching.slice(0, count), [matching, count]);
  const counts = useMemo(() => chipCounts(all), [all]);
  const narrowed = isNarrowed(q, pfParam);
  const [moreFrom, setMoreFrom] = useState<number | null>(null);
  const moreRef = useRef<HTMLLIElement>(null);
  useReveal(moreRef, moreFrom !== null && pages);
  // Selected posts that a new search or chip hides are dropped, so Delete never reaches a post nobody sees.
  useEffect(() => setSelected(new Set()), [q, pfParam, sort]);

  // The list's own filters belong to one objective on the Posts tab. Leaving the tab or switching objective clears them.
  useEffect(() => () => setParams({ pq: null, pf: null, ps: null, pn: null }), [objective.id]);

  // Posters come from Studio (marketing managers only), only for the Reels on screen. Without one a row shows the Reel's state in words.
  useEffect(() => {
    if (!canWrite) return;
    const want = shown.map((i) => (i.kind === 'reel' && i.reel && !i.reel.missing ? i.reel.render_id : null)).filter((id): id is string => !!id && !(id in posters));
    for (const path of posterQueries(want)) {
      studio.request<{ data: ReelRenderSummary[] }>('GET', path).then((r) => {
        setPosters((p) => ({ ...p, ...Object.fromEntries(r.data.filter((x) => x.poster_url).map((x) => [x.id, x.poster_url as string])) }));
      }).catch(() => undefined);
    }
    // shortcut: a Reel without a poster is asked for again when the page changes; fine, the list call is cheap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, canWrite, studio]);

  useReveal(addedRef, justAdded && items?.some((i) => i.id === justAdded));
  useReveal(landRef, itemId && landError);
  useEffect(() => { if (!itemId) setLandError(null); }, [itemId]);

  async function send(i: Item) {
    setSending(i.id);
    setRowError(null);
    try {
      await api.step(objective.id, i.id, 'submit');
      await load();
      onChanged();
    } catch (e) {
      setRowError({ id: i.id, text: objErrorText(e, 'Could not send the post for approval.') });
    } finally {
      setSending(null);
    }
  }

  const onAdded = (r: AddResult) => {
    void load();
    onChanged();
    if (r.error) {
      setLandError(r.error);
      setParams({ ...ADD_PARAMS, item: r.item.id }, 'push');
    } else if (r.skipped) {
      setLandError(null);
      setJustAdded(r.item.id);
      setParams({ ...ADD_PARAMS }, 'push');
    } else {
      setLandError(null);
      setParams({ ...ADD_PARAMS, item: r.item.id }, 'push');
    }
  };

  if (itemId) {
    return (
      <>
        {landError && <div ref={landRef} tabIndex={-1} className={`mb-3 ${REVEAL_MARGIN}`}><Alert>{landError}</Alert></div>}
        <ItemView objective={objective} itemId={itemId} onChanged={() => { void load(); onChanged(); }} onClose={() => setParams({ item: null }, 'push')} />
      </>
    );
  }
  if (add && canWrite && !closed) {
    return <AddItem key={add} objective={objective} kind={add} onCancel={() => setParams({ ...ADD_PARAMS }, 'push')} onAdded={onAdded} />;
  }

  const note = closedLine(objective.status);
  return (
    <section aria-label="Posts" className="grid grid-cols-[minmax(0,1fr)] gap-3">
      {canWrite && !closed && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setParams({ add: 'image' }, 'push')} className={primary}>Add post</button>
          <button type="button" onClick={() => setParams({ add: 'reel' }, 'push')} className={secondary}>Add Reel</button>
          <button type="button" aria-pressed={selecting} disabled={!items?.length} onClick={() => { setSelecting(!selecting); setSelected(new Set()); }} className={secondary}>{selecting ? 'Done selecting' : 'Select posts'}</button>
        </div>
      )}
      {note && <p className="text-sm text-neutral-600 dark:text-neutral-400">{note}</p>}
      {justAdded && items?.some((i) => i.id === justAdded) && <p role="status" className="rounded-md bg-neutral-100 p-2 text-sm dark:bg-neutral-900">Draft added.</p>}
      {error && <Wait active={false} message="" error={error} onRetry={() => void load()} scroll={false} />}
      {!items && !error && <Wait active message="Loading the posts" scroll={false} />}
      {items?.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">{emptyText({ status: objective.status, canWrite })}</p>}
      {items && items.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <input type="search" aria-label="Search posts" placeholder="Search caption or ID" value={q} onChange={(e) => setParams({ pq: e.target.value || null, pn: null })} className={`${input} min-w-0 flex-1 basis-48`} />
            <label className="flex items-center gap-2 text-sm">
              <span className="text-neutral-600 dark:text-neutral-400">Sort</span>
              <select aria-label="Sort posts" value={sort} onChange={(e) => setParams({ ps: e.target.value || null, pn: null })} className={input}>
                {POST_SORTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
          </div>
          <div role="group" aria-label="Filter posts" className="flex flex-wrap gap-2">
            {[...STATE_CHIPS.map((t) => ({ token: t as string, label: ITEM_STATE_LABEL[t] })), ...CHANNEL_CHIPS.map((t) => ({ token: t as string, label: CHANNEL_LABEL[t] })), ...PLAIN_CHIPS.map((c) => ({ token: c.token as string, label: c.label }))]
              .filter((c) => counts[c.token] > 0 || chips.includes(c.token))
              .map((c) => (
                <button key={c.token} type="button" aria-pressed={chips.includes(c.token)} onClick={() => setParams({ pf: toggleChip(pfParam, c.token), pn: null })}
                  className={`min-h-11 rounded-full border px-3 text-sm ${chips.includes(c.token) ? 'border-brand bg-brand/10 font-semibold text-brand dark:text-sky-400' : 'border-neutral-300 dark:border-neutral-700'}`}>
                  {c.label} <span className="text-neutral-600 dark:text-neutral-400">{counts[c.token]}</span>
                </button>
              ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="text-sm text-neutral-600 dark:text-neutral-400">{postsCountText(count, matching.length, all.length)}</p>
            <span className="flex flex-wrap items-center gap-2">
              {narrowed && <button type="button" onClick={() => setParams({ pq: null, pf: null, pn: null })} className="min-h-11 text-sm font-medium underline">Clear search and filters</button>}
              <CopyLink params={{ pq: q || null, pf: pfParam, ps: sort || null, pn: pages > 1 ? String(pages) : null }} label="Copy link to this list" />
            </span>
          </div>
        </div>
      )}
      {items && items.length > 0 && matching.length === 0 && (
        <p className="rounded-md bg-neutral-100 p-3 text-sm dark:bg-neutral-900">No posts match. <button type="button" onClick={() => setParams({ pq: null, pf: null, pn: null })} className="min-h-11 font-medium underline">Clear search and filters</button></p>
      )}
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
        {shown.map((i, k) => {
          const v = rowView(i);
          const err = rowError?.id === i.id ? rowError.text : null;
          const showSend = canWrite && !closed && !selecting && v.showSend;
          return (
            <li key={i.id} ref={i.id === justAdded ? addedRef : k === moreFrom ? moreRef : undefined} className={`grid gap-2 rounded-lg border p-3 ${i.id === justAdded ? 'border-brand' : 'border-neutral-200 dark:border-neutral-800'} ${REVEAL_MARGIN}`}>
              <div className={selecting ? 'flex items-center gap-2' : undefined}>
                {selecting && <label className="flex size-11 shrink-0 items-center justify-center"><input type="checkbox" checked={selected.has(i.id)} onChange={() => toggle(i.id)} aria-label={`Select ${KIND_LABEL[i.kind]}: ${i.caption.slice(0, 40) || 'no caption'}`} className="size-6" /></label>}
                <button type="button" onClick={() => (selecting ? toggle(i.id) : setParams({ item: i.id }, 'push'))} className="grid min-h-14 w-full grid-cols-[3.5rem_minmax(0,1fr)] gap-3 text-left">
                  <Thumb i={i} poster={posters[i.reel?.render_id ?? '']} hint={v.reel?.short} />
                  <span className="grid min-w-0 content-start gap-1">
                    <span className="flex flex-wrap items-center gap-2"><span className="font-medium">{KIND_LABEL[i.kind]}</span><StatePill state={i.state} /></span>
                    <span className="truncate text-sm">{i.caption || 'No caption yet'}</span>
                    <span className="text-xs text-neutral-500">{i.channels.map((c) => CHANNEL_LABEL[c]).join(', ') || 'No channel'}</span>
                    {v.reel && <span className={`text-xs font-medium ${HINT_TONE[v.reel.tone]}`}>{v.reel.text}</span>}
                    {v.needs && <span className="text-xs font-medium text-amber-800 dark:text-amber-300">{v.needs}</span>}
                  </span>
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-[4.25rem]">
                <code className="rounded bg-neutral-100 px-2 py-1 text-xs dark:bg-neutral-800" title={i.id}>{shortId(i.id)}</code>
                <CopyButton text={i.id} label="Copy ID" what="post ID" />
              </div>
              {showSend && (
                <div className="flex flex-wrap items-center gap-2 pl-[4.25rem]">
                  <BusyButton variant="secondary" busy={sending === i.id} busyLabel="Sending…" disabled={!!v.sendReason || !!sending} aria-describedby={v.sendReason ? `why-${i.id}` : undefined} onClick={() => void send(i)}>Send for approval</BusyButton>
                  {v.sendReason && <span id={`why-${i.id}`} className="text-xs text-neutral-600 dark:text-neutral-400">{v.sendReason}</span>}
                </div>
              )}
              {err && <div className="pl-[4.25rem]"><Alert>{err}</Alert></div>}
            </li>
          );
        })}
      </ul>
      {count < matching.length && (
        <div className="grid justify-items-start gap-1">
          <button type="button" onClick={() => { setMoreFrom(count); setParams({ pn: String(pages + 1) }); }} className={secondary}>Show more</button>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">{matching.length - count} not shown yet</p>
        </div>
      )}
      {selecting && items && (
        <>
          <div aria-hidden className="h-60 md:h-44" />
          <BulkBar
            objective={objective}
            items={shown}
            selected={selected}
            onSelectPage={() => setSelected(new Set(shown.map((i) => i.id)))}
            onClear={() => setSelected(new Set())}
            onExit={() => { setSelecting(false); setSelected(new Set()); }}
            onChanged={() => { setSelected(new Set()); void load(); onChanged(); }}
          />
        </>
      )}
    </section>
  );
}

/** The small picture of a row: the photo, the Reel's poster, or the Reel's state in words (never a bare glyph). */
function Thumb({ i, poster, hint }: { i: Item; poster?: string; hint?: string }) {
  if (i.assets[0]) return <VariantThumb variantId={i.assets[0].asset_variant_id} className="size-14 rounded-md" />;
  if (i.kind === 'reel' && poster) return <LoadingImage src={poster} alt="" className="aspect-[9/16] w-14 rounded-md" compact />;
  return (
    <span className="grid size-14 place-items-center rounded-md bg-neutral-100 p-1 text-center text-[11px] leading-tight dark:bg-neutral-900">
      {i.kind === 'reel' ? hint || 'Reel' : 'No photo'}
    </span>
  );
}
