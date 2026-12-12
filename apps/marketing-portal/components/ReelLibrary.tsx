'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import Wait from './Wait';
import { PAGE_SHELL } from './PageShell';
import { BusyButton, msg, primary, secondary } from './ui';
import { useReveal } from './useReveal';
import type { ReelRenderSummary } from '../lib/api';
import { FILTERS, RENDER_LABEL, badgesFor, emptyMessage, parseFilter, reelMusic, reelTitle, reelsRedirect, visibleReels } from '../lib/reel-library';
import { draftRows, isMade, renderRows } from '../lib/reel-drafts-list';
import { listDrafts } from '../lib/reel-draft';
import { reelLength } from '../lib/reels';
import LoadingImage from './LoadingImage';
import ReelDrafts from './ReelDrafts';
import { useQueryParam } from './useQueryParam';

const PAGE = 20;
const chip = 'rounded-full border px-2 py-0.5 text-xs';

/** Posted badges of one card: green per channel, grey for dry runs, red for a failed or unknown post. Nothing before Studio sends post data. */
export function PostedBadges({ r }: { r: ReelRenderSummary }) {
  const b = badgesFor(r);
  if (!b.known) return null;
  const none = b.published.length === 0 && !b.dryRun && !b.problem;
  return (
    <span className="flex flex-wrap gap-1">
      {b.published.map((c) => (
        <span key={c} className={`${chip} border-green-700 text-green-800 dark:border-green-400 dark:text-green-300`}>● {c === 'instagram' ? 'Instagram' : 'Facebook'}</span>
      ))}
      {b.dryRun && <span className={`${chip} border-neutral-400 text-neutral-600 dark:text-neutral-400`}>◐ Dry run</span>}
      {b.problem && <span className={`${chip} border-red-700 text-red-800 dark:border-red-400 dark:text-red-300`}>! Post problem</span>}
      {none && <span className={`${chip} border-neutral-300 text-neutral-600 dark:border-neutral-700 dark:text-neutral-400`}>○ Not posted</span>}
    </span>
  );
}

