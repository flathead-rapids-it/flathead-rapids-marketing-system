'use client';

import type { ReelRenderSummary } from '../../lib/api';
import { RENDER_LABEL, TILE_LABEL, badgesFor, reelMusic, reelTitle, tileState, type TileState } from '../../lib/reel-library';
import { reelLength } from '../../lib/reels';
import { usedInLabel } from '../../lib/reel-picker';
import LoadingImage from '../LoadingImage';

const chip = 'rounded-full border px-2 py-0.5 text-xs';

/** Posted badges of one card: green per channel, grey for old test runs, red for a failed or unknown post. Nothing before Studio sends post data. */
export function PostedBadges({ r }: { r: ReelRenderSummary }) {
  const b = badgesFor(r);
  if (!b.known) return null;
  const none = b.published.length === 0 && !b.dryRun && !b.problem;
  return (
    <span className="flex flex-wrap gap-1">
      {b.published.map((c) => (
        <span key={c} className={`${chip} border-green-700 text-green-800 dark:border-green-400 dark:text-green-300`}>● {c === 'instagram' ? 'Instagram' : 'Facebook'}</span>
      ))}
      {b.dryRun && <span className={`${chip} border-neutral-400 text-neutral-600 dark:text-neutral-400`}>◐ Test run</span>}
      {b.problem && <span className={`${chip} border-red-700 text-red-800 dark:border-red-400 dark:text-red-300`}>! Post problem</span>}
      {none && <span className={`${chip} border-neutral-300 text-neutral-600 dark:border-neutral-700 dark:text-neutral-400`}>○ Not posted</span>}
    </span>
  );
}

const STATE_BG: Record<TileState, string> = {
  ready: 'bg-green-700',
  making: 'bg-neutral-700',
  failed: 'bg-red-700',
  wrong_size: 'bg-amber-700',
  hidden: 'bg-neutral-700',
};

/**
 * The inside of one Reel tile: 9:16 poster, length, title, music line, posted badges. The caller supplies the box
 * (a link, a select button), so the same tile serves the library and the picker.
 * - `states`: show a state chip on the poster for every state, Ready included (picker). Off: only Making and Failed, as the library always did.
 * - `usedIn`: also show an "In N posts" line when Studio sends the count.
 */
export default function ReelCard({ r, states = false, usedIn = false }: { r: ReelRenderSummary; states?: boolean; usedIn?: boolean }) {
  const music = reelMusic(r);
  const s = tileState(r);
  const label = states ? TILE_LABEL[s] : r.status === 'failed' ? RENDER_LABEL.failed : r.status !== 'complete' ? RENDER_LABEL.making : null;
  const bg = states ? STATE_BG[s] : r.status === 'failed' ? STATE_BG.failed : STATE_BG.making;
  const used = usedIn ? usedInLabel(r.used_in) : null;
  return (
    <>
      <span className="relative block aspect-[9/16] overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
        {r.poster_url ? (
          <LoadingImage src={r.poster_url} alt="" className="size-full" compact />
        ) : (
          <span aria-hidden className="grid size-full place-items-center text-2xl">{r.kind === 'video' ? '▶' : '▤'}</span>
        )}
        {r.duration_ms ? <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-xs text-white">{reelLength(r.duration_ms)}</span> : null}
        {label && <span className={`absolute left-1 top-1 rounded px-1 text-xs text-white ${bg}`}>{label}</span>}
      </span>
      <span className="truncate font-medium">{reelTitle(r)}</span>
      <span className="truncate text-xs text-neutral-600 dark:text-neutral-400">{music ? `♪ ${music}` : r.audio_id ? '♪ Music' : new Date(r.created_at).toLocaleDateString()}</span>
      {used && <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">{used}</span>}
      <PostedBadges r={r} />
    </>
  );
}
