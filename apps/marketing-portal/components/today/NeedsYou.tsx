'use client';

import type { TodayView } from '../../lib/objectives';
import { needsYou } from '../../lib/today';
import PostRow from './PostRow';
import { ClearAction, HeldActions } from './QuickActions';

const TONE = {
  unknown: 'border-red-700 bg-red-50 dark:bg-red-950',
  failed: 'border-red-700 bg-red-50 dark:bg-red-950',
  held: 'border-amber-500 bg-amber-50 dark:bg-amber-950',
} as const;

/**
 * Posts that need a person: unknown outcome, failed, held while paused, and the count waiting for approval.
 * Shown only when something is there. Held posts get Reschedule, practice Post now and Drop (W-4b). Retry and Mark as posted need server work.
 */
export default function NeedsYou({ view, now, objectiveId, showObjective, onChanged }: { view: TodayView; now: number; objectiveId: string | null; showObjective: boolean; onChanged: () => void }) {
  const lines = needsYou(view);
  if (lines.length === 0 && view.pending_count === 0) return null;
  return (
    <section aria-labelledby="needs-you" className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <h2 id="needs-you" className="text-lg font-semibold">Needs you</h2>
      {view.pending_count > 0 && (
        <p className="flex flex-wrap items-center gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <span className="min-w-0 flex-1">{view.pending_count} {view.pending_count === 1 ? 'post is' : 'posts are'} waiting for approval.</span>
          <a href={objectiveId ? `/objectives/?id=${encodeURIComponent(objectiveId)}` : '/objectives/'} className="inline-flex min-h-11 items-center font-medium text-brand underline dark:text-sky-400">Open objectives</a>
        </p>
      )}
      {lines.length > 0 && (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
          {lines.map((l) => (
            <PostRow key={`${l.post.item_id}|${l.post.scheduled_at}|${l.kind}`} post={l.post} now={now} showObjective={showObjective}>
              <div className={`rounded-md border-l-4 p-2 ${TONE[l.kind]}`}>
                <p className="font-semibold">{l.title}</p>
                <p className="break-words text-sm">{l.detail}</p>
              </div>
              {l.kind === 'held' && <HeldActions post={l.post} view={view} onChanged={onChanged} />}
              {(l.kind === 'unknown' || l.kind === 'failed') && <ClearAction post={l.post} kind={l.kind} onChanged={onChanged} />}
            </PostRow>
          ))}
        </ul>
      )}
    </section>
  );
}