/** /reels/: every Reel made, newest first, as a grid. Old addresses (?render=, ?photo=, ?video=) are sent on to their new page. */
export default function ReelLibrary() {
  const api = useApi();
  const router = useRouter();
  const [rows, setRows] = useState<ReelRenderSummary[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [filterParam, setFilterParam] = useQueryParam('filter');
  const filter = parseFilter(filterParam);
  const setFilter = (f: string) => setFilterParam(f === 'all' ? null : f);
  const [draftOnly, setDraftOnly] = useState<number | null>(null);
  const [draftFailed, setDraftFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [view, setView] = useQueryParam('view');
  const [moving, setMoving] = useState(false);
  const [tries, setTries] = useState(0);
  const [moreError, setMoreError] = useState<string | null>(null);
  // Select mode: tap Reels to pick them, then Hide them from the library together (Undo puts them back).
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [hiding, setHiding] = useState(false);
  const [hideNote, setHideNote] = useState<{ text: string; undo: ReelRenderSummary[] } | null>(null);
  const [noteAt, setNoteAt] = useState(0);
  const noteRef = useRef<HTMLDivElement>(null);
  useReveal(noteRef, noteAt, { focus: true });

  useEffect(() => {
    const to = reelsRedirect(window.location.search);
    if (to) {
      setMoving(true);
      router.replace(to);
    }
  }, [router]);

  useEffect(() => {
    if (moving) return;
    let live = true;
    setError(null);
    api
      .reelRenders(PAGE)
      .then((r) => {
        if (!live) return;
        setRows(r.data);
        setCursor(r.next_cursor ?? null);
      })
      .catch((e) => live && setError(msg(e, 'Could not load the Reels.')));
    return () => {
      live = false;
    };
  }, [api, moving, tries]);

  // A cheap count for the Drafts tab: server drafts plus the ones only on this device. A failure just shows no number.
  useEffect(() => {
    if (moving) return;
    let live = true;
    api
      .reelDrafts()
      .then((r) => {
        let local: ReturnType<typeof listDrafts> = [];
        try { local = listDrafts(window.localStorage); } catch { /* storage blocked */ }
        if (live) setDraftOnly(draftRows(r.data, local).filter((d) => !isMade(d)).length);
      })
      .catch(() => live && setDraftFailed(true)); // no number, and no reserved line either
    return () => {
      live = false;
    };
  }, [api, moving]);

  async function more() {
    setLoadingMore(true);
    setMoreError(null);
    try {
      const r = await api.reelRenders(PAGE, cursor);
      setRows((cur) => [...(cur ?? []), ...r.data]);
      setCursor(r.next_cursor ?? null);
    } catch (e) {
      setMoreError(msg(e, 'Could not load more Reels.'));
    } finally {
      setLoadingMore(false);
    }
  }

  const toggle = (id: string) => setPicked((cur) => {
    const n = new Set(cur);
    if (!n.delete(id)) n.add(id);
    return n;
  });
  const leaveSelect = () => { setSelecting(false); setPicked(new Set()); };

  /** Hide the picked Reels one by one. Failed ones stay picked, so Retry is one tap. */
  async function hidePicked() {
    const list = (rows ?? []).filter((r) => picked.has(r.id));
    setHiding(true);
    const done: ReelRenderSummary[] = [];
    const failed: string[] = [];
    for (const r of list) {
      try {
        await api.patchReel(r.id, { archived: true });
        done.push(r);
      } catch (e) {
        failed.push(`${reelTitle(r)}: ${msg(e, 'could not hide')}`);
      }
    }
    const gone = new Set(done.map((r) => r.id));
    setRows((cur) => (cur ? cur.filter((r) => !gone.has(r.id)) : cur));
    setPicked(new Set(list.filter((r) => !gone.has(r.id)).map((r) => r.id)));
    setHideNote({ text: `${done.length} hidden.${failed.length ? ` Not hidden: ${failed.join(' ')}` : ''}`, undo: done });
    setNoteAt((x) => x + 1);
    setHiding(false);
    if (!failed.length) leaveSelect();
  }

  async function undoHide(list: ReelRenderSummary[]) {
    setHiding(true);
    const back: ReelRenderSummary[] = [];
    for (const r of list) {
      try {
        await api.patchReel(r.id, { archived: false });
        back.push(r);
      } catch { /* stays hidden: the note says how many came back */ }
    }
    setRows((cur) => [...(cur ?? []), ...back].sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setHideNote({ text: `${back.length} of ${list.length} back in the library.`, undo: [] });
    setNoteAt((x) => x + 1);
    setHiding(false);
  }

  if (moving) return <main className={PAGE_SHELL}><Wait active message="Opening" /></main>;
  const shown = visibleReels(rows ?? [], filter);
  // The Drafts view lists drafts plus Reels still making or failed, so the number counts both (the first page of Reels).
  const draftCount = draftOnly === null ? null : draftOnly + renderRows(rows ?? []).length;
  const noPostData = !!rows?.length && rows.every((r) => !r.posts);

  return (
    <main className={PAGE_SHELL}>
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Reels</h1>
        <Link href="/reels/new/" className={`${primary} grid place-items-center`}>+ New Reel</Link>
      </header>
      <nav aria-label="Reels or drafts" className="flex gap-2">
        {([['reels', 'Reels'], ['drafts', draftCount ? `Drafts ${draftCount}` : 'Drafts']] as const).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={(view ?? 'reels') === id} onClick={() => setView(id === 'drafts' ? 'drafts' : null)} className={`${secondary} flex-1 px-3 sm:flex-none ${(view ?? 'reels') === id ? 'border-neutral-900 dark:border-neutral-100' : ''}`}>
            {label}
          </button>
        ))}
      </nav>
      {view === 'drafts' ? <><div aria-hidden className="min-h-11" /><ReelDrafts /></> : <>
      {/* The line is reserved while the count loads, so the filters do not move down when it arrives. */}
      {draftCount === null ? (draftFailed ? null : <div aria-hidden className="min-h-11" />) : !!draftCount && <p className="text-sm text-neutral-600 dark:text-neutral-400">{draftCount} unfinished. <button type="button" className="min-h-11 font-medium underline" onClick={() => setView('drafts')}>See Drafts</button></p>}
      <div role="group" aria-label="Filter Reels" className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} className={`${secondary} px-3 text-sm ${filter === f.id ? 'border-neutral-900 dark:border-neutral-100' : ''}`}>
            {f.label}
          </button>
        ))}
        {!!shown.length && <button type="button" aria-pressed={selecting} onClick={() => (selecting ? leaveSelect() : setSelecting(true))} className={`${secondary} ml-auto px-3 text-sm`}>{selecting ? 'Done' : 'Select'}</button>}
      </div>
      {hideNote && (
        <div ref={noteRef} role="status" className="flex scroll-mt-16 flex-wrap items-center gap-3 rounded-md bg-neutral-100 p-3 text-sm dark:bg-neutral-900">
          <span className="min-w-0 flex-1">{hideNote.text}</span>
          {hideNote.undo.length > 0 && <BusyButton variant="secondary" busy={hiding} busyLabel="Restoring…" onClick={() => void undoHide(hideNote.undo)}>Undo</BusyButton>}
        </div>
      )}
      {error && !rows && <Wait active={false} message="" error={error} onRetry={() => setTries((n) => n + 1)} />}
      {noPostData && <p className="text-sm text-neutral-600 dark:text-neutral-400">Posted badges are not available yet, so every Reel shows as Not posted. Open a Reel to see its Post log.</p>}
      {!rows && !error && <Wait active message="Loading your Reels" usually="This takes a few seconds." scroll={false} />}
      {rows && emptyMessage(rows.length, shown.length, !!cursor, PAGE) && <p className="text-neutral-600 dark:text-neutral-400">{emptyMessage(rows.length, shown.length, !!cursor, PAGE)}</p>}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
        {shown.map((r) => {
          const music = reelMusic(r);
          const card = (
            <>
                <span className="relative block aspect-[9/16] overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
                  {r.poster_url ? (
                    <LoadingImage src={r.poster_url} alt="" className="size-full" compact />
                  ) : (
                    <span aria-hidden className="grid size-full place-items-center text-2xl">{r.kind === 'video' ? '▶' : '▤'}</span>
                  )}
                  {r.duration_ms ? <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-xs text-white">{reelLength(r.duration_ms)}</span> : null}
                  {r.status !== 'complete' && (
                    <span className={`absolute left-1 top-1 rounded px-1 text-xs text-white ${r.status === 'failed' ? 'bg-red-700' : 'bg-neutral-700'}`}>{r.status === 'failed' ? RENDER_LABEL.failed : RENDER_LABEL.making}</span>
                  )}
                </span>
                <span className="truncate font-medium">{reelTitle(r)}</span>
                <span className="truncate text-xs text-neutral-600 dark:text-neutral-400">{music ? `♪ ${music}` : r.audio_id ? '♪ Music' : new Date(r.created_at).toLocaleDateString()}</span>
                <PostedBadges r={r} />
            </>
          );
          return (
            <li key={r.id}>
              {selecting ? (
                <button type="button" aria-pressed={picked.has(r.id)} aria-label={`Select ${reelTitle(r)}`} disabled={hiding} onClick={() => toggle(r.id)} className={`grid w-full gap-1 rounded-lg border-2 p-2 text-left text-sm ${picked.has(r.id) ? 'border-brand' : 'border-neutral-200 dark:border-neutral-800'}`}>
                  {card}
                  <span className="text-xs font-medium">{picked.has(r.id) ? '✓ Selected' : 'Tap to select'}</span>
                </button>
              ) : (
              <Link href={`/reels/view/?id=${encodeURIComponent(r.id)}`} className="grid gap-1 rounded-lg border border-neutral-200 p-2 text-sm hover:border-neutral-500 dark:border-neutral-800">
                {card}
              </Link>
              )}
            </li>
          );
        })}
      </ul>
      {selecting && (
        <div className="sticky bottom-[var(--tabbar-h)] z-10 -mx-4 flex items-center gap-2 border-t border-neutral-200 bg-white/95 px-4 py-2 md:bottom-0 md:pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-neutral-800 dark:bg-neutral-950/95" data-bulk-bar>
          <span className="min-w-0 flex-1 text-sm font-medium">{picked.size ? `${picked.size} selected` : 'Tap Reels to select them.'}</span>
          <button type="button" className={secondary} disabled={hiding || !picked.size} onClick={() => setPicked(new Set())}>Clear</button>
          <BusyButton busy={hiding} busyLabel="Hiding…" disabled={!picked.size} onClick={() => void hidePicked()}>{`Hide (${picked.size})`}</BusyButton>
        </div>
      )}
      {moreError && <Wait active={false} message="" error={moreError} onRetry={() => void more()} scroll={false} />}
      {cursor && <BusyButton variant="secondary" className="justify-self-start" busy={loadingMore} busyLabel="Loading older Reels…" onClick={() => void more()}>Show older Reels</BusyButton>}
      </>}
    </main>
  );
}
